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
