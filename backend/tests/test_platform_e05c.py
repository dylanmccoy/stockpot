"""E05C: one grocery list for a resolved meal, shared by the household, through the public API."""
import json
import sqlite3

import pytest

from platform_app.preference_subjects import subject_key
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import (discard_success, dish_of, fail_after_write, food, installation, meal,  # noqa: F401
                                     platform, race_writes, recipe, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count, prepared_food, quantity_mode
from tests.test_platform_e05a import archive, edit, everything, purge, put, removal, rows
from tests.test_platform_e05b import (BUTTER, OIL, butter, choice, cook, either, line, linked, need, picked, preview,
                                      requirement, span, steak_dinner, subject)

STORED = ("grocery_lists", "grocery_meals", "grocery_meal_revisions")


def body_for(client, dishes, multiplier="1", *, key="create", **changes):
    """What the screen sends for totals it has just shown."""
    named = [{**dish, "id": dish["id"] or f"temp:{index}"} for index, dish in enumerate(dishes)]
    asked = {name: value for name, value in changes.items() if name in ("meal_id", "version")}
    shown = preview(client, named, multiplier, **asked)
    return {"operation_id": key, "multiplier": multiplier, "dishes": named,
            "preview_digest": shown["preview_digest"], "name": None, **changes}


def send(client, body):
    return client.post("/api/meals/groceries", json=body)


def shop(client, dishes, multiplier="1", **changes):
    response = send(client, body_for(client, dishes, multiplier, **changes))
    assert response.status_code == 201, response.text
    return response.json()


def shown(client, identity):
    response = client.get("/api/groceries/" + identity)
    assert response.status_code == 200, response.text
    return response.json()


def lists(client, query=""):
    return client.get("/api/groceries" + query).json()["grocery_lists"]


def named(found, name):
    match, = [entry for entry in found["lines"] if entry["food"].casefold() == name.casefold()]
    return match


def pack(found, target, size="250", **changes):
    """Every line as saved, with one bought in packages."""
    kept = [{"id": entry["id"], "selected": entry["selected"], "package_size": entry["package_size"],
             "packages": entry["packages"], "unit": entry["unit"],
             "purchase_amount": None if entry["package_size"] else entry["purchase_amount"]} for entry in found["lines"]]
    return [{**entry, "selected": True, "package_size": size, "packages": None, "purchase_amount": None, **changes}
            if entry["id"] == target["id"] else entry for entry in kept]


def save(client, found, lines, key="save"):
    return client.put("/api/groceries/" + found["id"], json={
        "operation_id": key, "version": found["version"], "lines": lines})


def receive(client, found, *targets, key="receive", **changes):
    return client.post(f"/api/groceries/{found['id']}/receive", json={
        "operation_id": key, "version": found["version"], "lines": [{"id": t["id"], **changes} for t in targets]})


def remove(client, found, key="remove"):
    return client.request("DELETE", "/api/groceries/" + found["id"], json={
        "operation_id": key, "version": found["version"]})


def track(client, food_id, mode):
    body = {"scope": "food", "target": food_id, "mode": mode}
    digest = client.post("/api/stock/settings/preview", json=body).json()["preview_digest"]
    assert client.post("/api/stock/settings", json={
        **body, "operation_id": "track " + mode, "preview_digest": digest}).status_code == 200


def balance(client, food_id=BUTTER, unit="g"):
    return next(row["after_value"] for row in client.get("/api/stock/history/" + food_id).json()["changes"]
                if row["unit"] == unit)


def code(response, status=409):
    assert response.status_code == status, response.text
    return response.json()["detail"]["code"]


def stored(platform):
    return {name: entries for name, entries in everything(platform).items() if name in STORED}


def member(platform, name="mia"):
    """Another person in Alice's household."""
    client = platform.register(name)
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE users SET household_id=(SELECT household_id FROM users WHERE username='alice') "
                   "WHERE username=?", (name,))
    return client


def planned(found):
    """The dishes a list was made for, as a plan sends them."""
    return [{name: value for name, value in dish.items() if name != "position"} for dish in found["meal"]["dishes"]]


def packed_dinner(client):
    """The steak dinner's list with butter to be bought as one 250 g pack."""
    count(client, BUTTER, "100")
    found = shop(client, steak_dinner(client), name="Steak dinner")
    saved = save(client, found, pack(found, named(found, "butter")))
    assert saved.status_code == 200, saved.text
    return saved.json()


def recipe_list(client, title="Toast", amount="800", version=0):
    """A list from one recipe's saved plan, as P17 makes it."""
    made = cook(client, title, butter(amount))
    url = f"/api/recipes/{made['id']}/cooking-plan"
    view = client.get(url).json()
    plan = client.put(url, json={"operation_id": "plan " + title, "base_revision": view["revision_id"], "version": version,
                                 "scale": "1", "checked": [], "component_choices": [], "selections": view["selections"]})
    assert plan.status_code == 200, plan.text
    response = client.post(url + "/groceries", json={"operation_id": "list " + title, "version": plan.json()["version"]})
    assert response.status_code == 201, response.text
    return response.json()


def saucy(client, stored_sauce="150"):
    """Pasta that needs 200 g of a sauce made from tomatoes and butter."""
    red = prepared_food(client)
    count(client, red, stored_sauce)
    sauce = cook(client, "Sauce", line("200 g tomatoes", choice("tomatoes", None, "200")), butter("80"),
                 outputs=[{"label": "Sauce", "food_id": red, "yield": {"amount": "400", "unit": "g"}}])
    return red, sauce, cook(client, "Pasta", components=[use(sauce, "200")])


# What the list holds


def test_the_steak_dinner_makes_one_list(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    before = everything(platform)
    found = shop(client, dishes)
    entry = named(found, "butter")
    assert (entry["shortfall"], entry["unit"], entry["selected"], entry["purchase_amount"]) == ("30", "g", False, "30")
    titles = {r["revision_id"]: r["title"] for r in found["meal"]["recipes"]}
    assert [(titles[s["revision_id"]], s["needed"][1], s["shortfall"]) for s in entry["contributions"]] == [
        ("Steak", "40", "0"), ("Mash", "60", "0"), ("Sauce", "30", "30")]
    assert (found["recipe_id"], found["revision_id"], found["plan_version"], found["version"]) == (None, None, None, 1)
    after = everything(platform)
    assert {name for name in after if after[name] != before[name]} == {*STORED, "operations"}
    assert shown(client, found["id"]) == found


def test_choices_left_out_stay_off_the_list(platform):
    client = platform.register()
    quantity_mode(client, OIL)
    parsley = food(client, "Parsley")["id"]
    made = cook(client, "Greens", either("30"),
                line("5 g parsley (optional)", choice("parsley", parsley, "5"), optional=True))
    chosen = {**picked(made, 0, 0), **picked(made, 1, 0, included=False, inclusion_explicit=True)}
    found = shop(client, [dish_of(made, selections=chosen)])
    entry, = found["lines"]
    assert (entry["food_id"], entry["shortfall"], len(entry["contributions"])) == (BUTTER, "30", 1)


def test_buying_the_sauce_adds_one_sauce_line(platform):
    client = platform.register()
    red, sauce, pasta = saucy(client)
    bought = shop(client, [linked(dish_of(pasta), sauce, client, sourcing="buy")])
    entry, = bought["lines"]
    assert (entry["food_id"], entry["shortfall"], entry["unit"]) == (red, "50", "g")
    share, = entry["contributions"]
    assert (share["dish_id"], share["recipe_id"], bool(share["paths"])) == ("temp:0", sauce["id"], True)
    # Made fresh instead, the 50 g take a batch's own ingredients.
    fresh = shop(client, [dish_of(pasta)], key="fresh")
    assert [(entry["food"], entry["shortfall"]) for entry in fresh["lines"]] == [("tomatoes", None), ("Butter", "10")]


def test_an_unread_line_keeps_its_wording(platform):
    client = platform.register()
    made = cook(client, "Stew", {"text": "Something nice to finish"}, line("a splash of wine", choice("wine", None, "1", "splash")))
    found = shop(client, [dish_of(made), dish_of(made)])
    unread = [entry for entry in found["lines"] if entry["original"] == "Something nice to finish"]
    assert len(unread) == 2 and all(e["uncertain"] and e["shortfall"] is None and not e["unit"] for e in unread)
    assert [e["contributions"][0]["dish_id"] for e in unread] == ["temp:0", "temp:1"]
    assert sum(entry["original"] == "a splash of wine" for entry in found["lines"]) == 2


@pytest.mark.parametrize("layers, size", [
    ({"value": "6", "unit": "can", "package": {"value": "400", "unit": "g"}}, "2400"),
    ({"value": "6", "unit": "can", "package": {"value": "400", "unit": "g", "approximate": True}}, None),
    ({"value": "6", "unit": "can", "package": {"min": "300", "max": "400", "unit": "g"}}, None),
    ({"value": "6", "unit": "sachet"}, None),
])
@pytest.mark.parametrize("linked_food", [True, False])
def test_an_unsupported_package_layer_warns(platform, layers, size, linked_food):
    client = platform.register()
    beans = food(client, "Beans")["id"]
    quantity_mode(client, beans)
    text = "2 cases beans"
    made = cook(client, "Chili", line(text, choice("beans", beans if linked_food else None, "2", "case", package=layers)))
    entry, = shop(client, [dish_of(made)])["lines"]
    assert entry["original"] == text
    assert entry.get("unread_package", False) is (size is None)
    if linked_food:
        assert entry["package_size"] == size


def test_a_dinner_short_without_a_short_line_gets_its_list(platform):
    client = platform.register()
    quantity_mode(client, OIL)
    count(client, BUTTER, "100")
    count(client, OIL, "45")
    first = cook(client, "First", span("50", "100", ("butter", BUTTER), ("olive oil", OIL)))
    dishes = [dish_of(first), dish_of(cook(client, "Second", either("100")))]
    found = preview(client, dishes)["plan"]
    assert found["required"] == "short" and "short" not in {row["status"] for row in found["rows"]}
    entry, = shop(client, dishes)["lines"]
    assert (entry["food"], entry["shortfall"], entry["uncertain"]) == ("Olive oil", "55", True)


def test_a_covered_dinner_gets_an_empty_list(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    assert shop(client, [dish_of(cook(client, "Toast", butter("10")))])["lines"] == []


def test_stock_above_a_range_is_enough(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    made = cook(client, "Bake", span("50", "100", ("butter", BUTTER)))
    found = preview(client, [dish_of(made)])["plan"]
    total = need(found, "butter")
    assert (total["status"], total["estimated"], total["needed"]) == ("sufficient", False, ["50", "100"])
    alone = client.get(f"/api/recipes/{made['id']}/cooking-plan").json()["stock_check"]
    assert (alone["required"], found["required"], alone["rows"][0]["approximate"]) == ("ready", "ready", False)
    # An estimated count is still an estimate, whatever the recipe asks for.
    count(client, BUTTER, "500", version=1, operation="about", estimated=True)
    found = preview(client, [dish_of(made)])["plan"]
    assert (found["required"], need(found, "butter")["estimated"]) == ("uncertain", True)


def test_a_covered_range_still_needs_approval(platform):
    client = platform.register()
    count(client, BUTTER, "500")
    made = cook(client, "Bake", span("50", "100", ("butter", BUTTER)))
    url = f"/api/recipes/{made['id']}/"

    def record(key, **changes):
        plan = client.get(url + "cooking-plan").json()
        choices = {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in plan["stock_check"]["rows"]}
        reviewed = client.post(url + "cook-reviews", json={"operation_id": key, "version": plan["version"],
                               "base_revision": plan["revision_id"], "choices": choices}).json()
        edits = [{"requirement_id": identity, **changes} for identity in choices]
        effect, = client.post("/api/cook-records", json={"operation_id": "cook " + key, "review_id": reviewed["id"],
                                                         "edits": edits}).json()["effects"]
        return effect["reason"], effect["actual"]

    assert record("asked") == ("Estimate not approved", "0")
    assert record("approved", accept_estimate=True) == ("Deducted", "100")


# Creating it once, from totals that still hold


def test_moved_totals_create_nothing(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    body = body_for(client, dishes)
    assert stored(platform) == {name: [] for name in STORED}
    count(client, BUTTER, "90", version=1, operation="recount")
    before = everything(platform)
    assert code(send(client, body)) == "preview_changed"
    assert everything(platform) == before
    # The new totals say 40 g, and only another press makes the list. The key was never used up.
    again = body_for(client, dishes)
    assert everything(platform) == before
    assert named(send(client, again).json(), "butter")["shortfall"] == "40"


def test_an_unready_meal_makes_no_list(platform):
    client = platform.register()
    made = cook(client, "Cake", butter("50"))
    body = body_for(client, [dish_of(made)])
    edit(client, made, title="Cake 2")
    before = everything(platform)
    assert code(send(client, body)) == "preview_changed"
    assert everything(platform) == before


def test_replays_return_the_first_result(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    body = body_for(client, dishes, name="Steak dinner")
    discard_success(lambda: send(client, body))
    first = send(client, body)
    assert first.status_code == 201 and len(lists(client)) == 1
    for own in (first.json(), recipe_list(client)):
        entry = named(own, "butter")
        lines = pack(own, entry)
        discard_success(lambda: save(client, own, lines, "save " + own["id"]))
        saved = save(client, own, lines, "save " + own["id"]).json()
        assert saved["version"] == 2
        discard_success(lambda: receive(client, saved, entry, key="receive " + own["id"], packages=1))
        got = receive(client, saved, entry, key="receive " + own["id"], packages=1).json()
        assert (got["version"], named(got, "butter")["received_amount"]) == (3, "250")
        # Each earlier reply stays what it was, though the list and the stock moved on.
        assert save(client, own, lines, "save " + own["id"]).json() == saved
        assert len(shown(client, own["id"])["lines"]) == len(own["lines"])
    assert send(client, body).json() == first.json()
    assert balance(client) == "600"
    for name, other in {"name": "Sunday", "preview_digest": "0" * 64, "multiplier": "2",
                        "dishes": body["dishes"][:2]}.items():
        assert code(send(client, {**body, name: other})) == "key_reused"


def test_stale_versions_are_refused(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    saved = meal(client, steak_dinner(client), multiplier="1")
    body = body_for(client, saved["dishes"], meal_id=saved["id"], version=1)
    assert put(client, saved, "rename", name="Sunday").status_code == 200
    refused = send(client, body)
    assert (code(refused), refused.json()["detail"]["version"]) == ("meal_changed", 2)
    for found in (shop(client, saved["dishes"], key="new", meal_id=saved["id"], version=2), recipe_list(client)):
        lines = pack(found, named(found, "butter"))
        assert save(client, found, lines, "one " + found["id"]).status_code == 200
        before = everything(platform)
        for stale in (save(client, found, lines, "two"), receive(client, found, named(found, "butter")),
                      remove(client, found)):
            assert (code(stale), stale.json()["detail"]["version"]) == ("grocery_list_changed", 2)
        assert everything(platform) == before


def test_unchanged_totals_open_the_same_list(platform):
    client = platform.register()
    other = member(platform)
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    first = shop(client, dishes)
    assert shop(client, dishes, key="again") == first
    assert shop(other, dishes, key="theirs", name="Another name") == first
    assert len(lists(client)) == 1
    # What the list looks like by now, not as it was made.
    saved = save(other, first, pack(first, named(first, "butter"))).json()
    assert shop(client, dishes, key="later") == saved
    count(client, BUTTER, "90", version=1, operation="recount")
    assert shop(client, dishes, key="moved")["id"] != first["id"]


def test_a_preference_that_changes_nothing_opens_the_same_list(platform):
    client = platform.register()
    mia = member(platform)
    quantity_mode(client, OIL)
    count(client, BUTTER, "100")
    garnish = line("5 g butter (optional)", choice("butter", BUTTER, "5"), optional=True)
    greens = cook(client, "Greens", garnish)
    dishes = [*steak_dinner(client), dish_of(greens)]
    first = shop(client, dishes)

    def prefer(capability, about, value):
        response = mia.post("/api/learning/override", json={"operation_id": capability + value, "capability": capability,
                                                            "subject": about, "value": value})
        assert response.status_code == 200, response.text
    optional = subject(greens, requirement(greens)["id"])
    prefer("food.choice", BUTTER, BUTTER)
    prefer("cook.optional", optional, "include")
    prefer("measurement.accounting", subject_key("accounting", "id:" + BUTTER, "", "consumption"), "kg")
    assert shop(mia, dishes, key="same") == first
    # Leaving the garnish out gives other totals, and so a list of its own.
    prefer("cook.optional", optional, "omit")
    assert shop(mia, dishes, key="other")["id"] != first["id"]


def test_choosing_a_package_keeps_the_same_list(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    body = body_for(client, dishes)
    found = send(client, body).json()
    lines = pack(found, named(found, "butter"), remember_size=True, default_version=0)
    saved = save(client, found, lines)
    assert saved.status_code == 200, saved.text
    assert send(client, {**body, "operation_id": "again"}).json() == shown(client, found["id"])
    assert shop(client, dishes, key="shown again")["id"] == found["id"]
    assert len(lists(client)) == 1


def test_each_use_names_its_own_unit(platform):
    client = platform.register()
    milk, salt = food(client, "Oat milk", "milk")["id"], food(client, "Smoked salt", "salt")["id"]
    track(client, salt, "presence")
    made = cook(client, "Soup", line("2 glugs oat milk", choice("oat milk", milk, "2", "glug")),
                line("2 tsp smoked salt", choice("smoked salt", salt, "2", "tsp")))
    found = shop(client, [dish_of(made, "2")])
    uses = {entry["food"]: (entry["unit"], entry["contributions"][0]["unit"], entry["contributions"][0]["needed"][0])
            for entry in found["lines"]}
    assert uses["Oat milk"] == (None, "glug", "4")
    assert uses["Smoked salt"][:2] == (None, "ml")


@pytest.mark.parametrize("together", ["one key", "two members"])
def test_racing_creates_make_one_list(platform, together):
    client = platform.register()
    other = platform.login() if together == "one key" else member(platform)
    count(client, BUTTER, "100")
    body = body_for(client, steak_dinner(client))
    left, right = race_writes(platform.app.state.engine, lambda: send(client, body), lambda: send(other, body))
    assert left.status_code == right.status_code == 201 and left.json() == right.json()
    assert [len(entries) for entries in stored(platform).values()] == [
        1 if name != "grocery_meal_revisions" else 3 for name in stored(platform)]


def test_create_refusals(platform):
    client = platform.register()
    made = cook(client, "Cake", butter("50"))
    body = body_for(client, [dish_of(made)])
    good, = body["dishes"]
    before = everything(platform)
    without = {name: value for name, value in body.items() if name != "preview_digest"}
    for bad in (without, {**body, "dishes": [good, good]}, {**body, "version": 1}, {**body, "meal_id": "m"},
                {**body, "name": "x" * 301}, {**body, "extra": 1}):
        assert code(send(client, bad), 422) == "invalid_request"
    assert code(client.get("/api/groceries?kind=pantry"), 422) == "invalid_request"
    assert everything(platform) == before


# What stays with it


def test_the_snapshot_keeps_what_was_planned(platform):
    client = platform.register()
    count(client, BUTTER, "20")
    quantity_mode(client, OIL)
    red, sauce, pasta = saucy(client)
    greens = cook(client, "Greens", either("50"))
    dishes = [linked(dish_of(pasta), sauce, client), dish_of(greens, "3", selections=picked(greens, 0, 1))]
    body = body_for(client, dishes, "2")
    found = send(client, body).json()
    plan = preview(client, body["dishes"], "2")["plan"]
    saved, = rows(platform, "SELECT needs, meal_id, meal_version FROM grocery_meals")
    assert (json.loads(saved[0]), *saved[1:]) == (plan["needs"], None, None)
    assert (found["meal"]["id"], found["meal"]["version"], found["meal"]["multiplier"]) == (None, None, "2")

    edit(client, greens, title="Greens 2")
    edit(client, sauce, "sauce", title="Sauce 2")
    again = shown(client, found["id"])
    assert again == found
    assert [(d["recipe_id"], d["revision_id"], d["factor"]) for d in again["meal"]["dishes"]] == [
        (pasta["id"], pasta["revision_id"], "1"), (greens["id"], greens["revision_id"], "3")]
    chosen, = again["meal"]["dishes"][1]["selections"].values()
    assert chosen["choice_id"] == requirement(greens)["choices"][1]["id"] and chosen["explicit"]
    assert again["meal"]["dishes"][0]["component_choices"][0]["revision_id"] == sauce["revision_id"]
    assert {(r["revision_id"], r["title"]) for r in again["meal"]["recipes"]} == {
        (pasta["revision_id"], "Pasta"), (greens["revision_id"], "Greens"), (sauce["revision_id"], "Sauce")}


def test_editing_the_meal_leaves_its_list(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    saved = meal(client, steak_dinner(client), multiplier="1")
    found = shop(client, saved["dishes"], meal_id=saved["id"], version=1, name=saved["name"])
    assert (found["meal"]["id"], found["meal"]["version"], found["meal"]["name"]) == (saved["id"], 1, "Steak dinner")
    assert put(client, saved, "bigger", multiplier="3", name="Party", dishes=saved["dishes"][:1]).status_code == 200
    assert shown(client, found["id"]) == found


def test_an_omitted_dish_is_not_stored(platform):
    client, other = platform.register(), platform.register("bob")
    secret = cook(other, "Secret", butter("5"))
    cake, garnish = cook(client, "Cake", butter("50")), cook(client, "Garnish", butter("5"))
    dishes = [dish_of(garnish, included=False), dish_of(cake), dish_of(secret, included=False),
              dish_of(cake, included=False, recipe_id="gone")]
    found = shop(client, dishes)
    assert [(d["recipe_id"], d["position"]) for d in found["meal"]["dishes"]] == [(cake["id"], 2)]
    assert [r["recipe_id"] for r in found["meal"]["recipes"]] == [cake["id"]]
    assert "Secret" not in json.dumps(found) and "gone" not in json.dumps(found)


def test_lists_by_kind(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)
    unnamed = shop(client, dishes, name="  ")
    saved = meal(client, dishes, multiplier="2")
    of_meal = shop(client, saved["dishes"], "2", key="named", name=saved["name"], meal_id=saved["id"], version=1)
    own = recipe_list(client)
    theirs = lists(member(platform), "?kind=meal")
    assert [entry["id"] for entry in lists(client)] == [own["id"], of_meal["id"], unnamed["id"]]
    assert lists(client, "?kind=meal") == theirs and [entry["id"] for entry in theirs] == [of_meal["id"], unnamed["id"]]
    assert theirs[0]["meal"] == {"id": saved["id"], "version": 1, "name": "Steak dinner",
                                 "dish_titles": ["Steak", "Mash", "Sauce"]}
    assert (theirs[1]["meal"]["id"], theirs[1]["meal"]["name"]) == (None, None) and "lines" not in theirs[1]
    assert [entry["id"] for entry in lists(client, "?kind=recipe")] == [own["id"]]
    assert [(entry["id"], entry["meal"]) for entry in lists(client, "?recipe_id=" + own["recipe_id"])] == [(own["id"], None)]
    # A recipe's own lists never include a dinner it was part of.
    assert lists(client, "?recipe_id=" + dishes[0]["recipe_id"]) == []


def test_a_list_has_exactly_one_owner(platform):
    client = platform.register()
    found, own = shop(client, [dish_of(cook(client, "Cake", butter("50")))]), recipe_list(client)
    with sqlite3.connect(platform.path) as db:
        db.execute("PRAGMA foreign_keys = ON")
        columns = "household_id,actor_id,version,created_at,data"
        kept = db.execute(f"SELECT {columns} FROM grocery_lists WHERE id=?", (found["id"],)).fetchone()
        dinner, = db.execute("SELECT grocery_meal_id FROM grocery_lists WHERE id=?", (found["id"],)).fetchone()
        r, v, p = own["recipe_id"], own["revision_id"], 99
        refused = {(r, v, p, dinner): "CHECK", (None, None, None, None): "CHECK", (r, None, None, None): "CHECK",
                   (r, v, None, None): "CHECK", (r, None, p, None): "CHECK", (None, v, p, None): "CHECK",
                   (None, v, None, None): "CHECK", (None, None, p, None): "CHECK", (None, v, None, dinner): "CHECK",
                   (None, None, p, dinner): "CHECK", (None, None, None, dinner): "UNIQUE",
                   (r, v, own["plan_version"], None): "UNIQUE", (None, None, None, "unknown"): "FOREIGN KEY"}
        for owner, reason in refused.items():
            with pytest.raises(sqlite3.IntegrityError, match=reason):
                db.execute(f"""INSERT INTO grocery_lists(id,{columns},recipe_id,revision_id,plan_version,grocery_meal_id)
                    VALUES ('new',?,?,?,?,?,?,?,?,?)""", (*kept, *owner))
        with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
            db.execute("UPDATE grocery_meals SET meal_id='m'")
        # The same row is accepted once its owner is whole and new.
        db.execute(f"""INSERT INTO grocery_lists(id,{columns},recipe_id,revision_id,plan_version)
            VALUES ('new',?,?,?,?,?,?,?,?)""", (*kept, r, v, p))
        db.rollback()


def test_both_kinds_survive_restart_and_restore(tmp_path):
    path = tmp_path / "platform.sqlite"
    with installation(path) as first:
        client = first.register()
        count(client, BUTTER, "100")
        body = body_for(client, steak_dinner(client), name="Steak dinner")
        dinner, own = send(client, body).json(), recipe_list(client)
        received = []
        for found in (dinner, own):
            entry = named(found, "butter")
            saved = save(client, found, pack(found, entry), "save " + found["id"]).json()
            assert receive(client, saved, entry, key="receive " + found["id"], packages=1).status_code == 200
            received.append(shown(client, found["id"]))
        assert [named(found, "butter")["received_amount"] for found in received] == ["250", "250"]
        summary, before = lists(client), stored(first)
    with sqlite3.connect(path) as db:
        whole = {name: db.execute(f"SELECT * FROM {name}").fetchall() for name in STORED}

    def check(instance):
        client = instance.login()
        assert [shown(client, found["id"]) for found in (dinner, own)] == received and lists(client) == summary
        # The same plan still names the same list, and a retry the same dinner.
        again = client.post(f"/api/recipes/{own['recipe_id']}/cooking-plan/groceries",
                            json={"operation_id": "after", "version": own["plan_version"]})
        assert again.json() == received[1]
        assert send(client, body).json() == dinner
        assert stored(instance) == before and balance(client) == "600"

    with installation(path) as again:
        check(again)
    restored = tmp_path / "restored.sqlite"
    restore_backup(path, restored)
    with sqlite3.connect(restored) as db:
        assert {name: db.execute(f"SELECT * FROM {name}").fetchall() for name in STORED} == whole
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    with installation(restored) as after:
        check(after)


def test_a_meal_list_protects_its_recipes(platform):
    client = platform.register()
    red, sauce, pasta = saucy(client)
    made = shop(client, [dish_of(pasta)])
    bought = shop(client, [linked(dish_of(pasta), sauce, client, sourcing="buy")], key="buy")
    assert made["id"] != bought["id"]
    garnish = cook(client, "Garnish", butter("5"))
    archive(client, garnish)
    earlier = removal(client, garnish)
    assert "dependent_grocery_list_count" not in earlier
    archive(client, garnish, "unarchive")
    shop(client, [dish_of(garnish)], key="late")
    archive(client, garnish, "archive")
    assert code(purge(client, garnish, earlier["preview_digest"], "stale")) == "preview_changed"
    seen = removal(client, garnish)
    assert seen["dependent_grocery_list_count"] == 1 and "grocery lists" in seen["blocked_reason"]
    assert purge(client, garnish, seen["preview_digest"], "blocked").status_code == 409
    assert [removal(client, r)["dependent_grocery_list_count"] for r in (pasta, sauce)] == [2, 2]
    # The revision that was used is protected after the recipe moved on.
    edit(client, sauce, title="Sauce 2")
    assert removal(client, sauce)["dependent_grocery_list_count"] == 2


def test_removing_a_list_releases_its_recipes(platform):
    client = platform.register()
    cake = cook(client, "Cake", butter("50"))
    body = body_for(client, [dish_of(cake)])
    found = send(client, body).json()
    saved = save(client, found, pack(found, found["lines"][0])).json()
    archive(client, cake)
    assert removal(client, cake)["blocked_reason"]
    assert remove(client, saved).json() == {"id": found["id"], "deleted": True}
    assert stored(platform) == {name: [] for name in STORED}
    assert remove(client, saved).json() == {"id": found["id"], "deleted": True}
    # Nothing that named the recipe can bring it back.
    assert code(send(client, body), 410) == code(save(client, found, pack(found, found["lines"][0])), 410) == "removed"
    assert purge(client, cake, removal(client, cake)["preview_digest"], "purge").status_code == 200


# Who may use it, and receiving


def test_who_can_use_a_list(platform):
    client, bob, guest = platform.register(), platform.register("bob"), platform.client()
    found = packed_dinner(client)
    mia = member(platform)
    entry = named(found, "butter")
    body = body_for(client, planned(found), key="k")
    before = everything(platform)
    for stranger, status in ((guest, 401), (bob, 404)):
        assert stranger.get("/api/groceries/" + found["id"]).status_code == status
        for refused in (save(stranger, found, pack(found, entry)), receive(stranger, found, entry, packages=1),
                        remove(stranger, found)):
            assert refused.status_code == status
    assert send(guest, body).status_code == guest.get("/api/groceries?kind=meal").status_code == 401
    assert lists(bob) == []
    # Another household's recipe is a link that needs repair. Its meals and foods do not exist here.
    assert code(send(bob, body)) == "preview_changed"
    saved = meal(client, [{**dish, "id": None} for dish in body["dishes"]], multiplier="1")
    assert send(bob, {**body, "meal_id": saved["id"], "version": 1}).status_code == 404
    theirs = food(bob, "Secret fat")["id"]
    steak = client.get("/api/recipes/" + body["dishes"][0]["recipe_id"]).json()
    pinned = {**body["dishes"][0], "selections": picked(steak, 0, 0, stock_food_id=theirs)}
    assert send(client, {**body, "dishes": [pinned]}).status_code == 404
    assert stored(platform) == {name: before[name] for name in STORED}

    # Anyone in the household opens, edits, receives and removes it.
    edited = save(mia, shown(mia, found["id"]), pack(found, entry, "500"), "mia")
    assert edited.status_code == 200 and shown(client, found["id"]) == edited.json()
    assert receive(mia, edited.json(), entry, packages=1).status_code == 200
    assert balance(client) == "600"
    spare = shop(client, [dish_of(steak)], key="spare")
    assert remove(mia, spare, "mia removes").status_code == 200

    own = recipe_list(client)
    assert own["id"] not in [entry["id"] for entry in lists(mia)]
    assert mia.get("/api/groceries/" + own["id"]).status_code == 404
    for refused in (save(mia, own, pack(own, own["lines"][0]), "x"), receive(mia, own, own["lines"][0], key="y"),
                    remove(mia, own, "z")):
        assert refused.status_code == 404


def test_a_pack_is_received_once(platform):
    client = platform.register()
    found = packed_dinner(client)
    entry = named(found, "butter")
    assert (entry["shortfall"], entry["packages"], entry["purchase_amount"]) == ("30", 1, "250")
    discard_success(lambda: receive(client, found, entry, packages=1))
    got = receive(client, found, entry, packages=1).json()
    assert balance(client) == "350"
    assert (named(got, "butter")["received_amount"], named(got, "butter")["outstanding"], named(got, "butter")["shortfall"]) == (
        "250", False, "30")
    assert len(rows(platform, "SELECT 1 FROM stock_changes")) == 2
    # The totals read the stock it credited.
    assert need(preview(client, planned(found))["plan"], "butter")["status"] == "sufficient"


def test_two_members_receive_once(platform):
    client = platform.register()
    found = packed_dinner(client)
    mia, entry = member(platform), named(found, "butter")
    results = race_writes(platform.app.state.engine, lambda: receive(client, found, entry, packages=1),
                          lambda: receive(mia, found, entry, key="mia", packages=1))
    assert sorted(r.status_code for r in results) == [200, 409]
    late = next(r for r in results if r.status_code == 409)
    assert (code(late), late.json()["detail"]["version"]) == ("grocery_list_changed", found["version"] + 1)
    assert balance(client) == "350"
    assert shown(mia, found["id"]) == shown(client, found["id"])
    assert named(shown(mia, found["id"]), "butter")["received_packages"] == 1


@pytest.mark.parametrize("mode", ["presence", "untracked", "always"])
def test_a_tracking_change_asks_for_a_reload(platform, mode):
    client = platform.register()
    found = packed_dinner(client)
    entry = named(found, "butter")
    assert entry["tracking"] == "quantity"
    track(client, BUTTER, mode)
    before = everything(platform)
    refused = receive(client, found, entry, packages=1, tracking="quantity")
    assert code(refused, 422) and "Tracking changed; reload the grocery list" in refused.json()["detail"]["message"]
    assert everything(platform) == before


def test_starting_to_count_a_food_asks_for_a_reload(platform):
    client = platform.register()
    salt = food(client, "Smoked salt")["id"]
    track(client, salt, "presence")
    found = shop(client, [dish_of(cook(client, "Soup", line("salt", {"food": "smoked salt", "food_id": salt})))])
    entry, = found["lines"]
    found = save(client, found, pack(found, entry, None)).json()
    track(client, salt, "quantity")
    refused = receive(client, found, entry, tracking="presence")
    assert code(refused, 422) and "reload the grocery list" in refused.json()["detail"]["message"]


def test_a_package_size_change_asks_for_a_reload(platform):
    client = platform.register()
    dinner = packed_dinner(client)
    own = recipe_list(client)
    own = save(client, own, pack(own, named(own, "butter")), "own").json()
    size = {"food_id": BUTTER, "unit": "g", "size": "500", "version": 0}
    assert client.post("/api/groceries/purchase-defaults", json={"operation_id": "size", **size}).status_code == 200
    for found in (dinner, own):
        entry = named(found, "butter")
        assert entry["default_version"] == 0
        before = everything(platform)
        refused = receive(client, found, entry, key=found["id"], packages=1, default_version=0)
        assert (code(refused), refused.json()["detail"]["version"]) == ("package_size_changed", 1)
        assert everything(platform) == before
        latest = named(shown(client, found["id"]), "butter")
        assert (latest["default_version"], latest["package_size"]) == (1, "250")
        assert receive(client, found, entry, key=found["id"], packages=1, default_version=1).status_code == 200


def test_received_purchases_keep_the_list(platform):
    client = platform.register()
    found = packed_dinner(client)
    got = receive(client, found, named(found, "butter"), packages=1).json()
    refused = remove(client, got)
    assert refused.status_code == 409 and "Received purchases" in refused.json()["detail"]["message"]
    steak = client.get("/api/recipes/" + found["meal"]["dishes"][0]["recipe_id"]).json()
    archive(client, steak)
    assert purge(client, steak, removal(client, steak)["preview_digest"], "purge").status_code == 409
    kept = shown(client, found["id"])
    assert named(kept, "butter")["received_purchases"] == named(got, "butter")["received_purchases"]
    assert kept["meal"] == found["meal"]


def test_receiving_starts_no_cooking(platform):
    client = platform.register()
    found = packed_dinner(client)
    before = everything(platform)
    assert receive(client, found, named(found, "butter"), packages=1).status_code == 200
    after = everything(platform)
    assert {name for name in after if after[name] != before[name]} == {
        "grocery_lists", "stock_balances", "stock_changes", "operations", "observations", "learning_observation_order",
        "sqlite_sequence"}


@pytest.mark.parametrize("action", ["create", "receive", "remove"])
def test_a_failed_reply_leaves_nothing(platform, action):
    client = platform.register()
    found = packed_dinner(client)
    spare = shop(client, [dish_of(cook(client, "Cake", butter("50")))], key="spare")
    body = body_for(client, [dish_of(cook(client, "Bun", butter("60")))], key="fail")
    before = everything(platform)
    with fail_after_write(platform.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        {"create": lambda: send(client, body), "remove": lambda: remove(client, spare),
         "receive": lambda: receive(client, found, named(found, "butter"), packages=1)}[action]()
    assert everything(platform) == before


def test_shopping_evidence(platform):
    client = platform.register()
    count(client, BUTTER, "100")
    dishes = steak_dinner(client)

    def events():
        return [json.loads(e) for e, in rows(platform, "SELECT envelope FROM observations ORDER BY rowid")]
    start = len(events())
    found = shop(client, dishes)
    assert len(events()) == start
    mia = member(platform)
    accepted = [{**entry, "selected": True} for entry in pack(found, {"id": None})]
    saved = save(mia, found, accepted).json()
    entry = named(saved, "butter")
    assert len(events()) == start
    for _ in range(2):
        assert receive(mia, saved, entry, amount="30").status_code == 200
    bought = [e for e in events()[start:] if e["action"] == "purchase.receive"]
    who, = rows(platform, "SELECT id FROM users WHERE username='mia'")[0]
    assert [(e["actor_id"], e["revision"], e["choice"], e["source"]) for e in bought] == [(who, None, "passive", BUTTER)]
