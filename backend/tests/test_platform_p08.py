"""P08 Interchange v1 tests: safe parsing, round trips, remapping, conflicts, and isolation."""

from concurrent.futures import ThreadPoolExecutor
import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from platform_app.database import write_transaction
from platform_app.interchange import (
    MAX_DOCUMENT_BYTES,
    MAX_ITEMS,
    InterchangeError,
    export_document,
    parse_interchange,
    remap_for_import,
)
from platform_app.main import create_app
from tests.platform_fixtures import whole


CORE_YAML = """version: 1
title: Quick herb omelet — test fixture
ingredient_groups:
  - id: g1
    title: Base
  - id: g2
    title: Finish
ingredients:
  - id: i1
    group: g1
    original: "2 large eggs, beaten"
  - id: i2
    group: g1
    original: "1 pinch flaky salt"
  - id: i3
    group: g2
    original: "1 pinch flaky salt"
  - id: i4
    group: g2
    original: "1 small splash cream — eyeball it"
    unresolved: true
instruction_groups:
  - id: m1
    title: Cook
steps:
  - id: s1
    group: m1
    text: "Whisk the eggs and salt."
  - id: s2
    group: m1
    text: "Cook gently until just set."
  - id: s3
    group: m1
    text: "Fold in herbs, if desired."
    optional: true
"""

CORE_JSON = json.dumps(
    {
        "version": 1,
        "title": "Toast with butter",
        "ingredients": ["2 slices sourdough bread", "1 tbsp salted butter"],
        "steps": ["Toast the bread until golden.", "Spread butter while warm."],
    }
)


@pytest.fixture
def app(tmp_path):
    application = create_app(tmp_path / "platform.sqlite", "fixture-code")
    yield application
    application.state.engine.dispose()


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield client


def register(client, name="alice"):
    response = client.post(
        "/api/register",
        json={"username": name, "password": "password123"},
        headers={"X-Registration-Code": "fixture-code"},
    )
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["token"]}


# --- Pure parser & contract tests ---


@pytest.mark.parametrize(
    "fmt,payload",
    [
        ("yaml", "version: 1\ntitle: Plain boiled water\n"),
        ("json", '{"version": 1, "title": "Plain boiled water"}'),
        (
            "json",
            '{"version": 1, "title": "Empty lists", "ingredient_groups": [], "ingredients": [], "instruction_groups": [], "steps": []}',
        ),
    ],
)
def test_minimal_valid_documents(fmt, payload):
    doc = parse_interchange(fmt, payload)
    assert doc.version == 1
    assert doc.ingredients == []
    assert doc.steps == []


def test_compact_strings_yaml_and_json():
    compact_yaml = """version: 1
title: Toast
ingredients:
  - "2 slices sourdough bread"
  - "1 pinch flaky salt"
steps:
  - "Toast until golden."
"""
    for fmt, payload in (("yaml", compact_yaml), ("json", CORE_JSON)):
        doc = parse_interchange(fmt, payload)
        remapped, _ = remap_for_import(doc)
        assert len(remapped["ingredients"]) == 2
        assert len({line["id"] for line in remapped["ingredients"]}) == 2
        assert remapped["ingredients"][0]["text"] == "2 slices sourdough bread"
        assert remapped["steps"][0]["text"].startswith("Toast")


def test_core_fixture_round_trip_yaml_and_json():
    doc = parse_interchange("yaml", CORE_YAML)
    remapped, id_map = remap_for_import(doc)
    assert len(id_map) == 10
    assert remapped["ingredient_groups"][0]["id"] != "g1"
    assert remapped["ingredients"][0]["group"] == remapped["ingredient_groups"][0]["id"]
    assert remapped["ingredients"][1]["text"] == remapped["ingredients"][2]["text"] == "1 pinch flaky salt"
    assert remapped["ingredients"][1]["id"] != remapped["ingredients"][2]["id"]
    assert remapped["ingredients"][3]["unresolved"] is True
    assert remapped["steps"][2]["optional"] is True

    for fmt in ("yaml", "json"):
        exported = export_document(remapped, fmt)
        reparsed = parse_interchange(fmt, exported)
        assert reparsed.title == "Quick herb omelet — test fixture"
        assert [g.title for g in reparsed.ingredient_groups] == ["Base", "Finish"]
        assert [i.original for i in reparsed.ingredients] == [
            "2 large eggs, beaten",
            "1 pinch flaky salt",
            "1 pinch flaky salt",
            "1 small splash cream — eyeball it",
        ]
        assert reparsed.ingredients[3].unresolved is True
        assert reparsed.steps[2].optional is True


@pytest.mark.parametrize(
    "fmt,payload,expected_fragment",
    [
        ("yaml", "version: 1\ntitle: First\ntitle: Second\n", "Duplicate key"),
        ("json", '{"version": 1, "title": "First", "title": "Second"}', "Duplicate key"),
        (
            "yaml",
            "version: 1\ntitle: Bomb\nnotes: &a ['x', 'x']\nextra: &b [*a, *a]\n",
            "anchor",
        ),
        (
            "yaml",
            "version: 1\ntitle: !!python/object/apply:os.system ['echo pwn']\n",
            "tag",
        ),
        ("yaml", "version: 1\ntitle: Bin\nbytes: !!binary R0lGODlh\n", "tag"),
        ("yaml", "version: 1\ntitle: A\n---\nversion: 1\ntitle: B\n", "Multiple YAML documents"),
        ("yaml", "version: 2\ntitle: Future\n", "Unsupported version"),
        ("yaml", "version: 0\ntitle: Zero\n", "Unsupported version"),
        ("yaml", 'version: "1"\ntitle: String version\n', "integer"),
        ("yaml", "version: true\ntitle: Bool version\n", "boolean"),
        ("json", '{"version": 1, "title": "NaN test", "extra": NaN}', "Nonfinite"),
        ("json", '{"version": 1, "title": "Inf test", "extra": Infinity}', "Nonfinite"),
        ("yaml", "version: 1\ntitle: NaN yaml\nextra: .nan\n", "Nonfinite"),
        ("yaml", "version: 1\ntitle: Inf yaml\nextra: .inf\n", "Nonfinite"),
        ("yaml", "version: 1\ntitle: NegInf yaml\nextra: -.inf\n", "Nonfinite"),
        (
            "yaml",
            "version: 1\ntitle: Bad group\ningredients:\n  - id: i1\n    group: g999\n    original: Salt\n",
            "Unknown ingredient group",
        ),
        (
            "yaml",
            "version: 1\ntitle: Bad step group\nsteps:\n  - id: s1\n    group: m999\n    text: Mix\n",
            "Unknown instruction group",
        ),
        (
            "yaml",
            "version: 1\ntitle: Dup ids\ningredients:\n  - id: x1\n    original: A\n  - id: x1\n    original: B\n",
            "Duplicate id",
        ),
        (
            "yaml",
            "version: 1\ntitle: Extra field\nsecret: nope\n",
            "Extra inputs are not permitted",
        ),
        ("yaml", "title: Missing version\n", "Field required"),
    ],
)
def test_rejects_malicious_and_invalid_inputs(fmt, payload, expected_fragment):
    with pytest.raises(InterchangeError) as exc_info:
        parse_interchange(fmt, payload)
    assert exc_info.value.errors
    first = exc_info.value.errors[0]
    assert first["path"]
    assert first["hint"]
    assert expected_fragment.lower() in first["message"].lower()


def test_rejects_excessive_nesting_and_oversized_collections():
    nested_json = '{"version": 1, "title": "Deep", "ingredients": ' + "[" * 25 + "]" * 25 + "}"
    with pytest.raises(InterchangeError) as exc_info:
        parse_interchange("json", nested_json)
    assert "nesting" in exc_info.value.errors[0]["message"].lower()

    huge_list = json.dumps(
        {
            "version": 1,
            "title": "Huge",
            "ingredients": [f"item {i}" for i in range(MAX_ITEMS + 5)],
        }
    )
    with pytest.raises(InterchangeError) as exc_info:
        parse_interchange("json", huge_list)
    assert "maximum" in exc_info.value.errors[0]["message"].lower()

    oversized_bytes = "version: 1\ntitle: " + ("x" * (MAX_DOCUMENT_BYTES + 10))
    with pytest.raises(InterchangeError) as exc_info:
        parse_interchange("yaml", oversized_bytes)
    assert "maximum size" in exc_info.value.errors[0]["message"].lower()


# --- Authenticated API & SQLite tests ---


def test_import_export_remapping_and_household_isolation(client, app):
    assert client.post("/api/interchange/import", json={"operation_id": "x", "format": "yaml", "content": CORE_YAML}).status_code == 401
    alice = register(client, "alice")
    bob = register(client, "bob")

    imported = client.post(
        "/api/interchange/import",
        json={"operation_id": "imp-1", "format": "yaml", "content": CORE_YAML},
        headers=alice,
    )
    assert imported.status_code == 201
    recipe = imported.json()
    assert recipe["number"] == 1
    doc = recipe["document"]

    # Foreign IDs were remapped into a fresh namespace
    all_ids = (
        [g["id"] for g in doc["ingredient_groups"]]
        + [i["id"] for i in doc["ingredients"]]
        + [g["id"] for g in doc["instruction_groups"]]
        + [s["id"] for s in doc["steps"]]
    )
    assert set(all_ids).isdisjoint({"g1", "g2", "i1", "i2", "i3", "i4", "m1", "s1", "s2", "s3"})
    assert len(set(all_ids)) == 10
    assert doc["ingredients"][0]["group"] == doc["ingredient_groups"][0]["id"]
    assert doc["ingredients"][3]["unresolved"] is True

    # Retry is idempotent (same response, single revision, single observation)
    retry = client.post(
        "/api/interchange/import",
        json={"operation_id": "imp-1", "format": "yaml", "content": CORE_YAML},
        headers=alice,
    )
    assert retry.status_code == 201
    assert retry.json() == recipe

    # Export in both formats excludes private history/observations
    for fmt in ("yaml", "json"):
        exp = client.get(f"/api/recipes/{recipe['id']}/export?format={fmt}", headers=alice)
        assert exp.status_code == 200
        body = exp.json()
        assert body["format"] == fmt
        assert body["revision_id"] == recipe["revision_id"]
        assert "observations" not in body["content"]
        assert "Quick herb omelet" in body["content"]

    # Household isolation: bob cannot export, preview-edit, or edit alice's recipe
    assert client.get(f"/api/recipes/{recipe['id']}/export?format=yaml", headers=bob).status_code == 404
    assert (
        client.post(
            "/api/interchange/preview",
            json={"format": "yaml", "content": CORE_YAML, "mode": "edit", "recipe_id": recipe["id"]},
            headers=bob,
        ).status_code
        == 404
    )
    assert (
        client.put(
            f"/api/recipes/{recipe['id']}/interchange",
            json={"operation_id": "bob-edit", "format": "yaml", "content": CORE_YAML, "base_revision": recipe["revision_id"]},
            headers=bob,
        ).status_code
        == 404
    )

    with app.state.engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM recipes")).scalar_one() == 1
        assert connection.execute(text("SELECT count(*) FROM revisions")).scalar_one() == 1
        assert connection.execute(text("SELECT count(*) FROM observations")).scalar_one() == 1


def test_noop_reorder_stale_conflict_and_foreign_id_edit(client, app):
    alice = register(client, "alice")
    created = client.post(
        "/api/interchange/import",
        json={"operation_id": "imp-1", "format": "yaml", "content": CORE_YAML},
        headers=alice,
    ).json()
    other = client.post(
        "/api/interchange/import",
        json={"operation_id": "imp-2", "format": "json", "content": CORE_JSON},
        headers=alice,
    ).json()

    exported_yaml = client.get(f"/api/recipes/{created['id']}/export?format=yaml", headers=alice).json()["content"]

    # Formatting-only / unchanged YAML save creates NO revision and NO observation
    reformatted_yaml = "\n\n" + exported_yaml.replace(": ", ":  ")
    noop = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "noop-1",
            "format": "yaml",
            "content": reformatted_yaml,
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert noop.status_code == 200
    assert noop.json()["revision_id"] == created["revision_id"]

    # Preview invalid edit reports path + hint and mutates nothing
    bad_preview = client.post(
        "/api/interchange/preview",
        json={
            "format": "yaml",
            "content": "version: 1\ntitle: Bad\ningredients:\n  - id: foreign-id\n    original: Nope\n",
            "mode": "edit",
            "recipe_id": created["id"],
            "base_revision": created["revision_id"],
        },
        headers=alice,
    ).json()
    assert bad_preview["valid"] is False
    assert bad_preview["errors"][0]["path"] == "ingredients[0].id"
    assert bad_preview["errors"][0]["hint"]

    # Foreign recipe id rejected on PUT
    other_yaml = client.get(f"/api/recipes/{other['id']}/export?format=yaml", headers=alice).json()["content"]
    foreign = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "foreign-1",
            "format": "yaml",
            "content": other_yaml,
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert foreign.status_code == 422

    # In-place reorder preserves existing IDs
    parsed = json.loads(client.get(f"/api/recipes/{created['id']}/export?format=json", headers=alice).json()["content"])
    original_ids = [i["id"] for i in parsed["ingredients"]]
    parsed["ingredients"][1], parsed["ingredients"][2] = parsed["ingredients"][2], parsed["ingredients"][1]
    reordered = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "reorder-1",
            "format": "json",
            "content": json.dumps(parsed),
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert reordered.status_code == 200
    second = reordered.json()
    assert second["number"] == 2
    assert [i["id"] for i in second["document"]["ingredients"]] == [
        original_ids[0],
        original_ids[2],
        original_ids[1],
        original_ids[3],
    ]

    # Retry reorder is idempotent
    retry = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "reorder-1",
            "format": "json",
            "content": json.dumps(parsed),
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert retry.status_code == 200
    assert retry.json() == second

    # Stale conflict returns 409 and preserves head
    stale = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "stale-1",
            "format": "yaml",
            "content": exported_yaml,
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert stale.status_code == 409
    assert stale.json()["detail"]["current_revision"] == second["revision_id"]

    with app.state.engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM revisions WHERE recipe_id = :id"), {"id": created["id"]}).scalar_one() == 2
        assert connection.execute(text("SELECT count(*) FROM observations")).scalar_one() == 3


def test_rollback_and_concurrent_interchange_edit(client, app):
    alice = register(client, "alice")
    created = client.post(
        "/api/interchange/import",
        json={"operation_id": "imp-1", "format": "yaml", "content": CORE_YAML},
        headers=alice,
    ).json()

    # Concurrent edits race on the same base_revision
    base_json = json.loads(client.get(f"/api/recipes/{created['id']}/export?format=json", headers=alice).json()["content"])

    def edit(idx):
        payload = {**base_json, "title": f"Concurrent {idx}"}
        with TestClient(app, raise_server_exceptions=False) as another:
            return another.put(
                f"/api/recipes/{created['id']}/interchange",
                json={
                    "operation_id": f"race-{idx}",
                    "format": "json",
                    "content": json.dumps(payload),
                    "base_revision": created["revision_id"],
                },
                headers=alice,
            ).status_code

    with ThreadPoolExecutor(max_workers=2) as executor:
        assert sorted(executor.map(edit, range(2))) == [200, 409]

    # Observation failure rolls back import cleanly
    with write_transaction(app.state.engine) as connection:
        connection.exec_driver_sql(
            "CREATE TRIGGER fail_obs BEFORE INSERT ON observations BEGIN SELECT RAISE(ABORT, 'fixture'); END"
        )
    with pytest.raises(IntegrityError):
        client.post(
            "/api/interchange/import",
            json={"operation_id": "rollback-imp", "format": "json", "content": CORE_JSON},
            headers=alice,
        )
    with app.state.engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM recipes")).scalar_one() == 1
        assert connection.execute(text("SELECT count(*) FROM revisions")).scalar_one() == 2
        assert connection.execute(text("SELECT count(*) FROM observations")).scalar_one() == 2


@pytest.mark.parametrize("fmt,content", [
    ("json", "[" * 10000 + "]" * 10000),
    ("json", '{"version":1,"title":"T","extra":' + "9" * 5000 + "}"),
    ("yaml", "version: 1\ntitle: !!int abc"),
    ("yaml", "version: 1\ntitle: !!bool invalid"),
    ("json", r'{"version":1,"title":"\ud800"}'),
])
def test_malformed_scalars_and_deep_json_are_structured_errors(fmt, content):
    from platform_app.interchange import InterchangeError
    with pytest.raises(InterchangeError) as exc:
        parse_interchange(fmt, content)
    assert exc.value.errors[0]["path"]
    assert exc.value.errors[0]["hint"]


def test_edit_new_referenced_groups_get_fresh_ids():
    from platform_app.interchange import validate_for_edit
    previous = {"version": 1, "title": "Soup", "ingredient_groups": [],
                "ingredients": [], "instruction_groups": [], "steps": []}
    content = json.dumps({
        "version": 1, "title": "Soup",
        "ingredient_groups": [{"id": "temp:sauce", "title": "Sauce"}],
        "ingredients": [{"original": "salt", "group": "temp:sauce"}],
        "instruction_groups": [{"id": "temp:finish", "title": "Finish"}],
        "steps": [{"text": "Stir", "group": "temp:finish"}],
    })
    normalized, _ = validate_for_edit(parse_interchange("json", content), previous)
    group_id = normalized["ingredient_groups"][0]["id"]
    assert group_id != "temp:sauce"
    assert normalized["ingredients"][0]["group"] == group_id
    assert normalized["steps"][0]["group"] == normalized["instruction_groups"][0]["id"]


@pytest.mark.parametrize("fmt,content,expected_path", [
    ("yaml", "version: 1\ntitle: !!int abc", "line 2, col 8"),
    ("yaml", "version: 1\ntitle: !!bool invalid", "line 2, col 8"),
    ("yaml", "version: 1\ntitle: !!float abc", "line 2, col 8"),
    ("yaml", "version: 1\ntitle: !!int " + "9" * 4301, "line 2, col 8"),
    ("yaml", "version: 1\ntitle: T\n" + "\n".join(f"k{i}: v" for i in range(600)), "$"),
    ("json", '{"version":1,"title":"T",' + ",".join(f'"k{i}":{i}' for i in range(600)) + "}", "$"),
    ("json", r'{"version":1,"title":"bad\u0000text"}', "$.title"),
])
def test_parser_reports_specific_paths_and_limits_over_http(client, app, fmt, content, expected_path):
    alice = register(client, "alice")
    created = client.post(
        "/api/interchange/import",
        json={"operation_id": "seed", "format": "yaml", "content": CORE_YAML},
        headers=alice,
    ).json()

    preview = client.post(
        "/api/interchange/preview",
        json={
            "format": fmt,
            "content": content,
            "mode": "edit",
            "recipe_id": created["id"],
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert preview.status_code == 200
    body = preview.json()
    assert body["valid"] is False
    assert len(body["errors"]) == 1
    assert body["errors"][0]["path"] == expected_path
    assert body["errors"][0]["hint"]

    approve_import = client.post(
        "/api/interchange/import",
        json={"operation_id": "bad-imp", "format": fmt, "content": content},
        headers=alice,
    )
    assert approve_import.status_code == 422
    assert approve_import.json()["detail"]["errors"][0]["path"] == expected_path

    approve_edit = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "bad-edit",
            "format": fmt,
            "content": content,
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert approve_edit.status_code == 422
    assert approve_edit.json()["detail"]["errors"][0]["path"] == expected_path

    with app.state.engine.connect() as connection:
        assert connection.execute(text("SELECT count(*) FROM recipes")).scalar_one() == 1
        assert connection.execute(text("SELECT count(*) FROM revisions")).scalar_one() == 1
        assert connection.execute(text("SELECT count(*) FROM observations")).scalar_one() == 1


def test_add_sauce_and_assign_salt_lifecycle_and_invalid_local_refs(client, app):
    alice = register(client, "alice")
    created = client.post(
        "/api/interchange/import",
        json={"operation_id": "seed", "format": "json", "content": CORE_JSON},
        headers=alice,
    ).json()

    # Reject blank temp:, whitespace temp:, duplicate temp:, cross-section, missing temp:, and foreign UUID
    invalid_docs = [
        {
            "version": 1, "title": "Soup",
            "ingredient_groups": [{"id": "temp:", "title": "Sauce"}],
            "ingredients": [{"original": "salt", "group": "temp:"}],
        },
        {
            "version": 1, "title": "Soup",
            "ingredient_groups": [{"id": "temp:   ", "title": "Sauce"}],
            "ingredients": [{"original": "salt", "group": "temp:   "}],
        },
        {
            "version": 1, "title": "Soup",
            "ingredient_groups": [
                {"id": "temp:sauce", "title": "Sauce"},
                {"id": "temp:sauce", "title": "Other"},
            ],
        },
        {
            "version": 1, "title": "Soup",
            "ingredient_groups": [{"id": "temp:sauce", "title": "Sauce"}],
            "steps": [{"text": "Simmer", "group": "temp:sauce"}],
        },
        {
            "version": 1, "title": "Soup",
            "ingredients": [{"original": "salt", "group": "temp:missing"}],
        },
        {
            "version": 1, "title": "Soup",
            "ingredient_groups": [{"id": "foreign-group-123", "title": "Sauce"}],
            "ingredients": [{"original": "salt", "group": "foreign-group-123"}],
        },
    ]
    for idx, bad_doc in enumerate(invalid_docs):
        res = client.put(
            f"/api/recipes/{created['id']}/interchange",
            json={
                "operation_id": f"bad-ref-{idx}",
                "format": "json",
                "content": json.dumps(bad_doc),
                "base_revision": created["revision_id"],
            },
            headers=alice,
        )
        assert res.status_code == 422, f"Expected 422 for case {idx}, got {res.status_code}: {res.text}"
        assert res.json()["detail"]["errors"][0]["path"]
        assert res.json()["detail"]["errors"][0]["hint"]

    # Add Sauce and assign salt in one edit
    exported = json.loads(client.get(f"/api/recipes/{created['id']}/export?format=json", headers=alice).json()["content"])
    with_sauce = {
        **exported,
        "ingredient_groups": [{"id": "temp:sauce", "title": "Sauce"}],
        "ingredients": [
            *exported["ingredients"],
            {"group": "temp:sauce", "original": "1 tsp kosher salt"},
        ],
    }
    preview = client.post(
        "/api/interchange/preview",
        json={
            "format": "json",
            "content": json.dumps(with_sauce),
            "mode": "edit",
            "recipe_id": created["id"],
            "base_revision": created["revision_id"],
        },
        headers=alice,
    ).json()
    assert preview["valid"] is True
    assert preview["summary"]["ingredient_groups"] == {"added": 1, "removed": 0, "kept": 0}

    saved = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "add-sauce",
            "format": "json",
            "content": json.dumps(with_sauce),
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert saved.status_code == 200
    reloaded = client.get(f"/api/recipes/{created['id']}", headers=alice).json()
    sauce_group = reloaded["document"]["ingredient_groups"][0]
    salt_item = reloaded["document"]["ingredients"][-1]
    assert sauce_group["title"] == "Sauce"
    assert sauce_group["id"] != "temp:sauce"
    assert salt_item["text"] == "1 tsp kosher salt"
    assert salt_item["group"] == sauce_group["id"]

    # Reorder existing items while keeping stable UUIDs
    rev2_doc = json.loads(client.get(f"/api/recipes/{created['id']}/export?format=json", headers=alice).json()["content"])
    rev2_doc["ingredients"] = list(reversed(rev2_doc["ingredients"]))
    reordered = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "reorder-sauce",
            "format": "json",
            "content": json.dumps(rev2_doc),
            "base_revision": reloaded["revision_id"],
        },
        headers=alice,
    ).json()
    assert reordered["document"]["ingredient_groups"][0]["id"] == sauce_group["id"]
    assert reordered["document"]["ingredients"][0]["id"] == salt_item["id"]
    assert reordered["document"]["ingredients"][0]["group"] == sauce_group["id"]

    # Export YAML and JSON never leak temp:sauce
    exported_yaml = client.get(f"/api/recipes/{created['id']}/export?format=yaml", headers=alice).json()["content"]
    exported_json = client.get(f"/api/recipes/{created['id']}/export?format=json", headers=alice).json()["content"]
    assert "temp:sauce" not in exported_yaml
    assert "temp:sauce" not in exported_json
    assert sauce_group["id"] in exported_yaml
    assert sauce_group["id"] in exported_json

    # Import external copy remaps all IDs cleanly
    copied = client.post(
        "/api/interchange/import",
        json={"operation_id": "copy-ext", "format": "yaml", "content": exported_yaml},
        headers=alice,
    )
    assert copied.status_code == 201
    copy_doc = copied.json()["document"]
    assert copy_doc["ingredient_groups"][0]["id"] != sauce_group["id"]
    assert copy_doc["ingredients"][0]["id"] != salt_item["id"]
    assert copy_doc["ingredients"][0]["group"] == copy_doc["ingredient_groups"][0]["id"]


def test_p02_source_import_id_and_ordinary_editor_round_trip(client, app):
    alice = register(client, "alice")
    raw_html = b"<html><h1>Tomato Soup</h1><h2>Ingredients</h2><ul><li>1 tsp salt</li><li>1 tsp salt</li><li>1 splash olive oil</li></ul><h2>Steps</h2><ol><li>Simmer gently.</li><li>Serve hot.</li></ol></html>"
    captured = client.post(
        "/api/imports",
        content=raw_html,
        headers={**alice, "Content-Type": "text/html", "X-Operation-Key": "p02-src"},
    )
    assert captured.status_code == 201
    draft = captured.json()
    approved = client.post(
        f"/api/imports/{draft['id']}/approve",
        json={"operation_id": "p02-app", "draft_id": draft["draft_id"]},
        headers=alice,
    ).json()
    recipe_id = approved["recipe_id"]

    # Immediate read retains source_import_id
    recipe = client.get(f"/api/recipes/{recipe_id}", headers=alice).json()
    assert recipe["source_import_id"] == draft["id"]

    # Edit via interchange YAML: add groups, keep duplicates, mark unresolved & optional
    exported_yaml = client.get(f"/api/recipes/{recipe_id}/export?format=yaml", headers=alice).json()["content"]
    edited_doc = parse_interchange("yaml", exported_yaml).model_dump()
    for each in edited_doc["ingredients"]:
        each["requirements"] = None  # The dump names them twice.
    edited_doc["ingredient_groups"] = [{"id": "temp:pot", "title": "Pot"}]
    edited_doc["ingredients"][0]["group"] = "temp:pot"
    edited_doc["ingredients"][1]["group"] = "temp:pot"
    edited_doc["ingredients"][2]["unresolved"] = True
    edited_doc["instruction_groups"] = [{"id": "temp:cook", "title": "Cook"}]
    edited_doc["steps"][0]["group"] = "temp:cook"
    edited_doc["steps"][1]["optional"] = True
    edited_doc["title"] = "Tomato Soup (grouped)"
    saved = client.put(
        f"/api/recipes/{recipe_id}/interchange",
        json={
            "operation_id": "ic-group",
            "format": "json",
            "content": json.dumps(edited_doc),
            "base_revision": recipe["revision_id"],
        },
        headers=alice,
    )
    assert saved.status_code == 200
    assert saved.json()["source_import_id"] == draft["id"]

    # Reload retains source_import_id and original source bytes remain accessible
    reloaded = client.get(f"/api/recipes/{recipe_id}", headers=alice).json()
    assert reloaded["source_import_id"] == draft["id"]
    assert client.get(f"/api/imports/{draft['id']}/source", headers=alice).content == raw_html

    # Unchanged interchange save retains source_import_id and creates no revision
    unchanged_yaml = client.get(f"/api/recipes/{recipe_id}/export?format=yaml", headers=alice).json()["content"]
    noop = client.put(
        f"/api/recipes/{recipe_id}/interchange",
        json={
            "operation_id": "ic-noop",
            "format": "yaml",
            "content": unchanged_yaml,
            "base_revision": reloaded["revision_id"],
        },
        headers=alice,
    )
    assert noop.status_code == 200
    assert noop.json()["revision_id"] == reloaded["revision_id"]
    assert noop.json()["source_import_id"] == draft["id"]

    # Round-trip through ordinary editor PUT /api/recipes/{id} preserves everything & source_import_id
    ordinary_doc = reloaded["document"]
    ordinary_noop = client.put(
        f"/api/recipes/{recipe_id}",
        json={"operation_id": "ord-noop", "document": ordinary_doc, "base_revision": reloaded["revision_id"]},
        headers=alice,
    )
    assert ordinary_noop.status_code == 200
    assert ordinary_noop.json()["revision_id"] == reloaded["revision_id"]
    assert ordinary_noop.json()["source_import_id"] == draft["id"]

    modified_doc = json.loads(json.dumps(ordinary_doc))
    modified_doc["title"] = "Tomato Soup (ordinary edit)"
    ordinary_edit = client.put(
        f"/api/recipes/{recipe_id}",
        json={"operation_id": "ord-edit", "document": modified_doc, "base_revision": reloaded["revision_id"]},
        headers=alice,
    )
    assert ordinary_edit.status_code == 200
    assert ordinary_edit.json()["source_import_id"] == draft["id"]
    final_doc = client.get(f"/api/recipes/{recipe_id}", headers=alice).json()["document"]
    assert [g["title"] for g in final_doc["ingredient_groups"]] == ["Pot"]
    assert [g["title"] for g in final_doc["instruction_groups"]] == ["Cook"]
    assert [i["text"] for i in final_doc["ingredients"]] == ["1 tsp salt", "1 tsp salt", "1 splash olive oil"]
    assert final_doc["ingredients"][0]["id"] != final_doc["ingredients"][1]["id"]
    assert final_doc["ingredients"][2]["unresolved"] is True
    assert [s["text"] for s in final_doc["steps"]] == ["Simmer gently.", "Serve hot."]
    assert final_doc["steps"][1]["optional"] is True

    with app.state.engine.connect() as connection:
        assert connection.execute(
            text("SELECT count(*) FROM revisions WHERE recipe_id = :id"), {"id": recipe_id}
        ).scalar_one() == 3


def test_over_262144_chars_nested_duplicate_key_and_1e309_overflow(client, app):
    alice = register(client, "alice")
    created = client.post(
        "/api/interchange/import",
        json={"operation_id": "seed", "format": "json", "content": CORE_JSON},
        headers=alice,
    ).json()

    oversized = "version: 1\ntitle: " + ("x" * 262_145)
    preview = client.post(
        "/api/interchange/preview",
        json={"format": "yaml", "content": oversized, "mode": "import"},
        headers=alice,
    )
    assert preview.status_code == 200
    assert preview.json()["valid"] is False
    assert preview.json()["errors"][0]["path"] == "$"
    assert preview.json()["errors"][0]["hint"]

    imp = client.post(
        "/api/interchange/import",
        json={"operation_id": "big-imp", "format": "yaml", "content": oversized},
        headers=alice,
    )
    assert imp.status_code == 422
    assert imp.json()["detail"]["errors"][0]["path"] == "$"

    edit = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "big-edit",
            "format": "yaml",
            "content": oversized,
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert edit.status_code == 422
    assert edit.json()["detail"]["errors"][0]["path"] == "$"

    # Nested JSON duplicate key reports non-misleading '$' path
    nested_dup = '{"version":1,"title":"Soup","ingredients":[{"original":"a","original":"b"}]}'
    with pytest.raises(InterchangeError) as dup_exc:
        parse_interchange("json", nested_dup)
    assert dup_exc.value.errors[0]["path"] == "$"
    assert "duplicate key 'original'" in dup_exc.value.errors[0]["message"].lower()

    # 1e309 float overflow rejected in both JSON and YAML
    for fmt, payload in (
        ("json", '{"version":1,"title":"Big","extra":1e309}'),
        ("yaml", "version: 1\ntitle: Big\nextra: 1e309\n"),
    ):
        with pytest.raises(InterchangeError) as ov_exc:
            parse_interchange(fmt, payload)
        assert ov_exc.value.errors[0]["hint"]


def test_mix_existing_and_temp_group_reorder_and_edit_rollback_observations(client, app):
    alice = register(client, "alice")
    created = client.post(
        "/api/interchange/import",
        json={"operation_id": "seed", "format": "yaml", "content": CORE_YAML},
        headers=alice,
    ).json()
    base_doc = json.loads(client.get(f"/api/recipes/{created['id']}/export?format=json", headers=alice).json()["content"])
    existing_g1 = base_doc["ingredient_groups"][0]
    existing_g2 = base_doc["ingredient_groups"][1]

    # Reject temp:<name> as an ingredient line id
    bad_line_temp = {
        **base_doc,
        "ingredients": [*base_doc["ingredients"], {"id": "temp:salt", "original": "salt"}],
    }
    bad = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "bad-line-temp",
            "format": "json",
            "content": json.dumps(bad_line_temp),
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert bad.status_code == 422

    # Mix existing groups (reordered) with new temp:sauce in one edit
    mixed = {
        **base_doc,
        "ingredient_groups": [existing_g2, {"id": "temp:sauce", "title": "Sauce"}, existing_g1],
        "ingredients": [
            *base_doc["ingredients"],
            {"group": "temp:sauce", "original": "1 tsp soy sauce"},
        ],
    }
    saved = client.put(
        f"/api/recipes/{created['id']}/interchange",
        json={
            "operation_id": "mix-groups",
            "format": "json",
            "content": json.dumps(mixed),
            "base_revision": created["revision_id"],
        },
        headers=alice,
    )
    assert saved.status_code == 200
    rev2 = saved.json()
    groups = rev2["document"]["ingredient_groups"]
    assert groups[0]["id"] == existing_g2["id"]
    assert groups[2]["id"] == existing_g1["id"]
    assert groups[1]["title"] == "Sauce"
    assert groups[1]["id"] != "temp:sauce"
    assert rev2["document"]["ingredients"][-1]["group"] == groups[1]["id"]

    # Verify observation envelope fields
    with app.state.engine.connect() as connection:
        rows = connection.execute(
            text("SELECT event_key, envelope FROM observations ORDER BY rowid")
        ).all()
    assert [r[0] for r in rows] == ["recipe.imported", "recipe.interchange_saved"]
    imp_env = json.loads(rows[0][1])
    edit_env = json.loads(rows[1][1])
    assert imp_env["action"] == "recipe.imported"
    assert imp_env["result"] == "imported"
    assert imp_env["choice"] == "deliberate"
    assert edit_env["action"] == "recipe.interchange_saved"
    assert edit_env["result"] == "edited"
    assert edit_env["choice"] == "deliberate"

    # Rollback directly on PUT /api/recipes/{id}/interchange
    with write_transaction(app.state.engine) as connection:
        connection.exec_driver_sql(
            "CREATE TRIGGER fail_edit_obs BEFORE INSERT ON observations BEGIN SELECT RAISE(ABORT, 'fixture'); END"
        )
    with pytest.raises(IntegrityError):
        client.put(
            f"/api/recipes/{created['id']}/interchange",
            json={
                "operation_id": "rollback-edit",
                "format": "json",
                "content": json.dumps({**rev2["document"], "title": "Should rollback"}),
                "base_revision": rev2["revision_id"],
            },
            headers=alice,
        )
    reloaded = client.get(f"/api/recipes/{created['id']}", headers=alice).json()
    assert reloaded["revision_id"] == rev2["revision_id"]
    assert reloaded["document"]["title"] != "Should rollback"


def test_p03_extracted_grouped_recipe_round_trip_single_representation(client, app):
    from tests.test_platform_p03 import page as p03_page

    alice = register(client, "alice")
    raw_html = p03_page().replace(b'"Salt", "Salt"]', b'"Salt", "Salt", "Tomato"]')
    captured = client.post(
        "/api/imports",
        content=raw_html,
        headers={**alice, "Content-Type": "text/html", "X-Operation-Key": "p03-rt"},
    )
    assert captured.status_code == 201
    draft = captured.json()
    draft_doc = draft["document"]

    # Draft uses canonical group IDs — never raw heading labels in line.group
    draft_group_ids = {g["id"] for g in draft_doc["ingredient_groups"]}
    assert [g["title"] for g in draft_doc["ingredient_groups"]] == ["Dough", "Sauce"]
    assert all(line["group"] in draft_group_ids for line in draft_doc["ingredients"])
    assert "Dough" not in draft_group_ids and "Sauce" not in draft_group_ids

    # Approve Bread with conflict acknowledgement
    approved = client.post(
        f"/api/imports/{draft['id']}/approve",
        json={
            "operation_id": "p03-approve",
            "draft_id": draft["draft_id"],
            "reviewed_conflicts": True,
        },
        headers=alice,
    )
    assert approved.status_code == 200
    recipe_id = approved.json()["recipe_id"]

    recipe = client.get(f"/api/recipes/{recipe_id}", headers=alice).json()
    assert recipe["source_import_id"] == draft["id"]
    saved_doc = recipe["document"]
    saved_group_ids = {g["id"] for g in saved_doc["ingredient_groups"]}
    # Saved recipe owns independent group and line UUIDs
    assert saved_group_ids.isdisjoint(draft_group_ids)
    assert {l["id"] for l in saved_doc["ingredients"]}.isdisjoint(
        {l["id"] for l in draft_doc["ingredients"]}
    )
    assert [g["title"] for g in saved_doc["ingredient_groups"]] == ["Dough", "Sauce"]
    assert [l["text"] for l in saved_doc["ingredients"]] == [
        "1 cup flour",
        "Salt",
        "Salt",
        "Tomato",
    ]
    assert saved_doc["ingredients"][1]["id"] != saved_doc["ingredients"][2]["id"]
    by_id = {g["id"]: g["title"] for g in saved_doc["ingredient_groups"]}
    assert [by_id[l["group"]] for l in saved_doc["ingredients"]] == [
        "Dough",
        "Dough",
        "Dough",
        "Sauce",
    ]

    # Round-trip through YAML (unchanged -> no revision), JSON, and ordinary editor
    exported_yaml = client.get(
        f"/api/recipes/{recipe_id}/export?format=yaml", headers=alice
    ).json()["content"]
    noop = client.put(
        f"/api/recipes/{recipe_id}/interchange",
        json={
            "operation_id": "p03-yaml-noop",
            "format": "yaml",
            "content": exported_yaml,
            "base_revision": recipe["revision_id"],
        },
        headers=alice,
    )
    assert noop.status_code == 200
    assert noop.json()["revision_id"] == recipe["revision_id"]
    assert noop.json()["source_import_id"] == draft["id"]

    exported_json = client.get(
        f"/api/recipes/{recipe_id}/export?format=json", headers=alice
    ).json()["content"]
    parsed_json = parse_interchange("json", exported_json)
    assert [g.title for g in parsed_json.ingredient_groups] == ["Dough", "Sauce"]
    assert [i.original for i in parsed_json.ingredients] == [
        "1 cup flour",
        "Salt",
        "Salt",
        "Tomato",
    ]

    # Ordinary editor save preserves headings, duplicates, raw wording, order, and source link
    edited_doc = json.loads(json.dumps(saved_doc))
    edited_doc["title"] = "Bread (ordinary edit)"
    ordinary = client.put(
        f"/api/recipes/{recipe_id}",
        json={
            "operation_id": "p03-ord",
            "document": edited_doc,
            "base_revision": recipe["revision_id"],
        },
        headers=alice,
    )
    assert ordinary.status_code == 200
    assert ordinary.json()["source_import_id"] == draft["id"]
    reloaded = client.get(f"/api/recipes/{recipe_id}", headers=alice).json()
    assert reloaded["source_import_id"] == draft["id"]
    assert [g["title"] for g in reloaded["document"]["ingredient_groups"]] == [
        "Dough",
        "Sauce",
    ]
    assert [l["text"] for l in reloaded["document"]["ingredients"]] == [
        "1 cup flour",
        "Salt",
        "Salt",
        "Tomato",
    ]
    assert reloaded["document"]["ingredients"][1]["id"] != reloaded["document"]["ingredients"][2]["id"]
    assert client.get(f"/api/imports/{draft['id']}/source", headers=alice).content == raw_html
    with app.state.engine.connect() as connection:
        assert connection.execute(
            text("SELECT count(*) FROM revisions WHERE recipe_id = :id"), {"id": recipe_id}
        ).scalar_one() == 2


def test_duplicate_temp_group_id_rejected_and_128_char_draft_group_approves(client, app):
    alice = register(client, "alice")
    created = client.post(
        "/api/recipes",
        json={"operation_id": "seed", "document": {"version": 1, "title": "Soup"}},
        headers=alice,
    ).json()

    dup = client.put(
        f"/api/recipes/{created['id']}",
        json={
            "operation_id": "dup-temp",
            "base_revision": created["revision_id"],
            "document": whole({
                "title": "Soup",
                "ingredient_groups": [
                    {"id": "temp:sauce", "title": "Sauce"},
                    {"id": "temp:sauce", "title": "Glaze"},
                ],
            }),
        },
        headers=alice,
    )
    assert dup.status_code == 422 and "group identity" in dup.text

    # Draft with a 128-char group ID still approves cleanly via temp:<uid>
    captured = client.post(
        "/api/imports",
        content=b"<html><h1>Long ID</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Steps</h2><ol><li>Stir</li></ol></html>",
        headers={**alice, "Content-Type": "text/html", "X-Operation-Key": "long-id"},
    ).json()
    long_id = "g" * 128
    long_doc = {
        "version": 1,
        "title": "Long ID",
        "ingredient_groups": [{"id": long_id, "title": "Base"}],
        "ingredients": [{"id": captured["document"]["ingredients"][0]["id"], "text": "Salt", "group": long_id}],
        "instruction_groups": [],
        "steps": captured["document"]["steps"],
    }
    with write_transaction(app.state.engine) as connection:
        connection.execute(
            text("INSERT INTO import_drafts VALUES (:id, :imp, :parent, :doc, :actor, :time, 'correction')"),
            {
                "id": "rev-long",
                "imp": captured["id"],
                "parent": captured["draft_id"],
                "doc": json.dumps(long_doc),
                "actor": connection.execute(text("SELECT id FROM users WHERE username = 'alice'")).scalar_one(),
                "time": "2026-12-18T00:00:00+00:00",
            },
        )
        connection.execute(
            text("UPDATE imports SET head_id = 'rev-long' WHERE id = :imp"),
            {"imp": captured["id"]},
        )
    approved = client.post(
        f"/api/imports/{captured['id']}/approve",
        json={"operation_id": "approve-long", "draft_id": "rev-long"},
        headers=alice,
    )
    assert approved.status_code == 200
    recipe = client.get(f"/api/recipes/{approved.json()['recipe_id']}", headers=alice).json()
    assert recipe["document"]["ingredient_groups"][0]["id"] != long_id
    assert recipe["document"]["ingredient_groups"][0]["title"] == "Base"


@pytest.mark.parametrize(
    "fmt,payload,expected_path,expected_fragment",
    [
        ("yaml", "version: 1\ntitle: 2026-12-19\n", "line 2, col 8", "tag"),
        ("yaml", "version: 1\ntitle: T\ningredients:\n  - original: Salt\n    unresolved: 'false'\n", "ingredients[0].unresolved", "boolean"),
        ("json", '{"version":1,"title":"T","steps":[{"text":"Stir","optional":1}]}', "steps[0].optional", "boolean"),
    ],
)
def test_implicit_yaml_timestamp_and_non_strict_booleans_rejected(
    fmt, payload, expected_path, expected_fragment
):
    with pytest.raises(InterchangeError) as exc:
        parse_interchange(fmt, payload)
    first = exc.value.errors[0]
    assert first["path"] == expected_path
    assert first["hint"]
    assert expected_fragment in first["message"].lower()
