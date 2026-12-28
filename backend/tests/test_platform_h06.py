"""H06: planned meals through the public API, and the rules their table keeps by itself."""
from contextlib import closing
from datetime import datetime
import json
import sqlite3

import pytest

from platform_app import planned_meals
from tests.platform_fixtures import (cook_session, discard_success, dish_of, fail_after_write, installation, meal, platform,
                                     race_writes, recipe, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e04c import count
from tests.test_platform_e05a import archive, edit, everything, purge, put, removal, rows
from tests.test_platform_e05b import BUTTER, butter
from tests.test_platform_e05c import packed_dinner
from tests.test_platform_e07a import abandon, member
from tests.test_platform_e09b import done, review
from tests.test_platform_h05 import send as send_photo

URL = "/api/planned-meals"
DAY = "2026-12-24"
NEXT_DAY = "2026-12-25"
# What every deliberate write to a plan may change.
WRITTEN = {"planned_meals", "operations", "observations", "learning_observation_order", "sqlite_sequence"}


def make(client, title="Soup", **document):
    return recipe(client, "make " + title, {"title": title, "steps": [{"text": "Cook it."}], **document})


def ask(client, key="plan", **body):
    return client.post(URL, json={"operation_id": "plan " + key, "planned_on": DAY, "slot": "dinner", "kind": "cook", **body})


def plan(client, key="plan", **body):
    response = ask(client, key, **body)
    assert response.status_code == 201, response.text
    return response.json()


def leftovers(client, key="leftovers", **body):
    return plan(client, key, **{"kind": "leftovers", "portions": 2, "planned_on": NEXT_DAY, **body})


def change(client, saved, key="change", **fields):
    return client.patch(f"{URL}/{saved['id']}", json={"operation_id": "change " + key, "version": saved["version"], **fields})


def link(client, saved, key="link", record=None, session=None, version=None):
    return client.put(f"{URL}/{saved['id']}/cook", json={
        "operation_id": "link " + key, "version": version or saved["version"], "cook_record_id": record, "cook_session_id": session})


def drop(client, saved, key="drop"):
    return client.request("DELETE", f"{URL}/{saved['id']}", json={"operation_id": "drop " + key, "version": saved["version"]})


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


def refused(response, status, code):
    assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
    return response.json()["detail"]


def listed(client, start=DAY, end=DAY):
    return ok(client.get(URL, params={"start_on": start, "end_on": end}))["planned_meals"]


def shown(client, saved):
    return ok(client.get(f"{URL}/{saved['id']}"))


def status(client, saved):
    return shown(client, saved)["status"]


def cooking(client, *dishes, key="cook", **changes):
    """Start cooking recipes, each as a dish named after its place."""
    return cook_session(client, [dish_of(each, id=f"dish-{index}") for index, each in enumerate(dishes)], key, **changes)


def from_meal(client, saved, key="cook meal"):
    return cook_session(client, saved["dishes"], key, multiplier=saved["multiplier"], meal_id=saved["id"],
                        version=saved["version"])


def record(client, session, *scopes, key="record", version=1):
    shown = review(client, session, *scopes, operation="review " + key, version=version)
    return done(client, session, shown, operation=key, version=version, deduct=False)


def cook_record(client, made, key="cook record"):
    """A cook record of one recipe, made from its saved cooking plan."""
    url = f"/api/recipes/{made['id']}"
    view = client.get(url + "/cooking-plan").json()
    seen = client.post(url + "/cook-reviews", json={
        "operation_id": "review " + key, "version": view["version"], "base_revision": view["revision_id"],
        "choices": {row["requirement_id"]: [row["choice_id"], row["food_id"]] for row in view["stock_check"]["rows"]}})
    assert seen.status_code == 201, seen.text
    response = client.post("/api/cook-records", json={"operation_id": key, "review_id": seen.json()["id"], "deduct": False})
    assert response.status_code == 201, response.text
    return response.json()


def changed(before, after):
    return {name for name in after if after[name] != before[name]}


def observed(platform):
    return [event for event in (json.loads(envelope) for envelope, in rows(
        platform, "SELECT envelope FROM observations ORDER BY rowid")) if event["action"].startswith("planned_meal.")]


# Reading and adding


def test_the_household_reads_a_plan_on_its_day(platform):
    client = platform.register()
    soup = make(client)
    saved = plan(client, recipe_id=soup["id"])
    assert saved == {
        "id": saved["id"], "version": 1, "planned_on": DAY, "slot": "dinner", "kind": "cook", "recipe_id": soup["id"],
        "meal_id": None, "title": "Soup", "archived": False, "scale": "1", "portions": None, "leftover_of_id": None,
        "cook_record_id": None, "cook_session_id": None, "status": "planned"}
    assert listed(client) == listed(member(platform)) == [saved]
    assert listed(client, NEXT_DAY, NEXT_DAY) == []


def test_one_plan_is_read_by_its_id(platform):
    client = platform.register()
    saved = plan(client, recipe_id=make(client)["id"])
    assert [shown(client, saved)] == listed(client)
    refused(client.get(f"{URL}/unknown"), 404, "not_found")


def test_a_meal_and_leftovers_are_planned(platform):
    client = platform.register()
    soup = make(client)
    dinner = meal(client, [(soup, "1")], name="Soup night")
    cooked = plan(client, "meal", meal_id=dinner["id"], scale="1/2")
    assert (cooked["meal_id"], cooked["recipe_id"], cooked["title"], cooked["scale"]) == (
        dinner["id"], None, "Soup night", "1/2")
    rest = leftovers(client, meal_id=dinner["id"], leftover_of_id=cooked["id"], portions=3)
    assert (rest["portions"], rest["leftover_of_id"], rest["scale"], rest["status"]) == (3, cooked["id"], None, "planned")
    alone = leftovers(client, "alone", recipe_id=soup["id"])
    assert alone["leftover_of_id"] is None
    assert listed(client, DAY, NEXT_DAY) == [cooked, rest, alone]


def test_a_day_reads_in_a_fixed_order(platform):
    client = platform.register()
    soup = make(client)
    made = [plan(client, f"{day} {slot} {number}", recipe_id=soup["id"], planned_on=day, slot=slot)
            for day in (NEXT_DAY, DAY) for slot in ("snack", "dinner", "lunch", "breakfast") for number in range(2)]
    assert listed(client, DAY, NEXT_DAY) == [
        made[day + slot + number] for day in (8, 0) for slot in (6, 4, 2, 0) for number in range(2)]
    # Ties go by ID.
    with closing(sqlite3.connect(platform.path)) as db, db:
        db.execute("UPDATE planned_meals SET position = 0")
    tied = listed(client)
    assert [each["id"] for each in tied[:2]] == sorted(each["id"] for each in made[14:16])
    assert listed(client) == tied


def test_only_a_real_day_is_planned(platform, subtests):
    client = platform.register()
    soup = make(client)
    saved = plan(client, recipe_id=soup["id"])
    before = everything(platform)
    for day in ("2026-02-30", "20261224", "2026-W52-4", "2026-12-24T00:00:00", "1999-12-31", "3000-01-01",
                "2026-1-1", " 2026-12-24", "2026-12-24\n", "٢٠٢٦-١٢-٢٤", "", 20261224, None):
        with subtests.test(day=day):
            refused(ask(client, "bad", recipe_id=soup["id"], planned_on=day), 422, "invalid_request")
            refused(change(client, saved, planned_on=day), 422, "invalid_request")
            assert everything(platform) == before


@pytest.mark.parametrize("day", ["2000-01-01", "2024-02-29", "2999-12-31"])
def test_no_day_comes_from_the_server_clock(platform, monkeypatch, day):
    """The same days work whatever this server thinks today is, and it never fills one in."""
    client = platform.register()
    soup = make(client)
    for year in (1999, 3001):
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None, year=year):
                return datetime(year, 6, 1, tzinfo=tz)
        monkeypatch.setattr(planned_meals, "datetime", Clock)
        saved = plan(client, f"in {year}", recipe_id=soup["id"], planned_on=day)
        assert saved in listed(client, day, day)
        assert rows(platform, "SELECT created_at FROM planned_meals ORDER BY rowid DESC")[0][0].startswith(str(year))
        refused(client.get(URL), 422, "invalid_request")
        refused(client.post(URL, json={"operation_id": "no day", "slot": "dinner", "kind": "cook", "recipe_id": soup["id"]}),
                422, "invalid_request")


def test_a_range_of_days_is_checked(platform):
    client = platform.register()
    soup = make(client)
    first, last = (plan(client, day, recipe_id=soup["id"], planned_on=day) for day in ("2026-12-01", "2027-01-31"))
    plan(client, "after", recipe_id=soup["id"], planned_on="2027-02-01")
    assert listed(client, "2026-12-01", "2027-01-31") == [first, last]
    for asked in ({"start_on": "2026-12-01", "end_on": "2027-02-01"}, {"start_on": NEXT_DAY, "end_on": DAY},
                  {"start_on": DAY}, {"end_on": DAY}, {"start_on": "2026-02-30", "end_on": "2026-03-01"}):
        refused(client.get(URL, params=asked), 422, "invalid_request")


def test_a_malformed_plan_is_refused(platform):
    client = platform.register()
    soup = make(client)
    dinner = meal(client, [(soup, "1")])
    source = plan(client, recipe_id=soup["id"])
    before = everything(platform)
    left = {"kind": "leftovers", "portions": 2}
    for number, body in enumerate((
            {}, {"recipe_id": soup["id"], "meal_id": dinner["id"]}, {"recipe_id": ""}, {"recipe_id": 7},
            {"recipe_id": soup["id"], "portions": 2}, {"recipe_id": soup["id"], "scale": None},
            {"recipe_id": soup["id"], "scale": "1", "portions": 2},
            {"recipe_id": soup["id"], "leftover_of_id": source["id"]},
            {"recipe_id": soup["id"], "kind": "leftovers"}, {"recipe_id": soup["id"], **left, "scale": "1"},
            {**left}, {**left, "recipe_id": soup["id"], "meal_id": dinner["id"]},
            {"recipe_id": soup["id"], "slot": "brunch"}, {"recipe_id": soup["id"], "slot": None},
            {"recipe_id": soup["id"], "kind": "order"}, {"recipe_id": soup["id"], "position": -1},
            {"recipe_id": soup["id"], "position": "0"}, {"recipe_id": soup["id"], "position": True},
            {"recipe_id": soup["id"], "notes": "x"}, {"recipe_id": soup["id"], "household_id": "x"})):
        refused(ask(client, f"bad-{number}", **body), 422, "invalid_request")
    for number, fields in enumerate(({"slot": "brunch"}, {"portions": 2}, {"scale": None}, {"position": None},
                                     {"position": -1}, {"leftover_of_id": source["id"]}, {"version": 0})):
        refused(change(client, source, f"bad-change-{number}", **fields), 422, "invalid_request")
    assert client.put(f"{URL}/{source['id']}/cook", json={"operation_id": "x", "version": 1}).status_code == 422
    assert everything(platform) == before


def test_scale_and_portions_have_limits(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    dinner = meal(client, [(soup, "1"), dish_of(bread, "5", included=False)], multiplier="2")
    saved, rest = plan(client, recipe_id=soup["id"]), leftovers(client, recipe_id=soup["id"])
    grand = plan(client, "grand", meal_id=dinner["id"], scale="100")
    before = everything(platform)
    for number, scale in enumerate(("0", "1001", "abc", "-1", "", "1/0", "1e2", 2)):
        refused(ask(client, f"scale-{number}", recipe_id=soup["id"], scale=scale), 422, "invalid_request")
        refused(change(client, saved, f"rescale-{number}", scale=scale), 422, "invalid_request")
    refused(ask(client, "too large", meal_id=dinner["id"], scale="100.1"), 422, "invalid_request")
    refused(change(client, grand, scale="100.1"), 422, "invalid_request")
    for number, portions in enumerate((0, 1001, 2.5, "2", True, None)):
        refused(ask(client, f"portions-{number}", recipe_id=soup["id"], kind="leftovers", portions=portions), 422,
                "invalid_request")
        refused(change(client, rest, f"reportion-{number}", portions=portions), 422, "invalid_request")
    assert everything(platform) == before
    assert ok(change(client, saved, scale="1000"))["scale"] == "1000"
    assert ok(change(client, rest, "most", portions=1000))["portions"] == 1000
    # A meal that grew later does not hold its plan on a day.
    ok(put(client, dinner, "grow", multiplier="20"))
    assert ok(change(client, grand, "move", planned_on=NEXT_DAY))["scale"] == "100"


def test_a_full_day_refuses_another_plan(platform):
    client = platform.register()
    soup = make(client)
    full = [plan(client, f"full-{number}", recipe_id=soup["id"], slot=("lunch", "dinner")[number % 2]) for number in range(20)]
    other = plan(client, "other", recipe_id=soup["id"], planned_on=NEXT_DAY)
    before = everything(platform)
    refused(ask(client, "extra", recipe_id=soup["id"]), 409, "blocked")
    refused(change(client, other, planned_on=DAY), 409, "blocked")
    assert everything(platform) == before
    neighbour = platform.register("bob")
    plan(neighbour, recipe_id=make(neighbour)["id"])
    ok(change(client, full[0], "edit", scale="2", slot="snack"))
    ok(change(client, full[2], "reorder", position=5))
    ok(drop(client, full[1]))
    ok(change(client, other, "now", planned_on=DAY))


def test_a_plan_goes_where_it_is_put(platform):
    client = platform.register()
    soup = make(client)
    a, b, c = (plan(client, name, recipe_id=soup["id"]) for name in "abc")

    def order(day=DAY):
        return [each["id"] for each in listed(client, day, day)]
    assert order() == [a["id"], b["id"], c["id"]]
    first = plan(client, "first", recipe_id=soup["id"], position=0)
    past = plan(client, "past", recipe_id=soup["id"], position=10**30)
    assert order() == [each["id"] for each in (first, a, b, c, past)]
    moved = ok(change(client, past, position=2))
    assert order() == [each["id"] for each in (first, a, past, b, c)]
    ok(change(client, moved, "last", position=99))
    assert order() == [each["id"] for each in (first, a, b, c, past)]
    # The others made room without a new version.
    assert [each["version"] for each in listed(client)] == [1, 1, 1, 1, 3]
    waiting = [plan(client, f"waiting-{number}", recipe_id=soup["id"], planned_on=NEXT_DAY) for number in range(2)]
    ok(change(client, a, "to the end", planned_on=NEXT_DAY))
    ok(change(client, b, "to the front", planned_on=NEXT_DAY, position=0))
    assert order(NEXT_DAY) == [b["id"], waiting[0]["id"], waiting[1]["id"], a["id"]]
    assert order() == [first["id"], c["id"], past["id"]]


# Changing and removing


def test_a_moved_plan_keeps_its_id(platform):
    client = platform.register()
    saved = plan(client, recipe_id=make(client)["id"], scale="2")
    moved = ok(change(client, saved, planned_on=NEXT_DAY))
    assert moved == {**saved, "version": 2, "planned_on": NEXT_DAY}
    assert (listed(client), listed(client, NEXT_DAY, NEXT_DAY)) == ([], [moved])


def test_removing_a_plan_leaves_the_recipe(platform):
    client = platform.register()
    soup = make(client)
    before = client.get(f"/api/recipes/{soup['id']}").json()
    saved = plan(client, recipe_id=soup["id"])
    start = everything(platform)
    assert ok(drop(client, saved)) == {"id": saved["id"], "deleted": True}
    assert changed(start, everything(platform)) == WRITTEN
    assert client.get(f"/api/recipes/{soup['id']}").json() == before
    assert listed(client) == []


def test_a_change_keeps_what_was_not_sent(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    source = plan(client, recipe_id=soup["id"], scale="3")
    rest = leftovers(client, recipe_id=soup["id"], leftover_of_id=source["id"])
    assert ok(change(client, source, slot="lunch")) == {**source, "version": 2, "slot": "lunch"}
    alone = ok(change(client, rest, "alone", leftover_of_id=None))
    assert alone == {**rest, "version": 2, "leftover_of_id": None}
    assert ok(change(client, alone, "again", leftover_of_id=source["id"], portions=4)) == {**rest, "version": 3, "portions": 4}
    before = everything(platform)
    for number, fields in enumerate(({"recipe_id": bread["id"]}, {"meal_id": None}, {"kind": "leftovers"})):
        refused(change(client, shown(client, source), f"fixed-{number}", slot="snack", **fields), 422, "invalid_request")
    assert everything(platform) == before


def test_a_change_of_nothing_records_nothing(platform):
    client = platform.register()
    soup = make(client)
    saved, last = (plan(client, name, recipe_id=soup["id"]) for name in ("first", "last"))
    before = everything(platform)
    refused(change(client, saved, "empty"), 422, "invalid_request")
    assert ok(change(client, saved, "same", planned_on=DAY, slot="dinner", scale="1", position=0, leftover_of_id=None)) == saved
    assert ok(change(client, last, "still last", position=7)) == last
    assert ok(link(client, saved, "no cook")) == saved
    assert changed(before, everything(platform)) == {"operations"}


def test_an_old_version_saves_nothing(platform):
    client = platform.register()
    soup = make(client)
    saved, record_of = plan(client, recipe_id=soup["id"]), cook_record(client, soup)
    ok(change(platform.login(), saved, slot="lunch"))
    before = everything(platform)
    for number, late in enumerate((lambda key: change(client, saved, key, planned_on=NEXT_DAY),
                                   lambda key: link(client, saved, key, record=record_of["id"]),
                                   lambda key: drop(client, saved, key))):
        assert refused(late(f"late-{number}"), 409, "planned_meal_changed")["version"] == 2
    assert everything(platform) == before


def test_leftovers_come_from_a_cook_plan_of_the_same_food(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    dinner = meal(client, [(soup, "1")])
    wrong = [plan(client, "bread", recipe_id=bread["id"]), plan(client, "meal", meal_id=dinner["id"]),
             leftovers(client, "other", recipe_id=soup["id"])]
    rest = leftovers(client, recipe_id=soup["id"])
    before = everything(platform)
    for number, source in enumerate([*wrong, rest]):
        refused(ask(client, f"add-{number}", kind="leftovers", portions=1, recipe_id=soup["id"], leftover_of_id=source["id"]),
                422, "invalid_request")
        refused(change(client, rest, f"set-{number}", leftover_of_id=source["id"]), 422, "invalid_request")
    # The leftovers are still there. Only their source is not.
    gone = refused(change(client, rest, "unknown", leftover_of_id="unknown"), 404, "not_found")
    assert "come from" in gone["message"]
    assert everything(platform) == before


def test_leftovers_outlive_the_plan_they_came_from(platform):
    client = platform.register()
    soup = make(client)
    source = plan(client, recipe_id=soup["id"])
    rest = leftovers(client, recipe_id=soup["id"], leftover_of_id=source["id"])
    later = ok(change(client, source, planned_on="2027-03-01"))
    assert shown(client, rest) == rest
    ok(drop(client, later))
    assert shown(client, rest) == {**rest, "leftover_of_id": None}


def test_a_renamed_recipe_or_meal_keeps_its_plans(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    dinner = meal(client, [(soup, "1")])
    first, second = plan(client, "recipe", recipe_id=soup["id"]), plan(client, "meal", meal_id=dinner["id"])
    edit(client, soup, title="Stew")
    renamed = put(client, dinner, "rename", name="Bread night", dishes=[dish_of(bread)])
    assert ok(renamed)["version"] == 2
    assert listed(client) == [{**first, "title": "Stew"}, {**second, "title": "Bread night"}]


# Cooking


def test_a_cook_record_makes_a_plan_cooked(platform):
    client = platform.register()
    soup = make(client)
    saved, made = plan(client, recipe_id=soup["id"]), cook_record(client, soup)
    linked = ok(link(client, saved, record=made["id"]))
    assert linked == {**saved, "version": 2, "cook_record_id": made["id"], "status": "cooked"}
    history = client.get(f"/api/recipes/{soup['id']}/cook-records").json()
    ok(drop(client, linked))
    assert client.get(f"/api/recipes/{soup['id']}/cook-records").json() == history
    assert history["cook_records"][0]["id"] == made["id"]


def test_one_of_two_equal_plans_is_cooked(platform):
    client = platform.register()
    soup = make(client)
    _, second = plan(client, "one", recipe_id=soup["id"]), plan(client, "two", recipe_id=soup["id"])
    ok(link(client, second, record=cook_record(client, soup)["id"]))
    assert [each["status"] for each in listed(client)] == ["planned", "cooked"]


def test_a_cook_session_moves_its_plans_along(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    dinner = meal(client, [(soup, "1"), (soup, "2"), (bread, "1")], multiplier="1")
    souped, whole = plan(client, "soup", recipe_id=soup["id"]), plan(client, "meal", meal_id=dinner["id"])
    session = from_meal(client, dinner)
    souped, whole = ok(link(client, souped, session=session["id"])), ok(link(client, whole, "whole", session=session["id"]))
    assert souped["status"] == whole["status"] == "cooking"
    first, second, last = (dish["id"] for dish in dinner["dishes"])
    # The last dish of the soup first, so that no single one speaks for the others.
    record(client, session, second)
    assert (status(client, souped), status(client, whole)) == ("cooking", "cooking")
    record(client, session, first, key="second", version=2)
    assert (status(client, souped), status(client, whole)) == ("cooked", "cooking")
    record(client, session, last, key="last", version=3)
    assert listed(client) == [{**souped, "status": "cooked"}, {**whole, "status": "cooked"}]


def test_what_was_recorded_stays_cooked_when_the_rest_is_abandoned(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    dinner = meal(client, [(soup, "1"), (bread, "1")], multiplier="1")
    plans = [plan(client, "soup", recipe_id=soup["id"]), plan(client, "bread", recipe_id=bread["id"]),
             plan(client, "meal", meal_id=dinner["id"])]
    session = from_meal(client, dinner)
    linked = [ok(link(client, each, f"link-{number}", session=session["id"])) for number, each in enumerate(plans)]
    record(client, session, dinner["dishes"][0]["id"])
    ok(abandon(client, session["id"], 2))
    assert [status(client, each) for each in linked] == ["cooked", "planned", "planned"]
    # The recorded dish can still be linked. The others cannot.
    for number, each in enumerate(linked):
        cleared = ok(link(client, each, f"clear-{number}"))
        again = link(client, cleared, f"again-{number}", session=session["id"])
        if number == 0:
            assert ok(again)["status"] == "cooked"
        else:
            assert refused(again, 409, "already_closed")["state"] == "abandoned"


def test_an_abandoned_cook_fulfils_nothing(platform):
    client = platform.register()
    soup = make(client)
    saved, session = plan(client, recipe_id=soup["id"]), cooking(client, soup)
    linked = ok(link(client, saved, session=session["id"]))
    ok(abandon(client, session["id"], 1))
    assert shown(client, saved) == {**linked, "status": "planned"}
    before = everything(platform)
    refused(link(client, linked, "same", session=session["id"]), 409, "already_closed")
    other = plan(client, "other", recipe_id=soup["id"])
    assert refused(link(client, other, "late", session=session["id"]), 409, "already_closed")["state"] == "abandoned"
    assert before["cook_sessions"] == everything(platform)["cook_sessions"]
    made = cook_record(client, soup)
    assert ok(link(client, linked, "again", record=made["id"])) == {
        **linked, "version": 3, "cook_session_id": None, "cook_record_id": made["id"], "status": "cooked"}


def test_only_a_fitting_cook_is_linked(platform):
    client = platform.register()
    sauce = make(client, "Sauce", outputs=[{"id": "temp:red", "label": "Sauce", "yield": {"amount": "400", "unit": "g"}}])
    soup, bread = make(client), make(client, "Bread")
    pasta = make(client, "Pasta", components=[use(sauce, "200")])
    dinner = meal(client, [(soup, "1")], multiplier="1")
    twin = meal(client, [(soup, "1")], "twin", "Twin", "1")
    souped, whole = plan(client, "soup", recipe_id=soup["id"]), plan(client, "meal", meal_id=dinner["id"])
    sauced = plan(client, "sauce", recipe_id=sauce["id"])
    of_bread, of_soup = cook_record(client, bread, "bread record"), cook_record(client, soup, "soup record")
    one_off = cook_session(client, [{**dinner["dishes"][0]}], "one-off")
    other_meal, whole_meal = from_meal(client, twin, "twin cook"), from_meal(client, dinner)
    bread_cook, pasta_cook = cooking(client, bread, key="bread"), cooking(client, pasta, key="pasta")
    before = everything(platform)
    assert [scope["recipe_id"] for scope in json.loads(rows(platform, "SELECT snapshot FROM cook_sessions WHERE id='"
        + pasta_cook["id"] + "'")[0][0])["scopes"]] == [pasta["id"], sauce["id"]]
    for number, (target, cook) in enumerate((
            (souped, {"record": of_bread["id"]}), (whole, {"record": of_soup["id"]}), (souped, {"session": bread_cook["id"]}),
            (sauced, {"session": pasta_cook["id"]}), (whole, {"session": one_off["id"]}),
            (whole, {"session": other_meal["id"]}))):
        refused(link(client, target, f"wrong-{number}", **cook), 422, "invalid_request")
    for number, cook in enumerate(({"record": "unknown"}, {"session": "unknown"}, {"record": one_off["id"]})):
        refused(link(client, souped, f"unknown-{number}", **cook), 404, "not_found")
    assert everything(platform) == before
    first = ok(link(client, souped, "one-off dish", session=one_off["id"]))
    ok(link(client, first, "meal dish", session=whole_meal["id"]))
    assert ok(link(client, whole, "whole", session=whole_meal["id"]))["status"] == "cooking"


def test_one_cook_fulfils_one_plan_of_each_food(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    first, second = plan(client, "one", recipe_id=soup["id"]), plan(client, "two", recipe_id=soup["id"])
    third = plan(client, "bread", recipe_id=bread["id"])
    session, made = cooking(client, soup, bread), cook_record(client, soup)
    linked = ok(link(client, first, session=session["id"]))
    ok(link(client, third, "bread link", session=session["id"]))
    before = everything(platform)
    assert refused(link(client, second, "twice", session=session["id"]), 409, "already_exists")["planned_meal_id"] == first["id"]
    assert everything(platform) == before
    ok(link(client, linked, "record", record=made["id"]))
    assert refused(link(client, second, "record twice", record=made["id"]), 409, "already_exists")["planned_meal_id"] == first["id"]
    # The cook session is free again.
    assert ok(link(client, second, "freed", session=session["id"]))["status"] == "cooking"


def test_a_cook_link_is_single_and_can_be_cleared(platform):
    client = platform.register()
    soup = make(client)
    saved, rest = plan(client, recipe_id=soup["id"]), leftovers(client, recipe_id=soup["id"])
    made, session = cook_record(client, soup), cooking(client, soup)
    before = everything(platform)
    refused(link(client, saved, "both", record=made["id"], session=session["id"]), 422, "invalid_request")
    refused(link(client, rest, "leftovers", record=made["id"]), 422, "invalid_request")
    refused(link(client, rest, "leftovers cook", session=session["id"]), 422, "invalid_request")
    assert everything(platform) == before
    linked = ok(link(client, saved, record=made["id"]))
    assert ok(link(client, linked, "clear")) == {**saved, "version": 3}
    after = everything(platform)
    assert {name: after[name] for name in after if name.startswith("cook_")} == {
        name: before[name] for name in before if name.startswith("cook_")}


# Archiving and removing recipes and meals


def test_an_archived_recipe_keeps_its_plans(platform):
    client = platform.register()
    soup = make(client)
    saved, rest = plan(client, recipe_id=soup["id"]), leftovers(client, recipe_id=soup["id"])
    session = cooking(client, soup)
    archive(client, soup)
    assert listed(client, DAY, NEXT_DAY) == [{**saved, "archived": True}, {**rest, "archived": True}]
    before = everything(platform)
    refused(ask(client, "new", recipe_id=soup["id"]), 409, "recipe_archived")
    refused(ask(client, "new leftovers", recipe_id=soup["id"], kind="leftovers", portions=1), 409, "recipe_archived")
    assert everything(platform) == before
    moved = ok(change(client, saved, planned_on=NEXT_DAY, scale="2"))
    linked = ok(link(client, moved, session=session["id"]))
    assert (linked["archived"], linked["status"]) == (True, "cooking")
    ok(drop(client, linked))
    archive(client, soup, "unarchive")
    assert listed(client, DAY, NEXT_DAY) == [rest]
    plan(client, "back", recipe_id=soup["id"])


def test_a_meal_with_an_archived_recipe_is_planned(platform):
    client = platform.register()
    soup, bread, cake = make(client), make(client, "Bread"), make(client, "Cake")
    dinner = meal(client, [(soup, "1"), (bread, "1"), dish_of(cake, included=False)])
    archive(client, cake)
    assert plan(client, "omitted", meal_id=dinner["id"])["archived"] is False
    archive(client, bread)
    saved = plan(client, "archived", meal_id=dinner["id"])
    assert saved["archived"] is True and listed(client) == [{**listed(client)[0], "archived": True}, saved]


def test_the_removal_preview_counts_plans(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    plan(client, "bread", recipe_id=bread["id"])
    archive(client, soup)
    assert "planned_meal_count" not in removal(client, soup)
    archive(client, soup, "unarchive")
    plan(client, "past", recipe_id=soup["id"], planned_on="2001-01-01")
    plan(client, "next", recipe_id=soup["id"])
    leftovers(client, recipe_id=soup["id"])
    before = everything(platform)
    seen = removal(client, soup)
    assert seen["planned_meal_count"] == 3
    assert ok(client.get(f"/api/recipes/{soup['id']}/dependencies"))["planned_meal_count"] == 3
    assert everything(platform) == before
    client.post(f"/api/recipes/{soup['id']}/archive", json={"operation_id": "archive again", "base_revision": soup["revision_id"]})
    assert removal(client, soup)["blocked_reason"] is None


def full_kitchen(client):
    """Stock, a grocery list, a cook record, a picture, two cooks and plans of two recipes and a meal."""
    packed_dinner(client)
    soup, bread = make(client), make(client, "Bread")
    assert send_photo(client, bread).status_code == 200
    cook_record(client, bread)
    dinner = meal(client, [(bread, "1")], "bread night", "Bread night", "1")
    shared = cooking(client, soup, bread, key="shared")
    kept = plan(client, "bread", recipe_id=bread["id"], slot="lunch")
    kept = ok(link(client, kept, "bread cook", session=shared["id"]))
    leftovers(client, "bread rest", recipe_id=bread["id"], leftover_of_id=kept["id"])
    ok(abandon(client, shared["id"], 1))
    return soup, bread, dinner, kept


def test_removing_a_recipe_takes_its_plans(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    source = plan(client, recipe_id=soup["id"])
    leftovers(client, recipe_id=soup["id"], leftover_of_id=source["id"])
    kept = plan(client, "bread", recipe_id=bread["id"])
    archive(client, soup)
    assert ok(purge(client, soup, removal(client, soup)["preview_digest"], "purge")) == {"removed": soup["id"]}
    assert listed(client, DAY, NEXT_DAY) == [kept]
    assert rows(platform, "PRAGMA foreign_key_check") == []


def test_removal_takes_plans_and_nothing_else(platform):
    client = platform.register()
    soup, _, dinner, kept = full_kitchen(client)
    source = plan(client, "soup", recipe_id=soup["id"])
    leftovers(client, "soup rest", recipe_id=soup["id"], leftover_of_id=source["id"])
    plan(client, "meal", meal_id=dinner["id"])
    leftovers(client, "meal rest", meal_id=dinner["id"])
    archive(client, soup)
    seen, before, events = removal(client, soup), everything(platform), len(observed(platform))
    others = [each for each in listed(client, DAY, NEXT_DAY) if each["recipe_id"] != soup["id"]]

    ok(purge(client, soup, seen["preview_digest"], "purge"))

    after = everything(platform)
    # The abandoned cook session already went with the recipe. The bread plan only loses its link to it.
    assert changed(before, after) == {
        "recipes", "revisions", "recipe_words", "cook_sessions", "cook_session_pins", *WRITTEN}
    assert seen["abandoned_cook_session_count"] == 1
    assert listed(client, DAY, NEXT_DAY) == [
        {**each, "cook_session_id": None} if each["id"] == kept["id"] else each for each in others]
    assert len(observed(platform)) == events

    left = [each for each in listed(client, DAY, NEXT_DAY) if each["meal_id"] is None]
    response = client.request("DELETE", f"/api/meals/{dinner['id']}", json={"operation_id": "delete", "version": 1})
    assert ok(response)["planned_meal_count"] == 2
    assert changed(after, everything(platform)) == {"meals", "meal_dishes", *WRITTEN}
    assert listed(client, DAY, NEXT_DAY) == left and len(left) == 2
    assert len(observed(platform)) == events


def test_a_plan_after_the_preview_stops_the_removal(platform):
    client = platform.register()
    soup = make(client)
    session = cooking(client, soup)
    first = plan(client, recipe_id=soup["id"])
    ok(abandon(client, session["id"], 1))
    archive(client, soup)
    seen = removal(client, soup)
    archive(client, soup, "unarchive")
    second = plan(client, "second", recipe_id=soup["id"], planned_on=NEXT_DAY)
    client.post(f"/api/recipes/{soup['id']}/archive", json={"operation_id": "again", "base_revision": soup["revision_id"]})
    before = everything(platform)
    refused(purge(client, soup, seen["preview_digest"], "purge"), 409, "preview_changed")
    assert everything(platform) == before
    assert [each["id"] for each in listed(client, DAY, NEXT_DAY)] == [first["id"], second["id"]]


def test_a_swapped_plan_stops_the_removal(platform):
    client = platform.register()
    soup = make(client)
    first = plan(client, recipe_id=soup["id"])
    archive(client, soup)
    seen = removal(client, soup)
    archive(client, soup, "unarchive")
    ok(drop(client, first))
    plan(client, "second", recipe_id=soup["id"])
    client.post(f"/api/recipes/{soup['id']}/archive", json={"operation_id": "again", "base_revision": soup["revision_id"]})
    now = removal(client, soup)
    assert {**now, "preview_digest": None} == {**seen, "preview_digest": None}
    refused(purge(client, soup, seen["preview_digest"], "purge"), 409, "preview_changed")
    ok(purge(client, soup, now["preview_digest"], "purge again"))


def test_deleting_a_meal_takes_and_counts_its_plans(platform):
    client = platform.register()
    soup = make(client)
    dinner, empty = meal(client, [(soup, "1")]), meal(client, [(soup, "1")], "empty", "Empty")
    past = plan(client, "past", meal_id=dinner["id"], planned_on="2001-01-01")
    leftovers(client, meal_id=dinner["id"], leftover_of_id=past["id"])
    kept = plan(client, recipe_id=soup["id"])

    def delete(saved, key="delete"):
        return client.request("DELETE", f"/api/meals/{saved['id']}", json={"operation_id": "delete " + key, "version": 1})
    session = from_meal(client, dinner)
    refused(delete(dinner, "cooking"), 409, "blocked")
    assert len(rows(platform, "SELECT 1 FROM planned_meals")) == 3
    ok(abandon(client, session["id"], 1))
    first = ok(delete(dinner))
    assert first == {"id": dinner["id"], "deleted": True, "planned_meal_count": 2}
    assert ok(delete(dinner)) == first
    assert ok(delete(empty, "empty"))["planned_meal_count"] == 0
    assert rows(platform, "SELECT id FROM planned_meals") == [(kept["id"],)]


def test_retries_after_removal_say_it_is_gone(platform):
    client = platform.register()
    soup, bread = make(client, "Zanzibar soup"), make(client, "Bread")
    dinner = meal(client, [(bread, "1")], name="Zebra night")
    subjects = {"recipe": {"recipe_id": soup["id"]}, "meal": {"meal_id": dinner["id"]}, "alone": {"recipe_id": bread["id"]}}
    sent = []
    for name, subject in subjects.items():
        saved = plan(client, f"{name} add", **subject)
        moved = ok(change(client, saved, f"{name} move", planned_on=NEXT_DAY))
        cook = (from_meal(client, dinner, "meal cook") if name == "meal" else
                cooking(client, soup if name == "recipe" else bread, key=f"{name} cook"))
        linked = ok(link(client, moved, f"{name} link", session=cook["id"]))
        ok(abandon(client, cook["id"], 1, f"{name} abandon"))
        # Bound now, so each retry is the request that was sent.
        sent += [(name, lambda n=name, s=subject: ask(client, f"{n} add", **s)),
                 (name, lambda n=name, p=saved: change(client, p, f"{n} move", planned_on=NEXT_DAY)),
                 (name, lambda n=name, p=moved, c=cook: link(client, p, f"{n} link", session=c["id"]))]
        if name == "alone":
            ok(drop(client, linked))
    archive(client, soup)
    ok(purge(client, soup, removal(client, soup)["preview_digest"], "purge"))
    ok(client.request("DELETE", f"/api/meals/{dinner['id']}", json={"operation_id": "delete", "version": 1}))
    for name, retry in sent:
        refused(retry(), 410, "removed")
    replies = " ".join(response for response, in rows(platform, "SELECT response FROM operations"))
    assert "Zanzibar" not in replies and "Zebra" not in replies
    refused(client.get(f"{URL}/{linked['id']}"), 404, "not_found")


def test_a_variant_copies_no_plans(platform):
    client = platform.register()
    soup = make(client)
    saved = plan(client, recipe_id=soup["id"])
    made = client.post(f"/api/recipes/{soup['id']}/variants", json={
        "operation_id": "variant", "base_revision": soup["revision_id"], "revision_id": soup["revision_id"]})
    assert made.is_success, made.text
    assert listed(client) == [saved]


# What planning leaves alone, who may plan and how writes are saved


def test_planning_changes_nothing_else(platform):
    client = platform.register()
    soup, bread, dinner, _ = full_kitchen(client)
    made, session = cook_record(client, soup, "soup record"), cooking(client, soup, key="soup")
    before = everything(platform)
    saved = plan(client, recipe_id=soup["id"])
    leftovers(client, recipe_id=soup["id"], leftover_of_id=saved["id"])
    plan(client, "meal", meal_id=dinner["id"])
    saved = ok(change(client, saved, planned_on=NEXT_DAY, scale="2", position=0))
    saved = ok(link(client, saved, session=session["id"]))
    saved = ok(link(client, saved, "record", record=made["id"]))
    saved = ok(link(client, saved, "clear"))
    listed(client, DAY, NEXT_DAY)
    ok(drop(client, saved))
    after = everything(platform)
    assert changed(before, after) == WRITTEN
    assert all(before[name] for name in ("stock_balances", "stock_changes", "grocery_lists", "cook_records", "cook_sessions"))


def test_plans_stay_in_their_household(platform):
    client, bob = platform.register(), platform.register("bob")
    soup, bobs = make(client), make(bob)
    dinner = meal(client, [(soup, "1")])
    saved = plan(client, recipe_id=soup["id"])
    made, session = cook_record(client, soup), cooking(client, soup)
    own = plan(bob, recipe_id=bobs["id"])
    rest = leftovers(bob, recipe_id=bobs["id"])
    before = everything(platform)
    assert listed(bob) == [own]
    for number, attempt in enumerate((
            lambda key: bob.get(f"{URL}/{saved['id']}"), lambda key: change(bob, saved, key, slot="lunch"),
            lambda key: link(bob, saved, key), lambda key: drop(bob, saved, key),
            lambda key: ask(bob, key, recipe_id=soup["id"]), lambda key: ask(bob, key, meal_id=dinner["id"]),
            lambda key: ask(bob, key, recipe_id=bobs["id"], kind="leftovers", portions=1, leftover_of_id=saved["id"]),
            lambda key: change(bob, rest, key, leftover_of_id=saved["id"]),
            lambda key: link(bob, own, key, record=made["id"]), lambda key: link(bob, own, key, session=session["id"]))):
        response = attempt(f"foreign-{number}")
        refused(response, 404, "not_found")
        assert "Soup" not in response.text
    assert everything(platform) == before


def test_plans_need_a_sign_in(platform):
    client, guest = platform.register(), platform.client()
    saved = plan(client, recipe_id=make(client)["id"])
    before = everything(platform)
    for response in (guest.get(URL, params={"start_on": DAY, "end_on": DAY}), guest.get(f"{URL}/{saved['id']}"),
                     ask(guest, recipe_id=saved["recipe_id"]), change(guest, saved, slot="lunch"), link(guest, saved),
                     drop(guest, saved)):
        assert response.status_code == 401
    assert everything(platform) == before


def test_a_retry_returns_the_first_reply(platform):
    client = platform.register()
    soup = make(client)
    discard_success(lambda: ask(client, recipe_id=soup["id"]))
    saved = plan(client, recipe_id=soup["id"])
    discard_success(lambda: change(client, saved, planned_on=NEXT_DAY))
    moved = ok(change(client, saved, planned_on=NEXT_DAY))
    linked = ok(link(client, moved, session=cooking(client, soup)["id"]))
    later = ok(change(client, linked, "later", slot="snack"))
    assert (moved["version"], later["version"]) == (2, 4)
    before = everything(platform)
    assert plan(client, recipe_id=soup["id"]) == saved
    assert ok(change(client, saved, planned_on=NEXT_DAY)) == moved
    assert ok(link(client, moved, session=linked["cook_session_id"])) == linked
    refused(change(client, saved, planned_on=DAY), 409, "key_reused")
    assert everything(platform) == before
    gone = ok(drop(client, later))
    assert ok(drop(client, later)) == gone


def test_two_devices_plan_the_same_slot(platform):
    client = platform.register()
    soup, second = make(client), platform.login()
    left, right = race_writes(platform.app.state.engine, lambda: plan(client, "left", recipe_id=soup["id"]),
                              lambda: plan(second, "right", recipe_id=soup["id"]))
    seen = listed(client)
    assert seen == listed(second) and {each["id"] for each in seen} == {left["id"], right["id"]}
    assert rows(platform, "SELECT position FROM planned_meals ORDER BY position") == [(0,), (1,)]


def test_two_devices_add_one_plan(platform):
    client = platform.register()
    soup, second = make(client), platform.login()
    left, right = race_writes(platform.app.state.engine, lambda: plan(client, recipe_id=soup["id"]),
                              lambda: plan(second, recipe_id=soup["id"]))
    assert left == right and listed(client) == [left]
    assert len(observed(platform)) == 1


def test_a_failed_write_leaves_nothing(platform):
    client = platform.register()
    soup = make(client)
    first, second = plan(client, "first", recipe_id=soup["id"]), plan(client, "second", recipe_id=soup["id"])
    session = cooking(client, soup)
    before = everything(platform)
    with fail_after_write(platform.app.state.engine):
        for attempt in (lambda: ask(client, "third", recipe_id=soup["id"], position=0),
                        lambda: change(client, second, position=0),
                        lambda: link(client, first, session=session["id"]), lambda: drop(client, first)):
            with pytest.raises(Exception, match="fixture failure"):
                attempt()
    assert everything(platform) == before


def test_a_failed_removal_keeps_every_plan(platform):
    client = platform.register()
    soup, bread = make(client), make(client, "Bread")
    dinner = meal(client, [(bread, "1")])
    source = plan(client, "soup", recipe_id=soup["id"])
    leftovers(client, recipe_id=soup["id"], leftover_of_id=source["id"])
    plan(client, "meal", meal_id=dinner["id"])
    archive(client, soup)
    seen, before = removal(client, soup), everything(platform)
    with fail_after_write(platform.app.state.engine):
        for attempt in (lambda: purge(client, soup, seen["preview_digest"], "purge"),
                        lambda: client.request("DELETE", f"/api/meals/{dinner['id']}",
                                               json={"operation_id": "delete", "version": 1})):
            with pytest.raises(Exception, match="fixture failure"):
                attempt()
    assert everything(platform) == before


def test_each_write_is_observed_once(platform):
    client = platform.register()
    soup = make(client, "Zanzibar soup")
    saved = plan(client, recipe_id=soup["id"])
    moved = ok(change(client, saved, planned_on=NEXT_DAY))
    made = cook_record(client, soup)
    linked = ok(link(client, moved, record=made["id"]))
    cleared = ok(link(client, linked, "clear"))
    ok(drop(client, cleared))
    ok(drop(client, cleared))
    rest = leftovers(client, recipe_id=soup["id"], portions=3)
    kept = {"planned_on": DAY, "slot": "dinner", "position": "0", "kind": "cook", "recipe_id": soup["id"], "scale": "1"}
    later = {**kept, "planned_on": NEXT_DAY}
    seen = observed(platform)
    assert [(event["action"], event["source"], event["result"], event["context"]) for event in seen] == [
        ("planned_meal.saved", saved["id"], "created", kept), ("planned_meal.saved", saved["id"], "edited", later),
        ("planned_meal.cook", saved["id"], "linked", {**later, "cook_record_id": made["id"]}),
        ("planned_meal.cook", saved["id"], "cleared", later), ("planned_meal.deleted", saved["id"], "deleted", later),
        ("planned_meal.saved", rest["id"], "created", {
            "planned_on": NEXT_DAY, "slot": "dinner", "position": "0", "kind": "leftovers", "recipe_id": soup["id"],
            "portions": "3"})]
    assert {event["choice"] for event in seen} == {"deliberate"}
    assert "Zanzibar" not in json.dumps(seen)


# The table by itself


@pytest.fixture
def table(platform):
    """A writable connection with foreign keys on, and a row to change one value of."""
    client = platform.register()
    soup = make(client)
    dinner = meal(client, [(soup, "1")])
    saved, made, session = plan(client, recipe_id=soup["id"]), cook_record(client, soup), cooking(client, soup)
    with closing(sqlite3.connect(platform.path, isolation_level=None)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.row_factory = sqlite3.Row
        row = dict(db.execute("SELECT * FROM planned_meals").fetchone())

        def insert(**changes):
            values = {**row, "id": f"row-{db.total_changes}", **changes}
            db.execute(f"INSERT INTO planned_meals ({','.join(values)}) VALUES ({','.join('?' * len(values))})",
                       list(values.values()))
            return values["id"]
        yield db, insert, {"meal": dinner["id"], "record": made["id"], "session": session["id"], "plan": saved["id"],
                           "recipe": soup["id"]}


def test_the_table_refuses_a_malformed_plan(table):
    db, insert, ids = table
    left = {"kind": "leftovers", "scale": None, "portions": 2}
    for changes in (
            {"meal_id": ids["meal"]}, {"recipe_id": None}, {"portions": 2}, {"scale": None}, {**left, "scale": "1"},
            {**left, "portions": None}, *({**left, "portions": value} for value in (0, 1001, 2.5, "two")),
            *({"planned_on": day} for day in ("2026-02-30", "20261224", 20261224, "2026-12-24T00:00:00", "1999-12-31",
                                              "3000-01-01", "now", "", None)),
            {"slot": "brunch"}, {"kind": "order"}, {"position": -1}, {"position": 0.5}, {"version": 0},
            {"leftover_of_id": ids["plan"]}, {**left, "id": "self", "leftover_of_id": "self"},
            {"cook_record_id": ids["record"], "cook_session_id": ids["session"]},
            {"cook_record_id": ids["record"], "recipe_id": None, "meal_id": ids["meal"]},
            {**left, "cook_record_id": ids["record"]}, {**left, "cook_session_id": ids["session"]},
            {"recipe_id": "unknown"}, {"household_id": "unknown"}, {"created_by": "unknown"}, {"cook_record_id": "unknown"},
            {"cook_session_id": "unknown"}, {**left, "leftover_of_id": "unknown"}):
        # SQLite refuses `now` as a mistake in the check itself.
        with pytest.raises((sqlite3.IntegrityError, sqlite3.OperationalError)):
            insert(**changes)
            pytest.fail(f"The table took {changes}")
    for changes in ({}, left, {**left, "leftover_of_id": ids["plan"]}, {"recipe_id": None, "meal_id": ids["meal"]},
                    {"cook_record_id": ids["record"]}, {"cook_session_id": ids["session"]},
                    {"cook_session_id": ids["session"], "recipe_id": None, "meal_id": ids["meal"]}):
        insert(**changes)
    for changes in ({"cook_record_id": ids["record"]}, {"cook_session_id": ids["session"]}):
        with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
            insert(**changes)


def test_the_table_keeps_what_is_planned(table):
    db, insert, ids = table
    other = insert(recipe_id=None, meal_id=ids["meal"])
    for change in ("kind = 'leftovers', scale = NULL, portions = 1", f"recipe_id = NULL, meal_id = '{ids['meal']}'",
                   "household_id = household_id"):
        with pytest.raises(sqlite3.IntegrityError, match="keeps what it is a plan for"):
            db.execute(f"UPDATE planned_meals SET {change} WHERE id = ?", (ids["plan"],))
    # A forgotten plan stops the removal of its recipe. A meal and a cook session let go by themselves.
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("DELETE FROM recipes WHERE id = ?", (ids["recipe"],))
    insert(id="linked", cook_session_id=ids["session"])
    db.execute("DELETE FROM meals WHERE id = ?", (ids["meal"],))
    db.execute("DELETE FROM cook_sessions WHERE id = ?", (ids["session"],))
    assert db.execute("SELECT COUNT(*) FROM planned_meals WHERE id = ?", (other,)).fetchone()[0] == 0
    assert db.execute("SELECT cook_session_id FROM planned_meals WHERE id = 'linked'").fetchone()[0] is None


def test_plans_survive_restart_and_restore(tmp_path):
    """One file with a picture, stock, a grocery list, cooks and every kind of plan and link."""
    path, restored = tmp_path / "live" / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path) as instance:
        client = instance.register()
        soup, bread, dinner, _ = full_kitchen(client)
        cooked = plan(client, "cooked", recipe_id=bread["id"])
        ok(link(client, cooked, "cooked link", record=client.get(
            f"/api/recipes/{bread['id']}/cook-records").json()["cook_records"][0]["id"]))
        leftovers(client, recipe_id=bread["id"], leftover_of_id=cooked["id"], portions=3)
        whole = plan(client, "whole", meal_id=dinner["id"], position=0)
        ok(link(client, whole, "whole link", session=from_meal(client, dinner)["id"]))
        plan(client, "soup", recipe_id=soup["id"], scale="1/2")
        week = listed(client, DAY, NEXT_DAY)
        before = everything(instance)
    assert {each["status"] for each in week} == {"planned", "cooking", "cooked"} and before["recipe_pictures"]
    assert any(each["leftover_of_id"] for each in week) and any(each["cook_session_id"] for each in week)
    with installation(path) as instance:
        assert listed(instance.login(), DAY, NEXT_DAY) == week
        assert everything(instance)["planned_meals"] == before["planned_meals"]
    restore_backup(path, restored)
    with installation(restored) as instance:
        assert everything(instance)["planned_meals"] == before["planned_meals"]
        client = instance.login()
        assert listed(client, DAY, NEXT_DAY) == week
        ok(drop(client, week[0]))
        assert rows(instance, "PRAGMA foreign_key_check") == []
