"""E07A: cook sessions through the public API."""
import sqlite3

import pytest

from platform_app.preference_subjects import subject_key
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write, installation, meal,
                                     platform, previewed, race_writes, recipe, restore_backup)
from tests.test_platform_e04b import plan_url, sauce, use, view as plan_view
from tests.test_platform_e04c import count, quantity_mode
from tests.test_platform_e05a import archive, edit, everything, purge, put, removal, rows
from tests.test_platform_e05b import BUTTER, butter, choice, either, line, linked, picked, requirement

URL = "/api/cook-sessions"


def mash(client, title="Mash"):
    """A dish with a graph: equipment, timing, two lines and an alternative."""
    return recipe(client, title, {
        "title": title, "ingredients": [{"id": "temp:butter", **butter("50")}, {"id": "temp:fat", **either("20")}],
        "steps": [{"id": "temp:melt", "text": "Melt it slowly."}, {"id": "temp:rest", "text": "Let it rest."}],
        "engineering": {"complete": True, "totals": [], "actions": [
            {"id": "melt", "step_id": "temp:melt", "label": "Melt", "equipment": "Small pan", "active_minutes": "5",
             "inputs": [{"source": "ingredient", "source_id": "temp:butter"},
                        {"source": "ingredient", "source_id": "temp:fat"}],
             "outputs": [{"id": "melted", "label": "Melted butter"}]},
            {"id": "rest", "step_id": "temp:rest", "label": "Rest", "passive_minutes": "10",
             "inputs": [{"source": "output", "source_id": "melted"}]}]}})


def pasta(client, amount="200"):
    """Pasta over 400 g of its own sauce recipe."""
    red = recipe(client, "red", sauce())
    return red, recipe(client, "pasta", {"title": "Pasta", "steps": [{"text": "Boil the pasta."}],
                                         "components": [use(red, amount)]})


def send(client, operation, body):
    return client.post(URL, json={"operation_id": operation, **body})


def refused(client, body, status, code, operation="refused"):
    """The refusal of a Start that must leave nothing behind."""
    before = client.get(URL).json()["cook_sessions"]
    response = send(client, operation, body)
    detail = response.json()["detail"]
    assert (response.status_code, detail["code"]) == (status, code), response.text
    assert client.get(URL).json()["cook_sessions"] == before
    return detail


def opened(client, identity):
    response = client.get(f"{URL}/{identity}")
    assert response.status_code == 200, response.text
    return response.json()


def check(client, identity, version, *lines, operation=None, checked=True):
    """Each line is (scope, kind, line)."""
    return client.patch(f"{URL}/{identity}", json={
        "operation_id": operation or f"check-{version}-{lines}-{checked}"[:128], "version": version,
        "checks": [{"scope_id": scope, "kind": kind, "line_id": name, "checked": checked}
                   for scope, kind, name in lines]})


def abandon(client, identity, version, operation="abandon"):
    return client.post(f"{URL}/{identity}/abandon", json={"operation_id": operation, "version": version})


def step(made, index=0):
    return made["document"]["steps"][index]["id"]


def ingredient(made, index=0):
    return made["document"]["ingredients"][index]["id"]


def as_checks(*lines):
    return sorted(({"scope_id": s, "kind": k, "line_id": n} for s, k, n in lines),
                  key=lambda c: (c["scope_id"], c["kind"], c["line_id"]))


def member(platform, name="mia"):
    """A second person in alice's household."""
    client = platform.register(name)
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE users SET household_id=(SELECT household_id FROM users WHERE username='alice') WHERE username=?",
                   (name,))
    return client


def usually(client, made, index, value, operation):
    """Set what this cook usually does with one optional line."""
    response = client.post("/api/learning/override", json={
        "operation_id": operation, "capability": "cook.optional", "value": value,
        "subject": subject_key("optional", made["id"], requirement(made, index)["id"])})
    assert response.status_code == 200, response.text


# Starting


def test_a_plain_dish_and_a_one_off_start(platform):
    client = platform.register()
    toast = recipe(client, "toast", {"title": "Toast", "ingredients": [butter("50")], "steps": [{"text": "Toast it."}]})
    response = send(client, "start", previewed(client, [dish_of(toast, id="temp:1")]))
    assert response.status_code == 201, response.text
    started = response.json()
    assert started == {"id": started["id"], "version": 1, "state": "active", "checks": [], "checks_version": 1,
                       "paused_at": None, "timers": [], "cook_records": [], "schedule_version": None,
                       "guidance": "self_paced", "task_progress": []}
    found = opened(client, started["id"])
    assert (found["state"], found["version"], found["started_by"], found["checks"]) == ("active", 1, "alice", [])
    assert found["snapshot"]["meal"] is None and client.get("/api/meals").json() == {"meals": []}
    assert found["snapshot"]["dishes"][0]["document"] == toast["document"]


def test_reading_and_previewing_create_nothing(platform):
    client = platform.register()
    made = mash(client)
    before = everything(platform)
    previewed(client, [dish_of(made, id="mash")])
    plan_view(client, made)
    assert client.get(URL).json()["cook_sessions"] == []
    assert client.get(f"{URL}/none").status_code == 404
    assert everything(platform) == before


def test_a_moved_dish_needs_review(platform):
    client = platform.register()
    still, moving = mash(client, "Still"), mash(client)
    body = previewed(client, [dish_of(still, id="still"), dish_of(moving, id="moving")])
    head = edit(client, moving, title="Better mash")
    detail = refused(client, body, 409, "recipe_changed")
    assert (detail["dish_id"], detail["current_revision"]) == ("moving", head["revision_id"])
    # A dish left out pins nothing, so its recipe can move.
    out = previewed(client, [dish_of(still, id="still"), dish_of(moving, id="moving", included=False)])
    assert send(client, "without", out).status_code == 201


def test_any_other_drift_refuses_the_digest(platform):
    client = platform.register()
    quantity_mode(client, BUTTER)
    count(client, BUTTER, "500")
    count(client, "food:milk", "1", "l")
    made = recipe(client, "mash", {"title": "Mash", "ingredients": [
        butter("50"), either("20"), line("5 g parsley", choice("parsley", None, "5"), optional=True)]})
    dish = dish_of(made, id="mash")
    body = previewed(client, [dish])
    # What the cook asks for.
    for changes in ({"selections": picked(made, 1, 1)}, {"factor": "2"}, {"id": "other"}):
        refused(client, {**body, "dishes": [{**dish, **changes}]}, 409, "preview_changed")
    refused(client, {**body, "multiplier": "2"}, 409, "preview_changed")
    refused(client, {**body, "preview_digest": "0" * 64}, 409, "preview_changed")
    # Stock the plan could use, even when recounted to the same amount. Other stock does not matter.
    count(client, BUTTER, "500", version=1, operation="recount")
    refused(client, body, 409, "preview_changed")
    body = previewed(client, [dish])
    count(client, "food:milk", "2", "l", version=1, operation="milk")
    assert send(client, "milk-is-not-used", body).status_code == 201
    usually(client, made, 2, "omit", "omit")
    refused(client, body, 409, "preview_changed")
    body = previewed(client, [dish])
    archive(client, made)
    refused(client, body, 409, "preview_changed")


def test_an_older_saved_meal_is_refused(platform):
    client = platform.register()
    saved = meal(client, [(mash(client), "2")])
    body = previewed(client, saved["dishes"], saved["multiplier"], meal_id=saved["id"], version=1)
    renamed = put(client, saved, "rename", name="Sunday dinner").json()
    assert refused(client, body, 409, "meal_changed")["version"] == renamed["version"] == 2
    started = send(client, "again", {**body, "version": 2}).json()
    assert opened(client, started["id"])["snapshot"]["meal"] == {
        "id": saved["id"], "version": 2, "name": "Sunday dinner"}


def test_linked_recipes_need_review_before_start(platform):
    client = platform.register()
    red, dinner = pasta(client)
    dish = dish_of(dinner, id="pasta")
    use_id = dinner["document"]["components"][0]["id"]
    head = edit(client, red, title="Red sauce")
    # The preview is ready and its digest is current. The sauce still has no approved method.
    body = previewed(client, [dish])
    detail = refused(client, body, 409, "linked_recipe_changed")
    assert (detail["dish_id"], detail["paths"]) == ("pasta", [[use_id]])
    approved = linked(dish, head, client)
    body = previewed(client, [approved])
    archive(client, head)
    assert refused(client, body, 409, "linked_recipe_changed")["paths"] == [[use_id]]
    assert refused(client, previewed(client, [approved]), 409, "linked_recipe_changed")["dish_id"] == "pasta"
    archive(client, head, "unarchive")
    assert send(client, "approved", body).status_code == 201


def test_a_linked_recipe_covered_by_stock_stays_pinned(platform):
    client = platform.register()
    quantity_mode(client, BUTTER)
    count(client, BUTTER, "500")
    document = sauce()
    document["outputs"][0]["food_id"] = BUTTER
    red = recipe(client, "red", document)
    dinner = recipe(client, "pasta", {"title": "Pasta", "components": [use(red, "200")]})
    started = cook_session(client, [dish_of(dinner, id="pasta")])
    dish, = opened(client, started["id"])["snapshot"]["dishes"]
    assert dish["uses"][0]["supply"]["stored"] == "200" and dish["batches"] == []
    # The sauce is still named in the snapshot, so it is kept while cooking.
    assert removal(client, red)["dependent_cook_session_count"] == 1


def test_a_use_without_a_recipe_can_start(platform):
    client = platform.register()
    dinner = recipe(client, "pasta", {"title": "Pasta", "components": [
        {"label": "Pesto", "amount": "100", "unit": "g"}]})
    started = cook_session(client, [dish_of(dinner, "2", id="pasta")])
    snapshot = opened(client, started["id"])["snapshot"]
    warning, = snapshot["warnings"]
    assert (warning["code"], warning["flags"]) == ("not_expanded", ["unlinked"])
    assert [scope["scope_id"] for scope in snapshot["scopes"]] == ["pasta"]
    # The screen reads the scaled amount here, since nothing worked out a demand.
    pesto, = snapshot["dishes"][0]["uses"]
    assert (pesto["demand"], pesto["supply"]["needed"], pesto["supply"]["unit"]) == (None, "200", "g")


def test_a_plan_with_an_unlinked_use_saves(platform):
    client = platform.register()
    dinner = recipe(client, "pasta", {"title": "Pasta", "components": [
        {"label": "Pesto", "amount": "100", "unit": "g"}]})
    saved = save_plan(client, dinner)
    assert saved["uses"][0]["flags"] == ["unlinked"]
    assert plan_view(client, dinner)["version"] == saved["version"]


def save_plan(client, made, scale="1", operation="plan", **changes):
    shown = plan_view(client, made)
    response = client.put(plan_url(made), json={
        "operation_id": operation, "base_revision": shown["revision_id"], "version": shown["version"], "scale": scale,
        "selections": shown["selections"], "checked": [], "component_choices": [], **changes})
    assert response.status_code == 200, response.text
    return response.json()


def as_dish(saved, made):
    """A saved cooking plan as the one dish the browser sends. Optional lines keep the plan's answer."""
    optional = {line["id"] for line in saved["requirements"] if line["optional"]}
    return dish_of(made, saved["scale"], id="plan", component_choices=saved["component_choices"], selections={
        name: {**chosen, "inclusion_explicit": chosen["inclusion_explicit"] or name in optional}
        for name, chosen in saved["selections"].items()})


@pytest.mark.parametrize("usual, later", [("include", "omit"), ("omit", "include")])
def test_a_saved_cooking_plan_starts_as_one_dish(platform, usual, later):
    client = platform.register()
    red = recipe(client, "red", sauce())
    made = recipe(client, "pasta", {"title": "Pasta", "components": [use(red, "200")], "ingredients": [
        either("50"), line("5 g parsley", choice("parsley", None, "5"), optional=True)]})
    usually(client, made, 1, usual, "usual")
    head = edit(client, red, title="Red sauce")
    chosen = {**plan_view(client, made)["selections"], **picked(made, 0, 1)}
    saved = save_plan(client, made, "2", selections=chosen,
                      component_choices=linked(dish_of(made), head, client)["component_choices"])
    usually(client, made, 1, later, "later")
    shown = plan_view(client, made)
    started = cook_session(client, [as_dish(shown, made)])
    dish, = opened(client, started["id"])["snapshot"]["dishes"]
    assert dish["scale"] == "2" and saved["scale"] == "2"
    picked_oil, parsley = dish["requirements"]
    assert (picked_oil["food"], picked_oil["amount"]["value"], picked_oil["explicit"]) == ("olive oil", "100", True)
    assert parsley["included"] == (usual == "include") == shown["requirements"][1]["included"]
    batch, = dish["batches"]
    assert (batch["revision_id"], batch["needed"]) == (head["revision_id"], "400")
    assert [(r["id"], r["food"], r["amount"], r["included"]) for r in dish["requirements"]] == [
        (r["id"], r["food"], r["amount"], r["included"]) for r in shown["requirements"]]


def test_colliding_scopes_are_refused(platform):
    client = platform.register()
    red, dinner = pasta(client)
    dishes = [dish_of(dinner, id="pasta"), dish_of(red, id="sauce")]
    batch = client.post("/api/meals/preview", json={"multiplier": "1", "dishes": dishes}).json()[
        "plan"]["dishes"][0]["batches"][0]["batch_id"]
    body = previewed(client, [dishes[0], {**dishes[1], "id": batch}])
    before = everything(platform)
    refused(client, body, 422, "invalid_request")
    assert everything(platform) == before


# Retries, races and refusals


def test_replies_replay_after_later_changes(platform):
    client = platform.register()
    made = mash(client)
    body = previewed(client, [dish_of(made, id="mash")])
    discard_success(lambda: send(client, "start", body))
    identity = client.get(URL).json()["cook_sessions"][0]["id"]
    edit(client, made, title="Better mash")
    replay = send(client, "start", body)
    assert (replay.status_code, replay.json()["id"], replay.json()["version"]) == (201, identity, 1)
    assert len(client.get(URL).json()["cook_sessions"]) == 1

    first = ("mash", "step", step(made))
    checked = check(client, identity, 1, first, operation="tick")
    assert checked.json()["version"] == 2
    assert check(client, identity, 2, first, operation="untick", checked=False).json()["version"] == 3
    closed = abandon(client, identity, 3)
    assert closed.json() == {"id": identity, "version": 4, "state": "abandoned", "checks": [], "checks_version": 3,
                             "paused_at": None, "timers": [], "cook_records": [], "schedule_version": None,
                       "guidance": "self_paced", "task_progress": []}
    after = everything(platform)
    assert check(client, identity, 1, first, operation="tick").json() == checked.json()
    assert abandon(client, identity, 3).json() == closed.json()
    assert send(client, "start", body).json() == replay.json()
    assert everything(platform) == after


def test_two_devices_start_once(platform):
    a, body = platform.register(), None
    b = platform.login()
    body = previewed(a, [dish_of(mash(a), id="mash")])
    first, second = race_writes(platform.app.state.engine, lambda: send(a, "same", body), lambda: send(b, "same", body))
    assert first.status_code == second.status_code == 201 and first.json() == second.json()
    assert len(a.get(URL).json()["cook_sessions"]) == 1


def test_two_starts_make_two_cook_sessions(platform):
    a = platform.register()
    b = member(platform)
    body = previewed(a, [dish_of(mash(a), id="mash"), dish_of(mash(a, "Greens"), id="greens")])
    first, second = race_writes(platform.app.state.engine, lambda: send(a, "one", body), lambda: send(b, "two", body))
    assert first.status_code == second.status_code == 201
    listed = b.get(URL).json()["cook_sessions"]
    assert {entry["id"]: entry["started_by"] for entry in listed} == {first.json()["id"]: "alice", second.json()["id"]: "mia"}
    for entry in listed:
        assert (entry["meal_name"], entry["dish_titles"], entry["version"]) == (None, ["Mash", "Greens"], 1)
        assert entry["started_at"].endswith("+00:00")
    # Nothing one cook does reaches the other cook session.
    assert abandon(a, first.json()["id"], 1).status_code == 200
    assert [entry["id"] for entry in a.get(URL).json()["cook_sessions"]] == [second.json()["id"]]


@pytest.mark.parametrize("write", ["start", "check", "abandon"])
def test_failed_writes_leave_nothing(platform, write):
    client = platform.register()
    made = mash(client)
    body = previewed(client, [dish_of(made, id="mash")])
    identity = send(client, "running", body).json()["id"]
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        if write == "start":
            send(client, "failed", body)
        elif write == "check":
            check(client, identity, 1, ("mash", "step", step(made)), ("mash", "ingredient", ingredient(made)))
        else:
            abandon(client, identity, 1)
    assert everything(platform) == before


def test_cook_sessions_stay_in_their_household(platform):
    client, stranger, guest = platform.register(), platform.register("bob"), platform.client()
    made = mash(client)
    saved = meal(client, [dish_of(made)])
    body = previewed(client, saved["dishes"], saved["multiplier"], meal_id=saved["id"], version=1)
    identity = send(client, "start", body).json()["id"]
    before = everything(platform)
    dish = saved["dishes"][0]["id"]
    for who, status in ((stranger, 404), (guest, 401)):
        assert who.get(f"{URL}/{identity}").status_code == status
        assert check(who, identity, 1, (dish, "step", step(made))).status_code == status
        assert abandon(who, identity, 1).status_code == status
        assert send(who, "start", body).status_code == status
        assert send(who, "one-off", {"multiplier": "1", "dishes": body["dishes"],
                                     "preview_digest": body["preview_digest"]}).status_code == status
    assert guest.get(URL).status_code == 401
    assert stranger.get(URL).json()["cook_sessions"] == []
    assert everything(platform) == before


def test_a_second_member_shares_the_cook_session(platform):
    client = platform.register()
    made = mash(client)
    identity = cook_session(client, [dish_of(made, id="mash")])["id"]
    other = member(platform)
    assert opened(other, identity)["started_by"] == "alice"
    assert check(other, identity, 1, ("mash", "step", step(made))).status_code == 200
    assert opened(client, identity)["checks"] == as_checks(("mash", "step", step(made)))
    assert abandon(other, identity, 2).status_code == 200
    assert client.get(URL).json()["cook_sessions"] == []


# The frozen contract


def test_the_snapshot_copies_the_previewed_plan(platform):
    client = platform.register()
    quantity_mode(client, BUTTER)
    count(client, BUTTER, "60")
    red, dinner = pasta(client)
    saved = meal(client, [(dinner, "1"), (mash(client), "3"), dish_of(red, included=False)], multiplier="2")
    body = {"multiplier": "2", "dishes": saved["dishes"], "meal_id": saved["id"], "version": 1}
    shown = client.post("/api/meals/preview", json=body).json()
    identity = send(client, "start", {**body, "preview_digest": shown["preview_digest"]}).json()["id"]
    snapshot = opened(client, identity)["snapshot"]
    plan = shown["plan"]
    first, second, _ = (dish["id"] for dish in saved["dishes"])
    batch = plan["dishes"][0]["batches"][0]
    assert snapshot == {
        "schema_version": 1, "preview_digest": shown["preview_digest"], "multiplier": "2",
        "meal": {"id": saved["id"], "version": 1, "name": "Steak dinner"},
        "scopes": [
            {"scope_id": first, "dish_id": first, "batch_id": None, "recipe_id": dinner["id"],
             "revision_id": dinner["revision_id"], "title": "Pasta"},
            {"scope_id": batch["batch_id"], "dish_id": first, "batch_id": batch["batch_id"], "recipe_id": red["id"],
             "revision_id": red["revision_id"], "title": "Sauce"},
            {"scope_id": second, "dish_id": second, "batch_id": None, "recipe_id": saved["dishes"][1]["recipe_id"],
             "revision_id": saved["dishes"][1]["revision_id"], "title": "Mash"}],
        **{name: plan[name] for name in ("dishes", "rows", "warnings", "expansion")}}
    assert all("deduction_resources" in row and "deduction_priority" in row for row in snapshot["rows"])
    # Progress never touches it.
    assert check(client, identity, 1, (second, "step", snapshot["dishes"][1]["steps"][0]["id"])).status_code == 200
    assert opened(client, identity)["snapshot"] == snapshot
    assert abandon(client, identity, 2).status_code == 200
    assert opened(client, identity)["snapshot"] == snapshot


def test_later_changes_leave_the_snapshot(platform):
    a, b = platform.register(), None
    b = platform.login()
    red, dinner = pasta(a)
    made = mash(a)
    chosen = {requirement(made, 0)["id"]: {"choice_id": requirement(made, 0)["choices"][0]["id"], "explicit": True,
                                           "substitute": "margarine"}}
    saved = meal(a, [dish_of(dinner), dish_of(made, "3", selections=chosen)], multiplier="1")
    body = previewed(a, saved["dishes"], "1", meal_id=saved["id"], version=1)
    identity = send(a, "start", body).json()["id"]
    before = opened(b, identity)["snapshot"]
    graph = before["dishes"][1]["document"]["engineering"]
    assert [action.get("equipment") for action in graph["actions"]] == ["Small pan", None]
    assert [(x.get("active_minutes"), x.get("passive_minutes")) for x in graph["actions"]] == [("5", None), (None, "10")]
    assert before["dishes"][1]["scale"] == "3" and before["dishes"][1]["requirements"][0]["food"] == "margarine"

    actions = [{**graph["actions"][0], "equipment": "Microwave", "active_minutes": "1"},
               {**graph["actions"][1], "passive_minutes": "60"}]
    edit(a, made, "rewrite", steps=[{**made["document"]["steps"][0], "text": "Burn it."}, made["document"]["steps"][1]],
         ingredients=[made["document"]["ingredients"][0], made["document"]["ingredients"][1]],
         engineering={**graph, "actions": actions})
    assert put(a, saved, "smaller", multiplier="1/2", dishes=[{**saved["dishes"][1], "factor": "1/2"}]).status_code == 200
    head = edit(a, red, "sauce", title="Another sauce")
    archive(a, head)

    after = opened(b, identity)["snapshot"]
    assert after == before
    assert after["dishes"][1]["document"]["steps"][0]["text"] == "Melt it slowly."
    batch, = after["dishes"][0]["batches"]
    assert (batch["title"], batch["revision_id"], batch["paths"]) == (
        "Sauce", red["revision_id"], [[dinner["document"]["components"][0]["id"]]])
    assert batch["document"]["steps"][0]["text"] == "Stir until smooth."
    # The sauce is archived and changed, and cooking goes on with the pinned one.
    assert check(b, identity, 1, (batch["batch_id"], "step", batch["document"]["steps"][0]["id"])).status_code == 200


def test_cook_sessions_survive_restart_and_restore(tmp_path):
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path) as instance:
        client = instance.register()
        red, dinner = pasta(client)
        identity = cook_session(client, [dish_of(dinner, id="pasta")])["id"]
        line_ = ("pasta", "step", step(dinner))
        assert check(client, identity, 1, line_).status_code == 200
        before = opened(client, identity)
        tables = ("cook_sessions", "cook_session_pins", "cook_session_checks")
        kept = {name: rows(instance, f"SELECT * FROM {name} ORDER BY 1, 2, 3") for name in tables}
        assert [len(kept[name]) for name in tables] == [1, 2, 1]
    restore_backup(path, restored)
    for file in (path, restored):
        with installation(file) as instance:
            client = instance.login()
            assert {**opened(client, identity), "read_at": before["read_at"]} == before
            assert before["checks"] == as_checks(line_)
            assert {name: rows(instance, f"SELECT * FROM {name} ORDER BY 1, 2, 3") for name in tables} == kept
            archive(client, red)
            assert removal(client, red)["dependent_cook_session_count"] == 1
            assert check(client, identity, 2, line_, checked=False).json()["checks"] == []


# Checks and closing


def test_checks_need_the_current_version(platform):
    client = platform.register()
    made = mash(client)
    identity = cook_session(client, [dish_of(made, id="mash")])["id"]
    first, second = ("mash", "step", step(made)), ("mash", "ingredient", ingredient(made))
    done = check(client, identity, 1, first, second)
    assert done.status_code == 200
    assert done.json() == {"id": identity, "state": "active", "version": 2, "checks": as_checks(first, second),
                           "checks_version": 2, "paused_at": None, "timers": [], "cook_records": [], "schedule_version": None,
                       "guidance": "self_paced", "task_progress": []}
    before = everything(platform)
    stale = check(client, identity, 1, first, checked=False)
    detail = stale.json()["detail"]
    assert (stale.status_code, detail["code"], detail["version"]) == (409, "cook_session_changed", 2)
    assert detail["checks"] == as_checks(first, second)
    late = abandon(client, identity, 1)
    assert (late.status_code, late.json()["detail"]["code"]) == (409, "cook_session_changed")
    assert everything(platform) == before
    # The same change against what the server has now goes through.
    again = check(client, identity, 2, first, checked=False)
    assert (again.json()["version"], again.json()["checks"]) == (3, as_checks(second))
    assert opened(client, identity)["checks"] == as_checks(second)


def test_two_devices_race_one_version(platform):
    a = platform.register()
    b = platform.login()
    made = mash(a)
    identity = cook_session(a, [dish_of(made, id="mash")])["id"]
    lines = ("mash", "step", step(made)), ("mash", "step", step(made, 1))
    replies = race_writes(platform.app.state.engine, lambda: check(a, identity, 1, lines[0]),
                          lambda: check(b, identity, 1, lines[1]))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    won = next(index for index, reply in enumerate(replies) if reply.status_code == 200)
    detail = replies[1 - won].json()["detail"]
    assert (detail["code"], detail["version"], detail["checks"]) == ("cook_session_changed", 2, as_checks(lines[won]))
    assert replies[won].json()["version"] == 2
    # Both devices then work on, and the cook leaves without anything being deducted.
    assert check((b, a)[won], identity, 2, lines[1 - won]).json()["checks"] == as_checks(*lines)
    assert abandon(a, identity, 3).json()["state"] == "abandoned"
    assert check(b, identity, 3, lines[0], checked=False).json()["detail"]["code"] == "already_closed"
    assert rows(platform, "SELECT * FROM stock_balances") == rows(platform, "SELECT * FROM cook_records") == []


def test_repeated_lines_are_checked_apart(platform):
    client = platform.register()
    red, dinner = pasta(client)
    identity = cook_session(client, [dish_of(dinner, id="pasta"), dish_of(red, id="one"), dish_of(red, id="two")])["id"]
    scopes = opened(client, identity)["snapshot"]["scopes"]
    batch, = [scope["scope_id"] for scope in scopes if scope["batch_id"]]
    assert {scope["scope_id"] for scope in scopes} == {"pasta", "one", "two", batch}
    tomatoes, stir = ingredient(red), step(red)
    assert check(client, identity, 1, ("one", "ingredient", tomatoes)).json()["checks"] == as_checks(
        ("one", "ingredient", tomatoes))
    only_batch = check(client, identity, 2, (batch, "step", stir)).json()["checks"]
    assert only_batch == as_checks(("one", "ingredient", tomatoes), (batch, "step", stir))


def test_invalid_checks_change_nothing(platform):
    client = platform.register()
    red, dinner = pasta(client)
    made = mash(client)
    started = cook_session(client, [dish_of(dinner, id="pasta"), dish_of(made, id="mash")])
    identity, good = started["id"], ("mash", "step", step(made))
    before = everything(platform)
    foreign = [("pasta", "step", step(made)), ("mash", "ingredient", step(made)), ("other", "step", step(made)),
               ("mash", "step", "none"), ("pasta", "step", step(red))]
    for wrong in foreign:
        assert check(client, identity, 1, good, wrong).status_code == 422, wrong
    item = {"scope_id": "mash", "kind": "step", "line_id": step(made), "checked": True}
    for checks in ([], [item, item], [item, {**item, "checked": False}], [{**item, "kind": "action"}],
                   [{**item, "checked": None}], [{**item, "checked": "yes"}]):
        response = client.patch(f"{URL}/{identity}", json={"operation_id": "x", "version": 1, "checks": checks})
        assert response.status_code == 422, checks
    body = previewed(client, [dish_of(made, id="mash")])
    for changes in ({"preview_digest": None}, {"preview_digest": ""}, {"dishes": [dish_of(made)]}, {"version": 1}):
        assert send(client, "bad", {**body, **changes}).status_code == 422, changes
    assert send(client, "bad", {name: body[name] for name in ("multiplier", "dishes")}).status_code == 422
    assert everything(platform) == before


def test_an_abandoned_cook_session_stays_closed(platform):
    client = platform.register()
    made = mash(client)
    kept = cook_session(client, [dish_of(made, id="mash")], "kept")["id"]
    identity = cook_session(client, [dish_of(made, id="mash")])["id"]
    assert sorted(entry["id"] for entry in client.get(URL).json()["cook_sessions"]) == sorted([kept, identity])
    assert abandon(client, identity, 1).status_code == 200
    before = everything(platform)
    for version in (1, 2, 9):
        again = abandon(client, identity, version, f"again-{version}")
        late = check(client, identity, version, ("mash", "step", step(made)))
        assert [(r.status_code, r.json()["detail"]["code"]) for r in (again, late)] == [(409, "already_closed")] * 2
    assert everything(platform) == before
    assert [entry["id"] for entry in client.get(URL).json()["cook_sessions"]] == [kept]
    assert opened(client, identity)["state"] == "abandoned"


def test_a_cook_session_writes_nothing_else(platform):
    client = platform.register()
    quantity_mode(client, BUTTER)
    count(client, BUTTER, "500")
    made = mash(client)
    body = previewed(client, [dish_of(made, id="mash")])
    before = everything(platform)
    identity = send(client, "start", body).json()["id"]
    assert check(client, identity, 1, ("mash", "step", step(made))).status_code == 200
    assert abandon(client, identity, 2).status_code == 200
    after = everything(platform)
    changed = {name for name in after if after[name] != before[name]}
    # No stock, cook record or observation among them.
    assert changed == {"cook_sessions", "cook_session_pins", "cook_session_checks", "operations"}


def test_the_cooking_plan_checklist_is_untouched(platform):
    client = platform.register()
    made = mash(client)
    saved = save_plan(client, made, checked=["step:" + step(made)])
    identity = cook_session(client, [as_dish(saved, made)])["id"]
    assert opened(client, identity)["checks"] == []
    assert check(client, identity, 1, ("plan", "step", step(made, 1))).status_code == 200
    assert abandon(client, identity, 2).status_code == 200
    shown = plan_view(client, made)
    assert (shown["checked"], shown["version"]) == (["step:" + step(made)], saved["version"])
    body = {"operation_id": "short", "base_revision": shown["revision_id"], "version": shown["version"], "scale": "1",
            "selections": {}, "component_choices": []}
    missing = client.put(plan_url(made), json=body)
    assert missing.status_code == 422 and missing.json()["detail"]["fields"][0]["field"] == "checked"


# Removal


def test_active_cook_sessions_block_removal(platform):
    client = platform.register()
    red, dinner = pasta(client)
    soup = recipe(client, "soup", {"title": "Soup"})
    archive(client, soup)
    earlier = removal(client, soup)
    assert "dependent_cook_session_count" not in earlier
    archive(client, soup, "unarchive")
    identity = cook_session(client, [dish_of(dinner, id="pasta"), dish_of(soup, id="soup")])["id"]
    again = client.post(f"/api/recipes/{soup['id']}/archive", json={
        "operation_id": "again", "base_revision": soup["revision_id"]})
    assert again.status_code == 200
    # Started after the preview, and found when the removal commits.
    assert purge(client, soup, earlier["preview_digest"], "late").status_code == 409
    for made in (soup, dinner, red):
        assert removal(client, made)["dependent_cook_session_count"] == 1
    seen = removal(client, soup)
    assert seen["blocked_reason"] == "Abandon the cook sessions that use this recipe before permanent removal"
    assert purge(client, soup, seen["preview_digest"], "blocked").status_code == 409
    assert client.get(f"/api/recipes/{soup['id']}").status_code == 200
    assert abandon(client, identity, 1).status_code == 200
    freed = removal(client, soup)
    assert "dependent_cook_session_count" not in freed and freed["abandoned_cook_session_count"] == 1
    assert purge(client, soup, freed["preview_digest"], "freed").status_code == 200


def test_removal_erases_abandoned_cook_sessions(platform):
    client = platform.register()
    soup, bread = (recipe(client, title, {"title": title, "steps": [{"text": "Cook."}]}) for title in ("Soup", "Bread"))
    body = previewed(client, [dish_of(soup, id="soup"), dish_of(bread, id="bread")])
    identity = send(client, "start", body).json()["id"]
    line_ = ("bread", "step", step(bread))
    assert check(client, identity, 1, line_, operation="tick").status_code == 200
    assert abandon(client, identity, 2).status_code == 200
    unrelated = cook_session(client, [dish_of(bread, id="bread")], "bread")["id"]
    archive(client, soup)
    assert purge(client, soup, removal(client, soup)["preview_digest"], "gone").status_code == 200
    assert client.get(f"{URL}/{identity}").status_code == 404
    assert [reply.status_code for reply in (send(client, "start", body), check(client, identity, 1, line_, operation="tick"),
                                            abandon(client, identity, 2))] == [410, 410, 410]
    assert rows(platform, "SELECT COUNT(*) FROM cook_session_checks") == [(0,)]
    assert opened(client, unrelated)["state"] == "active"
    assert "Soup" not in "".join(everything(platform)["cook_sessions"])
