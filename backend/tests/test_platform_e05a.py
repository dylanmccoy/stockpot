"""E05A: named and one-off meals through the public API."""
import sqlite3

import pytest

from tests.platform_fixtures import (dish_of, discard_success, fail_after_write, installation, meal, platform,
                                     race_writes, recipe, restore_backup)
from tests.platform_fixtures import purge_preview


def sauce_document():
    return {"title": "Sauce", "ingredients": [{"text": "30 g butter or oil", "interpretation": {"requirements": [
        {"choices": [{"food": "butter", "amount": {"value": "30", "unit": "g"}},
                     {"food": "oil", "amount": {"value": "30", "unit": "g"}}]}]}}]}


def chose_oil(sauce):
    requirement = sauce["document"]["ingredients"][0]["interpretation"]["requirements"][0]
    return {requirement["id"]: {"choice_id": requirement["choices"][1]["id"], "explicit": True}}


def cook(client, key, title, **document):
    return recipe(client, key, {"title": title, **document})


def dinner(client):
    steak = cook(client, "steak", "Steak")
    mash = cook(client, "mash", "Mash", steps=[{"text": "Mash the potatoes"}])
    asparagus = cook(client, "asparagus", "Asparagus")
    sauce = recipe(client, "sauce", sauce_document())
    return [dish_of(steak), dish_of(mash, "1.5"), dish_of(asparagus), dish_of(sauce, selections=chose_oil(sauce))], sauce


def view(client, identity):
    response = client.get(f"/api/meals/{identity}")
    assert response.status_code == 200, response.text
    return response.json()


def body_of(saved, **changes):
    return {"version": saved["version"], "name": saved["name"], "multiplier": saved["multiplier"],
            "dishes": saved["dishes"], **changes}


def put(client, saved, operation, **changes):
    return client.put(f"/api/meals/{saved['id']}", json={"operation_id": operation, **body_of(saved, **changes)})


def review(client, dishes, multiplier="1"):
    response = client.post("/api/meals/review", json={"multiplier": multiplier, "dishes": dishes})
    assert response.status_code == 200, response.text
    return response.json()


def rows(platform, sql):
    with sqlite3.connect(platform.path) as db:
        return db.execute(sql).fetchall()


def everything(platform):
    with sqlite3.connect(platform.path) as db:
        names = [n for n, in db.execute("SELECT name FROM pragma_table_list WHERE schema='main' AND type<>'shadow' AND name<>'sqlite_schema'")]
        return {name: sorted(map(repr, db.execute(f'SELECT * FROM "{name}"'))) for name in names}


def archive(client, target, operation="archive"):
    response = client.post(f"/api/recipes/{target['id']}/{operation}",
                           json={"operation_id": operation + target["id"], "base_revision": target["revision_id"]})
    assert response.status_code == 200, response.text


def edit(client, target, operation="edit", **changes):
    response = client.put(f"/api/recipes/{target['id']}", json={
        "operation_id": operation, "base_revision": target["revision_id"],
        "document": {**target["document"], **changes}})
    assert response.status_code == 200, response.text
    return response.json()


def test_named_dinner_reopens_on_another_device(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    saved = meal(a, dishes)
    assert saved["version"] == 1
    b = platform.login()
    assert b.get("/api/meals").json()["meals"] == [{"id": saved["id"], "version": 1, "name": "Steak dinner", "dish_count": 4}]
    seen = view(b, saved["id"])
    assert [d["current"]["title"] for d in seen["dishes"]] == ["Steak", "Mash", "Asparagus", "Sauce"]
    assert [d["effective_factor"] for d in seen["dishes"]] == ["2", "3", "2", "2"]
    assert [d["id"] for d in seen["dishes"]] == [d["id"] for d in saved["dishes"]]
    sauce = seen["dishes"][3]
    assert sauce["requirements"][0]["original"] == "30 g butter or oil"
    assert [c["food"] for c in sauce["requirements"][0]["choices"]] == ["butter", "oil"]
    chosen = next(iter(sauce["selections"].values()))
    assert chosen["choice_id"] == sauce["requirements"][0]["choices"][1]["id"]
    assert seen["ready"] is True
    assert seen["dishes"][1]["requirements"] == []


def test_another_member_of_the_household_can_save(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    saved = meal(a, dishes)
    other = platform.register("mia")
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE users SET household_id=(SELECT household_id FROM users WHERE username='alice') WHERE username='mia'")
    assert view(other, saved["id"])["ready"]
    assert put(other, saved, "rename", name="Sunday").status_code == 200


def test_lost_save_replays_one_meal(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    body = {"operation_id": "once", "name": "Steak dinner", "multiplier": "2", "dishes": dishes}
    discard_success(lambda: a.post("/api/meals", json=body))
    first = a.post("/api/meals", json=body)
    assert first.status_code == 201
    assert put(a, first.json(), "rename", name="Later").status_code == 200
    assert a.post("/api/meals", json=body).json() == first.json()
    assert len(a.get("/api/meals").json()["meals"]) == 1
    assert a.post("/api/meals", json={**body, "multiplier": "3"}).status_code == 409


def test_repeated_recipe_has_distinct_dishes(platform):
    a = platform.register()
    mash = cook(a, "mash", "Mash")
    saved = meal(a, [(mash, "1"), (mash, "2")])
    ids = [d["id"] for d in saved["dishes"]]
    assert len(set(ids)) == 2
    moved = put(a, saved, "swap", dishes=saved["dishes"][::-1]).json()
    assert [d["id"] for d in moved["dishes"]] == ids[::-1]


def test_save_as_creates_a_second_meal(platform):
    a = platform.register()
    mash = cook(a, "mash", "Mash")
    first = meal(a, [(mash,)])
    second = meal(a, [{**first["dishes"][0], "id": None}], "copy", name="Copy")
    assert second["id"] != first["id"] and second["dishes"][0]["id"] != first["dishes"][0]["id"]
    assert [m["name"] for m in a.get("/api/meals").json()["meals"]] == ["Copy", "Steak dinner"]
    # A new meal cannot claim an existing dish.
    refused = a.post("/api/meals", json={"operation_id": "claim", "name": "x", "dishes": first["dishes"]})
    assert refused.status_code == 422


INVALID_PLANS = [
    {"name": "   "}, {"name": "x" * 301}, {"multiplier": "0"}, {"multiplier": "-1"}, {"multiplier": "1001"},
    {"dishes": []}, {"factor": "0"}, {"factor": "-2"}, {"factor": "nan"}, {"factor": "600"}, {"included": False},
    {"id": "foreign"}, {"duplicate": True}, {"selections": {"nope": {"choice_id": "x"}}}, {"many": True},
]


def test_invalid_plans_change_nothing(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    saved = meal(a, dishes)
    before = everything(platform)
    for changes in INVALID_PLANS:
        changed = [dict(d) for d in saved["dishes"]]
        top = {k: changes[k] for k in ("name", "multiplier", "dishes") if k in changes}
        if "factor" in changes or "selections" in changes or "id" in changes:
            changed[0].update(changes)
        if "included" in changes:
            changed = [{**d, "included": False} for d in changed]
        if "duplicate" in changes:
            changed[1]["id"] = changed[0]["id"]
        if "many" in changes:
            changed = [{**changed[0], "id": None}] * 51
        body = {**body_of(saved, dishes=changed), **top}
        response = a.put(f"/api/meals/{saved['id']}", json={"operation_id": "bad", **body})
        assert response.status_code == 422, (changes, response.text)
        response = a.post("/api/meals", json={"operation_id": "bad-create",
                          **{k: v for k, v in body.items() if k != "version"}})
        assert response.status_code == 422, (changes, response.text)
        assert everything(platform) == before, changes


def test_a_meal_needs_an_included_dish(platform):
    a = platform.register()
    mash = cook(a, "mash", "Mash")
    assert review(a, [])["ready"] is False
    assert review(a, [dish_of(mash, included=False)])["ready"] is False


def test_meals_stay_in_their_household(platform):
    a, b = platform.register(), platform.register("bob")
    dishes, sauce = dinner(a)
    saved = meal(a, dishes)
    assert b.get("/api/meals").json()["meals"] == []
    assert b.get(f"/api/meals/{saved['id']}").status_code == 404
    assert put(b, saved, "take").status_code == 404
    mine = cook(b, "mine", "Mine")
    for bad in (dishes[0], dish_of(mine, revision_id=sauce["revision_id"]),
                dish_of(mine, recipe_id="unknown")):
        response = b.post("/api/meals", json={"operation_id": "foreign" + str(len(bad["recipe_id"])) + bad["revision_id"],
                                             "name": "Theirs", "dishes": [bad]})
        assert response.status_code == 404, response.text
    seen = review(b, [dishes[0]])["dishes"][0]
    assert seen["flags"] == ["missing"] and seen["reviewed"] is None and seen["current"] is None
    assert seen["requirements"] == []
    foreign = a.post("/api/catalog/foods", json={"operation_id": "food", "name": "Secret fat", "form": ""}).json()
    theirs = recipe(b, "their-sauce", sauce_document())
    selection = {key: {**value, "stock_food_id": foreign["id"]} for key, value in chose_oil(theirs).items()}
    bad = dish_of(theirs, selections=selection)
    assert b.post("/api/meals", json={"operation_id": "stock", "name": "x", "dishes": [bad]}).status_code == 404
    assert b.post("/api/meals/review", json={"dishes": [bad]}).status_code == 404
    signed_out = platform.client()
    assert signed_out.get("/api/meals").status_code == 401
    assert signed_out.get(f"/api/meals/{saved['id']}").status_code == 401
    assert signed_out.post("/api/meals/review", json={"dishes": []}).status_code == 401
    assert put(signed_out, saved, "out").status_code == 401


def test_review_writes_nothing(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    saved = meal(a, dishes)
    before = everything(platform)
    order = saved["dishes"][::-1]
    review(a, order, "3")
    view(a, saved["id"])
    a.get("/api/meals")
    assert everything(platform) == before
    assert [d["id"] for d in view(a, saved["id"])["dishes"]] == [d["id"] for d in saved["dishes"]]


def test_replacing_a_dish_requires_its_own_choices(platform):
    a = platform.register()
    dishes, sauce = dinner(a)
    saved = meal(a, dishes)
    other = recipe(a, "other", {**sauce_document(), "title": "Other sauce"})
    stale = {**saved["dishes"][3], "recipe_id": other["id"], "revision_id": other["revision_id"]}
    seen = review(a, [stale])
    assert seen["dishes"][0]["incompatible"] == list(stale["selections"]) and seen["ready"] is False
    assert put(a, saved, "keep", dishes=[stale]).status_code == 422
    done = put(a, saved, "clear", dishes=[{**stale, "selections": {}}])
    assert done.status_code == 200
    assert done.json()["dishes"][0]["id"] == stale["id"] and done.json()["dishes"][0]["selections"] == {}


def test_save_checks_the_version(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    saved = meal(a, dishes)
    updated = put(a, saved, "one", multiplier="3")
    assert updated.status_code == 200
    assert (updated.json()["id"], updated.json()["version"]) == (saved["id"], 2)
    stale = put(a, saved, "two", name="Stale")
    assert stale.status_code == 409 and stale.json()["detail"]["version"] == 2
    assert view(a, saved["id"])["name"] == "Steak dinner"
    assert put(a, updated.json(), "same").json()["version"] == 2
    assert len(a.get("/api/meals").json()["meals"]) == 1


def test_changed_dish_is_flagged_until_reviewed(platform):
    a = platform.register()
    dishes, sauce = dinner(a)
    saved = meal(a, dishes)
    head = edit(a, sauce, title="Sauce v2")
    seen = view(a, saved["id"])
    dish = seen["dishes"][3]
    assert dish["flags"] == ["changed"] and seen["ready"] is False
    assert dish["reviewed"] == {"revision_id": sauce["revision_id"], "number": 1, "title": "Sauce"}
    assert dish["current"] == {"revision_id": head["revision_id"], "number": 2, "title": "Sauce v2"}
    # Saving keeps the reviewed pin and its flag.
    renamed = put(a, saved, "rename", name="Later").json()
    assert renamed["dishes"][3]["revision_id"] == sauce["revision_id"]
    assert view(a, saved["id"])["dishes"][3]["flags"] == ["changed"]
    accepted = [*renamed["dishes"][:3], {**renamed["dishes"][3], "revision_id": head["revision_id"]}]
    assert put(a, renamed, "accept", dishes=accepted).status_code == 200
    assert view(a, saved["id"])["ready"] is True


def test_missing_link_needs_repair(platform):
    a = platform.register()
    soup = cook(a, "soup", "Soup")
    archive(a, soup)
    seen = purge_preview(a, f"/api/recipes/{soup['id']}")
    assert a.post(f"/api/recipes/{soup['id']}/purge", json={"operation_id": "purge",
                  "base_revision": soup["revision_id"], "preview_digest": seen["preview_digest"]}).status_code == 200
    gone = review(a, [dish_of(soup)])
    assert gone["dishes"][0]["flags"] == ["missing"] and gone["ready"] is False
    kept = cook(a, "kept", "Kept")
    saved = meal(a, [(kept,)])
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE meal_dishes SET recipe_id='gone'")
    broken = view(a, saved["id"])
    assert broken["dishes"][0]["flags"] == ["missing"] and broken["ready"] is False


def test_archived_dish_can_be_restored_or_omitted(platform):
    a = platform.register()
    dishes, sauce = dinner(a)
    saved = meal(a, dishes)
    archive(a, sauce)
    seen = view(a, saved["id"])
    assert seen["dishes"][3]["flags"] == ["archived"] and seen["ready"] is False
    omitted = [*saved["dishes"][:3], {**saved["dishes"][3], "included": False}]
    assert review(a, omitted)["ready"] is True
    other = cook(a, "gravy", "Gravy")
    replaced = [*saved["dishes"][:3], {**saved["dishes"][3], "recipe_id": other["id"],
                "revision_id": other["revision_id"], "selections": {}}]
    assert review(a, replaced)["ready"] is True
    archive(a, sauce, "unarchive")
    seen = view(a, saved["id"])
    assert seen["ready"] is True and seen["dishes"][3]["recipe_id"] == sauce["id"]


def removal(client, target):
    return purge_preview(client, f"/api/recipes/{target['id']}")


def purge(client, target, confirmation, key):
    return client.post(f"/api/recipes/{target['id']}/purge", json={
        "operation_id": key, "base_revision": target["revision_id"], "preview_digest": confirmation})


def test_meal_links_block_purge(platform):
    a = platform.register()
    soup, bread = cook(a, "soup", "Soup"), cook(a, "bread", "Bread")
    archive(a, soup)
    earlier = removal(a, soup)
    assert "dependent_meals" not in earlier
    # A meal saved after the preview is still found when the removal commits.
    saved = meal(a, [dish_of(soup, included=False), dish_of(bread)])
    assert purge(a, soup, earlier["preview_digest"], "stale").status_code == 409
    preview = removal(a, soup)
    assert preview["dependent_meals"] == [{"id": saved["id"], "name": "Steak dinner"}]
    refused = purge(a, soup, preview["preview_digest"], "blocked")
    assert refused.status_code == 409 and "meals" in refused.json()["detail"]["message"]
    dropped = put(a, saved, "drop", dishes=saved["dishes"][1:])
    assert dropped.status_code == 200
    assert purge(a, soup, removal(a, soup)["preview_digest"], "done").status_code == 200
    # Replacing the last dish frees its recipe the same way.
    stew = cook(a, "stew", "Stew")
    archive(a, bread)
    assert "dependent_meals" in removal(a, bread)
    swapped = {**dropped.json()["dishes"][0], "recipe_id": stew["id"], "revision_id": stew["revision_id"]}
    assert put(a, dropped.json(), "swap", dishes=[swapped]).status_code == 200
    assert purge(a, bread, removal(a, bread)["preview_digest"], "freed").status_code == 200


def test_saving_a_meal_changes_nothing_else(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    before = everything(platform)
    saved = meal(a, dishes)
    assert put(a, saved, "bigger", multiplier="3").status_code == 200
    after = everything(platform)
    assert {name for name in after if after[name] != before.get(name)} == {
        "meals", "meal_dishes", "operations", "observations",
        "learning_observation_order", "sqlite_sequence"}


def test_each_save_is_observed_once(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    start = len(rows(platform, "SELECT 1 FROM observations"))
    saved = meal(a, dishes)
    meal(a, dishes)
    put(a, saved, "edit", name="Later")
    put(a, saved, "edit", name="Later")
    current = view(a, saved["id"])
    put(a, saved | {"version": 2, "name": "Later"}, "same")
    events = [e for e, in rows(platform, "SELECT envelope FROM observations ORDER BY rowid")][start:]
    assert current["version"] == 2 and len(events) == 2
    assert ['"result":"created"' in events[0], '"result":"edited"' in events[1]] == [True, True]
    assert all('"action":"meal.saved"' in e and '"choice":"deliberate"' in e and '"alternatives":null' in e
               for e in events)


def test_two_devices_save_once(platform):
    a = platform.register()
    dishes, _ = dinner(a)
    b = platform.login()
    body = {"operation_id": "same", "name": "Steak dinner", "dishes": dishes}
    left, right = race_writes(platform.app.state.engine, lambda: a.post("/api/meals", json=body),
                              lambda: b.post("/api/meals", json=body))
    assert left.json() == right.json() and len(a.get("/api/meals").json()["meals"]) == 1
    assert len(rows(platform, "SELECT 1 FROM meal_dishes")) == 4


@pytest.mark.parametrize("replace", [False, True])
def test_failed_save_leaves_nothing(platform, replace):
    a = platform.register()
    dishes, _ = dinner(a)
    saved = meal(a, dishes) if replace else None
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        if saved:
            put(a, saved, "fail", name="Never", dishes=saved["dishes"][:1])
        else:
            a.post("/api/meals", json={"operation_id": "fail", "name": "Never", "dishes": dishes})
    assert everything(platform) == before


def test_meals_survive_restart_and_staged_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    with installation(path) as first:
        client = first.register()
        dishes, _ = dinner(client)
        saved = meal(client, dishes)
        seen = view(client, saved["id"])
    with installation(path) as again:
        assert view(again.login(), saved["id"]) == seen
    restored = tmp_path / "restored.sqlite"
    restore_backup(path, restored)
    with installation(restored) as after:
        client = after.login()
        assert view(client, saved["id"]) == seen
        assert len(client.get("/api/meals").json()["meals"]) == 1


def test_a_replacement_names_every_field(platform):
    client = platform.register()
    saved = meal(client, dinner(client)[0])
    body = {"operation_id": "partial", **body_of(saved)}
    partial = [{name: value for name, value in body.items() if name != left_out} for left_out in body]
    for left_out in ("id", "included", "factor", "selections", "component_choices"):
        dishes = [{name: value for name, value in dish.items() if name != left_out} for dish in saved["dishes"]]
        partial.append({**body, "dishes": dishes})
    for sent in partial:
        assert client.put(f"/api/meals/{saved['id']}", json=sent).status_code == 422, sent
    assert put(client, saved, "whole").status_code == 200
