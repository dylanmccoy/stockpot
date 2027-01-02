"""U06A: what the sheet of one ingredient shows, and the one press that saves its food."""
import json

from pydantic import TypeAdapter
import pytest

from tests import platform_fixtures as fixtures
from tests.platform_fixtures import clock, queue, unread_lines
from tests.test_platform_b03b import card, done, opened, save as save_import
from tests.test_platform_p22a2 import (GREEN_ONION, ONION, RED_ONION, YELLOW_ONION, bench, choice_of, reading)

COOKING = "200 g cooking onion"
UNREAD = "1 cooking onion"
SHEET = ("/api/recipes/{recipe_id}/line-food", "/api/recipes/{recipe_id}/measurements", "/api/recipes/{recipe_id}/food-proposals",
         "/api/food-proposals/", "/api/recipes/{recipe_id}/restore", "/api/preferences/display",
         "/api/preferences/trusted-estimates", "/api/measurements/candidates", "/api/measurements/temperature",
         "/api/stock/settings/preview")


def look(bench, recipe, index=0, client=None, **params):
    line = recipe["document"]["ingredients"][index]["id"]
    return (client or bench.alice).get(f"/api/recipes/{recipe['id']}/line-food", params={"ingredient_id": line, **params})


def shown(bench, recipe, index=0):
    response = look(bench, recipe, index)
    assert response.status_code == 200, response.text
    return response.json()


def put(bench, recipe, food_id, index=0, client=None, key=None, **changes):
    body = {"operation_id": key or bench.key(), "base_revision": recipe["revision_id"],
            "ingredient_id": recipe["document"]["ingredients"][index]["id"], "requirement": 0, "choice": 0,
            "food_id": food_id, **changes}
    return (client or bench.alice).post(f"/api/recipes/{recipe['id']}/line-food", json=body)


def chosen(bench, recipe, food_id, index=0, **changes):
    response = put(bench, recipe, food_id, index, **changes)
    assert response.status_code == 200, response.text
    return response.json()


def everything(bench):
    """Every row of the database but the sign-ins."""
    tables = [row["name"] for row in bench.rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
    return {name: bench.rows(f"SELECT * FROM {name}") for name in tables if name != "sessions"}


def food_events(bench):
    """What was recorded of the foods that a person chose, in order."""
    return [(each["action"], each["result"]) for each in (json.loads(row["envelope"]) for row in bench.rows(
        "SELECT envelope FROM observations WHERE event_key LIKE 'food.%' ORDER BY rowid"))]


def names(foods):
    return [food["name"] for food in foods]


# --- What the sheet shows ----------------------------------------------------

def test_opening_a_line_returns_what_the_sheet_shows(bench):
    recipe = bench.recipe(COOKING, "1 shallot onion")
    view = shown(bench, recipe)
    [choice] = view.pop("choices")
    assert view.pop("reading")["requirements"][0]["choices"][0]["food"] == "cooking onion"
    assert view == {"revision_id": recipe["revision_id"], "ingredient_id": recipe["document"]["ingredients"][0]["id"],
                    "problem": None, "unsure": False, "conflict": None, "configured": True, "worker": {"alive": False}}
    assert sorted(names(choice["candidates"])) == ["Onion", "Red onion", "White onion", "Yellow onion"]
    assert {food["match"] for food in choice["candidates"]} == {"similar"}
    assert {"food_id": GREEN_ONION, "name": "Green onion", "form": "fresh", "reason": "different", "message":
            "Green onion is a different food from the one this line names."} in choice["excluded"]
    assert choice["substitutes"] == []
    assert {name: choice[name] for name in ("requirement", "choice", "wanted", "food", "stock", "unread_amount",
                                            "can_rank", "ranking_blocked", "proposal_id")} == {
        "requirement": 0, "choice": 0, "wanted": "cooking onion", "food": None, "stock": None, "unread_amount": None,
        "can_rank": True, "ranking_blocked": None, "proposal_id": None}
    assert shown(bench, recipe, 1)["choices"][0]["wanted"] == "shallot onion"


def test_a_line_that_nobody_can_read(bench):
    view = shown(bench, bench.recipe("zest of the big one (see note)"))
    assert (view["problem"], view["choices"]) == ("Review this ingredient’s wording first.", [])


def test_opening_a_line_saves_nothing(bench):
    recipe = bench.recipe(COOKING, UNREAD)
    before = everything(bench)
    for index in (0, 1):
        shown(bench, recipe, index)
    assert everything(bench) == before
    assert bench.queue.requests == []


# --- Saving ------------------------------------------------------------------

def test_a_food_is_saved_in_one_write(bench):
    recipe = bench.recipe("1 cup milk", COOKING, "2 eggs")
    saved = chosen(bench, recipe, YELLOW_ONION, 1)
    assert saved == fixtures.as_saved(bench.read(recipe))
    assert saved["number"] == recipe["number"] + 1
    lines, before = saved["document"]["ingredients"], recipe["document"]["ingredients"]
    assert (lines[0], lines[2], lines[1]["text"]) == (before[0], before[2], COOKING)
    choice = choice_of(lines[1])
    assert (choice["food_id"], choice["food"]) == (YELLOW_ONION, "Yellow onion")
    assert (choice["amount"]["value"], choice["amount"]["unit"]) == ("200", "g")
    assert {**saved["document"], "ingredients": None} == {**recipe["document"], "ingredients": None}
    view = shown(bench, saved, 1)
    assert view["reading"] is None and view["choices"][0]["food"] == {"id": YELLOW_ONION, "name": "Yellow onion"}
    assert food_events(bench) == [("food.selected", YELLOW_ONION)]


def refusal(response, status=422):
    assert response.status_code == status, response.text
    return response.json()["detail"]


def asks(bench, response, **asked):
    """The save was refused with these questions, and nothing is saved."""
    detail = refusal(response)
    assert detail.pop("message") and detail.pop("code") == "review_required"
    assert detail == {"conflict": None, "unsure": False, "unread_amount": None, **asked}


def test_a_save_asks_first(bench):
    document = {"title": "Soup", "ingredients": [{"text": COOKING, "unresolved": True}, {"text": UNREAD}]}
    recipe = fixtures.recipe(bench.alice, bench.key(), document)
    before = everything(bench)
    asks(bench, put(bench, recipe, YELLOW_ONION), unsure=True)
    asks(bench, put(bench, recipe, YELLOW_ONION, reviewed_amount=True), unsure=True)
    asks(bench, put(bench, recipe, YELLOW_ONION, 1, reviewed_line=True), unread_amount="1 cooking")
    assert everything(bench) == before
    saved = chosen(bench, recipe, YELLOW_ONION, reviewed_line=True)
    assert saved["document"]["ingredients"][0]["unresolved"] is False
    assert shown(bench, saved)["unsure"] is False
    # The same goes for the food that an unsure line has already.
    open_again = done(bench.alice.put(f"/api/recipes/{saved['id']}", json={
        "operation_id": bench.key(), "base_revision": saved["revision_id"], "document": {
            **saved["document"], "ingredients": [{**line, "unresolved": True} for line in saved["document"]["ingredients"]]}}))
    asks(bench, put(bench, open_again, YELLOW_ONION), unsure=True)
    confirmed = chosen(bench, open_again, YELLOW_ONION, reviewed_line=True)["document"]["ingredients"][0]
    assert (confirmed["unresolved"], choice_of(confirmed)["food_id"]) == (False, YELLOW_ONION)


def test_an_unread_amount_is_left_out_after_the_question(bench):
    recipe = bench.recipe(UNREAD)
    assert shown(bench, recipe)["choices"][0]["unread_amount"] == "1 cooking"
    line = chosen(bench, recipe, YELLOW_ONION, reviewed_amount=True)["document"]["ingredients"][0]
    choice = choice_of(line)
    assert (choice["food_id"], choice["amount"]["kind"]) == (YELLOW_ONION, "unspecified")
    assert line["interpretation"]["unresolved"] == ["1 cooking"] and line["text"] == UNREAD


def told_twice(line="200 g cooking onion", data="100 g cooking onion"):
    """A page whose visible recipe and data disagree about one line."""
    steps = ["Fry the cooking onion in the butter."]
    return card([line, "20 g butter"], steps, data=([data, "20 g butter"], steps))


def test_a_doubt_answered_at_import_is_not_asked_again(bench):
    conflict = {"visible": COOKING, "structured": ["100 g cooking onion"]}
    for answer, open_still in (("page", False), (None, True)):
        draft = opened(bench.alice, told_twice(), bench.key())
        [doubt] = draft["doubts"]
        reply = done(save_import(bench.alice, draft, doubts=[{"id": doubt["id"], "answer": answer}], key=bench.key()))
        recipe = bench.alice.get(f"/api/recipes/{reply['recipe_id']}").json()
        view = shown(bench, recipe)
        assert (view["unsure"], view["conflict"]) == ((True, conflict) if open_still else (False, None))
        if open_still:
            asks(bench, put(bench, recipe, YELLOW_ONION), unsure=True, conflict=conflict)
        line = chosen(bench, recipe, YELLOW_ONION, reviewed_line=open_still)["document"]["ingredients"][0]
        assert (line["text"], line["unresolved"], choice_of(line)["food_id"]) == (COOKING, False, YELLOW_ONION)
        # What each said can still be read.
        evidence = bench.alice.get(f"/api/imports/{draft['id']}").json()
        assert "100 g cooking onion" in json.dumps(evidence)


def test_a_doubt_from_a_refresh_is_asked(bench, monkeypatch):
    """Nobody is asked about the lines when the page is checked again."""
    pages = [told_twice("150 g cooking onion", "150 g cooking onion"), told_twice()]
    monkeypatch.setattr("platform_app.import_routes.fetch_public", lambda url: (pages[0], "text/html", url))
    draft = done(bench.alice.post("/api/imports/url", json={"operation_id": bench.key(), "url": "https://example.org/onions"}), 201)
    reply = done(save_import(bench.alice, draft, key=bench.key()))
    recipe = bench.alice.get(f"/api/recipes/{reply['recipe_id']}").json()
    assert shown(bench, recipe)["conflict"] is None
    pages.pop(0)
    proposal = done(bench.alice.post(f"/api/recipes/{recipe['id']}/refresh", json={"operation_id": bench.key()}))
    done(bench.alice.post(f"/api/imports/{proposal['import']['id']}/merge", json={
        "operation_id": bench.key(), "draft_id": proposal["import"]["draft_id"], "base_revision": recipe["revision_id"], "choices": {}}))
    recipe = bench.read(recipe)
    assert recipe["document"]["ingredients"][0]["text"] == COOKING
    conflict = {"visible": COOKING, "structured": ["100 g cooking onion"]}
    asks(bench, put(bench, recipe, YELLOW_ONION), conflict=conflict)
    chosen(bench, recipe, YELLOW_ONION, reviewed_line=True)


def test_an_unsuitable_food_is_refused_with_the_reason(bench):
    recipe = bench.recipe("1 red onion", COOKING, ("2 cloves garlic", reading("garlic", form_constraint="fresh")))
    zaatar = bench.food("Zaatar mix")
    before = everything(bench)
    for index, food, reason in ((0, ONION, "Onion is broader than the food this line names."),
                                (1, GREEN_ONION, "Green onion is a different food from the one this line names."),
                                (1, zaatar, "Zaatar mix is a different food from the one this line names."),
                                (2, "food:garlic-powder", "Garlic powder is dried ground. This line needs fresh.")):
        detail = refusal(put(bench, recipe, food, index))
        assert (detail["code"], detail["message"]) == ("invalid_request", reason)
    assert everything(bench) == before


# --- Another food ------------------------------------------------------------

def test_another_food_keeps_the_amount(bench):
    saved = chosen(bench, bench.recipe(COOKING), YELLOW_ONION)
    [choice] = shown(bench, saved)["choices"]
    assert sorted(names(choice["candidates"])) == ["Onion", "Red onion", "White onion", "Yellow onion"]
    assert (choice["wanted"], choice["can_rank"], choice["unread_amount"]) == ("cooking onion", False, None)
    line = chosen(bench, saved, RED_ONION)["document"]["ingredients"][0]
    red = choice_of(line)
    assert (red["food"], red["food_id"], red["amount"]["value"], red["amount"]["unit"]) == ("Red onion", RED_ONION, "200", "g")
    assert line["text"] == COOKING


def test_a_changed_food_is_saved_as_the_editor_saves_it(bench):
    """75 g of a substitute for 100 g butter is 100 g butter again, without what was true only of the substitute."""
    margarine = bench.food("Margarine")
    bench.relate(margarine, "food:butter", kind="substitute", quantity_factor="3/4", requested_unit="g", substitute_unit="g")
    relation = next(each["id"] for each in bench.rows("SELECT id FROM food_relations WHERE source_id = :id", id=margarine))
    amount = {"value": "100", "unit": "g"}
    replaced = reading("Margarine", food_id=margarine, amount={"value": "75", "unit": "g"}, state="melted", purpose="for the pan",
                       equivalents=[{"value": "5", "unit": "tbsp"}], substitution={
                           "relation_id": relation, "requested_food": "Butter", "requested_amount": amount, "quantity_factor": "3/4"})
    recipe = bench.recipe(("100 g butter", replaced))
    [choice] = shown(bench, recipe)["choices"]
    assert (choice["wanted"], choice["food"]["id"], names(choice["substitutes"])) == ("butter", margarine, ["Margarine"])
    butter = choice_of(chosen(bench, recipe, "food:butter")["document"]["ingredients"][0])
    before = choice_of(recipe["document"]["ingredients"][0])
    assert butter.pop("selection_evidence")
    assert butter == {
        "id": before["id"], "food": "Butter", "food_id": "food:butter", "amount": before["substitution"]["requested_amount"],
        "package": None, "size": None, "preparation": [], "form_constraint": butter["form_constraint"], "purpose": "for the pan",
        "notes": None}


def test_a_substitute_is_refused(bench):
    margarine = bench.food("Margarine")
    bench.relate(margarine, "food:butter", kind="substitute", quantity_factor="3/4", requested_unit="g", substitute_unit="g")
    recipe = bench.recipe("100 g butter")
    assert refusal(put(bench, recipe, margarine))["message"] == "Margarine is a substitute, not a match."


def test_a_line_that_was_divided_by_hand(bench):
    """The words cannot tell what each food of it asks for, so the saved reading does."""
    two = {"requirements": [{"choices": [{"food": "Yellow onion", "food_id": YELLOW_ONION, "amount": {"value": "1"}}]},
                            {"choices": [{"food": "Red onion", "food_id": RED_ONION, "amount": {"value": "2"}}]}]}
    recipe = bench.recipe(("3 onions", two))
    assert [choice["wanted"] for choice in shown(bench, recipe)["choices"]] == ["yellow onion", "red onion"]


def test_the_two_foods_of_a_line(bench):
    recipe = bench.recipe("1 cup cooking onion or 2 cups zaatar")
    assert [choice["wanted"] for choice in shown(bench, recipe)["choices"]] == ["cooking onion", "zaatar"]
    saved = chosen(bench, recipe, YELLOW_ONION)
    first, second = shown(bench, saved)["choices"]
    assert (first["food"]["id"], second["food"], second["wanted"]) == (YELLOW_ONION, None, "zaatar")
    zaatar = bench.food("Zaatar")
    line = chosen(bench, saved, zaatar, choice=1)["document"]["ingredients"][0]
    assert [choice["food_id"] for choice in line["interpretation"]["requirements"][0]["choices"]] == [YELLOW_ONION, zaatar]


def test_a_food_that_the_app_found_becomes_the_cooks(tmp_path, queue):
    """The foods of the line that the app found are nobody's choice, also when a person chooses the other one."""
    with fixtures.installation(tmp_path / "matched.sqlite") as platform:
        alice = platform.register("alice")
        recipe = fixtures.recipe(alice, "made", {"title": "Soup", "ingredients": [{"text": "1 cup milk or 2 cups cooking onion"}]})
        line = recipe["document"]["ingredients"][0]
        assert line["interpretation"]["automatic"] is True
        body = {"operation_id": "food", "base_revision": recipe["revision_id"], "ingredient_id": line["id"], "requirement": 0,
                "choice": 1, "food_id": YELLOW_ONION}
        saved = done(alice.post(f"/api/recipes/{recipe['id']}/line-food", json=body))
        after = saved["document"]["ingredients"][0]["interpretation"]
        assert "automatic" not in after
        assert [choice.get("food_id") for choice in after["requirements"][0]["choices"]] == ["food:milk", YELLOW_ONION]
        with platform.app.state.engine.connect() as db:
            events = db.exec_driver_sql(
                "SELECT json_extract(envelope, '$.result') FROM observations WHERE event_key LIKE 'food.%'").scalars().all()
        assert events == [YELLOW_ONION]


# --- The local AI ------------------------------------------------------------

def test_a_save_closes_the_comparison(bench):
    """Ranked, chosen by hand while the ranking runs, and one for another revision."""
    for ranked, food, decision in ((True, ONION, ("ranked", 2)), (True, RED_ONION, ("manual", None)), (False, ONION, ("manual", None))):
        recipe, comparison = bench.propose(COOKING)
        if ranked:
            bench.ranked(comparison, YELLOW_ONION, ONION)
        else:
            bench.submit()
        choice = shown(bench, recipe)["choices"][0]
        assert (choice["proposal_id"], choice["can_rank"]) == (comparison["id"], False)
        saved = chosen(bench, recipe, food)
        closed = bench.view(comparison)
        assert (closed["state"], closed["applied_revision"]) == ("approved", saved["revision_id"])
        assert (closed["decision"]["food_id"], closed["decision"]["origin"], closed["decision"]["rank"]) == (food, *decision)
        evidence = choice_of(saved["document"]["ingredients"][0])["selection_evidence"]
        assert evidence["suggestion"] == (YELLOW_ONION if ranked else None) and food not in evidence["alternatives"]
        if not ranked:
            assert bench.jobs(comparison)[-1]["cancel_requested"] == 1
            bench.answer({"decision": "ranked", "food_ids": [YELLOW_ONION]})  # Too late.
            assert bench.job(comparison)[0] == "cancelled" and bench.view(comparison)["ranking"]["result"] is None
            assert bench.read(recipe)["revision_id"] == saved["revision_id"]
        assert shown(bench, saved)["choices"][0]["proposal_id"] is None


def test_a_comparison_of_an_older_revision_gives_way(bench):
    recipe, comparison = bench.propose(COOKING)
    document = {**recipe["document"], "title": "Better soup"}
    newer = done(bench.alice.put(f"/api/recipes/{recipe['id']}", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"], "document": document}))
    choice = shown(bench, newer)["choices"][0]
    assert (choice["proposal_id"], choice["can_rank"]) == (None, True)
    chosen(bench, newer, YELLOW_ONION)
    assert bench.view(comparison)["state"] == "superseded"


@pytest.mark.parametrize("line,blocked", [(COOKING, "Local AI is not configured"), ("1 dragon fruit", "No catalog food matches this wording.")])
def test_a_food_is_chosen_without_a_provider(tmp_path, unread_lines, line, blocked):
    with fixtures.installation(tmp_path / "quiet.sqlite") as platform:
        alice = platform.register("alice")
        food = YELLOW_ONION if line == COOKING else fixtures.food(alice, "Dragon fruit")["id"]
        recipe = fixtures.recipe(alice, "made", {"title": "Soup", "ingredients": [{"text": line}]})
        url, line_id = f"/api/recipes/{recipe['id']}/line-food", recipe["document"]["ingredients"][0]["id"]
        view = done(alice.get(url, params={"ingredient_id": line_id}))
        assert (view["configured"], view["worker"]) == (False, {"alive": False})
        if line == COOKING:
            assert (view["choices"][0]["can_rank"], view["choices"][0]["ranking_blocked"]) == (False, blocked)
        for number, food_id in enumerate([food, *([RED_ONION] if line == COOKING else [])]):
            saved = done(alice.post(url, json={"operation_id": f"food-{number}", "base_revision": recipe["revision_id"],
                                               "ingredient_id": line_id, "requirement": 0, "choice": 0, "food_id": food_id}))
            restored = done(alice.post(f"/api/recipes/{recipe['id']}/restore", json={
                "operation_id": f"undo-{number}", "base_revision": saved["revision_id"], "revision_id": recipe["revision_id"]}))
            assert restored["document"] == recipe["document"]
            recipe = restored


def test_nothing_to_rank(bench):
    choice = shown(bench, bench.recipe("1 dragon fruit"))["choices"][0]
    assert (choice["candidates"], choice["can_rank"], choice["ranking_blocked"]) == ([], False, "No catalog food matches this wording.")


# --- Undo --------------------------------------------------------------------

def test_undo_brings_the_line_back(tmp_path):
    """Undo is a restore of the revision before. It keeps the mark of a food that the app found."""
    with fixtures.installation(tmp_path / "undone.sqlite") as platform:
        alice = platform.register("alice")
        recipe = fixtures.recipe(alice, "made", {"title": "Soup", "ingredients": [{"text": "1 onion"}]})
        assert recipe["document"]["ingredients"][0]["interpretation"]["automatic"] is True
        url = f"/api/recipes/{recipe['id']}"
        body = {"base_revision": recipe["revision_id"], "ingredient_id": recipe["document"]["ingredients"][0]["id"],
                "requirement": 0, "choice": 0, "food_id": RED_ONION}
        saved = done(alice.post(url + "/line-food", json={"operation_id": "food", **body}))
        undo = {"base_revision": saved["revision_id"], "revision_id": recipe["revision_id"]}
        assert done(alice.post(url + "/restore", json={"operation_id": "undo", **undo}))["document"] == recipe["document"]
        late = alice.post(url + "/restore", json={"operation_id": "again", **undo})
        assert refusal(late, 409)["code"] == "recipe_changed"


# --- Stock -------------------------------------------------------------------

def test_the_sheet_shows_the_balance_of_stock(bench):
    saved = chosen(bench, bench.recipe(COOKING), YELLOW_ONION)
    assert shown(bench, saved)["choices"][0]["stock"] == {"mode": "quantity", "stock": [], "counted": []}
    fixtures.stock(bench.alice, YELLOW_ONION, "500", operation=bench.key())
    held = shown(bench, saved)["choices"][0]["stock"]
    page = done(bench.alice.get("/api/stock"))
    [food] = [each for each in page["foods"] if each["id"] == YELLOW_ONION]
    [balance] = food["balances"]
    assert held["mode"] == food["mode"] == "quantity" and held["stock"] == [{name: balance[name] for name in held["stock"][0]}]
    assert (held["stock"][0]["value"], held["stock"][0]["unit"]) == ("500", "g")


def test_the_sheet_and_stock_agree_on_a_count_that_was_taken_back(bench):
    """What is left then is 0, and nobody counted that."""
    saved = chosen(bench, bench.recipe(COOKING), YELLOW_ONION)
    fixtures.stock(bench.alice, YELLOW_ONION, "500", operation=bench.key())
    [entry] = done(bench.alice.get(f"/api/stock/history/{YELLOW_ONION}"))["changes"]
    done(bench.alice.post("/api/stock/change", json={"operation_id": bench.key(), "food_id": YELLOW_ONION, "action": "reverse",
                          "reverse_id": entry["id"], "version": entry["version"], "unit": "g"}))
    held = shown(bench, saved)["choices"][0]["stock"]["stock"]
    [food] = [each for each in done(bench.alice.get("/api/stock?view=all"))["foods"] if each["id"] == YELLOW_ONION]
    assert held == [{name: food["balances"][0][name] for name in held[0]}]
    assert (held[0]["value"], held[0]["stale"]) == ("0", True)
    fixtures.stock(bench.alice, YELLOW_ONION, "0", version=held[0]["version"], operation=bench.key())
    assert shown(bench, saved)["choices"][0]["stock"]["stock"][0]["stale"] is False


# --- The shared rules of a write ---------------------------------------------

def test_line_food_is_for_the_household_and_checked(bench):
    recipe, other = bench.recipe(COOKING), bench.recipe("1 cup milk")
    bob = bench.platform.register("bob")
    theirs = bench.food("Secret salt", client=bob)
    before = everything(bench)
    signed_out = bench.platform.client()
    for response in (look(bench, recipe, client=signed_out), put(bench, recipe, YELLOW_ONION, client=signed_out)):
        assert response.status_code == 401
    line = other["document"]["ingredients"][0]["id"]
    for response in (look(bench, recipe, client=bob), put(bench, recipe, YELLOW_ONION, client=bob), look(bench, recipe, ingredient_id=line),
                     put(bench, recipe, YELLOW_ONION, ingredient_id=line), put(bench, recipe, theirs)):
        assert response.status_code == 404
        assert not {"onion", "milk", "salt"} & set(response.text.lower().split())
    keyless = {"operation_id": bench.key(), "base_revision": recipe["revision_id"], "requirement": 0, "choice": 0,
               "ingredient_id": recipe["document"]["ingredients"][0]["id"]}
    assert bench.alice.post(f"/api/recipes/{recipe['id']}/line-food", json=keyless).status_code == 422
    for changes in ({"requirement": -1}, {"requirement": 1}, {"choice": 4}, {"operation_id": "internal:1"}, {"extra": 1}):
        assert put(bench, recipe, YELLOW_ONION, **changes).status_code == 422, changes
    assert everything(bench) == before


def test_an_archived_recipe_is_only_read(bench):
    recipe = bench.recipe(COOKING)
    done(bench.alice.post(f"/api/recipes/{recipe['id']}/archive", json={
        "operation_id": bench.key(), "base_revision": recipe["revision_id"]}))
    choice = shown(bench, recipe)["choices"][0]
    assert choice["candidates"] and choice["can_rank"] is False
    assert refusal(put(bench, recipe, YELLOW_ONION), 409)["code"] == "recipe_archived"


def test_a_save_is_repeated_and_refused_when_stale(bench):
    recipe = bench.recipe(COOKING)
    first = chosen(bench, recipe, YELLOW_ONION, key="save")
    moved = chosen(bench, first, RED_ONION)
    assert chosen(bench, recipe, YELLOW_ONION, key="save") == first
    assert refusal(put(bench, recipe, RED_ONION, key="save"), 409)["code"] == "key_reused"
    stale = refusal(put(bench, recipe, YELLOW_ONION), 409)
    assert (stale["code"], stale["current_revision"]) == ("recipe_changed", moved["revision_id"])
    assert bench.read(recipe)["number"] == 3
    assert [food for _, food in food_events(bench)] == [YELLOW_ONION, RED_ONION]


def test_two_devices_send_the_same_save(bench):
    recipe, phone = bench.recipe(COOKING), bench.platform.login("alice")
    left, right = fixtures.race_writes(bench.engine, lambda: put(bench, recipe, YELLOW_ONION, key="same"),
                                       lambda: put(bench, recipe, YELLOW_ONION, key="same", client=phone))
    assert left.status_code == right.status_code == 200 and left.json() == right.json()
    assert bench.read(recipe)["number"] == 2


def test_a_failed_save_leaves_nothing(bench):
    recipe, comparison = bench.propose(COOKING)
    before = everything(bench)
    with fixtures.fail_after_write(bench.engine), pytest.raises(Exception, match="fixture failure"):
        put(bench, recipe, YELLOW_ONION)
    assert everything(bench) == before
    assert bench.view(comparison)["state"] == "open"


def test_a_finished_diagram_can_refuse_a_food(bench):
    """Without its amount, the line no longer says the total that the diagram uses."""
    step = {"id": "temp:step", "text": "Mix."}
    graph = {"complete": True, "totals": [{"ingredient_id": "temp:line", "quantity": "1", "unit": "cup"}], "actions": [
        {"id": "mix", "step_id": "temp:step", "label": "Mix", "inputs": [
            {"source": "ingredient", "source_id": "temp:line", "quantity": "1"}]}]}
    recipe = fixtures.recipe(bench.alice, bench.key(), {"title": "Soup", "steps": [step], "engineering": graph, "ingredients": [
        {"id": "temp:line", "text": "1 cup rice per person"}]})
    before = everything(bench)
    detail = refusal(put(bench, recipe, "food:rice", reviewed_amount=True))
    assert detail["code"] == "diagram_does_not_fit" and detail["message"]
    assert everything(bench) == before


# --- The replies that the sheet reads ----------------------------------------

def test_the_replies_are_described(bench):
    """Real replies of each kind have exactly the fields that the client's types name."""
    line = "🍋 1 cup flour (120 g)"
    recipe, comparison = bench.propose(COOKING)
    models = {}
    bench.alice.event_hooks["response"].append(lambda response: response.read() and models.setdefault(
        (response.request.method, response.request.url.path), []).append((response.status_code, response.json())))
    shown(bench, recipe)
    bench.ranked(comparison, YELLOW_ONION, ONION)
    other = bench.recipe("1 onion or 2 shallots", line, "2 eggs")
    wording = done(bench.post(other, 1, task="measurement-spans"), 201)
    worker = bench.worker()
    bench.submit(worker)
    at = {word: (line.index(word), line.index(word) + len(word)) for word in ("🍋", "1", "cup", "flour", "120 g")}

    def term(word, field, kind, value=None, reason=None):
        return dict(zip(("start", "end"), at[word]), field=field, kind=kind, value=value, reason=reason)
    bench.answer({"terms": [
        term("1", "quantity", "number", "3"), term("cup", "unit", "unit", "cup"), term("flour", "food", "words"),
        term("120 g", "equivalent", "conversion", "120 g"), term("🍋", "other", "unknown", reason="unfamiliar")]}, worker)
    assert len(bench.view(wording)["review"]["terms"]) == 5
    retried = done(bench.send(wording, "retry-term", job_id=bench.job_id(wording, 1), term=0))
    bench.submit(worker)
    bench.answer({"terms": [term("1", "quantity", "number", "1")]}, worker)
    offered = bench.view(retried)["suggestions"]
    assert offered["knowledge"]["to_amount"]["value"] == "120"
    done(bench.send(wording, "approve-terms", base_revision=other["revision_id"], terms=[2]))
    for index, task in ((0, "food-rank"), (1, "measurement-spans"), (None, "food-rank")):
        params = {"task": task, **({} if index is None else {"ingredient_id": other["document"]["ingredients"][index]["id"]})}
        done(bench.alice.get(f"/api/recipes/{other['id']}/food-proposals", params=params))
    saved = chosen(bench, recipe, YELLOW_ONION)
    chosen(bench, saved, RED_ONION)
    _, again = bench.propose(COOKING, rank=False)
    bench.rank(again, 0)
    done(bench.approve(again, ONION))
    _, closed = bench.propose("1 shallot onion")
    done(bench.cancel(closed))
    fixtures.measurement(bench.alice, {"id": "food:butter", "name": "Butter"}, bench.key())
    plain = chosen(bench, bench.recipe("2 cups butter", "1 cup flour (120 g)", "2 eggs"), "food:butter")
    before, plain = plain, chosen(bench, plain, "food:flour", 1)
    plain = done(bench.alice.post(f"/api/recipes/{plain['id']}/restore", json={
        "operation_id": bench.key(), "base_revision": plain["revision_id"], "revision_id": before["revision_id"]}))
    butter = plain["document"]["ingredients"][0]["id"]
    for body in ({}, {"mode": "us", "scale": "2"}, {"mode": "weight_first"}, {"basis": "usable"}, {"mode": "metric", "override": "uk"}):
        done(bench.alice.post(f"/api/recipes/{plain['id']}/measurements", json=body))
    amounts = done(bench.alice.post(f"/api/recipes/{plain['id']}/measurements", json={}))["lines"][butter]
    done(bench.alice.post(f"/api/recipes/{plain['id']}/measurements", json={"units": {amounts[0]["id"]: "g"}}))
    bench.recipe(("1 cup flour (120 g)", reading("flour", amount={"value": "1", "unit": "cup"},
                                                equivalents=[{"amount": {"value": "120", "unit": "g"}}])))
    [candidate] = done(bench.alice.get("/api/measurements/candidates"))["candidates"]
    assert candidate["to_amount"]["value"] == "120"
    done(bench.alice.get("/api/preferences/display"))
    done(bench.alice.post("/api/preferences/display", json={"operation_id": bench.key(), "mode": "metric"}))
    for enabled in (True, False):
        done(bench.alice.post("/api/preferences/trusted-estimates", json={"operation_id": bench.key(), "enabled": enabled}))
        done(bench.alice.get("/api/preferences/trusted-estimates"))
    done(bench.alice.post("/api/measurements/temperature", json={"value": "350", "from": "F", "to": "C"}))
    for mode in ("presence", None):
        done(bench.alice.post("/api/stock/settings/preview", json={"scope": "food", "target": "food:flour", "mode": mode}))

    checked = set()
    for route in bench.platform.app.routes:
        described = getattr(route, "responses", {})
        for (method, path), replies in models.items():
            if not described or method not in route.methods or not route.path_regex.fullmatch(path):
                continue
            for status, reply in replies:
                if status in described and route.path.startswith(SHEET):
                    TypeAdapter(described[status]["model"]).validate_python(reply, strict=True, extra="forbid")
                    checked.add((method, route.path))
    recipe_url, proposal = "/api/recipes/{recipe_id}", "/api/food-proposals/{proposal_id}"
    assert checked == {
        ("GET", recipe_url + "/line-food"), ("POST", recipe_url + "/line-food"), ("POST", recipe_url + "/measurements"),
        ("GET", recipe_url + "/food-proposals"), ("POST", recipe_url + "/food-proposals"), ("GET", proposal),
        ("POST", recipe_url + "/restore"), ("GET", "/api/preferences/display"), ("POST", "/api/preferences/display"),
        ("GET", "/api/preferences/trusted-estimates"), ("POST", "/api/preferences/trusted-estimates"),
        ("GET", "/api/measurements/candidates"), ("POST", "/api/measurements/temperature"),
        ("POST", "/api/stock/settings/preview"),
        *(("POST", f"{proposal}/{action}") for action in ("rank", "approve", "retry-term", "approve-terms", "cancel"))}
