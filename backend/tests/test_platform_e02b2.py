"""Saved manual diagram layout: one sparse override per reader and recipe (E02B2)."""
import json
import sqlite3

from fastapi.testclient import TestClient
import pytest

from platform_app import view_preferences
from platform_app.backup import create_platform_backup, stage_restore
from platform_app.main import create_app
from tests.platform_fixtures import purge_preview, race_writes, whole
from tests.test_platform_e02a1 import register
from tests.test_platform_e02a3 import snapshot

URL = "/api/preferences/diagram-layout"
ROWS = ["heat", "flour", "sugar", "egg", "milk", "lemon"]
WIDTHS = {"wet": 14, "dry": 14, "heat": 14, "zest": 20, "cook": 20}
# The only records of a layout save: the layout, its observations and its saved reply.
EFFECTS = ("recipe_diagram_layouts", "observations", "learning_observation_order", "sqlite_sequence", "operations")
INGREDIENTS = {"egg": "1 egg", "milk": "250 ml milk", "flour": "125 g flour", "sugar": "20 g sugar",
               "lemon": "1 lemon"}
# Action: label, ingredients, earlier actions whose result it uses, prerequisites.
ACTIONS = {
    "wet": ("Whisk wet", ["egg", "milk"], [], []),
    "dry": ("Whisk dry", ["flour", "sugar"], [], []),
    "mix": ("Mix batter", [], ["wet", "dry"], []),
    "zest": ("Slice lemon", ["lemon"], [], ["mix"]),
    "heat": ("Heat pan", [], [], []),
    "cook": ("Cook pancakes", [], ["mix"], ["heat"]),
}


def pancakes(without=(), lines=None):
    """The ticket's fixture. `lines` maps an ingredient to its saved line ID."""
    line = lines or {key: "temp:" + key for key in INGREDIENTS}
    actions = [{
        "id": key, "step_id": "temp:" + key, "label": label,
        "prerequisites": [p for p in needs if p not in without],
        "inputs": [{"source": "ingredient", "source_id": line[i]} for i in uses]
        + [{"source": "output", "source_id": source + "-out"} for source in results],
        "outputs": [{"id": key + "-out", "label": label + " result"}],
    } for key, (label, uses, results, needs) in ACTIONS.items() if key not in without]
    return {
        "title": "Pancakes",
        "ingredients": [{"id": line[key], "text": text} for key, text in INGREDIENTS.items()],
        "steps": [{"id": "temp:" + key, "text": value[0] + "."} for key, value in ACTIONS.items()],
        "engineering": {"complete": True, "totals": [], "actions": actions},
    }


class Reader:
    def __init__(self, client, headers):
        self.client, self.headers = client, headers

    def create(self, operation="create", document=None):
        response = self.client.post("/api/recipes", headers=self.headers, json={
            "operation_id": operation, "document": document or pancakes()})
        assert response.status_code == 201, response.text
        saved = response.json()
        saved["lines"] = dict(zip(INGREDIENTS, [line["id"] for line in saved["document"]["ingredients"]]))
        return saved

    def revise(self, recipe, operation, document):
        response = self.client.put("/api/recipes/" + recipe["id"], headers=self.headers, json={
            "operation_id": operation, "base_revision": recipe["revision_id"], "document": whole(document)})
        assert response.status_code == 200, response.text
        return {**response.json(), "lines": recipe["lines"]}

    def read(self, recipe):
        response = self.client.get(URL, headers=self.headers, params={"recipe_id": recipe["id"]})
        assert response.status_code == 200, response.text
        return response.json()

    def save(self, recipe, operation="k1", version=0, rows=ROWS, widths=WIDTHS, **changes):
        return self.client.put(URL, headers=self.headers, json=body(
            recipe, operation, version, rows, widths, **changes))


def body(recipe, operation="k1", version=0, rows=ROWS, widths=WIDTHS, **changes):
    lines = recipe["lines"]
    return {"operation_id": operation, "recipe_id": recipe["id"], "version": version,
            "base_revision": recipe["revision_id"], "rows": [lines.get(row, row) for row in rows],
            "widths": widths, **changes}


def empty(recipe):
    return {"recipe_id": recipe["id"], "version": 0, "source_revision": None, "rows": [], "widths": {},
            "labels": {}}


@pytest.fixture
def path(tmp_path):
    return tmp_path / "platform.sqlite"


@pytest.fixture
def client(path):
    with TestClient(create_app(path, "fixture"), raise_server_exceptions=False) as client:
        yield client


@pytest.fixture
def alice(client):
    return Reader(client, register(client, "alice"))


@pytest.fixture
def recipe(alice):
    return alice.create()


def events(path):
    with sqlite3.connect(path) as database:
        rows = [json.loads(row[0]) for row in database.execute("SELECT envelope FROM observations")]
    return [row for row in rows if row["action"] == "display.diagram_layout"]


def test_signed_out_reads_and_saves_are_rejected(client, recipe):
    assert client.get(URL, params={"recipe_id": recipe["id"]}).status_code == 401
    assert client.put(URL, json=body(recipe)).status_code == 401


def test_a_saved_layout_is_read_on_a_second_device(client, alice, recipe):
    assert alice.read(recipe) == empty(recipe)
    saved = alice.save(recipe)
    assert saved.status_code == 200, saved.text
    lines = recipe["lines"]
    assert saved.json() == {
        "recipe_id": recipe["id"], "version": 1, "source_revision": recipe["revision_id"],
        "rows": [lines.get(row, row) for row in ROWS], "widths": WIDTHS,
        "labels": {**{lines[key]: text for key, text in INGREDIENTS.items()},
                   **{key: ACTIONS[key][0] for key in WIDTHS}}}
    token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
    assert Reader(client, {"Authorization": "Bearer " + token}).read(recipe) == saved.json()


def test_another_reader_and_another_recipe_stay_automatic(client, alice, recipe, path):
    bob = Reader(client, register(client, "bob"))
    carol = Reader(client, register(client, "carol"))
    with sqlite3.connect(path) as database:
        database.execute("""UPDATE users SET household_id =
            (SELECT household_id FROM users WHERE username = 'alice') WHERE username = 'bob'""")
    stew = alice.create("stew")
    assert alice.save(recipe).status_code == 200
    assert bob.read(recipe) == empty(recipe)
    assert alice.read(stew) == empty(stew)
    assert carol.client.get(URL, headers=carol.headers, params={"recipe_id": recipe["id"]}).status_code == 404
    before = snapshot(path)
    assert carol.save(recipe, "carol").status_code == 404
    assert snapshot(path) == before


def test_missing_recipes_and_parameters(client, alice):
    assert client.get(URL, headers=alice.headers).status_code == 422
    assert client.get(URL, headers=alice.headers, params={"recipe_id": "missing"}).status_code == 404


@pytest.mark.parametrize("changes", [
    {"rows": ["egg", "nothing"]}, {"rows": ["egg", "egg"]}, {"widths": {"nothing": 14}},
    {"widths": {"wet": 11}}, {"widths": {"wet": 41}}, {"widths": {"wet": 14.5}}, {"widths": {"wet": "14"}},
    {"extra": True}, {"version": -1},
])
def test_invalid_layouts_change_nothing(alice, recipe, path, changes):
    before = snapshot(path)
    assert alice.save(recipe, **changes).status_code == 422
    assert snapshot(path) == before


def test_the_width_limits_are_accepted(alice, recipe):
    assert alice.save(recipe, rows=[], widths={"wet": 12, "dry": 40}).status_code == 200


def test_an_unknown_item_says_so(alice, recipe):
    assert alice.save(recipe, rows=["nothing"]).json()["detail"] == {
        "code": "invalid_request", "message": "This layout names an item that is not in the recipe"}


def test_every_field_is_required(client, alice, recipe):
    for field in body(recipe):
        payload = {key: value for key, value in body(recipe).items() if key != field}
        assert client.put(URL, headers=alice.headers, json=payload).status_code == 422, field


def test_stale_versions_and_revisions_conflict(alice, recipe, path):
    assert alice.save(recipe).status_code == 200
    newer = alice.revise(recipe, "edit", {**recipe["document"], "title": "Crêpes"})
    before = snapshot(path)
    # The version is checked before the revision.
    stale = alice.save(recipe, "k2", 0)
    assert (stale.status_code, stale.json()) == (409, {"detail": {
        "code": "layout_changed", "message": "Layout changed", "version": 1}})
    behind = alice.save(recipe, "k3", 1)
    assert (behind.status_code, behind.json()) == (409, {"detail": {
        "code": "recipe_changed", "current_revision": newer["revision_id"],
        "message": "This recipe changed. Your edits are preserved. Reopen the latest version to continue."}})
    assert snapshot(path) == before


def test_replay_returns_the_first_result_and_changed_input_conflicts(alice, recipe, path):
    first = alice.save(recipe).json()
    assert alice.save(recipe, "k2", 1, rows=[], widths={}).status_code == 200
    assert alice.save(recipe).json() == first
    assert alice.save(recipe, rows=[]).status_code == 409
    assert alice.read(recipe)["version"] == 2
    assert len(events(path)) == 4


def test_two_devices_commit_one_save(path):
    app = create_app(path, "fixture")
    with TestClient(app) as client:
        alice = Reader(client, register(client, "alice"))
        recipe = alice.create()
        token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        responses = race_writes(app.state.engine, *(
            lambda headers=headers: client.put(URL, headers=headers, json=body(recipe))
            for headers in (alice.headers, {"Authorization": "Bearer " + token})))
    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json() == responses[1].json()
    assert responses[0].json()["version"] == 1
    assert len(events(path)) == 2


def test_a_failed_save_rolls_back(alice, recipe, path, monkeypatch):
    before = snapshot(path)
    real, calls = view_preferences.record, []

    def fail_second(*args):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("injected")
        real(*args)

    monkeypatch.setattr(view_preferences, "record", fail_second)
    assert alice.save(recipe).status_code == 500
    assert snapshot(path) == before


def test_each_changed_part_records_one_observation(alice, recipe, path):
    alice.save(recipe, widths={})
    alice.save(recipe, widths={})
    [rows] = events(path)
    assert (rows["choice"], rows["source"], rows["revision"]) == (
        "deliberate", recipe["id"], recipe["revision_id"])
    assert (rows["suggestion"], rows["result"], rows["alternatives"]) == (
        "automatic", "custom", ["automatic", "custom"])
    alice.save(recipe, "k2", 1, widths=WIDTHS)
    [_, widths] = events(path)
    assert (widths["suggestion"], widths["result"]) == ("automatic", "custom")
    alice.save(recipe, "k3", 2, rows=[], widths={})
    assert [e["result"] for e in events(path)[2:]] == ["automatic", "automatic"]


def test_reset_keeps_the_version_so_an_old_save_cannot_return(alice, recipe):
    alice.save(recipe)
    reset = alice.save(recipe, "k2", 1, rows=[], widths={}).json()
    assert (reset["version"], reset["rows"], reset["widths"], reset["labels"]) == (2, [], {}, {})
    assert alice.save(recipe, "k3", 0).status_code == 409
    assert alice.read(recipe) == reset


def test_saving_and_reading_change_nothing_else(alice, recipe, path):
    before = snapshot(path, EFFECTS)
    alice.read(recipe)
    alice.save(recipe)
    alice.read(recipe)
    alice.save(recipe, "k2", 1, rows=[], widths={})
    # Recipes, revisions, prose, links and totals are all other tables.
    assert snapshot(path, EFFECTS) == before


def test_reading_a_layout_records_nothing(alice, recipe, path):
    alice.save(recipe)
    before = snapshot(path)
    alice.read(recipe)
    assert snapshot(path) == before


def test_removing_and_restoring_an_action_leaves_history_and_the_layout(alice, path):
    recipe = alice.create(document=pancakes(without=("heat",)))
    lines = recipe["lines"]
    with_heat = alice.revise(recipe, "add", pancakes(lines=lines))
    assert alice.save(with_heat).status_code == 200
    stored = alice.read(with_heat)
    history = lambda: snapshot(path)["revisions"]
    before = history()
    restored = alice.client.post(f"/api/recipes/{recipe['id']}/restore", headers=alice.headers, json={
        "operation_id": "restore", "base_revision": with_heat["revision_id"],
        "revision_id": recipe["revision_id"]})
    assert restored.status_code == 200, restored.text
    restored = {**restored.json(), "lines": lines}
    assert set(before) <= set(history())
    # The stored entries stay, and still name the action the restored recipe lacks.
    assert alice.read(restored) == stored
    assert stored["labels"]["heat"] == "Heat pan"
    assert alice.save(restored, "k2", 1).status_code == 422
    fitted = alice.save(restored, "k3", 1, rows=ROWS[1:],
                        widths={key: value for key, value in WIDTHS.items() if key != "heat"}).json()
    assert fitted["source_revision"] == restored["revision_id"]
    assert "heat" not in fitted["rows"] and "heat" not in fitted["widths"]


def test_permanent_removal_deletes_layouts_and_retires_their_replies(alice, recipe, path):
    assert alice.save(recipe).status_code == 200
    url = "/api/recipes/" + recipe["id"]
    change = {"base_revision": recipe["revision_id"]}
    assert alice.client.post(url + "/archive", headers=alice.headers,
                             json={"operation_id": "a", **change}).status_code == 200
    preview = purge_preview(alice.client, url, headers=alice.headers)
    removed = alice.client.post(url + "/purge", headers=alice.headers, json={
        "operation_id": "p", "preview_digest": preview["preview_digest"], **change})
    assert removed.status_code == 200, removed.text
    assert snapshot(path)["recipe_diagram_layouts"] == []
    assert alice.save(recipe).status_code == 410
    assert alice.client.get(URL, headers=alice.headers, params={"recipe_id": recipe["id"]}).status_code == 404


def test_layouts_survive_restart_and_restore(tmp_path, path):
    with TestClient(create_app(path, "fixture")) as client:
        alice = Reader(client, register(client, "alice"))
        recipe = alice.create()
        alice.save(recipe)
        expected = alice.read(recipe)
    before = snapshot(path)["recipe_diagram_layouts"]
    with TestClient(create_app(path, "fixture")) as client:
        assert Reader(client, alice.headers).read(recipe) == expected
    assert snapshot(path)["recipe_diagram_layouts"] == before
    backup = create_platform_backup(path, tmp_path / "backups")
    restored = tmp_path / "restored.sqlite"
    stage_restore(backup["manifest_path"], restored)
    with TestClient(create_app(restored, "fixture")) as client:
        # A restore ends every sign-in.
        token = client.post("/api/login", json={"username": "alice", "password": "password123"}).json()["token"]
        assert Reader(client, {"Authorization": "Bearer " + token}).read(recipe) == expected
