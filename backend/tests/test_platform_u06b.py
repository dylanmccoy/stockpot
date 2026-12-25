"""U06B: what is in the way of removing a recipe for good, and the replies of history and the web page check."""
import json
import sqlite3

import pytest

from platform_app import history
from tests.platform_fixtures import dish_of, platform, recipe
from tests.test_platform_e05a import archive, edit, everything, purge, removal
from tests.test_platform_e05c import (butter, code, cook, lists, named, pack, receive, recipe_list, remove, save, shop, shown,
                                      steak_dinner)
from tests.test_platform_p07 import approved_recipe, household_edit, merge, page, refresh, set_text, world
from tests.test_platform_t01 import model_of

PREVIEW = "/api/recipes/{recipe_id}/purge/preview"


@pytest.fixture
def alice(platform):
    return platform.register()


@pytest.fixture
def bob(platform, alice):
    """Lives with Alice."""
    client = platform.register("bob")
    with sqlite3.connect(platform.path) as db:
        db.execute("UPDATE users SET household_id=(SELECT household_id FROM users WHERE username='alice')")
    return client


def head(client, recipe_id):
    return client.get(f"/api/recipes/{recipe_id}").json()


def no_plan(client, recipe_id):
    """Discard the saved cooking plan that a recipe's list was made from."""
    url = f"/api/recipes/{recipe_id}/cooking-plan"
    plan = client.get(url).json()
    done = client.request("DELETE", url, json={"operation_id": "discard " + recipe_id, "version": plan["version"]})
    assert done.status_code == 200, done.text


def old_list(client, title="Toast"):
    """An archived recipe whose only use is the list its maker once made."""
    made = recipe_list(client, title)
    no_plan(client, made["recipe_id"])
    toast = head(client, made["recipe_id"])
    archive(client, toast)
    return toast, made


def test_the_preview_names_the_old_lists(platform, alice, bob):
    toast, own = old_list(alice)
    archive(alice, toast, "unarchive")
    dinner = shop(alice, [dish_of(toast)], name="Friday")
    unnamed = shop(bob, [dish_of(toast, "2")], key="unnamed")
    alice.post(f"/api/recipes/{toast['id']}/archive", json={"operation_id": "again", "base_revision": toast["revision_id"]})
    before = everything(platform)
    seen, theirs = removal(alice, toast), removal(bob, toast)
    assert everything(platform) == before
    meals = [{"id": found["id"], "version": 1, "created_at": found["created_at"], "received": False,
              "meal": {"name": name, "dish_titles": ["Toast"]}} for found, name in ((unnamed, None), (dinner, "Friday"))]
    mine = {"id": own["id"], "version": 1, "created_at": own["created_at"], "received": False, "meal": None}
    assert seen["grocery_lists"] == [*meals, mine]
    assert "private_grocery_list_count" not in seen
    assert (theirs["grocery_lists"], theirs["private_grocery_list_count"]) == (meals, 1)
    # Only counted: nothing else about Alice's list.
    assert own["id"] not in json.dumps(theirs) and own["created_at"] not in json.dumps(theirs)
    assert seen["dependent_grocery_list_count"] == theirs["dependent_grocery_list_count"] == 3
    uses = alice.get(f"/api/recipes/{toast['id']}/dependencies").json()
    assert not {"grocery_lists", "private_grocery_list_count"} & uses.keys()


def test_a_list_names_a_linked_recipe_once(alice):
    """A dinner's list holds back every recipe its dishes are made of, in whichever version."""
    dishes = steak_dinner(alice)
    found = shop(alice, dishes, name="Steak dinner")
    for used in {linked["recipe_id"] for linked in found["meal"]["recipes"]}:
        only, = removal(alice, head(alice, used))["grocery_lists"]
        assert (only["id"], only["meal"]["name"]) == (found["id"], "Steak dinner")


def test_only_the_household_previews_a_removal(platform, alice):
    toast, _ = old_list(alice)
    path, body = f"/api/recipes/{toast['id']}/purge/preview", {"base_revision": toast["revision_id"]}
    assert platform.client().post(path, json=body).status_code == 401
    stranger = platform.register("carol")
    assert stranger.post(path, json=body).status_code == 404
    assert alice.post(path, json=body).status_code == 200


def test_a_removed_list_frees_its_recipe(platform, alice, bob):
    toast, own = old_list(alice)
    seen = removal(alice, toast)
    assert remove(bob, own, "bob").status_code == 404
    first = remove(alice, own)
    assert first.status_code == 200 and remove(alice, own).json() == first.json()
    # The preview from before the list went no longer counts.
    assert code(purge(alice, toast, seen["preview_digest"], "early")) == "preview_changed"
    now = removal(alice, toast)
    assert now["blocked_reason"] is None and "grocery_lists" not in now
    done = purge(alice, toast, now["preview_digest"], "gone")
    assert done.status_code == 200, done.text


def test_both_can_remove_the_list_of_a_dinner(alice, bob):
    toast = cook(alice, "Toast", butter("800"))
    dinner = shop(alice, [dish_of(toast)], name="Friday")
    kept = shop(alice, [dish_of(toast, "2")], key="kept")
    archive(alice, toast)
    assert remove(bob, dinner).status_code == 200
    assert [left["id"] for left in removal(alice, toast)["grocery_lists"]] == [kept["id"]]


def test_a_list_with_received_purchases_keeps_its_recipe(platform, alice):
    toast = cook(alice, "Toast", butter("800"))
    found = shop(alice, [dish_of(toast)])
    saved = save(alice, found, pack(found, named(found, "butter"))).json()
    got = receive(alice, saved, named(saved, "butter"))
    assert got.status_code == 200, got.text
    archive(alice, toast)
    seen = removal(alice, toast)
    only, = seen["grocery_lists"]
    assert only["received"] is True and seen["blocked_reason"]
    assert remove(alice, {**found, "version": only["version"]}).status_code == 409
    assert purge(alice, toast, seen["preview_digest"], "held").status_code == 409
    assert shown(alice, found["id"])["id"] == found["id"]


def test_a_list_made_after_the_preview_blocks(alice, bob):
    toast = cook(alice, "Toast", butter("800"))
    archive(alice, toast)
    seen = removal(alice, toast)
    assert seen["blocked_reason"] is None
    archive(bob, toast, "unarchive")
    shop(bob, [dish_of(toast)])
    again = bob.post(f"/api/recipes/{toast['id']}/archive", json={"operation_id": "again", "base_revision": toast["revision_id"]})
    assert again.status_code == 200
    assert code(purge(alice, toast, seen["preview_digest"], "late")) == "preview_changed"
    assert head(alice, toast["id"])["archived"] and len(lists(alice)) == 1


def test_a_removal_is_repeated_and_refused_when_stale(alice, bob):
    soup = cook(alice, "Soup", butter("10"))
    newer = edit(alice, soup, title="Soup 2")
    archive(alice, newer)
    seen = removal(alice, newer)
    assert code(purge(alice, soup, seen["preview_digest"], "old")) == "recipe_changed"
    stale = {"base_revision": soup["revision_id"], "revision_id": soup["revision_id"]}
    for action in ("restore", "variants"):
        refused = alice.post(f"/api/recipes/{soup['id']}/{action}", json={**stale, "operation_id": action})
        assert (refused.status_code, code(refused)) == (409, "recipe_changed")
    # Unarchiving is no version, so the revision and the digest still fit.
    bob.post(f"/api/recipes/{soup['id']}/unarchive", json={"operation_id": "back", "base_revision": newer["revision_id"]})
    assert code(purge(alice, newer, seen["preview_digest"], "blocked")) == "blocked"
    alice.post(f"/api/recipes/{soup['id']}/archive", json={"operation_id": "again", "base_revision": newer["revision_id"]})
    done = purge(alice, newer, seen["preview_digest"], "gone")
    assert done.status_code == 200
    assert purge(alice, newer, seen["preview_digest"], "gone").json() == done.json()


def test_the_replies_are_described(platform, alice, world):
    def described(client, method, path, route, **sent):
        reply = client.request(method, path, **sent)
        assert reply.status_code == 200, reply.text
        model_of(platform.app, method, route).validate_python(reply.json(), strict=True, extra="forbid")
        return reply.json()

    made = recipe(alice, "cake", {
        "title": "Cake", "servings": 4, "ingredients": [{"text": "1 cup salt"}, {"text": "2 eggs"}],
        "steps": [{"text": "Stir."}, {"text": "Bake."}, {"text": "Cool."}]})
    lines, steps = made["document"]["ingredients"], made["document"]["steps"]
    second = edit(alice, made, "second", title="Salt cake", servings=6, total_minutes=90,
                  ingredients=[{**lines[0], "text": "2 cups salt"}, {**lines[1], "text": "3 eggs"}, {"text": "3 g pepper"}], steps=[steps[1], steps[0]],
                  outputs=[{"label": "Cake", "yield": {"amount": "1", "unit": "unit"}}],
                  instruction_groups=[{"id": "temp:g", "title": "Later"}])
    url, route = f"/api/recipes/{made['id']}", "/api/recipes/{recipe_id}"
    listed = described(alice, "GET", url + "/history", route + "/history")
    assert [entry["number"] for entry in listed["revisions"]] == [2, 1]
    between = described(alice, "GET", url + "/compare", route + "/compare",
                        params={"before": made["revision_id"], "after": second["revision_id"]})
    assert {change["kind"] for change in between["changes"]} >= {"title", "quantity", "added", "removed", "replaced", "moved"}
    shop(alice, [dish_of(second)], name="Friday")
    described(alice, "POST", url + "/purge/preview", PREVIEW, json={"base_revision": second["revision_id"]})

    client, _, remote, people = world
    imported = approved_recipe(client, people["alice"], remote)
    client.headers.update(people["alice"])
    url = f"/api/recipes/{imported['id']}/refresh"
    check = "/api/recipes/{recipe_id}/refresh"
    assert described(client, "GET", url, check) == {"proposal": None}
    assert described(client, "POST", url, check, json={"operation_id": "same"}) == {"outcome": "unchanged"}
    household_edit(client, people["alice"], imported, set_text("200 g sugar", "150 g sugar"))
    remote.body = page(minutes="40 minutes")
    found = described(client, "POST", url, check, json={"operation_id": "changed"})
    assert described(client, "GET", url, check)["proposal"]["import"] == found["import"]
    described(client, "POST", f"/api/imports/{found['import']['id']}/merge", "/api/imports/{import_id}/merge", json={
        "operation_id": "merge", "draft_id": found["import"]["draft_id"],
        "base_revision": found["preview"]["base_revision"], "choices": {}})


def test_a_web_page_check_speaks_in_words(world):
    from platform_app.refresh import display

    document = {"title": "Cake", "convention": "us_customary", "ingredients": [{"id": "i", "text": "200 g sugar"}], "steps": [],
                "engineering": {"actions": [
                    {"id": "a", "label": "Melt", "inputs": [{"source": "ingredient", "source_id": "i"}],
                     "outputs": [{"id": "o", "label": "Caramel"}]},
                    {"id": "b", "label": "Cool", "inputs": [{"source": "output", "source_id": "o"}], "outputs": []},
                    {"id": "c", "label": "Serve", "inputs": [], "outputs": []}]}}
    assert display(document, "convention") == ["US customary"]
    assert display(document, "engineering") == ["Melt: 200 g sugar", "Cool: Caramel", "Serve"]
    assert display({"ingredients": []}, "engineering") == display({}, "convention") == []

    client, _, remote, people = world
    written = client.post("/api/recipes", headers=people["alice"], json={
        "operation_id": "manual", "document": {"title": "Toast"}}).json()
    refused = refresh(client, people["alice"], written)
    assert refused.status_code == 422
    assert refused.json()["detail"]["message"] == "This recipe did not come from a web page, so there is no page to check."


def test_a_web_page_check_names_what_differs_behind_the_same_words(world):
    client, _, remote, people = world
    alice = people["alice"]
    saved = approved_recipe(client, alice, remote)

    def by_hand(document):
        document["ingredients"][0]["optional"] = True

    household_edit(client, alice, saved, by_hand)
    remote.body = page().replace(b"2 eggs", b"3 eggs")
    fields = refresh(client, alice, saved).json()["preview"]["fields"]
    lines = next(each for each in fields if each["field"] == "ingredients")
    assert (lines["status"], lines["incoming"], lines["household"]) == (
        "conflict", ["200 g sugar (not optional)", "3 eggs"], ["200 g sugar (optional)", "2 eggs"])


def test_each_detail_of_a_line_has_words():
    from platform_app.refresh import compare

    def reading(food, automatic=False, **amount):
        return {"requirements": [{"id": "r", "choices": [
            {"id": "c", "food": food, "amount": {"kind": "measured", **amount}}]}], "automatic": automatic}

    def words(**mine):
        document = {"title": "Cake", "steps": [], "ingredients": [{"id": "i", "text": "2 onions", **mine}],
                    "ingredient_groups": [{"id": "g", "title": "Sauce"}]}
        plain = {**document, "ingredients": [{"id": "j", "text": "2 onions"}]}
        fields = compare(plain, plain, document)["fields"]
        lines = next(each for each in fields if each["field"] == "ingredients")
        return lines["incoming"][0], lines["household"][0]

    assert words(group="g") == ("2 onions (under no heading)", "2 onions (under “Sauce”)")
    for food, amount, said in (
        ("Yellow onion", {"value": "2", "unit": "g"}, "2 g Yellow onion"),
        ("Egg", {"value": "2", "unit": "unit"}, "2 Egg"),
        ("Milk", {"min": "3", "max": "4", "unit": "cup"}, "3–4 cup Milk"),
        ("Milk", {"value": "3", "unit": "cup", "approximate": True}, "about 3 cup Milk"),
        ("Milk", {"sum": [{"value": "1", "unit": "cup"}, {"value": "2", "unit": "tbsp"}]}, "1 cup + 2 tbsp Milk"),
        ("Milk", {"sum": [{"value": "1", "unit": "cup"}, {"value": "2", "unit": "tbsp"}], "approximate": True},
         "about 1 cup + 2 tbsp Milk"),
        ("Flour", {"value": "3/2", "unit": "cup"}, "1.5 cup Flour"),
        ("Flour", {"value": "1/2", "unit": "cup"}, "1/2 cup Flour"),
        ("Flour", {"value": "4/3", "unit": "cup"}, "4/3 cup Flour"),
        ("Flour", {"value": "1/2", "unit": "g"}, "0.5 g Flour"),
        ("Flour", {"value": "20/2", "unit": "g"}, "10 g Flour"),
        ("Flour", {"min": "501/2", "max": "300", "unit": "g"}, "250.5–300 g Flour"),
        ("Salt", {"kind": "to_taste"}, "Salt to taste"),
        ("Salt", {"kind": "as_needed"}, "Salt as needed"),
        ("Salt", {"kind": "unspecified"}, "Salt"),
    ):
        assert words(interpretation=reading(food, **amount)) == ("2 onions (no food chosen)", f"2 onions (read as {said})")
    # What the app matched by itself is nobody's edit.
    assert words(interpretation=reading("Onion", automatic=True, value="2")) == ("2 onions", "2 onions")


def test_every_reason_to_refuse_is_in_the_preview():
    """The page explains each of them, so none may be missing from what it reads."""
    assert {name for name, _ in history.REMOVAL_BLOCKS} <= history.RemovalPreview.__annotations__.keys()
