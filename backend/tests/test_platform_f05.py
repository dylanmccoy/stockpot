"""F05 compatibility and atomicity through the authenticated measurement routes."""

from collections import Counter
import hashlib
import json

import pytest
from sqlalchemy.exc import IntegrityError

from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, platform


EVIDENCE = "/api/measurements/evidence"
ACCOUNTING = "/api/measurements/accounting"
FLOUR = {"food": "Flour", "state": "sifted", "basis": "consumption"}
MEASURE = {
    **FLOUR, "operation_id": "measure", "convention": "metric", "context": "level",
    "source": "kitchen scale", "certainty": "exact", "provenance": "measured",
    "from_amount": {"value": "1", "unit": "cup"}, "to_amount": {"value": "120", "unit": "g"},
}
PREF = {**FLOUR, "operation_id": "pref", "unit": "g"}
GRAMS = {**FLOUR, "food_id": None, "unit": "g"}
SAVED = {"food_key": "name:flour", "state": "sifted", "basis": "consumption", "unit": "g"}
WRITES = [(EVIDENCE, MEASURE), (ACCOUNTING, PREF)]
CONFLICT = {"detail": {"code": "key_reused", "message": "Idempotency key was used for different input"}}


def evidence(identity):
    amount = {"kind": "measured", "min": None, "max": None, "approximate": False}
    return {
        **FLOUR, "id": identity, "version": "food-evidence-1", "food_id": None, "form": "",
        "convention": "metric", "context": "level", "source": "kitchen scale",
        "certainty": "exact", "provenance": "measured", "unit_kind": None,
        "package_size": None, "supersedes": None,
        "from_amount": {**amount, "value": "1", "unit": "cup"},
        "to_amount": {**amount, "value": "120", "unit": "g"},
    }


def effects(instance):
    with instance.app.state.engine.connect() as db:
        return {table: db.exec_driver_sql(f"SELECT * FROM {table} ORDER BY rowid").mappings().all()
                for table in ("measurement_evidence", "measurement_preferences", "operations", "observations")}


def test_measurement_routes_preserve_contracts(platform):
    assert Counter((route.path, method) for route in platform.app.routes
                   if route.path in (EVIDENCE, ACCOUNTING) for method in route.methods) == {
        (path, method): 1 for path, _ in WRITES for method in ("GET", "POST")}
    guest = platform.client()
    for path, body in WRITES:
        for response in (guest.get(path), guest.post(path, json=body)):
            assert response.status_code == 401 and response.json()["detail"]["message"] == "Sign in required"
    alice, bob = platform.register(), platform.register("bob")
    saved = alice.post(EVIDENCE, json=MEASURE)
    assert saved.status_code == 200 and saved.json()["id"]
    assert saved.json() == evidence(saved.json()["id"])
    pref = alice.post(ACCOUNTING, json=PREF)
    assert pref.status_code == 200 and pref.json() == GRAMS
    for path, name, expected in ((EVIDENCE, "evidence", saved.json()), (ACCOUNTING, "preferences", SAVED)):
        response = alice.get(path)
        assert response.status_code == 200 and response.json() == {name: [expected]}
        assert bob.get(path).json() == {name: []}
    assert alice.get(EVIDENCE, params={"food": " flour "}).json()["evidence"] == [saved.json()]
    assert alice.get(EVIDENCE, params={"food": "Butter"}).json()["evidence"] == []
    assert alice.get(EVIDENCE, params={"food": "x" * 301}).status_code == 422


@pytest.mark.parametrize("path,body", WRITES)
def test_measurement_validation_and_household_scope(platform, path, body):
    alice, bob = platform.register(), platform.register("bob")
    food = fixtures.food(alice)
    before = effects(platform)
    linked = {**body, "food_id": food["id"]}
    foreign = bob.post(path, json={**linked, "food": food["name"]})
    assert foreign.status_code == 404 and foreign.json()["detail"]["message"] == "Catalog item not found"
    mismatch = alice.post(path, json=linked)
    assert mismatch.status_code == 422 and mismatch.json()["detail"] == {
        "code": "invalid_request", "message": "Food wording does not match the selected identity"}
    invalid = ([{"to_amount": {"value": "0", "unit": "g"}}, {"provenance": "derived"}]
               if path == EVIDENCE else [{"unit": " "}, {"unit": "g" * 81}])
    for patch in [*invalid, {"operation_id": "k" * 129}, {"food": ""}, {"actor_id": "bob"}]:
        response = alice.post(path, json={**body, **patch})
        assert response.status_code == 422 and "detail" in response.json()
    assert effects(platform) == before


def seed_original_replies(instance):
    # Independent of today's request models, encoder and saved reply implementation.
    old_evidence = {**evidence("original-id"), "source": "café scale"}
    old_pref = {**GRAMS, "food": "Café flour"}
    with instance.app.state.engine.begin() as db:
        actor = db.exec_driver_sql("SELECT id FROM users WHERE username='alice'").scalar_one()
        for action, op, sent, result in (
                ("measurement.evidence", "original-e", {**MEASURE, "source": "café scale"}, old_evidence),
                ("measurement.accounting", "original-a", {**PREF, "food": "Café flour"}, old_pref)):
            fields = {k: v for k, v in sent.items() if k != "operation_id"}
            db.exec_driver_sql("INSERT INTO operations (actor_id,operation_id,payload_hash,response,about) "
                               "VALUES (?,?,?,?,'[]')", (actor, op, fixtures.request_hash(action, fields),
                                                   json.dumps(result, ensure_ascii=False, sort_keys=True,
                                                              separators=(",", ":"))))
    return [(EVIDENCE, {**MEASURE, "source": "café scale", "operation_id": "original-e"}, old_evidence),
            (ACCOUNTING, {**PREF, "food": "Café flour", "operation_id": "original-a"}, old_pref)]


def test_original_replies_replay(platform):
    alice = platform.register()
    cases = seed_original_replies(platform)
    before = effects(platform)
    for path, body, expected in cases:
        response = alice.post(path, json=body)
        assert response.status_code == 200 and response.json() == expected
    assert effects(platform) == before


def assert_single_effect(instance, path, result):
    rows = effects(instance)
    is_evidence = path == EVIDENCE
    assert len(rows["measurement_evidence"]) == int(is_evidence)
    assert len(rows["measurement_preferences"]) == int(not is_evidence)
    saved, = rows["operations"]
    event, = rows["observations"]
    assert json.loads(saved["response"]) == result
    action = "measurement.evidence" if is_evidence else "measurement.accounting"
    assert saved["operation_id"] == event["operation_id"] == ("measure" if is_evidence else "pref")
    assert event["event_key"] == action and event["actor_id"] == saved["actor_id"]
    envelope = json.loads(event["envelope"])
    assert envelope.pop("time")
    assert envelope == {
        "action": action, "version": 1, "choice": "deliberate", "actor_id": event["actor_id"],
        "household_id": event["household_id"], "revision": None, "suggestion": None, "alternatives": None,
        "source": None if is_evidence else "Flour", "result": result["id"] if is_evidence else "g",
        "context": None if is_evidence else {k: v for k, v in SAVED.items() if k != "unit"},
    }


def test_discarded_evidence_response_and_actor_scope(platform):
    alice, bob = platform.register(), platform.register("bob")
    fixtures.discard_success(lambda: alice.post(EVIDENCE, json=MEASURE))
    original, = alice.get(EVIDENCE).json()["evidence"]
    replay = alice.post(EVIDENCE, json=MEASURE)
    assert replay.status_code == 200 and replay.json() == original
    assert_single_effect(platform, EVIDENCE, original)
    before = effects(platform)
    assert alice.post(EVIDENCE, json={**MEASURE, "context": "packed"}).status_code == 409
    assert bob.post(EVIDENCE, json={**MEASURE, "supersedes": original["id"]}).status_code == 409
    assert effects(platform) == before
    other = bob.post(EVIDENCE, json=MEASURE)
    assert other.status_code == 200 and other.json()["id"] != original["id"]
    assert bob.get(EVIDENCE).json()["evidence"] == [other.json()]
    assert alice.get(EVIDENCE).json()["evidence"] == [original]


def test_accounting_replay_and_changed_key(platform):
    alice = platform.register()
    fixtures.discard_success(lambda: alice.post(ACCOUNTING, json=PREF))
    assert alice.post(ACCOUNTING, json=PREF).json() == GRAMS
    assert_single_effect(platform, ACCOUNTING, GRAMS)
    before = effects(platform)
    for path, body in ((ACCOUNTING, {**PREF, "unit": "oz"}), (EVIDENCE, {**MEASURE, "operation_id": "pref"})):
        conflict = alice.post(path, json=body)
        assert conflict.status_code == 409 and conflict.json() == CONFLICT
    assert alice.get(ACCOUNTING).json()["preferences"] == [SAVED] and effects(platform) == before
    ounces = alice.post(ACCOUNTING, json={**PREF, "operation_id": "new", "unit": "oz"})
    assert ounces.json() == {**GRAMS, "unit": "oz"}
    current = effects(platform)
    assert alice.post(ACCOUNTING, json=PREF).json() == GRAMS
    assert alice.get(ACCOUNTING).json()["preferences"] == [{**SAVED, "unit": "oz"}]
    assert len(current["observations"]) == 2 and effects(platform) == current


@pytest.mark.parametrize("path,body", WRITES)
def test_concurrent_measurement_retries(platform, path, body):
    alice, second = platform.register(), platform.login()
    first, retry = fixtures.race_writes(
        platform.app.state.engine, lambda: alice.post(path, json=body), lambda: second.post(path, json=body))
    assert first.status_code == retry.status_code == 200
    assert first.json() == retry.json()
    assert alice.get(path).json() == ({"evidence": [first.json()]} if path == EVIDENCE else {"preferences": [SAVED]})
    assert_single_effect(platform, path, first.json())


@pytest.mark.parametrize("path,body", WRITES)
def test_measurement_failure_rolls_back(platform, path, body):
    alice = platform.register()
    before = effects(platform)
    with fixtures.fail_after_write(platform.app.state.engine):
        with pytest.raises(IntegrityError, match="fixture failure"):
            alice.post(path, json=body)
    assert list(alice.get(path).json().values()) == [[]] and effects(platform) == before
    saved = alice.post(path, json=body)
    assert saved.status_code == 200
    assert_single_effect(platform, path, saved.json())


@pytest.mark.parametrize("path,body", WRITES)
def test_measurement_lifecycle_collisions(platform, path, body):
    alice = platform.register()
    recipe = fixtures.recipe(alice)
    url = f"/api/recipes/{recipe['id']}/archive"
    assert alice.post(path, json=body).status_code == 200
    before = effects(platform)
    archive = {"base_revision": recipe["revision_id"], "operation_id": body["operation_id"]}
    assert alice.post(url, json=archive).status_code == 409
    assert effects(platform) == before
    assert alice.post(url, json={**archive, "operation_id": "archive"}).status_code == 200
    archived = effects(platform)
    conflict = alice.post(path, json={**body, "operation_id": "archive"})
    assert conflict.status_code == 409 and conflict.json() == CONFLICT
    assert effects(platform) == archived


def test_evidence_correction_replays_after_supersession(platform):
    alice = platform.register()
    original = alice.post(EVIDENCE, json=MEASURE).json()
    correction = {**MEASURE, "operation_id": "correction", "supersedes": original["id"],
                  "to_amount": {"value": "125", "unit": "g"}}
    corrected = alice.post(EVIDENCE, json=correction).json()
    assert corrected["to_amount"]["value"] == "125" and corrected["supersedes"] == original["id"]
    assert alice.get(EVIDENCE).json()["evidence"] == [corrected]
    latest = alice.post(EVIDENCE, json={**MEASURE, "operation_id": "latest",
                                       "supersedes": corrected["id"]}).json()
    before = effects(platform)
    assert [json.loads(r["payload"]) for r in before["measurement_evidence"]] == [original, corrected, latest]
    assert [json.loads(r["envelope"])["source"] for r in before["observations"]] == [
        None, original["id"], corrected["id"]]
    assert alice.post(EVIDENCE, json=correction).json() == corrected
    stale = alice.post(EVIDENCE, json={**correction, "operation_id": "stale"})
    assert stale.status_code == 409 and stale.json()["detail"]["code"] == "evidence_changed"
    assert alice.get(EVIDENCE).json()["evidence"] == [latest] and effects(platform) == before


def test_measurement_restart_and_restore(tmp_path):
    source, target = tmp_path / "source.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(source) as instance:
        alice = instance.register()
        food = fixtures.food(alice)
        saved = fixtures.measurement(alice, food)
        pref = {**PREF, "food_id": food["id"], "food": food["name"]}
        assert alice.post(ACCOUNTING, json=pref).status_code == 200
        cases = seed_original_replies(instance)
        before = effects(instance)

    def check(path):
        with fixtures.installation(path) as reopened:
            client = reopened.login()
            assert client.get(EVIDENCE).json()["evidence"] == [saved]
            assert saved["food_id"] == food["id"]
            assert client.get(ACCOUNTING).json()["preferences"] == [{**SAVED, "food_key": "id:" + food["id"]}]
            for url, body, expected in cases:
                assert client.post(url, json=body).json() == expected
            assert effects(reopened) == before

    check(source)
    snapshot = source.read_bytes()
    fixtures.restore_backup(source, target)
    check(target)
    assert source.read_bytes() == snapshot


def test_applying_accounting_is_read_only(platform):
    alice = platform.register()
    fixtures.stock(alice)
    stock = alice.get("/api/stock").json()["foods"]
    recipe = fixtures.recipe(alice, document={
        "title": "Flour", "convention": "metric", "ingredients": [{
            "text": "1 cup sifted flour", "interpretation": {"requirements": [{"choices": [
                {"food": "Flour", "state": "sifted", "amount": {"value": "1", "unit": "cup"}}
            ]}]}}]})
    for path, body in WRITES:
        assert alice.post(path, json=body).status_code == 200
    before = effects(platform)
    url = "/api/recipes/" + recipe["id"]
    response = alice.post(url + "/measurements", json={
        "base_revision": recipe["revision_id"], "context": "level", "accounting": True})
    assert response.status_code == 200
    line, = response.json()["lines"].values()
    assert line[0]["text"] == "120 g"
    assert as_saved(alice.get(url).json()) == recipe
    assert alice.get("/api/stock").json()["foods"] == stock
    assert effects(platform) == before
