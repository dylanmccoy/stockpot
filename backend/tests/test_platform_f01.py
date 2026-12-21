"""Executable links between the F01 design examples and shipped platform contracts."""
from fractions import Fraction
from hashlib import sha256
import json
from pathlib import Path
import re

import pytest

from platform_app import evaluation, owned_jobs
from platform_app.database import open_database, read_transaction, write_transaction
from platform_app.recipes import Document

PLATFORM = Path(__file__).resolve().parents[2] / "docs" / "platform"
EXAMPLES = PLATFORM / "examples"


def example(name):
    return json.loads((EXAMPLES / f"{name}.json").read_text(encoding="utf-8"))


def test_inventory_matches_fresh_database(tmp_path):
    model = (PLATFORM / "data-model.md").read_text(encoding="utf-8")
    inventory = model.split("## Shipped inventory")[1].split("\n## ")[0]
    documented = {}
    for row in inventory.splitlines():
        if row.startswith("| `"):
            _, table, indexes, owner, purpose, _ = row.split("|")
            assert owner.strip() and purpose.strip()
            name = table.strip(" `")
            assert name not in documented
            documented[name] = set(re.findall(r"`(\w+)`", indexes))

    engine = open_database(tmp_path / "fresh.sqlite")
    try:
        with read_transaction(engine) as conn:
            rows = conn.exec_driver_sql(
                "SELECT type, name, tbl_name FROM sqlite_schema "
                "WHERE type IN ('table','index') AND name NOT GLOB 'sqlite_*'"
            ).all()
            tables = {name: set() for kind, name, _ in rows if kind == "table"}
            for kind, name, table in rows:
                if kind == "index":
                    tables[table].add(name)
            assert documented == tables
            assert conn.exec_driver_sql("SELECT count(*) FROM households").scalar_one() == 0
    finally:
        engine.dispose()


def linked_uses(batch):
    child = batch["child"]
    assert child["household_id"] == batch["household_id"], "foreign child"
    parent_doc = Document.model_validate(batch["parent"]["document"])
    child_doc = Document.model_validate(child["document"])
    output, = child_doc.outputs
    for use in parent_doc.components:
        assert use.recipe_id == child["id"], f"unknown recipe {use.recipe_id}"
        assert use.revision_id == child["revision_id"], f"unknown revision {use.revision_id}"
        assert use.output_id == output.id, f"unknown output {use.output_id}"
        assert use.unit == output.yield_.unit == "g"
    return parent_doc.components, output


def test_shared_batch_expansion():
    batch = example("batch")
    uses, output = linked_uses(batch)
    assert [use.amount for use in uses] == ["120", "80"]
    assert len({use.id for use in uses}) == 2
    result, = batch["batches"]
    assert result["use_ids"] == [use.id for use in uses]
    assert output.yield_.amount == "400"
    scale = sum(Fraction(use.amount) for use in uses) / Fraction(output.yield_.amount)
    assert Fraction(result["scale"]) == scale == Fraction(1, 2)
    ingredient, = batch["child"]["document"]["ingredients"]
    assert result["input"]["line_id"] == ingredient["id"]
    assert ingredient["text"] == "200 g tomatoes"
    assert Fraction(result["input"]["amount"]) == 200 * scale == 100
    assert result["input"]["unit"] == "g"


def test_rejects_foreign_household_reference():
    batch = example("batch")
    batch["child"]["household_id"] = "other"
    with pytest.raises(AssertionError, match="foreign child"):
        linked_uses(batch)


def test_dangling_reference_names_the_missing_id():
    batch = example("batch")
    batch["parent"]["document"]["components"][1]["output_id"] = "missing"
    with pytest.raises(AssertionError, match="unknown output missing"):
        linked_uses(batch)


def test_batch_identity_across_session_schedule_completion():
    batch, cook = example("batch"), example("session")
    resolved, = batch["batches"]
    pin, schedule, completion = cook["pin"], cook["schedule"], cook["completion"]
    assert cook["household_id"] == batch["household_id"]
    assert pin["parent_revision_id"] == batch["parent"]["revision_id"]
    assert pin["batch"] == resolved
    assert schedule["session_id"] == completion["session_id"] == pin["session_id"]
    assert schedule["version"] == pin["version"]
    assert completion["version"] == schedule["version"] + 1
    assert schedule["batch_id"] == resolved["batch_id"]
    assert completion["completion_id"] and completion["recorded_batch_ids"] == [resolved["batch_id"]]
    assert completion["used_g"] == sum(int(u.amount) for u in linked_uses(batch)[0])
    assert completion["retained_g"] == completion["discarded_g"] == 0
    effect, = completion["effects"]
    assert effect["batch_id"] == resolved["batch_id"]
    assert effect["unit"] == resolved["input"]["unit"]
    assert effect["actual"] == resolved["input"]["amount"]
    assert Fraction(effect["before"]) - Fraction(effect["after"]) == Fraction(effect["actual"])


def test_session_pin_survives_head_edit():
    child = example("batch")["child"]
    pin = example("session")["pin"]
    assert pin["recipe_id"] == child["id"]
    assert pin["revision_id"] == child["revision_id"] == "r1"
    assert pin["step"] == child["document"]["steps"][0]
    assert pin["action"] == child["document"]["engineering"]["actions"][0]
    revisions = {child["revision_id"]: child["document"], "r2": {"steps": [{"text": "Blend."}]}}
    head = "r2"
    assert revisions[head]["steps"][0] != pin["step"]
    assert revisions[pin["revision_id"]]["steps"] == [pin["step"]]
    assert pin["step"]["text"] == "Stir until smooth."


def test_missing_duration_distinct_from_zero():
    cook = example("session")
    action, schedule = cook["pin"]["action"], cook["schedule"]
    assert action["step_id"] == cook["pin"]["step"]["id"]
    assert schedule["action_id"] == action["id"]
    assert "active_minutes" not in action and schedule["active_minutes"] is None
    assert schedule["passive_minutes"] == action["passive_minutes"] == "0"
    assert schedule["finish_at"] is None


def test_redirect_resolution_preserves_history():
    catalog, cook = example("redirects"), example("session")
    assert catalog["household_id"] == cook["household_id"]
    foods = {food["id"]: food for food in catalog["foods"]}
    redirects = {link["from"]: link["to"] for link in catalog["redirects"]}
    assert len(redirects) == len(catalog["redirects"])
    assert all(link["version"] == 1 for link in catalog["redirects"])
    history = catalog["history"]
    assert history["revision_id"] == cook["pin"]["revision_id"]
    current = cook["pin"]["batch"]["input"]["food_id"]
    path = []
    while current in redirects:
        assert current in foods and current not in path
        path.append(current)
        current = redirects[current]
    assert path == ["A", "B"] and current == "C" and foods[current]["active"]
    assert cook["completion"]["effects"][0]["food_id"] == current
    assert history["food_id"] == "A"
    assert history["label"] == foods["A"]["label"] == "Roma tomatoes"


def test_owned_job_example_matches_shipped_shape(tmp_path):
    job = example("job")
    request = job["enqueue"]
    owner = job["owner"]
    child = example("batch")["child"]
    assert owner["id"] == request["owner_id"]
    assert owner["version"] == request["input_version"]
    assert owner["household_id"] == request["household_id"] == child["household_id"]
    frozen = request["frozen_input"]
    assert sha256(frozen.encode()).hexdigest() == request["input_digest"]
    assert json.loads(frozen) == {
        "actor_id": owner["actor_id"], "recipe_id": child["id"],
        "revision_id": child["revision_id"], "text": child["document"]["steps"][0]["text"],
    }
    path = tmp_path / "jobs.sqlite"
    engine = open_database(path)
    try:
        with write_transaction(engine) as conn:
            conn.exec_driver_sql("INSERT INTO households (id) VALUES (?)", (owner["household_id"],))
            saved = owned_jobs.enqueue(conn, **request, now=10)
            assert owned_jobs.enqueue(conn, **request, now=11)["id"] == saved["id"]
            claim = owned_jobs.claim(conn, now=12)
            assert claim["kind"] == "submit"
        with write_transaction(engine) as conn:
            owned_jobs.acknowledge(conn, household_id=owner["household_id"],
                                   token=claim["claim_token"], remote_id=job["remote_id"], now=13)
    finally:
        engine.dispose()

    reopened = open_database(path)
    try:
        with write_transaction(reopened) as conn:
            resumed = owned_jobs.claim(conn, now=14)
            assert resumed["kind"] == "poll" and resumed["calls"] == 1
            assert resumed["id"] == saved["id"]
            assert resumed["remote_id"] == job["remote_id"] == "queue-42"
            assert {key: resumed[key] for key in request} == request
            assert owned_jobs.get(conn, household_id="other", job_id=saved["id"]) is None
    finally:
        reopened.dispose()


def test_evaluation_manifest_is_frozen_and_isolated():
    path = EXAMPLES / "manifest.json"
    manifest = evaluation.load_manifest(path)
    assert manifest["dataset_version"] == "f01-v1"
    assert [case["input_path"] for case in manifest["cases"]] == ["batch.json", "job.json"]
    report = evaluation.replay_manifest(path, baseline=manifest["baseline"])
    assert report["manifest_sha256"] == sha256(path.read_bytes()).hexdigest()
    assert report["baseline_version"] == manifest["baseline_version"]
    assert report["offline"] and not report["cases"]
    assert report["excluded"] == manifest["exclusions"]
    assert [row["reason"] for row in report["excluded"]] == ["unreviewed", "accepted_not_verified"]
    assert not {"actor_id", "household_id", "observations"} & (manifest.keys() | report.keys())


@pytest.mark.parametrize("name", ["batch", "session", "redirects", "job", "manifest"])
def test_example_format_and_index(name):
    assert example(name)["schema_version"] == 1
    index = (PLATFORM / "README.md").read_text(encoding="utf-8")
    assert "](data-model.md)" in index
    assert f"](examples/{name}.json)" in (PLATFORM / "data-model.md").read_text(encoding="utf-8")
