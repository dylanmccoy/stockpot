"""U17C: steps of a finished diagram can share a food that the recipe gives no amount of, such as "salt"."""
import copy
import json
import re
from datetime import datetime
from pathlib import Path

import pytest

from platform_app.amount_evidence import TEENS, TENS
from platform_app.conversion_generate import PROMPT
from platform_app.engineering import measure_words, states_no_amount, validate_graph
from platform_app.ingredient_parser import WORDS
from platform_app.plan_lines import resolve_plan
from tests.platform_fixtures import clock, cook_session, dish_of, platform, queue, recipe, recipe_of
from tests.test_platform_b05 import TICK, Bench, bench
from tests.test_platform_b07 import record
from tests.test_platform_e03a2 import answered as exchanged
from tests.test_platform_e03a3 import ids
from tests.test_platform_e04a2 import everything, lasagna, preview as promotion, promote, taken

SHARE = "Shared allocations require quantities or an explicit remainder"
CORPUS = json.loads((Path(__file__).parent / "fixtures/ingredient_lines.json").read_text(encoding="utf-8"))["cases"]


def soup(salt="salt", shared=True, **line):
    """Butter that one step takes, and salt that two do."""
    def action(identity, minutes, *foods, **more):
        return {"id": identity, "step_id": "temp:" + identity, "label": identity.title(), "active_minutes": minutes,
                "passive_minutes": "0", "inputs": [{"source": "ingredient", "source_id": food} for food in foods], **more}
    return {
        "title": "Soup",
        "ingredients": [{"id": "temp:butter", "text": "100 g butter"}, {"id": "temp:salt", "text": salt, **line}],
        "steps": [{"id": "temp:melt", "text": "Melt the butter with some salt."},
                  {"id": "temp:season", "text": "Season with salt and serve."}],
        "engineering": {"complete": True, "totals": [], "actions": [
            action("melt", "5", "temp:butter", *["temp:salt"] * shared),
            action("season", "2", *["temp:salt"] * shared, prerequisites=["melt"])]}}


def sent(client, document, operation="create"):
    return client.post("/api/recipes", json={"operation_id": operation, "document": document})


def uses_of(document, line=1):
    identity = document["ingredients"][line]["id"]
    return [(action["label"], item) for action in document["engineering"]["actions"] for item in action["inputs"]
            if item["source_id"] == identity]


def bare(document, line=1):
    """The uses of a line in two steps, each without a number."""
    found = uses_of(document, line)
    return [label for label, item in found if not {"quantity", "fraction"} & item.keys() and not item.get("remainder")]


def test_two_steps_take_a_food_without_an_amount(platform):
    client = platform.register()
    made = recipe(client, document=soup())
    read = client.get("/api/recipes/" + made["id"]).json()["document"]
    assert read["engineering"]["complete"] is True and read["engineering"]["totals"] == []
    assert bare(read) == ["Melt", "Season"]
    assert read["engineering"] == made["document"]["engineering"]

    # The rule is broken by a counted food, and nothing is saved.
    broken = soup("2 tsp salt")
    refused = sent(client, broken, "broken")
    assert refused.status_code == 422 and refused.json()["detail"]["message"] == SHARE
    assert len(client.get("/api/recipes").json()["recipes"]) == 1


@pytest.mark.parametrize("line,allowed", [
    *((line, True) for line in (
        "salt", "Salt and pepper, to taste", "kosher salt and black pepper", "butter, softened",
        "olive oil, plus more for drizzling", "oil for frying", "water, as needed", "butter for the pan",
        "salt or soy sauce", "parsley (optional)", "some oil", "eggs", "bay leaves")),
    *((line, False) for line in (
        "100 g butter", "2 eggs", "an egg", "2-4 cloves garlic", "a pinch of salt", "a handful of parsley",
        "Knob butter", "Drizzle olive oil", "dozen eggs", "quarter cup butter", "several sprigs thyme", "cups flour",
        "can of chickpeas", "tin of tomatoes", "pat of butter", "flour 100g", "salt, 2 tsp", "butter (about 100 g)",
        "zest of 1 lemon", "five-spice powder", "salt or 1 tsp soy sauce", "salt [unreadable]",
        "pinches salt", "splashes vinegar", "½ onion", "", "cupful flour", "teaspoonfuls salt", "kilo flour", "cl cream",
        "deciliter cream", "tblsp oil", "T butter", "Ltr milk", "tin tomatoes", "twenty prunes",
        "pair chicken breasts", "both onions", "Ⅳ eggs", "cc milk", "tbspn sugar", "grms flour", "inch ginger",
        "ladle stock", "fillets salmon", "wedge lemon", "parts gin", "capful vanilla")),
    *((line, True) for line in ("tinned tomatoes", "T-bone steak", "flavorful herbs")),
])
def test_lines_that_two_steps_may_share(line, allowed):
    assert states_no_amount({"text": line}) is allowed
    document = soup(line)
    graph = {**document["engineering"], "actions": [{"prerequisites": [], "outputs": [], **action}
                                                    for action in document["engineering"]["actions"]]}

    def check():
        validate_graph(graph, {"temp:butter", "temp:salt"}, {"temp:melt", "temp:season"}, document)
    if allowed:
        check()
    else:
        with pytest.raises(ValueError, match=SHARE):
            check()


def test_the_page_doubts_what_the_server_refuses():
    """“Edit connections” must ask for an amount wherever a save would be refused."""
    source = (Path(__file__).parents[2] / "frontend/src/platform/connections.ts").read_text(encoding="utf-8")
    page = set(re.search(r"const MEASURES =\s*\"([^\"]+)\"", source)[1].split())
    for word in measure_words() | {*WORDS, *TEENS, *TENS, "hundred", "half", "quarter", "couple", "few", "several"}:
        assert {word, word.removesuffix("s"), word.removesuffix("es")} & page, word


def reading(amount, text="salt", **more):
    return {"interpretation": {"source_text": text, "requirements": [{"choices": [{"food": "salt", "amount": amount}]}], **more}}


@pytest.mark.parametrize("line,allowed", [
    (reading({"kind": "to_taste"}), True),
    (reading({"value": "1", "unit": "tsp"}), False),
    (reading({"min": "1", "max": "2", "unit": "tsp"}), False),
    (reading({"value": "1", "unit": "tsp"}, automatic=True), True),
    (reading({"kind": "to_taste"}, needs_review=True), False),
    (reading({"kind": "to_taste"}, text="sea salt"), False),
    ({"unresolved": True}, False),
])
def test_the_cooks_own_reading_decides(line, allowed):
    assert states_no_amount({"text": "salt", **line}) is allowed


def test_the_cooks_own_reading_is_checked_on_a_save(platform):
    refused = sent(platform.register(), soup(**reading({"value": "1", "unit": "tsp"})))
    assert refused.status_code == 422 and refused.json()["detail"]["message"] == SHARE


def test_no_counted_line_of_the_corpus_is_shared():
    found = [case for case in CORPUS if states_no_amount({"text": case["line"]})]
    assert len(found) >= 10
    for case in found:
        amounts = {food["amount"] for need in case["needs"] for food in (need, *need.get("or", []))}
        assert amounts <= {"unstated", "to taste", "as needed"}, case["line"]


def test_counted_food_and_results_still_need_shares(platform):
    client = platform.register()

    def refused(document, operation):
        reply = sent(client, document, operation)
        assert reply.status_code == 422 and reply.json()["detail"]["message"] == SHARE, reply.text

    butter = soup()
    butter["engineering"]["actions"][1]["inputs"].append(taken("ingredient", "temp:butter"))
    refused(butter, "butter")
    shares = copy.deepcopy(butter)
    shares["engineering"]["totals"] = [{"ingredient_id": "temp:butter", "quantity": "100", "unit": "g"}]
    refused(shares, "a total alone")
    shares["engineering"]["actions"][0]["inputs"][0]["quantity"] = "60"
    refused(shares, "one of two")
    shares["engineering"]["actions"][1]["inputs"][-1]["remainder"] = True
    assert bare(recipe(client, "shares", shares)["document"]) == ["Melt", "Season"]

    result = soup()
    result["steps"].append({"id": "temp:serve", "text": "Serve."})
    first, second = result["engineering"]["actions"]
    first["outputs"] = [{"id": "melted", "label": "Salted butter"}]
    second["inputs"].append(taken("output", "melted"))
    result["engineering"]["actions"].append({"id": "serve", "step_id": "temp:serve", "label": "Serve",
                                             "inputs": [taken("output", "melted")]})
    refused(result, "result")

    # A share of salt still has nothing to be a share of.
    for share in ({"quantity": "1"}, {"remainder": True}):
        odd = soup()
        odd["engineering"]["actions"][0]["inputs"][1].update(share)
        assert sent(client, odd, "odd").status_code == 422

    graph = {"complete": True, "totals": [], "actions": [
        {"id": "a", "step_id": "s", "prerequisites": [], "outputs": [], "inputs": [taken("ingredient", "salt")] * 2}]}
    with pytest.raises(ValueError, match=SHARE):
        validate_graph(graph, {"salt"}, {"s"})


def test_an_amount_added_later_is_refused(platform):
    client = platform.register()
    made = recipe(client, document=soup())

    def change(words, operation):
        document = copy.deepcopy(made["document"])
        document["ingredients"][1] = {**document["ingredients"][1], "text": words}
        document["ingredients"][1].pop("interpretation", None)
        return client.put("/api/recipes/" + made["id"], json={
            "operation_id": operation, "base_revision": made["revision_id"], "document": document})

    refused = change("1 tsp salt", "counted")
    assert refused.status_code == 422
    assert (refused.json()["detail"]["code"], refused.json()["detail"]["message"]) == ("diagram_does_not_fit", SHARE)
    assert client.get("/api/recipes/" + made["id"]).json()["revision_id"] == made["revision_id"]
    assert change("sea salt", "still none").status_code == 200


def test_shared_salt_is_read_and_exported(platform):
    client = platform.register()
    made = recipe(client, document=soup())
    for scale in ("1", "2"):
        read = client.get(f"/api/recipes/{made['id']}?scale={scale}").json()
        salt = made["document"]["ingredients"][1]["id"]
        assert [each["amount"] for step in read["step_details"] for each in step["ingredients"]
                if each["ingredient_id"] == salt] == [None, None]
        inputs = [item for item in resolve_plan(made["document"], scale)["engineering_inputs"]
                  if item["source_id"] == salt]
        assert [item["resolved_quantity"] for item in inputs] == [None, None]
    for form in ("yaml", "json"):
        text = client.get(f"/api/recipes/{made['id']}/export?format={form}").json()["content"]
        same = client.post("/api/interchange/preview", json={
            "format": form, "content": text, "mode": "edit", "recipe_id": made["id"]}).json()
        assert same["valid"] and same["summary"]["unchanged"], same
        edited = client.put(f"/api/recipes/{made['id']}/interchange", json={
            "operation_id": "edit-" + form, "format": form, "content": text, "base_revision": made["revision_id"]})
        assert edited.json()["revision_id"] == made["revision_id"], edited.text
        reply = client.post("/api/interchange/import", json={"operation_id": "import-" + form, "format": form, "content": text})
        assert reply.status_code == 201, reply.text
        document = recipe_of(reply.json())["document"]
        assert document["engineering"]["complete"] is True and bare(document) == ["Melt", "Season"]


def test_a_plan_and_a_meal_need_salt_once(platform):
    client = platform.register()
    made = recipe(client, document=soup())
    for scale in ("1", "2"):
        needed = [need for need in resolve_plan(made["document"], scale)["requirements"] if "salt" in json.dumps(need)]
        assert len(needed) == 1 and needed[0]["amount"].get("value") is None
    planned = client.post("/api/meals/preview", json={"multiplier": "2", "dishes": [dish_of(made, id="soup")]}).json()
    assert planned["ready"]
    [row] = [row for row in planned["plan"]["rows"] if row["original"] == "salt"]
    assert row["needed"] is None
    bought = [each["purchase_amount"] for each in planned["plan"]["suggestions"] if each["original"] == "salt"]
    assert bought in ([], [None])


def test_a_cook_with_shared_salt(platform):
    client = platform.register()
    made = recipe(client, "with", soup())
    plain = recipe(client, "without", soup(shared=False))

    def cook(each, key):
        session = cook_session(client, [dish_of(each, id="soup")], operation=key)
        path = "/api/cook-sessions/" + session["id"]
        reply = client.put(path + "/schedule", json={
            "operation_id": "schedule-" + key, "version": session["version"], "mode": "start_now", "ready_by_at": None,
            "time_zone": "America/New_York", "plating_minutes": "5", "equipment_answers": []})
        assert reply.status_code == 200, reply.text
        return session, reply.json()["schedule"]

    salted, times = cook(made, "salted")
    _, others = cook(plain, "plain")

    def minutes(schedule):
        return [(task["label"], task["active_minutes"], task["passive_minutes"]) for task in schedule["tasks"]]
    assert minutes(times) == minutes(others) and len(minutes(times)) > 2

    def clock_times(schedule):
        """When each task starts and ends, counted from the first start, since each cook began at another moment."""
        spans = [[datetime.fromisoformat(task[name]) for name in ("start_at", "finish_at")] for task in schedule["tasks"]]
        first = min(start for start, _ in spans)
        return [(start - first, end - first) for start, end in spans]
    assert clock_times(times) == clock_times(others)
    path = "/api/cook-sessions/" + salted["id"]
    shown = client.get(path).json()
    assert bare(shown["snapshot"]["dishes"][0]["document"]) == ["Melt", "Season"]
    # Followed through both steps to a record.
    [part] = shown["parts"]
    for step in made["document"]["steps"]:
        reply = client.post(path + "/move", json={"operation_id": "move " + step["id"], "version": shown["version"], "step": {
            "scope_id": part["scope_id"], "step_id": step["id"]}})
        assert reply.status_code == 200, reply.text
        shown = client.get(path).json()
    assert shown["parts"][0]["current_step"]["step_number"] == 2
    recorded = record(client, salted["id"], part["scope_id"])
    assert recorded


def test_promoting_a_group_that_shares_salt(platform):
    client = platform.register()
    document = lasagna()
    document["ingredients"].append({"id": "temp:salt", "text": "salt", "group": "temp:g-sauce"})
    for action in (document["engineering"]["actions"][0], document["engineering"]["actions"][2]):
        action["inputs"].append(taken("ingredient", "temp:salt"))
    parent = recipe(client, document=document)
    shown = promotion(client, parent)
    assert shown.status_code == 200, shown.text
    [crossing] = shown.json()["crossings"]
    assert (crossing["message"], crossing["amount"]) == ("Layer uses salt from the selected group.", None)
    assert shown.json()["preview_digest"] is None
    before = everything(platform.app)
    assert promote(client, parent, preview_digest="0" * 64).status_code == 422
    assert everything(platform.app) == before


def salted(review):
    """An answer that puts salt in two steps."""
    melt, stir, _ = ids(review)
    fat, salt = ids(review, "ingredients")
    return {"decision": "graph", "engineering": {"totals": [], "actions": [
        {"id": "a", "step_id": melt, "label": "Melt", "inputs": [taken("ingredient", fat), taken("ingredient", salt)]},
        {"id": "b", "step_id": stir, "label": "Stir", "prerequisites": ["a"],
         "inputs": [taken("ingredient", salt)]}]}}


def with_salt(bench):
    return bench.recipe(lines=("100 g butter", "salt"), steps=("Melt the butter with salt.", "Stir in more salt.", "Rest."))


def shares(review):
    return [(each["field"].rpartition(".")[2], each["message"]) for each in review["warnings"]
            if each["kind"] == "allocation" and ".inputs." in each["field"]]


def test_shared_salt_is_a_doubt_and_no_blocker(bench: Bench):
    draft = bench.open(with_salt(bench))
    review = bench.proposed(draft, salted(draft))
    assert review["blockers"] == [TICK]
    assert shares(review) == [("1", "The recipe gives no amount for this use."), ("0", "The recipe gives no amount for this use.")]
    assert [share["quantity"] for share in review["allocations"]] == [None] * 3

    with_butter = copy.deepcopy(review["document"])
    first, second = with_butter["engineering"]["actions"]
    second["inputs"].append(copy.deepcopy(first["inputs"][0]))
    blocked = bench.edit(review, with_butter)
    assert blocked["blockers"] == [TICK, SHARE]
    unknown = "The amount for this use is unknown."
    assert shares(blocked) == [("0", unknown), ("1", "The recipe gives no amount for this use."),
                               ("0", "The recipe gives no amount for this use."), ("1", unknown)]
    second["inputs"].pop()
    again = bench.edit(blocked, with_butter)
    accepted = bench.accept(again)
    assert accepted.status_code == 200 and accepted.json()["state"] == "approved", accepted.text
    saved = bench.latest(review["recipe_id"])["document"]
    assert saved["engineering"]["complete"] is True and bare(saved) == ["Melt", "Stir"]


def test_an_answer_with_shared_salt_is_approved(bench: Bench):
    made = with_salt(bench)

    def change(document):
        document["engineering"] = {**salted({"source": document})["engineering"], "complete": True}
    exchange, digest = exchanged(bench.alice, {}, made, change)
    opened = bench.alice.post(f"/api/recipes/{made['id']}/engineering-conversions", json={
        "operation_id": bench.key(), "base_revision": made["revision_id"], "exchange_id": exchange["id"], "response_digest": digest})
    assert opened.status_code == 201 and opened.json()["blockers"] == [], opened.text
    assert bench.accept(opened.json()).json()["state"] == "approved"
    # Stored jobs and results stay valid, because the model is asked the same as before.
    assert PROMPT.endswith("Leave out any amount or time the recipe does not state.")
