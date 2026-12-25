"""U08B: what the page that checks a recipe from an image reads."""
from pydantic import TypeAdapter
import pytest

from platform_app import line_parts
from tests.disputed_page import DECISIONS, page
from tests.platform_fixtures import clock, platform, queue
from tests.test_platform_b03b import card, count, done, everything, marks, opened, recipe_of, refusal, save_picture
from tests.test_platform_e03b1 import edit, remove, send, stored, transcript, upload
from tests.test_platform_e03b2 import bench

IMAGE = "/api/image-sources/{source_id}"
CURRY = ["Weeknight curry", "Serves 4", "Ingredients", "2 cups flour", "1 lb chicken", "Salt and pepper, to taste", "Steps",
         "Brown the chicken for 5 minutes.", "Season with salt and pepper."]


def typed(client, lines=CURRY, key="upload"):
    source = upload(client, key=key)
    done(edit(client, source, "\n".join(lines), 1, f"text-{key}"))
    return source, transcript(client, source)


def reasons(client, source, document, status=200):
    response = client.post(f"/api/image-sources/{source['id']}/reasons", json={"document": document})
    assert response.status_code == status, response.text
    return response.json()


def lines_of(view):
    document = view["reading"]["document"]
    return {line["text"]: line["id"] for line in document["ingredients"] + document["steps"]}


def test_the_transcript_has_what_an_import_has(platform):
    alice = platform.register()
    source, view = typed(alice)
    flour, seasoning = view["doubts"]
    assert [(doubt["rule"], doubt["line_id"]) for doubt in view["doubts"]] == [
        ("no_step_uses", lines_of(view)["2 cups flour"]), ("two_foods", lines_of(view)["Salt and pepper, to taste"])]
    assert (view["review_reasons"], view["reason_lines"]) == (["lines_left_out"], {})
    assert view["split_lines"] == {seasoning["id"]: ["Salt, to taste", "Pepper, to taste"]}
    assert set(view["drawing"]) == {"dish_type", "color", "ingredients"}
    assert view["reading"]["lines"] == [{"locator": n, "text": text, "unused": n == 1} for n, text in enumerate(CURRY)]
    done(save_picture(alice, source, view))
    closed = transcript(alice, source)
    assert (closed["review_reasons"], closed["reason_lines"], closed["split_lines"], closed["doubts"]) == ([], {}, {}, [])
    assert (closed["drawing"], closed["reading"]) == (view["drawing"], view["reading"])


def test_a_line_keeps_its_id_when_the_text_changes(platform):
    alice = platform.register()
    twice = [*CURRY[:4], "2 cups flour", *CURRY[4:]]
    source, view = typed(alice, twice)
    ids = [line["id"] for field in ("ingredients", "steps") for line in view["reading"]["document"][field]]
    assert len(set(ids)) == len(ids) == 6
    assert all(each.startswith("temp:") and len(each) <= 80 for each in ids)
    done(edit(alice, source, "\n".join([*twice[:3], "1 egg", *twice[3:]]), 2, "egg"))
    later = transcript(alice, source)
    assert lines_of(view).items() <= lines_of(later).items()
    kept = {doubt["line_id"]: doubt["id"] for doubt in view["doubts"]}
    assert kept.items() <= {doubt["line_id"]: doubt["id"] for doubt in later["doubts"]}.items() and len(kept) == 3


def test_an_open_doubt_is_marked_after_the_text_changed(platform):
    """The cook edits the chicken while another device puts an egg above the flour, and then keeps their edits."""
    alice = platform.register()
    source, view = typed(alice)
    document = view["reading"]["document"]
    done(edit(alice, source, "\n".join([*CURRY[:3], "1 egg", *CURRY[3:]]), 2, "egg"))
    newer = transcript(alice, source)
    mine = [{**line, "text": "1 lb chicken thighs"} if line["text"] == "1 lb chicken" else line for line in document["ingredients"]]
    changed = {**document, "ingredients": mine}
    assert refusal(save_picture(alice, source, view, document=changed))["code"] == "transcript_changed"
    recipe = recipe_of(alice, done(save_picture(alice, source, newer, document=changed)))
    assert [line["text"] for line in recipe["document"]["ingredients"]] == ["2 cups flour", "1 lb chicken thighs", "Salt and pepper, to taste"]
    assert marks(recipe) == ["2 cups flour", "Salt and pepper, to taste"]


def test_the_reasons_of_an_edited_document_are_only_read(platform):
    alice = platform.register()
    source, view = typed(alice)
    flour, seasoning = [doubt["id"] for doubt in view["doubts"]]
    document = view["reading"]["document"]
    before = everything(platform)
    assert reasons(alice, source, document) == {
        "review_reasons": ["lines_left_out"], "reason_lines": {}, "doubt_ids": [flour, seasoning],
        "doubt_lines": {"no_step_uses": [lines_of(view)["2 cups flour"]], "two_foods": [lines_of(view)["Salt and pepper, to taste"]]}}
    document["steps"].append({**document["steps"][0], "id": "temp:new", "text": "Mix in the flour."})
    assert reasons(alice, source, document)["doubt_ids"] == [seasoning]
    # A line is named as it was sent.
    document["ingredients"].append({**document["ingredients"][0], "id": "temp:tip", "text": "Notes:"})
    assert reasons(alice, source, document)["reason_lines"] == {"heading_as_line": ["temp:tip"]}
    # It says so of a line that the text lacks too, which can be of an earlier text.
    document["ingredients"].append({**document["ingredients"][0], "id": "temp:rice", "text": "1 cup rice"})
    assert "temp:rice" in reasons(alice, source, document)["doubt_lines"]["no_step_uses"]
    assert everything(platform) == before
    done(save_picture(alice, source, view))
    assert reasons(alice, source, document) == {"review_reasons": [], "reason_lines": {}, "doubt_ids": [], "doubt_lines": {}}


def test_the_reasons_route_is_for_the_household(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    source, view = typed(alice)
    whole = view["reading"]["document"]
    assert platform.client().post(f"/api/image-sources/{source['id']}/reasons", json={"document": whole}).status_code == 401
    reasons(bob, source, whole, status=404)
    without = {name: value for name, value in whole.items() if name != "servings"}
    many = {**whole, "steps": [{"text": f"Step {n}"} for n in range(501)]}
    for document in (without, many):
        reasons(alice, source, document, status=422)
        assert save_picture(alice, source, view, document=document).status_code == 422
    assert transcript(alice, source) == view


def test_a_line_with_plus_can_be_split(platform):
    text = "1 lb chicken breast, plus 2 cups chicken broth"
    alice = platform.register()
    _, view = typed(alice, ["Soup", "Ingredients", text, "Steps", "Simmer the chicken breast in the chicken broth."])
    draft = opened(alice, card([text], ["Simmer the chicken breast in the chicken broth."]))
    for shown in (view, draft):
        [found] = [doubt["id"] for doubt in shown["doubts"] if doubt["rule"] == "two_foods"]
        assert shown["split_lines"] == {found: ["1 lb chicken breast", "2 cups chicken broth"]}


@pytest.mark.parametrize("text", ["1 cup sugar, plus more for dusting", "2 tbsp butter, plus 1 tbsp, melted", "1 cup plus 2 tbsp flour"])
def test_a_second_amount_of_one_food_is_not_split(text):
    assert line_parts.separate(text) is None


def test_only_approve_makes_a_recipe(platform):
    alice = platform.register()
    source, view = typed(alice)
    reasons(alice, source, view["reading"]["document"])
    done(alice.get(f"/api/image-sources/{source['id']}"))
    assert count(platform, "recipes") == 0
    done(save_picture(alice, source, view))
    assert count(platform, "recipes") == 1


def test_the_text_and_the_image_stay(platform):
    alice = platform.register()
    source, view = typed(alice)
    before = stored(alice, source)
    document = {**view["reading"]["document"], "title": "My curry"}
    document["ingredients"][1]["text"] = "2 lb chicken"
    recipe = recipe_of(alice, done(save_picture(alice, source, view, document=document)))
    assert (recipe["document"]["title"], stored(alice, source)) == ("My curry", before)
    after = transcript(alice, source)
    assert (after["text"], after["version"]) == (view["text"], view["version"])


def test_a_repeated_save_makes_one_recipe(platform):
    alice = platform.register()
    source, view = typed(alice)
    first, again = (done(save_picture(alice, source, view)) for _ in range(2))
    assert first == again and count(platform, "recipes") == 1
    document = {**view["reading"]["document"], "title": "Later"}
    late = refusal(save_picture(alice, source, view, document=document, key="later"))
    assert (late["code"], late["recipe_id"]) == ("already_closed", first["recipe_id"])
    assert count(platform, "recipes") == 1


def test_the_replies_are_described(bench):
    """Each reply that the page reads fits what its route says, in every state of an image and its reading."""
    alice = bench.alice

    def fits(reply, method, path, status=200):
        assert reply.status_code == status, reply.text
        [route] = [route for route in bench.platform.app.routes if route.path == path and method in route.methods]
        TypeAdapter(route.responses[status]["model"]).validate_python(reply.json(), strict=True, extra="forbid")
        return reply.json()
    source = fits(send(alice), "POST", "/api/image-sources", 201)
    url = f"/api/image-sources/{source['id']}"

    def look():
        fits(alice.get("/api/image-sources"), "GET", "/api/image-sources")
        return fits(alice.get(url), "GET", IMAGE), fits(alice.get(url + "/transcript"), "GET", IMAGE + "/transcript")
    look()
    fits(alice.post(url + "/availability", json={}), "POST", IMAGE + "/availability")
    asked = fits(alice.post(url + "/recognize", json={"operation_id": "ask", "version": 1}), "POST", IMAGE + "/recognize")
    look()
    fits(alice.post(url + "/recognize/cancel", json={"operation_id": "stop", "job_id": asked["job_id"]}), "POST", IMAGE + "/recognize/cancel")
    bench.queue.on_submit = None
    bench.tick()
    look()
    asked = fits(alice.post(url + "/recognize", json={"operation_id": "again", "version": 1}), "POST", IMAGE + "/recognize")
    bench.tick()
    look()
    bench.answer(page())
    seen, _ = look()
    assert seen["recognition"]["reading"]["spans"]
    fits(alice.post(url + "/recognize/accept", json={"operation_id": "take", "version": 1, "job_id": asked["job_id"], "decisions": DECISIONS}),
         "POST", IMAGE + "/recognize/accept")
    _, view = look()
    fits(edit(alice, source, view["text"] + "\nServe", view["version"]), "PATCH", IMAGE + "/transcript")
    _, view = look()
    fits(alice.post(url + "/reasons", json={"document": view["reading"]["document"]}), "POST", IMAGE + "/reasons")
    fits(save_picture(alice, source, view), "POST", IMAGE + "/approve")
    look()
    other = upload(alice, key="other")
    fits(remove(alice, other, 1), "DELETE", IMAGE)
