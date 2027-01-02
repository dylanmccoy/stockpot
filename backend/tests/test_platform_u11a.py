"""U11A: a cook, the strip and Shopping use the choices that somebody saved for a recipe."""
import sqlite3
from contextlib import closing

import pytest
from pydantic import TypeAdapter
from sqlalchemy.exc import OperationalError

from platform_app import operations, plan_replies, recipe_summaries
from tests.platform_fixtures import dish_of, fail_after_write, race_writes, recipe
from tests.test_platform_b07 import cooks, kitchen, noon, press, pressed, refused, step, timer
from tests.test_platform_b09 import eggs, judged, of, sauce, summary
from tests.test_platform_e04b import edit, reyield, use
from tests.test_platform_e04c import count, quantity_mode
from tests.test_platform_e05a import archive, everything, rows
from tests.test_platform_e05b import BUTTER, OIL, butter, choice, cook, either, line, picked, requirement
from tests.test_platform_e07a import abandon, member, opened, usually
from tests.test_platform_e09b import done as complete, review
from tests.test_platform_h08 import add, asked, chosen, told

EGG = "food:egg"
PARSLEY = "food:parsley"


def url(made):
    return f"/api/recipes/{made['id']}/cooking-plan"


def ok(response):
    assert response.is_success, response.text
    return response.json()


def body(shown, *patches, choices=None, **changes):
    """What the panel sends: everything it shows, with some choices changed."""
    selections = {**shown["selections"]}
    for patch in patches:
        for name, change in patch.items():
            selections[name] = {**selections[name], **change}
    return {"base_revision": shown["revision_id"], "version": shown["version"], "scale": shown["scale"], "checked": shown["checked"],
            "selections": selections, "component_choices": shown["component_choices"] if choices is None else choices, **changes}


def save(client, made, *patches, key="save", **changes):
    return ok(client.put(url(made), json={"operation_id": key, **body(ok(client.get(url(made))), *patches, **changes)}))


def with_plan(plan):
    return {"version": plan["version"], "base_revision": plan["revision_id"]}


def foods(client, started):
    """The food and amount of every line of a cook, its batches included."""
    [dish] = opened(client, started["id"])["snapshot"]["dishes"]
    return [(line["food"].lower(), line["display"]) for part in (dish, *dish["batches"]) for line in part.get("requirements", ()) if line["included"]]


def end(client, started):
    assert abandon(client, started["id"], opened(client, started["id"])["version"], "end " + started["id"]).status_code == 200


def rows_of(shown):
    return [(line["food"].lower(), line["status"]) for line in shown["summary"]["lines"]]


def judged_plan(client, made, scale="1"):
    return ok(client.get(f"/api/recipe-summaries/{made['id']}", params={"scale": scale, "plan": True}))


@pytest.fixture
def alice(kitchen):
    client = kitchen.register()
    for food in (OIL, PARSLEY):
        quantity_mode(client, food)
    return client


def pasta(client, *lines, **document):
    return cook(client, "Pasta", *(lines or [either("100"), eggs("2 eggs", "2")]), servings=4, steps=[{"text": "Fry it for 8 minutes."}], **document)


# Cook with the choices


def test_cook_uses_the_saved_choices_at_the_asked_scale(kitchen, alice):
    made = pasta(alice)
    count(alice, BUTTER, "1000")
    plan = save(alice, made, picked(made, 0, 1))
    before = rows(kitchen, "SELECT * FROM stock_changes")
    started = pressed(alice, recipe_id=made["id"], scale="3/2", plan=with_plan(plan), timer=timer(step(made)))
    assert foods(alice, started) == [("olive oil", "150 g"), ("egg", "3 unit")] and len(started["timers"]) == 1
    assert opened(alice, started["id"])["snapshot"]["dishes"][0]["scale"] == "3/2"
    assert rows(kitchen, "SELECT * FROM stock_changes") == before
    kept = ok(alice.get(url(made)))
    assert (kept["version"], kept["scale"]) == (plan["version"], "1")


def test_without_a_plan_it_is_cooked_as_written(kitchen, alice):
    made = pasta(alice)
    count(alice, BUTTER, "1000")
    save(alice, made, picked(made, 0, 1))
    started = pressed(alice, recipe_id=made["id"])
    assert foods(alice, started)[0] == ("butter", "100 g")


def test_a_planned_dinner_opened_on_its_page(kitchen, alice):
    """Cook on the recipe page, opened from the week before its choices could be read. The servings are those of the week."""
    made = pasta(alice)
    count(alice, BUTTER, "1000")
    save(alice, made, picked(made, 0, 1))
    planned = ok(alice.post("/api/planned-meals", json={"operation_id": "week", "planned_on": "2026-12-25", "slot": "dinner", "kind": "cook",
                                                        "recipe_id": made["id"], "scale": "2"}))
    started = pressed(alice, recipe_id=made["id"], planned_meal_id=planned["id"], plan={"version": None})
    assert foods(alice, started) == [("olive oil", "200 g"), ("egg", "4 unit")]


@pytest.mark.parametrize("known", [True, False])
def test_a_food_that_stock_picked_can_be_cooked(kitchen, alice, known):
    """U14-G3: no butter, 80 g oil, and nobody chose."""
    made = pasta(alice, either("100", "80"))
    count(alice, OIL, "80")
    plan = save(alice, made)
    [line_id] = plan["selections"]
    assert rows_of(plan) == [("olive oil", "had")] and plan["summary"]["status"] == "ready"
    assert plan["selections"][line_id]["explicit"] is False
    started = pressed(alice, recipe_id=made["id"], plan=with_plan(plan) if known else {"version": None})
    assert foods(alice, started) == [("olive oil", "80 g")]
    end(alice, started)
    # Nobody chose, so with butter on hand it is butter again.
    count(alice, BUTTER, "500")
    assert foods(alice, pressed(alice, "again", recipe_id=made["id"], plan=with_plan(plan))) == [("butter", "100 g")]


def test_stock_picks_inside_a_linked_batch(kitchen, alice):
    red = sauce(alice, None, "Red sauce", either("200"))
    made = pasta(alice, eggs(), components=[use(red, "100")])
    count(alice, OIL, "50")
    count(alice, EGG, "1", "unit")
    plan = save(alice, made)
    assert rows_of(plan) == [("egg", "had"), ("olive oil", "had")]
    assert judged(judged_plan(alice, made))[0] == "ready" and add(alice, made) == []
    assert foods(alice, pressed(alice, recipe_id=made["id"], plan=with_plan(plan))) == [("egg", "1 unit"), ("olive oil", "50 g")]


def test_nothing_missing_or_changed_stops_cook(kitchen, alice):
    red = sauce(alice, None, "Red sauce", either("200"))
    made = pasta(alice, either("100"), {"text": "a handful of something"}, components=[use(red, "100")])
    batch = {requirement(red)["id"]: {"choice_id": requirement(red)["choices"][1]["id"], "explicit": True}}
    plan = save(alice, made, picked(made, 0, 1), choices=chosen(made, red, selections=batch))
    assert foods(alice, first := pressed(alice, recipe_id=made["id"], plan=with_plan(plan))) == [("olive oil", "100 g"), ("olive oil", "50 g")]
    end(alice, first)
    reyield(alice, red, "500")
    changed = pressed(alice, "changed", recipe_id=made["id"], plan=with_plan(plan))
    assert foods(alice, changed)[0] == ("olive oil", "100 g")
    end(alice, changed)
    archive(alice, ok(alice.get(f"/api/recipes/{red['id']}")))
    assert foods(alice, pressed(alice, "archived", recipe_id=made["id"], plan=with_plan(plan)))[0] == ("olive oil", "100 g")


def test_start_checks_the_plan_the_page_shows(kitchen, alice):
    made = pasta(alice)
    none = {"version": 0, "base_revision": made["revision_id"]}
    first = save(alice, made, picked(made, 0, 1))
    before = everything(kitchen)
    assert refused(kitchen, press(alice, recipe_id=made["id"], plan=none), 409, "cooking_plan_changed")["version"] == first["version"]
    second = save(alice, made, picked(made, 0, 0), key="second")
    before = everything(kitchen)
    assert refused(kitchen, press(alice, recipe_id=made["id"], plan=with_plan(first)), 409, "cooking_plan_changed")["version"] == second["version"]
    assert everything(kitchen) == before
    ok(alice.request("DELETE", url(made), json={"operation_id": "gone", "version": second["version"]}))
    refused(kitchen, press(alice, recipe_id=made["id"], plan=with_plan(second)), 409, "cooking_plan_changed")
    assert foods(alice, pressed(alice, recipe_id=made["id"], plan=none))[0] == ("butter", "100 g")


def test_a_plan_for_an_earlier_recipe_never_counts(kitchen, alice):
    made = pasta(alice)
    plan = save(alice, made, picked(made, 0, 1))
    now = edit(alice, made, "edit", lambda document: document.update(title="Better pasta"))
    detail = refused(kitchen, press(alice, recipe_id=made["id"], plan=with_plan(plan)), 409, "recipe_changed")
    assert detail["current_revision"] == now["revision_id"] and cooks(alice) == []
    # The page read the recipe again and says that Cook does not use them.
    shown = judged_plan(alice, made)
    assert shown["plan_version"] is None and judged(shown)[1] == ["Butter", "Egg"]
    for key, asked_with in (("known", {"version": plan["version"], "base_revision": now["revision_id"]}), ("unknown", {"version": None})):
        started = pressed(alice, key, recipe_id=made["id"], plan=asked_with)
        assert foods(alice, started)[0] == ("butter", "100 g")
        end(alice, started)


def test_choices_for_a_newer_recipe_than_the_page_shows(kitchen, alice):
    made = pasta(alice)
    old = save(alice, made, picked(made, 0, 0))
    now = edit(alice, made, "edit", lambda document: document.update(title="Better pasta"))
    ok(alice.request("DELETE", url(made), json={"operation_id": "gone", "version": old["version"]}))
    plan = save(alice, now, picked(now, 0, 1), key="on the phone")
    before = everything(kitchen)
    refused(kitchen, press(alice, "one", recipe_id=made["id"], plan=with_plan(old)), 409, "cooking_plan_changed")
    # The page has read the new choices, but still shows the recipe as it was.
    known = {"version": plan["version"], "base_revision": made["revision_id"]}
    assert refused(kitchen, press(alice, "two", recipe_id=made["id"], plan=known), 409, "recipe_changed")["current_revision"] == now["revision_id"]
    assert everything(kitchen) == before
    assert foods(alice, pressed(alice, "three", recipe_id=made["id"], plan=with_plan(plan)))[0] == ("olive oil", "100 g")


def test_a_repeated_start_makes_one_cook(kitchen, alice):
    made = pasta(alice)
    plan = save(alice, made, picked(made, 0, 1))
    first = pressed(alice, recipe_id=made["id"], plan=with_plan(plan))
    later = save(alice, made, picked(made, 0, 0), key="later")
    assert pressed(alice, recipe_id=made["id"], plan=with_plan(plan)) == first
    ok(alice.request("DELETE", url(made), json={"operation_id": "gone", "version": later["version"]}))
    assert pressed(alice, recipe_id=made["id"], plan=with_plan(plan)) == first
    refused(kitchen, press(alice, recipe_id=made["id"], plan=with_plan(later)), 409, "key_reused")
    # Another press goes on with that cook and its foods, whatever is saved now.
    again = pressed(alice, "again", recipe_id=made["id"], plan=with_plan(plan))
    assert (again["id"], again["reused"]) == (first["id"], True) and foods(alice, again)[0][0] == "olive oil"


def test_two_starts_at_once(kitchen, alice):
    mia, made = member(kitchen), pasta(alice)
    plans = {client: save(client, made, picked(made, 0, option), key=f"save {option}") for option, client in ((1, alice), (0, mia))}
    engine = kitchen.app.state.engine
    first, second = race_writes(engine, lambda: press(alice, "a", recipe_id=made["id"], plan=with_plan(plans[alice])),
                                lambda: press(mia, "m", recipe_id=made["id"], plan=with_plan(plans[mia])))
    assert first.status_code == second.status_code == 201 and first.json()["id"] == second.json()["id"]
    [on] = cooks(alice)
    assert foods(alice, on)[0][0] == {"alice": "olive oil", "mia": "butter"}[on["started_by"]]
    end(alice, on)
    same = race_writes(engine, lambda: press(alice, "same", recipe_id=made["id"], plan=with_plan(plans[alice])),
                       lambda: press(kitchen.login(), "same", recipe_id=made["id"], plan=with_plan(plans[alice])))
    assert same[0].json() == same[1].json() and len(cooks(alice)) == 1


def test_a_failed_start_leaves_nothing(kitchen, alice):
    made = pasta(alice)
    plan = save(alice, made, picked(made, 0, 1))
    before = everything(kitchen)
    with fail_after_write(kitchen.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        press(alice, recipe_id=made["id"], plan=with_plan(plan), timer=timer(step(made)))
    assert everything(kitchen) == before


def test_a_wrong_plan_starts_nothing(kitchen, alice):
    made = pasta(alice)
    plan = save(alice, made, picked(made, 0, 1))
    kept = ok(alice.post("/api/meals", json={"operation_id": "meal", "name": "Dinner", "multiplier": "1", "dishes": [dish_of(made)]}))
    before = everything(kitchen)
    for asked_with in ({"version": -1, "base_revision": made["revision_id"]}, {"version": plan["version"]}, {}, {"version": "1", "base_revision": "x"},
                       {"version": None, "base_revision": made["revision_id"]}, {**with_plan(plan), "scale": "2"}):
        refused(kitchen, press(alice, recipe_id=made["id"], plan=asked_with), 422, "invalid_request")
    refused(kitchen, press(alice, meal_id=kept["id"], plan=with_plan(plan)), 422, "invalid_request")
    assert everything(kitchen) == before


def test_choices_belong_to_one_person(kitchen, alice):
    mia, made = member(kitchen), pasta(alice)
    count(alice, BUTTER, "1000")
    count(alice, EGG, "9", "unit")
    save(alice, made, picked(made, 0, 1))
    assert judged(judged_plan(alice, made))[1] == ["Olive oil"]
    shown = judged_plan(mia, made)
    assert (shown["plan_version"], shown["status"]) == (None, "ready")
    started = pressed(mia, recipe_id=made["id"], plan={"version": 0, "base_revision": made["revision_id"]})
    assert foods(mia, started)[0] == ("butter", "100 g")


# What is missing, and Shopping


def test_a_substitute_changes_missing_shopping_and_finish(kitchen, alice):
    made = pasta(alice, butter("100"), eggs("2 eggs", "2"))
    count(alice, EGG, "9", "unit")
    assert judged(judged_plan(alice, made)) == ("missing", ["Butter"], 2, [])
    ghee = {requirement(made)["id"]: {"substitute": "ghee", "substitution_factor": "3/4", "explicit": True}}
    plan = save(alice, made, ghee)
    assert rows_of(plan) == [("ghee", "unsure"), ("egg", "had")] and plan["summary"]["lines"][0]["display"] == "75 g"
    shown = judged_plan(alice, made)
    assert judged(shown) == ("unsure", [], 1, ["ghee"]) and shown["plan_version"] == plan["version"]
    [item] = add(alice, asked(made, selections=plan["selections"]))
    assert told([item]) == [("ghee", "75", "g", "unsure", "added")]
    started = pressed(alice, recipe_id=made["id"], plan=with_plan(plan))
    assert foods(alice, started) == [("ghee", "75 g"), ("egg", "2 unit")]
    before = len(rows(kitchen, "SELECT * FROM stock_changes"))
    complete(alice, started, review(alice, started))
    assert len(rows(kitchen, "SELECT * FROM stock_changes")) == before + 1  # The eggs.


def test_a_chosen_food_in_stock_decides(kitchen, alice):
    made = pasta(alice, either("100"))
    count(alice, OIL, "500")
    plan = save(alice, made, picked(made, 0, 1))
    assert judged(judged_plan(alice, made)) == ("ready", [], 1, [])
    assert judged(judged_plan(alice, made, "6")) == ("missing", ["Olive oil"], 1, [])
    [item] = add(alice, asked(made, "6", selections=plan["selections"]))
    assert told([item]) == [("Olive oil", "100", "g", "missing", "added")]
    count(alice, OIL, "0", operation="ran out", version=1)
    assert judged(judged_plan(alice, made)) == ("missing", ["Olive oil"], 1, [])
    assert foods(alice, pressed(alice, recipe_id=made["id"], plan=with_plan(plan))) == [("olive oil", "100 g")]


def test_an_optional_line_stays_as_decided(kitchen, alice):
    parsley = {**line("1 tbsp parsley", choice("parsley", PARSLEY, "1", "tbsp")), "optional": True}
    unknown = {**line("1 tbsp dukkah", choice("dukkah", None, "1", "tbsp")), "optional": True}
    made = pasta(alice, butter("100"), parsley, unknown)
    count(alice, BUTTER, "100")
    # Until somebody decides, a line without a food is a doubt.
    assert judged(judged_plan(alice, made)) == ("unsure", [], 1, ["1 tbsp dukkah"])
    out, usual = ({requirement(made, index)["id"]: {"included": included, "inclusion_explicit": True} for index in (1, 2)}
                  for included in (False, True))
    for index in (1, 2):
        usually(alice, made, index, "include", f"usually in {index}")
    plan = save(alice, made, out)
    assert rows_of(plan) == [("butter", "had"), ("parsley", "left_out"), ("dukkah", "left_out")]
    assert judged(judged_plan(alice, made)) == ("ready", [], 1, []) and add(alice, asked(made, selections=plan["selections"])) == []
    started = pressed(alice, recipe_id=made["id"], plan=with_plan(plan))
    assert foods(alice, started) == [("butter", "100 g")] and abandon(alice, started["id"], 1).status_code == 200
    plan = save(alice, made, usual, key="in")
    for index in (1, 2):
        usually(alice, made, index, "omit", f"usually out {index}")
    assert [food for food, _ in foods(alice, pressed(alice, "in", recipe_id=made["id"], plan=with_plan(plan)))] == ["butter", "parsley", "dukkah"]


def test_an_original_amount_is_kept(kitchen, alice):
    made = pasta(alice, butter("100"), eggs("2 eggs", "2"))
    plan = save(alice, made, {requirement(made)["id"]: {"scale_mode": "fixed"}})
    items = add(alice, asked(made, "2", selections=plan["selections"]))
    assert [(item["name"], item["amount"]) for item in items] == [("Butter", "100"), ("Egg", "4")]
    assert foods(alice, pressed(alice, recipe_id=made["id"], scale="2", plan=with_plan(plan))) == [("butter", "100 g"), ("egg", "4 unit")]


def test_cards_judge_the_recipe_as_written(kitchen, alice):
    made = pasta(alice, either("100"))
    count(alice, OIL, "0")
    before = of(alice, made), summary(alice, made)
    save(alice, made, {requirement(made)["id"]: {"substitute": "ghee", "explicit": True}})
    assert (of(alice, made), summary(alice, made)) == before and judged(before[0])[0] == "missing"


def test_a_summary_follows_the_running_cook(kitchen, alice):
    mia = member(kitchen)
    red = sauce(alice, None, "Red sauce", either("200"))
    made = pasta(alice, either("100"), components=[use(red, "100")])
    count(alice, OIL, "150")
    plan = save(mia, made, picked(made, 0, 1))
    started = pressed(mia, recipe_id=made["id"], plan=with_plan(plan))
    assert foods(mia, started) == [("olive oil", "100 g"), ("olive oil", "50 g")]
    count(alice, BUTTER, "50")

    def followed(client=alice, **params):
        return client.get(f"/api/recipe-summaries/{made['id']}", params={"cook_session_id": started["id"], **params})
    assert judged(ok(followed())) == ("ready", [], 1, [])
    assert judged(ok(followed(scale="2"))) == ("missing", ["Olive oil"], 1, [])
    assert ok(followed())["plan_version"] is None
    refused(kitchen, followed(plan=True), 422, "invalid_request")
    edit(alice, made, "edit", lambda document: document.update(title="Better pasta"))
    assert ok(followed()) == {**summary(alice, made)}


def test_only_the_household_reads_it(kitchen, alice):
    bob, stranger, made = kitchen.register("bob"), kitchen.client(), pasta(alice)
    plan = save(alice, made, picked(made, 0, 1))
    started = pressed(alice, recipe_id=made["id"], plan=with_plan(plan))
    bobs = cook(bob, "Bob's", butter("1"))
    sent = body(plan)
    for client, status in ((bob, 404), (stranger, 401)):
        assert [reply.status_code for reply in (
            client.get(f"/api/recipe-summaries/{made['id']}?plan=true"), client.get(url(made)), client.post(url(made) + "/preview", json=sent),
            client.put(url(made), json={"operation_id": "x", **sent}),
            client.request("DELETE", url(made), json={"operation_id": "y", "version": plan["version"]}),
            press(client, "z", recipe_id=made["id"], plan=with_plan(plan)))] == [status] * 6
    assert bob.get(f"/api/recipe-summaries/{bobs['id']}?cook_session_id={started['id']}").status_code == 404


# The replies, and what is learned


def test_every_plan_reply_answers_and_is_described(kitchen, alice):
    red = sauce(alice, None, "Red sauce", either("200"))
    made = pasta(alice, either("100"), {"text": "a handful of something"}, components=[use(red, "100")])
    model = TypeAdapter(plan_replies.CookingPlan)
    shown = ok(alice.get(url(made)))
    before = everything(kitchen)
    asked_for = body(shown, picked(made, 0, 1), scale="2")
    previewed = ok(alice.post(url(made) + "/preview", json=asked_for))
    assert everything(kitchen) == before and previewed["summary"]["lines"][0] == {
        "batch_id": None, "requirement_id": requirement(made)["id"], "food": "olive oil", "display": "200 g", "status": "missing"}
    kept = ok(alice.put(url(made), json={"operation_id": "save", **asked_for}))
    assert kept["summary"] == previewed["summary"]
    for reply in (shown, previewed, kept, ok(alice.get(url(made)))):
        model.validate_python(reply)
    TypeAdapter(recipe_summaries.ScaledSummary).validate_python(judged_plan(alice, made))
    # The page and the panel say the same.
    said = judged_plan(alice, made, "2")
    # Only the page says why something is unsure.
    said["unsure"] = [{name: value for name, value in each.items() if name != "causes"} for each in said["unsure"]]
    assert {name: said[name] for name in ("status", "missing", "unsure", "food_count")} == {
        name: kept["summary"][name] for name in ("status", "missing", "unsure", "food_count")}


def test_a_lost_save_gets_its_first_reply(kitchen, alice):
    made = pasta(alice, either("100"))
    sent = {"operation_id": "save", **body(ok(alice.get(url(made))), picked(made, 0, 1))}
    first = ok(alice.put(url(made), json=sent))
    count(alice, OIL, "500")
    assert ok(alice.put(url(made), json=sent)) == first and first["summary"]["status"] == "missing"
    # One from before plans had a summary gets it now.
    with kitchen.app.state.engine.begin() as connection:
        connection.exec_driver_sql("UPDATE operations SET response = json_remove(response, '$.summary') WHERE operation_id = 'save'")
    assert ok(alice.put(url(made), json=sent)) == {**first, "summary": ok(alice.get(url(made)))["summary"]}


LOCKED = OperationalError("SELECT", {}, sqlite3.OperationalError("database is locked"))


@pytest.mark.parametrize("module, name, problem", [
    (recipe_summaries, "with_summary", RuntimeError("No summary")), (recipe_summaries, "with_summary", LOCKED),
    (operations, "complete", LOCKED)])
def test_a_plan_is_saved_whether_or_not_what_it_lacks_is_known(kitchen, alice, monkeypatch, module, name, problem):
    """It is worked out and kept after the commit, so other writes do not wait for it."""
    made = pasta(alice, either("100"))
    sent = {"operation_id": "save", **body(ok(alice.get(url(made))), picked(made, 0, 1))}
    seen = []

    def broken(*_):
        with closing(sqlite3.connect(kitchen.path, timeout=0)) as other:
            other.execute("BEGIN IMMEDIATE")
            seen.append(other.execute("SELECT count(*) FROM cook_plans").fetchone()[0])
        raise problem

    with monkeypatch.context() as failing:
        failing.setattr(module, name, broken)
        saved = ok(alice.put(url(made), json=sent))
    assert seen == [1] and "summary" not in saved
    TypeAdapter(plan_replies.SavedCookingPlan).validate_python(saved)
    again = ok(alice.put(url(made), json=sent))
    assert again == {**saved, "summary": ok(alice.get(url(made)))["summary"]} and again["summary"]["status"] == "missing"
    # From then on it is the first reply.
    count(alice, OIL, "500")
    assert ok(alice.put(url(made), json=sent)) == again
    assert len(rows(kitchen, "SELECT * FROM cook_plans")) == 1


def test_only_deliberate_choices_are_learned(kitchen, alice):
    made = pasta(alice, either("100"))
    count(alice, OIL, "500")

    def learned():
        return [name for name, in rows(kitchen, "SELECT json_extract(envelope, '$.action') FROM observations") if name.startswith("cook.")]
    plan = save(alice, made)
    assert learned() == []
    sent = {"operation_id": "oil", **body(plan, picked(made, 0, 1))}
    chosen_plan = ok(alice.put(url(made), json=sent))
    assert ok(alice.put(url(made), json=sent))["version"] == chosen_plan["version"] and learned() == ["cook.choice"]
    revisions = rows(kitchen, "SELECT id FROM revisions")
    pressed(alice, recipe_id=made["id"], plan=with_plan(chosen_plan))
    assert learned() == ["cook.choice"] and rows(kitchen, "SELECT id FROM revisions") == revisions


def test_the_section_has_the_amounts_of_the_stock_page(kitchen, alice):
    made = pasta(alice, either("100"))
    count(alice, OIL, "80")
    [balance] = next(food for food in ok(alice.get("/api/stock"))["foods"] if food["id"] == OIL)["balances"]
    [row] = save(alice, made, picked(made, 0, 1))["stock_check"]["rows"]
    [on_hand] = row["stock_detail"]
    assert (on_hand["value"], on_hand["unit"]) == (balance["value"], balance["unit"]) == ("80", "g")


def test_an_exact_scale_can_be_long_as_a_fraction(kitchen, alice):
    made = pasta(alice, either("100"))
    started = pressed(alice, recipe_id=made["id"], plan=with_plan(save(alice, made, picked(made, 0, 1))))
    assert judged_plan(alice, made, "1.111111111")["missing"][0]["food_id"] == OIL
    asked_for = {"scale": "1.111111111", "cook_session_id": started["id"]}
    assert ok(alice.get(f"/api/recipe-summaries/{made['id']}", params=asked_for))["missing"][0]["food_id"] == OIL
