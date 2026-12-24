"""Deleting a saved meal through the public API: what goes, what stays and when it is refused."""
import json

import pytest

from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write, meal, platform,
                                     race_writes)
from tests.test_platform_e04c import count
from tests.test_platform_e05a import archive, everything, purge, put, removal, rows, view
from tests.test_platform_e05b import BUTTER, butter, cook, steak_dinner
from tests.test_platform_e05c import balance, code, lists, member, named, pack, receive, save, shop, shown
from tests.test_platform_e07a import abandon, opened
from tests.test_platform_e08a1b import put as schedule
from tests.test_platform_e09a import RECORDS
from tests.test_platform_e09b import Kitchen, done, review, split


def delete(client, saved, operation="delete", **changes):
    return client.request("DELETE", f"/api/meals/{saved['id']}", json={
        "operation_id": operation, "version": saved["version"], **changes})


def start(client, saved, operation="cook"):
    """Start cooking a saved meal as it is now."""
    return cook_session(client, saved["dishes"], operation, multiplier=saved["multiplier"], meal_id=saved["id"],
                        version=saved["version"])


def toast(client, name="Toast night"):
    return meal(client, [dish_of(cook(client, "Toast", butter("10")))], name=name, multiplier="1")


def test_a_deleted_meal_is_gone_for_the_household(platform):
    client = platform.register()
    saved = toast(client)
    other = meal(client, [{**saved["dishes"][0], "id": None}], "other", "Other")
    kept = view(client, other["id"])

    response = delete(client, saved)

    assert (response.status_code, response.json()) == (200, {"id": saved["id"], "deleted": True, "planned_meal_count": 0})
    second = platform.login()
    assert [each["id"] for each in second.get("/api/meals").json()["meals"]] == [other["id"]]
    assert view(second, other["id"]) == kept
    for late in (second.get(f"/api/meals/{saved['id']}"), put(second, saved, "late"), delete(second, saved, "again")):
        assert code(late, 404) == "not_found"
    assert rows(platform, "SELECT DISTINCT meal_id FROM meal_dishes") == [(other["id"],)]


def test_a_retry_deletes_once(platform):
    client = platform.register()
    made = cook(client, "Toast", butter("10"))
    body = {"operation_id": "meal", "name": "Toast night", "multiplier": "1", "dishes": [dish_of(made)]}
    saved = client.post("/api/meals", json=body).json()
    saved = put(client, saved, "rename", name="Breakfast").json()
    discard_success(lambda: delete(client, saved))
    before = everything(platform)
    assert delete(client, saved).json() == {"id": saved["id"], "deleted": True, "planned_meal_count": 0}
    assert code(delete(client, {**saved, "version": 1})) == "key_reused"
    # A late retry of an earlier save must not say that the meal is still there.
    assert code(client.post("/api/meals", json=body), 410) == "removed"
    assert code(put(client, {**saved, "version": 1}, "rename", name="Breakfast"), 410) == "removed"
    assert everything(platform) == before
    last = json.loads(rows(platform, "SELECT envelope FROM observations ORDER BY rowid DESC LIMIT 1")[0][0])
    assert (last["action"], last["source"], last["result"], last["choice"]) == (
        "meal.deleted", saved["id"], "deleted", "deliberate")


def test_a_meal_saved_on_another_device_is_not_deleted(platform):
    client = platform.register()
    saved = toast(client)
    second = platform.login()
    assert put(second, saved, "rename", name="Breakfast").status_code == 200
    before = everything(platform)
    stale = delete(client, saved)
    assert code(stale) == "meal_changed" and stale.json()["detail"]["version"] == 2
    assert everything(platform) == before


def test_only_the_household_deletes_its_meal(platform):
    client, bob, guest = platform.register(), platform.register("bob"), platform.client()
    saved = toast(client)
    before = everything(platform)
    assert code(delete(bob, saved), 404) == "not_found"
    assert delete(guest, saved).status_code == 401
    assert everything(platform) == before
    assert delete(member(platform), saved).status_code == 200


def test_two_devices_delete_once(platform):
    client = platform.register()
    saved, second = toast(client), platform.login()
    left, right = race_writes(platform.app.state.engine, lambda: delete(client, saved, "left"),
                              lambda: delete(second, saved, "right"))
    assert sorted((left.status_code, right.status_code)) == [200, 404]


def test_a_failed_delete_leaves_the_meal(platform):
    client = platform.register()
    saved = toast(client)
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        delete(client, saved)
    assert everything(platform) == before


def test_active_cooking_refuses_the_delete(platform):
    client = platform.register()
    saved, mia = toast(client), member(platform)
    first = start(client, saved)
    renamed = put(client, saved, "rename", name="Breakfast").json()
    second = start(mia, renamed, "mia")
    paused = client.post(f"/api/cook-sessions/{first['id']}/pause", json={"operation_id": "pause", "version": 1})
    assert paused.status_code == 200
    before = everything(platform)

    refused = delete(client, renamed)

    # Each is named as the list of cook sessions names it.
    assert code(refused) == "blocked"
    assert refused.json()["detail"]["message"] == (
        "Finish or abandon cooking before you delete this meal: "
        "“Toast night” started by alice, “Breakfast” started by mia.")
    assert everything(platform) == before
    assert abandon(client, first["id"], 2).status_code == 200
    assert code(delete(client, renamed)) == "blocked"
    done(mia, second, review(mia, second), deduct=False)
    closed = [opened(client, each["id"]) for each in (first, second)]
    assert delete(client, renamed).status_code == 200
    again = [opened(client, each["id"]) for each in (first, second)]
    assert [{**each, "read_at": None} for each in again] == [{**each, "read_at": None} for each in closed]
    assert [each["state"] for each in again] == ["abandoned", "completed"]


def test_cooking_something_else_does_not_refuse_the_delete(platform):
    client = platform.register()
    saved = toast(client)
    other = meal(client, [{**saved["dishes"][0], "id": None}], "other", "Other", "1")
    start(client, other)
    # The same dish, not started from any saved meal.
    cook_session(client, saved["dishes"], "one-off")
    assert delete(client, saved).status_code == 200


def test_the_grocery_list_outlives_its_meal(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    saved = meal(client, steak_dinner(client), multiplier="1")
    found = shop(client, saved["dishes"], meal_id=saved["id"], version=1, name="Steak dinner")
    listed = lists(client, "?kind=meal")

    assert delete(client, saved).status_code == 200

    assert shown(client, found["id"]) == found and lists(client, "?kind=meal") == listed
    packed = save(client, found, pack(found, named(found, "butter")))
    assert packed.status_code == 200, packed.text
    assert receive(client, packed.json(), named(packed.json(), "butter"), packages=1).status_code == 200
    assert balance(client) == "350"


def test_what_was_cooked_outlives_its_meal(platform):
    """A dated cook session, its record, its stock changes and its leftovers."""
    client = platform.register()
    pizza = Kitchen(client)
    saved = meal(client, [{**pizza.dishes[0], "id": None}], name="Pizza night", multiplier="1")
    session = start(client, saved, "pizza night")
    assert schedule(client, session["id"], 1).status_code == 200
    batch, = [each["scope_id"] for each in opened(client, session["id"])["snapshot"]["scopes"] if each["batch_id"]]
    record = done(client, session, review(client, session, version=2),
                  split(batch, credit={"food_id": pizza.food}), version=2)["cook_record"]

    def history():
        return (client.get(f"{RECORDS}/{record['id']}").json(), client.get(RECORDS).json(),
                client.get(f"{RECORDS}?recipe_id={pizza.pizza['id']}").json(),
                {**opened(client, session["id"]), "read_at": None}, client.get("/api/stock?view=all").json(), pizza.stock())
    seen, before = history(), everything(platform)
    assert seen[0] == record and seen[3]["schedule"] and pizza.stock() == ("300", "600")

    assert delete(client, saved).status_code == 200

    assert history() == seen
    after = everything(platform)
    assert {name for name in after if after[name] != before[name]} == {
        "meals", "meal_dishes", "operations", "observations", "learning_observation_order", "sqlite_sequence"}


def test_deleting_a_meal_frees_its_recipe(platform):
    client = platform.register()
    saved = toast(client)
    made = client.get(f"/api/recipes/{saved['dishes'][0]['recipe_id']}").json()
    archive(client, made)
    earlier = removal(client, made)
    assert earlier["dependent_meals"] == [{"id": saved["id"], "name": "Toast night"}]
    assert delete(client, saved).status_code == 200
    assert code(purge(client, made, earlier["preview_digest"], "stale")) == "preview_changed"
    seen = removal(client, made)
    assert "dependent_meals" not in seen and seen["blocked_reason"] is None
    assert purge(client, made, seen["preview_digest"], "purge").status_code == 200
