"""U08A: what the page that checks an import reads."""
from pydantic import TypeAdapter
import pytest

from platform_app import line_parts
from tests.test_platform_b03b import (CLEAR, FIXTURES, card, checking, clock, done, observed, opened, paste, platform, queue, read, recipe_of,
    save, words)
from tests.test_platform_b04 import kitchen, pages

IMPORT = "/api/imports/{import_id}"
FULL = ["Mix the flour and salt.", "Bake for 30 minutes."]


def reasons(client, draft, document=None, status=200):
    response = client.post(f"/api/imports/{draft['id']}/reasons", json={"document": document or draft["document"]})
    assert response.status_code == status, response.text
    return response.json()


def texts(draft, code):
    said = {line["id"]: line["text"] for field in ("ingredients", "steps") for line in draft["document"][field]}
    return [said[line] for line in draft["reason_lines"][code]]


GLUED = "Mix the flour and the salt.Bake it for 30 minutes."


@pytest.mark.parametrize("body,code,named", [
    (card(["2 cups flour", "1 tsp salt", "Tips:"], [*FULL, "To make the icing"]), "heading_as_line", ["Tips:", "To make the icing"]),
    (card(["2 cups flour", "1 tsp salt", "2 cups"], [*FULL, "30 min."]), "line_without_words", ["2 cups", "30 min."]),
    (card(["2 cups flour", "1 tsp salt", "2 cups flour", "1 tsp salt"], FULL), "repeated_lines", ["2 cups flour", "1 tsp salt"]),
    (card(["2 cups flour", "1 tsp salt"], ["1 Mix the flour and salt", "2 Knead it", "3 Bake it"]), "numbers_before_steps",
     ["1 Mix the flour and salt", "2 Knead it", "3 Bake it"]),
    (card(["2 cups flour", "1 tsp salt"], [GLUED]), "steps_run_together", [GLUED]),
])
def test_a_reason_names_its_lines(platform, body, code, named):
    alice = platform.register()
    draft = opened(alice, body)
    assert code in draft["review_reasons"], draft["review_reasons"]
    assert texts(draft, code) == named
    assert read(alice, draft)["reason_lines"] == draft["reason_lines"]


def test_lines_with_other_amounts_are_no_repeats(platform):
    """“1.5” and “15” have the same digits. The page removes what is named, so a wrong name would cost an ingredient."""
    alice = platform.register()
    amounts = ["1.5 cups flour", "1 tsp salt", "15 cups flour", "1-2 tsp salt", "12 tsp salt"]
    draft = opened(alice, card(amounts, FULL))
    assert "repeated_lines" not in draft["review_reasons"]
    same = ["½ cup flour", "1 teaspoon salt", "1/2 cup flour", "1 tsp. salt", "100g flour", "100 g flour"]
    assert texts(opened(alice, card(same, FULL), "same"), "repeated_lines") == ["1/2 cup flour", "1 tsp. salt", "100 g flour"]


def test_only_reasons_about_lines_name_some(platform):
    """The page has "Equipment" between its ingredients, so those below it can be tools."""
    alice = platform.register()
    foods, steps = ["2 cups flour", "2 eggs", "1 tsp salt", "50 g sugar"], ["Mix the flour and eggs.", "Top with salt and sugar, then bake."]
    items = ["".join(f"<li>{each}</li>" for each in foods[n:n + 2]) for n in (0, 2)]
    page = card(foods, steps).decode().replace("".join(items), f"{items[0]}</ul><p>Equipment</p><p>You need a bowl.</p><p>For the topping</p><ul>{items[1]}")
    draft = opened(alice, page)
    assert texts(draft, "tools_among_ingredients") == ["1 tsp salt", "50 g sugar"]
    plain = opened(alice, (FIXTURES / "chal_plain_unstructured.html").read_bytes(), "plain")
    assert "no_page_data" in plain["review_reasons"] and plain["reason_lines"] == {}


def test_the_reasons_of_an_edited_document_are_only_read(platform):
    alice = platform.register()
    draft = opened(alice, card(["2 cups flour", "1 tsp salt", "Salt and pepper", "Tips:"], ["Add the salt and pepper."]))
    engine = platform.app.state.engine

    def stored():
        with engine.connect() as db:
            tables = db.exec_driver_sql("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").scalars().all()
            return {name: db.exec_driver_sql(f"SELECT * FROM {name}").all() for name in tables}
    before = stored()
    assert draft["review_reasons"] == ["heading_as_line"]
    unused, two = draft["doubts"][:2]
    assert (unused["rule"], two["rule"]) == ("no_step_uses", "two_foods")
    now = reasons(alice, draft)
    assert now == {"review_reasons": ["heading_as_line"], "reason_lines": draft["reason_lines"],
                   "doubt_ids": [doubt["id"] for doubt in draft["doubts"]],
                   "doubt_lines": {rule: [doubt["line_id"] for doubt in draft["doubts"] if doubt["rule"] == rule]
                                   for rule in ("no_step_uses", "two_foods")}}

    # A step typed in uses the flour, a heading that is gone is no reason, and a new one has the name that was sent.
    document = draft["document"]
    document["ingredients"] = [*document["ingredients"][:3], {**document["ingredients"][3], "id": "temp:tip", "text": "Notes"}]
    document["steps"].append({**document["steps"][0], "id": "temp:new", "text": "Mix in the flour."})
    now = reasons(alice, draft, document)
    assert now["reason_lines"] == {"heading_as_line": ["temp:tip"]}
    assert two["id"] in now["doubt_ids"] and unused["id"] not in now["doubt_ids"]
    document["ingredients"].pop()
    assert reasons(alice, draft, document)["review_reasons"] == []
    assert stored() == before


def test_a_missing_line_that_was_typed_in_is_settled(platform):
    alice = platform.register()
    steps = ["Mix the flour, milk and salt."]
    draft = opened(alice, card(["2 cups flour", "3 cups milk", "3 cups milk", "1 tsp salt"], steps, data=(["2 cups flour", "1 tsp salt"], steps)))
    first, second = [doubt["id"] for doubt in draft["doubts"]]
    document = draft["document"]
    assert reasons(alice, draft)["doubt_ids"] == [first, second]
    document["ingredients"].insert(1, {**document["ingredients"][0], "id": "temp:milk", "text": "3 cups milk"})
    # Each doubt keeps its ID while the other is settled.
    assert reasons(alice, draft, document)["doubt_ids"] == [second]


def test_a_closed_import_has_no_reasons(platform):
    alice = platform.register()
    draft = opened(alice, card(["For the dough:", "2 cups flour"], ["Mix."]))
    done(save(alice, draft))
    assert reasons(alice, draft) == {"review_reasons": [], "reason_lines": {}, "doubt_ids": [], "doubt_lines": {}}
    closed = read(alice, draft)
    assert (closed["reason_lines"], closed["split_lines"], closed["state"]) == ({}, {}, "approved")


SPLIT = {
    "Salt and pepper, to taste": ["Salt, to taste", "Pepper, to taste"],
    "1 cup flour and 2 eggs, beaten": ["1 cup flour", "2 eggs, beaten"],
    "1 tsp each cumin and coriander": ["1 tsp cumin", "1 tsp coriander"],
    "1 cup flour and 2 eggs and 1 tsp salt": ["1 cup flour", "2 eggs", "1 tsp salt"],
    "1 tsp each cumin, coriander and paprika": None,
    "2 tbsp butter and 1 tbsp oil, melted": None,
}


def test_a_line_is_split_only_when_nothing_is_lost(platform):
    draft = opened(platform.register(), card([*SPLIT, "3 cups milk"], ["Mix all the ingredients."]))
    at = {line["id"]: line["text"] for line in draft["document"]["ingredients"]}
    several = [doubt for doubt in draft["doubts"] if doubt["rule"] == "two_foods"]
    assert {at[doubt["line_id"]]: draft["split_lines"][doubt["id"]] for doubt in several} == SPLIT
    assert len(draft["split_lines"]) == len(SPLIT)


@pytest.mark.parametrize("text,lines", [
    ("Salt & pepper to taste", ["Salt to taste", "Pepper to taste"]),
    ("Kosher salt and freshly ground black pepper", ["Kosher salt", "Freshly ground black pepper"]),
    ("1½ cups flour and 2 eggs", ["1½ cups flour", "2 eggs"]),
    # What is said once can be about one food or about all.
    ("1 tsp each of salt and pepper, divided", None),
    ("1 cup sugar and 2 eggs, optional", None),
    ("1 tsp salt and 1/2 tsp pepper to taste", None),
    ("1 and 1/2 cups flour and 1 egg", None),
    ("2 cups flour", None),
])
def test_what_is_said_of_both_foods(text, lines):
    assert line_parts.separate(text) == lines


def test_the_reasons_route_is_for_the_household(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    draft = opened(alice, card(["2 cups flour"], ["Mix."]))
    route = f"/api/imports/{draft['id']}/reasons"
    assert platform.client().post(route, json={"document": draft["document"]}).status_code == 401
    reasons(bob, draft, status=404)
    whole = draft["document"]
    without = {name: value for name, value in whole.items() if name != "servings"}
    many = {**whole, "steps": [{"text": f"Step {n}"} for n in range(501)]}
    for document in (without, many):
        reasons(alice, draft, document, status=422)
        assert save(alice, draft, document=document).status_code == 422
    assert read(alice, draft) == draft


def test_a_rejection_records_its_reason_once(platform):
    alice = platform.register()
    draft = opened(alice, card(["2 cups flour"], ["Mix."]))
    body = {"operation_id": "reject", "draft_id": draft["draft_id"], "reason": "missing_content"}
    first, again = (done(alice.post(f"/api/imports/{draft['id']}/reject", json=body)) for _ in range(2))
    assert first == again and first["state"] == "rejected"
    with platform.app.state.engine.connect() as db:
        [context] = db.exec_driver_sql(
            "SELECT json_extract(envelope, '$.context') FROM observations WHERE event_key = 'import.rejected'").scalars().all()
    assert context == '{"reason":"missing_content"}'


def test_the_replies_are_described(checking):
    """Each reply that the page reads fits what its route says, in every state of an import and its check."""
    alice, app = checking.register(), checking.app

    def fits(reply, method, path):
        assert reply.status_code == 200, reply.text
        [route] = [route for route in app.routes if route.path == path and method in route.methods]
        TypeAdapter(route.responses[200]["model"]).validate_python(reply.json(), strict=True, extra="forbid")
        return reply.json()
    pair = "".join(card(["2 cups flour", f"{n} tsp salt", "Baking Pan"], ["Mix the flour and salt.", f"Bake {n} buns."],
                        title=f"Bun {n}").decode() for n in (1, 2))
    drafts = [opened(alice, body, name) for name, body in (
        ("pair", pair), ("temperature", (FIXTURES / "chal_temp_conflict.html").read_bytes()),
        ("plain", (FIXTURES / "chal_plain_unstructured.html").read_bytes()))]
    drafts.append(opened(alice, "Bread\nIngredients\n2 cups flour\nDirections\nMix the flour.", "text", media="text/plain"))
    for draft in drafts:
        url = f"/api/imports/{draft['id']}"
        shown = fits(alice.get(url), "GET", IMPORT)
        assert shown["drawing"] is None or shown["drawing"]["dish_type"]
        fits(alice.post(url + "/reasons", json={"document": draft["document"]}), "POST", IMPORT + "/reasons")
        fits(alice.get(url + "/check"), "GET", IMPORT + "/check")
    first, second, third, _ = drafts
    url = f"/api/imports/{first['id']}"
    other = fits(alice.post(url + "/candidate", json={"operation_id": "other", "draft_id": first["draft_id"], "index": 1}), "POST",
                 IMPORT + "/candidate")
    assert other["id"] != first["id"]
    edited = fits(alice.put(url, json={"operation_id": "put", "draft_id": first["draft_id"],
                                       "document": {**first["document"], "title": "Buns"}}), "PUT", IMPORT)
    checking.answer(second, (["1 tbsp olive oil"], []))
    fits(alice.get(f"/api/imports/{second['id']}/check"), "GET", IMPORT + "/check")
    fits(save(alice, edited), "POST", IMPORT + "/approve")
    fits(alice.post(f"/api/imports/{third['id']}/reject", json={"operation_id": "no", "draft_id": third["draft_id"]}), "POST",
         IMPORT + "/reject")


def test_a_page_with_a_password_is_refused_by_its_own_code(platform):
    """The panel cannot tell this from another refusal by the message, which may be reworded."""
    alice = platform.register()
    page = CLEAR + b'<input type="password" value="fixture">'
    said = "Source contains a credential field. Remove it before capture."
    for name, headers in (("paste", {}), ("upload", {"X-Source-Method": "upload"})):
        refused = paste(alice, page, name, **headers)
        assert refused.status_code == 422 and refused.json()["detail"] == {"code": "holds_credential", "message": said}
    assert paste(alice, b"", "empty").json()["detail"]["code"] != "holds_credential"
    # Nobody can tell what such an address holds, so it is refused as before, but not called a password.
    broken = paste(alice, CLEAR + b'<a href="http://[bad">x</a>', "address")
    assert broken.status_code == 422 and broken.json()["detail"]["code"] == "invalid_request"
