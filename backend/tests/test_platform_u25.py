"""U25: the tags that a household puts on its recipes."""
from contextlib import closing
import itertools
import json
import logging
import shutil
import sqlite3

import pytest
from pydantic import TypeAdapter
from sqlalchemy import event

from platform_app import backup, migrations, recipe_summaries, recipe_tags, schema, upgrade
from platform_deploy import leftover
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import installation, platform, purge_preview, race_writes, recipe, restore_backup
from tests.test_platform_b16 import best, cards, large, listed, ok
from tests.test_platform_e03b1 import lifecycle, purge
from tests.test_platform_e07a import member
from tests.test_platform_p07 import Remote
from tests.test_platform_persistence_contract import dump, full
from tests.test_platform_u23 import as_version_1
from tests.test_platform_u24 import as_version_2
from tests.test_platform_write_contract import Kitchen as Writing

VERSION_3, VERSION_4 = migrations.versions()[2:4]
KEYS = itertools.count()


def send(client, method, url, key=None, **body):
    return client.request(method, "/api" + url, json={"operation_id": key or f"tags-{next(KEYS)}", **body})


def described(response):
    if response.is_success:
        TypeAdapter(recipe_tags.TagsOfRecipe).validate_python(response.json(), strict=True, extra="forbid")
    return response


def add(client, made, name, key=None):
    return described(send(client, "POST", f"/recipes/{made['id']}/tags", key, name=name))


def take_off(client, made, tag, key=None):
    return described(send(client, "DELETE", f"/recipes/{made['id']}/tags/{tag['id']}", key))


def rename(client, tag, name, key=None):
    return send(client, "PATCH", f"/tags/{tag['id']}", key, version=tag["version"], name=name)


def join(client, tag, into, key=None):
    return send(client, "POST", f"/tags/{tag['id']}/join", key, version=tag["version"], into_id=into["id"], into_version=into["version"])


def delete(client, tag, key=None):
    return send(client, "DELETE", f"/tags/{tag['id']}", key, version=tag["version"], recipe_count=tag["recipe_count"])


def tags(client):
    """Every tag of the household by its name."""
    reply = ok(client.get("/api/tags"))
    TypeAdapter(recipe_tags.HouseholdTags).validate_python(reply, strict=True, extra="forbid")
    return {tag["name"]: tag for tag in reply["tags"]}


def counts(client):
    return {name: tag["recipe_count"] for name, tag in tags(client).items()}


def of(client, made):
    return [tag["name"] for tag in ok(client.get(f"/api/recipes/{made['id']}"))["tags"]]


def refused(response, status, code):
    assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
    return response.json()["detail"]


def rows(path, *tables):
    """Every row of these tables, or of all but those of the sign-ins."""
    found = dump(path)
    return {name: found[name] for name in tables or found.keys() - {"sessions"}}


OURS = ("recipe_tags", "tagged_recipes")


def consistent(path):
    """U25-A16. Each tag has a recipe of its own household."""
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("SELECT id FROM recipe_tags WHERE id NOT IN (SELECT tag_id FROM tagged_recipes)").fetchall() == []
        assert db.execute("""SELECT 1 FROM tagged_recipes x JOIN recipe_tags t ON t.id = x.tag_id JOIN recipes r ON r.id = x.recipe_id
            WHERE r.household_id <> t.household_id""").fetchall() == []


@pytest.fixture
def cook(platform):
    yield platform.register()
    consistent(platform.path)


@pytest.fixture
def soup(cook):
    return recipe(cook, "soup")


@pytest.fixture
def chili(cook):
    return recipe(cook, "chili", {"title": "Chili"})


# Names


@pytest.mark.parametrize("typed, saved", [
    ("Weeknight", "Weeknight"), ("  Weeknight\t", "Weeknight"), ("for\n the   kids", "for the kids"), ("Week\u200bnight\u00ad", "Weeknight"),
    ("\ufeff Weeknight \u2060", "Weeknight"), ("Cre\u0300me", "Crème"), ("Mom’s", "Mom’s"), ("❤️", "❤️"), ("❤️ dinner", "❤️ dinner"),
    ("👩🏽‍🍳", "👩🏽‍🍳"), ("❤️‍🔥", "❤️‍🔥"), ("1️⃣", "1️⃣"), ("a\ufe0fb\u200dc", "abc"), ("👩‍", "👩"), ("🏴󠁧󠁢󠁥󠁮󠁧󠁿", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"),
    ("half \ud83c", "half"), ("\u3164x\u0000", "x"), ("a" * 40, "a" * 40), ("🎄" * 40, "🎄" * 40), (" " + "a" * 40 + "\u200b ", "a" * 40)])
def test_how_a_name_is_saved(typed, saved):
    """U25-A18."""
    assert recipe_tags.clean(typed) == saved == recipe_tags.TagRecipe(operation_id="x", name=typed).name


@pytest.mark.parametrize("one, other, same", [
    ("Weeknight", " WEEKNIGHT ", True), ("Mom’s", "mom's", True), ("❤", "❤️", True), ("Crème", "Cre\u0300me", True), ("CRÈME", "crème", True),
    ("for the kids", "For  the\nKids", True), ("Week\u200bnight", "weeknight", True), ("Straße", "STRASSE", True),
    ("Crème", "Creme", False), ("Weeknight", "Week night", False), ("Weeknight", "Weeknights", False), ("🏴󠁧󠁢󠁥󠁮󠁧󠁿", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", False)])
def test_when_two_names_are_one_tag(cook, soup, one, other, same):
    """U25-A17. It keeps the name of whoever wrote it first."""
    first = ok(add(cook, soup, one))["tags"]
    both = ok(add(cook, soup, other))["tags"]
    assert (both == first) == same and len(both) == (1 if same else 2)


@pytest.mark.parametrize("name, says", [
    ("", "Type a tag first."), (" \n\u200b\ufeff", "Type a tag first."), ("a" * 41, "A tag can have up to 40 characters. This one has 41."),
    ("🎄" * 41, "A tag can have up to 40 characters. This one has 41."), ("x" * 100_000, "A tag can have up to 40 characters. This one has 100000.")])
def test_a_name_that_is_refused(platform, cook, soup, name, says):
    """U25-A12 and S3."""
    ok(add(cook, soup, "Weeknight"))
    tag, before = tags(cook)["Weeknight"], rows(platform.path)
    for reply in (add(cook, soup, name), rename(cook, tag, name)):
        found = refused(reply, 422, "invalid_request")
        assert (found["message"], [each["field"] for each in found["fields"]]) == (says, ["name"])
    assert rows(platform.path) == before


def test_missing_fields_are_named(platform, cook, soup):
    """U25-S3."""
    ok(add(cook, soup, "Weeknight"))
    one, before = f"/tags/{tags(cook)['Weeknight']['id']}", rows(platform.path)
    for method, url, fields in (("POST", f"/recipes/{soup['id']}/tags", ["name"]), ("PATCH", one, ["version", "name"]),
                                ("POST", one + "/join", ["version", "into_id", "into_version"]), ("DELETE", one, ["version", "recipe_count"])):
        assert [each["field"] for each in refused(send(cook, method, url), 422, "invalid_request")["fields"]] == fields
    assert cook.request("DELETE", f"/api/recipes/{soup['id']}{one}", json={}).status_code == 422
    assert rows(platform.path) == before


# The tags of one recipe


def test_a_tag_is_shared_and_makes_no_revision(platform, cook, soup, chili):
    """U25-A1, A2, A20, A22, A23 and S31."""
    mia = member(platform)
    before = rows(platform.path, "recipes", "revisions")
    reply = ok(add(cook, soup, "Weeknight"))
    [tag] = reply["tags"]
    assert reply == {"tags": [{"id": tag["id"], "name": "Weeknight"}]}
    assert ok(add(mia, chili, " WEEKNIGHT ")) == reply
    assert ok(add(mia, soup, "Christmas"))["tags"] == [{"id": tags(mia)["Christmas"]["id"], "name": "Christmas"}, tag]
    assert counts(cook) == {"Christmas": 1, "Weeknight": 2}
    for read in (cards, listed, lambda client: ok(client.get("/api/recipes"))["recipes"]):
        assert {each["title"]: [tag["name"] for tag in each["tags"]] for each in read(mia)} == {"Soup": ["Christmas", "Weeknight"], "Chili": ["Weeknight"]}
    assert [each["name"] for each in ok(mia.get(f"/api/recipe-summaries/{soup['id']}"))["tags"]] == of(mia, soup) == ["Christmas", "Weeknight"]
    assert ok(take_off(cook, soup, tag))["tags"] == [{"id": tags(cook)["Christmas"]["id"], "name": "Christmas"}]
    # Only another recipe has it by now.
    assert [each["name"] for each in ok(take_off(cook, soup, tag))["tags"]] == ["Christmas"]
    assert ok(take_off(cook, chili, tag)) == {"tags": []}
    refused(take_off(cook, chili, tag), 404, "tag_gone")
    assert counts(cook) == {"Christmas": 1}
    assert rows(platform.path, "recipes", "revisions") == before
    ok(mia.put(f"/api/recipes/{soup['id']}", json={"operation_id": "open elsewhere", "base_revision": soup["revision_id"],
                                                   "document": {**soup["document"], "title": "Broth"}}))
    assert of(cook, soup) == ["Christmas"]


def test_a_recipe_has_up_to_20_tags(platform, cook, soup):
    """U25-A12 and A22."""
    for number in range(20):
        ok(add(cook, soup, f"Tag {number}"))
    before = rows(platform.path)
    refused(add(cook, soup, "One more"), 409, "too_many_tags")
    assert len(ok(add(cook, soup, "TAG 7"))["tags"]) == 20
    after = rows(platform.path)
    assert {name for name in after if after[name] != before[name]} == {"operations"}


def test_the_tags_of_an_archived_recipe_stay(cook, soup, chili):
    """U25-A22 to A26. They change only with the tag itself."""
    for name in ("Weeknight", "Quick", "Fast"):
        ok(add(cook, soup, name))
    ok(add(cook, chili, "Fast"))
    ok(lifecycle(cook, soup["id"], "archive"))
    known = tags(cook)
    refused(add(cook, soup, "New"), 409, "recipe_archived")
    refused(take_off(cook, soup, known["Weeknight"]), 409, "recipe_archived")
    assert counts(cook) == {"Weeknight": 1, "Quick": 1, "Fast": 2}
    ok(rename(cook, known["Weeknight"], "Weekday"))
    ok(join(cook, known["Quick"], known["Fast"]))
    assert of(cook, soup) == ["Fast", "Weekday"] and counts(cook) == {"Fast": 2, "Weekday": 1}
    ok(delete(cook, tags(cook)["Fast"]))
    assert of(cook, soup) == ["Weekday"] and of(cook, chili) == []
    ok(lifecycle(cook, soup["id"], "unarchive"))
    ok(add(cook, soup, "New"))


# Two people


def test_two_devices_add_the_same_new_tag(platform, cook, soup, chili):
    """U25-A3."""
    mia = member(platform)
    first, second = race_writes(platform.app.state.engine, lambda: add(cook, soup, "Weeknight"), lambda: add(mia, chili, "WEEKNIGHT"))
    assert ok(first) == ok(second) and [*counts(cook).values()] == [2]


@pytest.mark.parametrize("mias", ["adds", "takes off"])
def test_two_people_change_one_recipe(platform, cook, soup, mias):
    """U25-A4."""
    mia = member(platform)
    for name in ("Old", "Older"):
        ok(add(cook, soup, name))
    known = tags(cook)
    act = (lambda: add(mia, soup, "Mia’s")) if mias == "adds" else (lambda: take_off(mia, soup, known["Older"]))
    for reply in race_writes(platform.app.state.engine, lambda: take_off(cook, soup, known["Old"]), act):
        ok(reply)
    assert of(cook, soup) == (["Mia’s", "Older"] if mias == "adds" else [])
    ok(add(cook, soup, "Alice’s"))
    assert of(mia, soup) == (["Alice’s", "Mia’s", "Older"] if mias == "adds" else ["Alice’s"])


def test_one_operation_from_two_devices(platform, cook, soup, chili):
    """U25-S7."""
    phone = platform.login()
    ok(add(cook, chili, "Weeknight"))
    ok(add(cook, soup, "Quick"))
    acts = [lambda client: add(client, soup, "New", "add"), lambda client: take_off(client, soup, known["Quick"], "off"),
            lambda client: rename(client, known["Weeknight"], "Weekday", "rename"), lambda client: join(client, known["Weekday"], known["New"], "join"),
            lambda client: delete(client, known["New"], "delete")]
    for act in acts:
        known, before = tags(cook), len(rows(platform.path)["observations"])
        first, second = race_writes(platform.app.state.engine, lambda: act(cook), lambda: act(phone))
        assert ok(first) == ok(second)
        assert len(rows(platform.path)["observations"]) == before + 1
    assert tags(cook) == {}


# A tag everywhere


def test_a_new_name_shows_everywhere(cook, soup, chili):
    """U25-A5, A19 and A24."""
    for made in (soup, chili):
        ok(add(cook, made, "Weeknihgt"))
    old = tags(cook)["Weeknihgt"]
    reply = ok(rename(cook, old, "Weeknight"))
    [tag] = reply["tags"]
    assert reply == ok(cook.get("/api/tags")) and (tag["id"], tag["name"], tag["recipe_count"]) == (old["id"], "Weeknight", 2)
    assert tag["version"] != old["version"] and of(cook, soup) == of(cook, chili) == ["Weeknight"]
    ok(rename(cook, tag, "weeknight"))
    assert counts(cook) == {"weeknight": 2}
    # The number of recipes is no change of the name.
    known = tags(cook)["weeknight"]
    ok(take_off(cook, soup, known))
    assert tags(cook)["weeknight"]["version"] == known["version"]


def test_two_tags_become_one(platform, cook, soup, chili):
    """U25-A5, A24 and A25, with the failure example of the Ready check."""
    ok(add(cook, soup, "Weeknight"))
    for made in (soup, chili):
        ok(add(cook, made, "Weeknights"))
    known, before = tags(cook), rows(platform.path)
    found = refused(rename(cook, known["Weeknights"], "weeknight"), 409, "tag_name_taken")
    assert found["other"] == {name: known["Weeknight"][name] for name in ("id", "name", "version")}
    refused(join(cook, known["Weeknight"], known["Weeknight"]), 422, "invalid_request")
    assert rows(platform.path) == before
    reply = ok(join(cook, known["Weeknights"], found["other"]))
    assert reply == {"tags": [{**known["Weeknight"], "recipe_count": 2}]}
    assert of(cook, soup) == of(cook, chili) == ["Weeknight"]


def test_a_deleted_tag_is_gone_everywhere(platform, cook, soup, chili):
    """U25-A6 and A26. Someone gave it to one more recipe since the question."""
    ok(add(cook, soup, "Weeknight"))
    ok(add(cook, soup, "Quick"))
    asked = tags(cook)["Weeknight"]
    ok(add(cook, chili, "Weeknight"))
    before = rows(platform.path)
    found = refused(delete(cook, asked), 409, "tag_changed")
    assert (found["version"], found["recipe_count"]) == (asked["version"], 2) and rows(platform.path) == before
    assert [tag["name"] for tag in ok(delete(cook, {**asked, "recipe_count": 2}))["tags"]] == ["Quick"]
    assert of(cook, soup) == ["Quick"] and of(cook, chili) == []


def test_an_old_version_is_refused(platform, cook, soup):
    """U25-S4."""
    for name in ("Weeknight", "Quick"):
        ok(add(cook, soup, name))
    old = tags(cook)
    ok(rename(cook, old["Weeknight"], "Weekday"))
    now, before = tags(cook), rows(platform.path)
    for reply in (rename(cook, old["Weeknight"], "Other"), delete(cook, old["Weeknight"])):
        assert refused(reply, 409, "tag_changed")["version"] == now["Weekday"]["version"]
    for tag, into in ((old["Weeknight"], old["Quick"]), (old["Quick"], old["Weeknight"])):
        found = refused(join(cook, tag, into), 409, "tag_changed")
        current = {each["id"]: each["version"] for each in now.values()}
        assert (found["version"], found["into_version"]) == (current[tag["id"]], current[into["id"]])
    assert rows(platform.path) == before


# Copies, revisions and removal


def test_a_variant_starts_with_the_tags_of_now(cook, soup):
    """U25-A7 and S33."""
    ok(add(cook, soup, "Weeknight"))
    ok(add(cook, soup, "Quick"))
    reply = send(cook, "POST", f"/recipes/{soup['id']}/variants", base_revision=soup["revision_id"], revision_id=soup["revision_id"])
    assert reply.status_code == 201, reply.text
    made = reply.json()
    assert of(cook, made) == of(cook, soup) == ["Quick", "Weeknight"]
    ok(take_off(cook, made, tags(cook)["Quick"]))
    ok(add(cook, soup, "Soups"))
    assert (of(cook, made), of(cook, soup)) == (["Weeknight"], ["Quick", "Soups", "Weeknight"])


def test_restore_and_import_leave_tags_alone(platform, cook, soup, monkeypatch):
    """U25-A8. An import that is undone takes along only the tags that someone put on it since."""
    ok(add(cook, soup, "Weeknight"))
    edited = ok(send(cook, "PUT", f"/recipes/{soup['id']}", base_revision=soup["revision_id"], document={**soup["document"], "title": "Stew"}))
    ok(add(cook, soup, "Quick"))
    ok(send(cook, "POST", f"/recipes/{soup['id']}/restore", base_revision=edited["revision_id"], revision_id=soup["revision_id"]))
    assert of(cook, soup) == ["Quick", "Weeknight"]
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    made = Writing(cook, remote).sourced()
    assert of(cook, made) == [] and counts(cook) == {"Quick": 1, "Weeknight": 1}
    for name in ("Weeknight", "From the web"):
        ok(add(cook, made, name))
    ok(send(cook, "POST", f"/imports/{made['source_import_id']}/undo"))
    assert counts(cook) == {"Quick": 1, "Weeknight": 1}


def test_removal_takes_the_tags(platform, cook, soup, chili):
    """U25-A9 and S21."""
    ok(lifecycle(cook, soup["id"], "archive", "before"))
    plain = purge_preview(cook, f"/api/recipes/{soup['id']}")
    ok(lifecycle(cook, soup["id"], "unarchive", "again"))
    for name in ("Weeknight", "Only here"):
        ok(add(cook, soup, name, "add " + name))
    ok(add(cook, chili, "Weeknight"))
    ok(lifecycle(cook, soup["id"], "archive"))
    assert purge_preview(cook, f"/api/recipes/{soup['id']}") == plain
    ok(purge(cook, soup["id"]))
    assert counts(cook) == {"Weeknight": 1}
    assert add(cook, soup, "Only here", "add Only here").status_code == 410
    refused(add(cook, soup, "Only here"), 404, "not_found")


# Private words


def words_in(path, *words):
    """The tables that hold one of these words anywhere."""
    return {(name, word) for name, found in dump(path).items() for word in words if word.casefold() in "\n".join(found).casefold()}


def test_a_former_name_is_in_no_row(platform, cook, soup, chili):
    """U25-A32."""
    for made in (soup, chili):
        ok(add(cook, made, "Zanzibar"))
    assert words_in(platform.path, "Zanzibar") == {("recipe_tags", "Zanzibar")}
    ok(rename(cook, tags(cook)["Zanzibar"], "Yokohama"))
    assert words_in(platform.path, "Zanzibar", "Yokohama") == {("recipe_tags", "Yokohama")}
    ok(add(cook, soup, "Xanadu"))
    ok(join(cook, tags(cook)["Yokohama"], tags(cook)["Xanadu"]))
    assert words_in(platform.path, "Zanzibar", "Yokohama", "Xanadu") == {("recipe_tags", "Xanadu")}
    ok(delete(cook, tags(cook)["Xanadu"]))
    ok(add(cook, soup, "Wuhan"))
    ok(take_off(cook, soup, tags(cook)["Wuhan"]))
    assert words_in(platform.path, "Xanadu", "Wuhan") == set()


def test_a_name_leaves_the_app_nowhere(cook, caplog, monkeypatch):
    """U25-A33. The addresses take IDs only. The last write fails, as one that the log would tell of."""
    caplog.set_level(logging.DEBUG)
    made, _ = Writing(cook, None).tagged("Zanzibar")
    base = f"/api/recipes/{made['id']}"
    replies = [cook.get(f"{base}/export", params={"format": kind}) for kind in ("yaml", "json")]
    replies += [cook.get(f"{base}/history"), cook.post(f"{base}/prompt-exchanges/preview", json={}),
                cook.post(f"{base}/prompt-exchanges/preview", json={"purpose": "engineering"}),
                *(cook.post(f"/api/{kind}/preview", json={"manifest_id": "p09", "case_ids": ["rep_grouped_bread"]})
                  for kind in ("training-exports", "evaluation-bundles"))]
    for reply in replies:
        assert reply.is_success and "Zanzibar" not in reply.text, reply.text

    def breaks(*_):
        raise RuntimeError("fixture failure")
    monkeypatch.setattr(recipe_tags, "_observe", breaks)
    with pytest.raises(RuntimeError):
        add(cook, made, "Yokohama")
    assert caplog.records and "Zanzibar" not in caplog.text and "Yokohama" not in caplog.text


# Rules of every write


def test_only_the_household_reaches_a_tag(platform, cook, soup):
    """U25-S1 and S2."""
    ok(add(cook, soup, "Weeknight"))
    ok(add(cook, soup, "Quick"))
    known, bob = tags(cook), platform.register("bob")
    bread = recipe(bob, "bread", {"title": "Bread"})
    ok(add(bob, bread, "weeknight"))
    his, before = tags(bob), rows(platform.path)
    assert [*his] == ["weeknight"] and his["weeknight"]["id"] != known["Weeknight"]["id"]

    def writes(client, made, tag, into):
        return [add(client, made, "New"), take_off(client, made, tag), rename(client, tag, "New"), join(client, tag, into), delete(client, tag)]
    guest = platform.client()
    assert {reply.status_code for reply in [guest.get("/api/tags"), *writes(guest, soup, known["Weeknight"], known["Quick"])]} == {401}
    gone = {"id": "nothing", "version": 1, "recipe_count": 1}
    foreign = [(reply.status_code, reply.json()) for reply in writes(bob, soup, known["Weeknight"], known["Quick"])]
    assert foreign == [(reply.status_code, reply.json()) for reply in writes(bob, {"id": "nothing"}, gone, gone | {"id": "none"})]
    assert {status for status, _ in foreign} == {404}
    for tag, into in ((his["weeknight"], known["Quick"]), (his["weeknight"], gone)):
        refused(join(bob, tag, into), 404, "tag_gone")
    refused(take_off(bob, bread, known["Weeknight"]), 404, "tag_gone")
    assert rows(platform.path) == before
    ok(rename(bob, his["weeknight"], "Sunday"))
    assert tags(cook) == known


def test_a_repeated_write_shows_the_tags_of_now(platform, cook, soup, chili):
    """U25-S5 and S6."""
    ok(add(cook, soup, "Weeknight", "add"))
    ok(add(cook, chili, "Weeknight"))
    ok(add(cook, soup, "Quick"))
    known = tags(cook)
    ok(take_off(cook, soup, known["Quick"], "off"))
    ok(rename(cook, known["Weeknight"], "Weekday", "rename"))
    ok(add(cook, soup, "Fast"))
    now = tags(cook)
    ok(join(cook, now["Fast"], now["Weekday"], "join"))
    ok(add(cook, soup, "Late"))
    late = tags(cook)["Late"]
    ok(delete(cook, late, "delete"))
    ok(rename(cook, tags(cook)["Weekday"], "Sunday"))
    before = rows(platform.path)
    assert [tag["name"] for tag in ok(add(cook, soup, "Weeknight", "add"))["tags"]] == ["Sunday"] == of(cook, soup)
    assert ok(take_off(cook, soup, known["Quick"], "off")) == ok(add(cook, soup, "Weeknight", "add"))
    for reply in (rename(cook, known["Weeknight"], "Weekday", "rename"), join(cook, now["Fast"], now["Weekday"], "join"), delete(cook, late, "delete")):
        assert ok(reply) == ok(cook.get("/api/tags"))
    other = {**known["Weeknight"], "id": "other"}
    for reply in (add(cook, soup, "Other", "add"), add(cook, chili, "Weeknight", "add"), take_off(cook, soup, other, "off"),
                  take_off(cook, chili, known["Quick"], "off"), rename(cook, other, "Weekday", "rename"), rename(cook, known["Weeknight"], "Other", "rename"),
                  rename(cook, {**known["Weeknight"], "version": 1}, "Weekday", "rename"), join(cook, now["Fast"], other, "join"),
                  delete(cook, {**late, "recipe_count": 7}, "delete"), delete(cook, other, "delete")):
        refused(reply, 409, "key_reused")
    assert rows(platform.path) == before


def test_a_failure_at_any_write_changes_nothing(platform, cook, soup, chili):
    """U25-S8."""
    engine = platform.app.state.engine
    ok(add(cook, chili, "Old"))
    acts = {
        "add": lambda key: add(cook, soup, "Weeknight", key),
        "take off": lambda key: take_off(cook, chili, known["Old"], key),
        "rename": lambda key: rename(cook, known["Weeknight"], "Weekday", key),
        "variant": lambda key: send(cook, "POST", f"/recipes/{soup['id']}/variants", key, base_revision=soup["revision_id"], revision_id=soup["revision_id"]),
        "join": lambda key: join(cook, known["Weekday"], known["Second"], key),
        "delete": lambda key: delete(cook, known["Second"], key),
        "purge": lambda key: lifecycle(cook, chili["id"], "purge", key, preview_digest=digest),
    }
    for name, act in acts.items():
        if name == "join":
            ok(add(cook, soup, "Second"))
        if name == "purge":
            ok(add(cook, chili, "Only here"))
            ok(lifecycle(cook, chili["id"], "archive"))
            digest = purge_preview(cook, f"/api/recipes/{chili['id']}")["preview_digest"]
        known, before = tags(cook), rows(platform.path)
        for failures in itertools.count():
            reply = _with_failure(engine, failures, lambda: act(name))
            if reply is not None:
                break
            assert rows(platform.path) == before, (name, failures)
        assert reply.is_success and failures >= 3, (name, reply.text)


def _with_failure(engine, after, act):
    """The reply, or None if the write that comes after so many others failed."""
    left = [after]

    def fail(connection, cursor, statement, *_):
        if statement.lstrip().startswith(("INSERT", "UPDATE", "DELETE")):
            if not left[0]:
                raise RuntimeError("fixture failure")
            left[0] -= 1
    event.listen(engine, "before_cursor_execute", fail)
    try:
        return act()
    except RuntimeError:
        return None
    finally:
        event.remove(engine, "before_cursor_execute", fail)


def test_each_change_records_one_observation(platform, cook, soup, chili):
    """U25-S9 and S33."""
    def recorded():
        with closing(sqlite3.connect(platform.path)) as db:
            events = [json.loads(row) for row, in db.execute("SELECT envelope FROM observations ORDER BY rowid")]
        return [(event["action"], event["source"], event["revision"], event["result"], event["choice"]) for event in events if "tag" in event["action"]]
    for _ in range(2):
        ok(add(cook, soup, "Weeknight", "add"))
    ok(add(cook, soup, "WEEKNIGHT"))
    weeknight = tags(cook)["Weeknight"]
    for _ in range(2):
        ok(rename(cook, weeknight, "Weekday", "rename"))
    weekday = tags(cook)["Weekday"]
    ok(rename(cook, weekday, "Weekday"))
    assert send(cook, "POST", f"/recipes/{soup['id']}/variants", base_revision=soup["revision_id"], revision_id=soup["revision_id"]).status_code == 201
    ok(add(cook, chili, "Quick", "quick"))
    ok(take_off(cook, soup, tags(cook)["Quick"]))
    quick = tags(cook)["Quick"]
    for _ in range(2):
        ok(join(cook, weekday, quick, "join"))
    ok(take_off(cook, chili, quick, "off"))
    ok(delete(cook, tags(cook)["Quick"], "delete"))
    one, two = weeknight["id"], quick["id"]
    assert recorded() == [
        ("recipe.tag_added", soup["id"], None, "tag:" + one, "deliberate"), ("tag.renamed", one, None, "renamed", "deliberate"),
        ("recipe.tag_added", chili["id"], None, "tag:" + two, "deliberate"), ("tag.joined", one, None, "tag:" + two, "deliberate"),
        ("recipe.tag_taken_off", chili["id"], None, "tag:" + two, "deliberate"), ("tag.deleted", two, None, "deleted", "deliberate")]


def test_a_change_of_tags_works_out_no_stock(cook, soup, chili, monkeypatch):
    """U25-A21."""
    seen, check = [], recipe_summaries.check
    monkeypatch.setattr(recipe_summaries, "check", lambda *args: seen.append(1) or check(*args))
    listed(cook)
    assert len(seen) == 2
    for act in (lambda: add(cook, soup, "Weeknight"), lambda: rename(cook, tags(cook)["Weeknight"], "Weekday"),
                lambda: add(cook, soup, "Quick"), lambda: join(cook, tags(cook)["Quick"], tags(cook)["Weekday"]), lambda: delete(cook, tags(cook)["Weekday"])):
        ok(act())
        names = {each["title"]: [tag["name"] for tag in each["tags"]] for each in listed(cook)}
        assert names == {"Soup": of(cook, soup), "Chili": []} == {each["title"]: [tag["name"] for tag in each["tags"]] for each in cards(cook)}
    assert len(seen) == 2


# A file in use


def as_version_3(path):
    """The same records in the version before, which the check of the schema confirms."""
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        for table in OURS[::-1]:
            db.execute(f"DROP TABLE {table}")
        db.execute("UPDATE platform_version SET version = ?", (VERSION_3.identity,))
        schema.check(db, VERSION_3.features)
    return path


def test_every_retryable_write_keeps_the_rule(full):
    """U25-A16."""
    consistent(full[0])
    assert all(rows(full[0], *OURS).values())


def test_the_tables(platform):
    """U25-A15."""
    with closing(sqlite3.connect(platform.path)) as db:
        def columns(table):
            return [(name, required, key) for _, name, _, required, _, key in db.execute(f"PRAGMA table_info({table})")]
        assert columns("recipe_tags") == [("id", 1, 1), ("household_id", 1, 0), ("name", 1, 0), ("normalized", 1, 0), ("version", 1, 0)]
        assert columns("tagged_recipes") == [("recipe_id", 1, 1), ("tag_id", 1, 2)]
        assert {row[2:5] for table in OURS for row in db.execute(f"PRAGMA foreign_key_list({table})")} == {
            ("households", "household_id", "id"), ("recipes", "recipe_id", "id"), ("recipe_tags", "tag_id", "id")}
        db.execute("PRAGMA foreign_keys=OFF")
        db.execute("INSERT INTO recipe_tags VALUES ('a', 'h', 'A', 'a', 1)")
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO recipe_tags VALUES ('b', 'h', 'a', 'a', 1)")


def test_a_file_of_the_version_before_opens_without_tags(full, tmp_path):
    """U25-A14. Every other row of every table stays as it was. The file is that of every retryable write."""
    path = tmp_path / "platform.sqlite"
    shutil.copy(full[0], path)
    before = dump(as_version_3(path))
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        migrations.advance(db, VERSION_3, VERSION_4)
    after = dump(path)
    assert [after.pop(table) for table in OURS] == [[], []]
    assert after.pop("platform_version") != before.pop("platform_version") and after == before


def test_a_file_restarts_and_restores(tmp_path):
    """U25-S18 to S20. A backup of this version has its tags, and one of each version before has none."""
    path, restored = tmp_path / "live" / "platform.sqlite", tmp_path / "restored.sqlite"

    def seen(client):
        return ok(client.get("/api/tags")), {each["id"]: each["tags"] for each in ok(client.get("/api/recipes?include_archived=true"))["recipes"]}
    with installation(path) as instance:
        alice = instance.register()
        made = [recipe(alice, key, {"title": key}) for key in ("soup", "chili")]
        ok(add(alice, made[0], "Mom’s 🎄"))
        ok(add(alice, made[1], "Weeknight"))
        before, saved = seen(alice), rows(path)
    with installation(path) as instance:
        assert seen(instance.login()) == before and rows(path) == saved
    manifest, _ = restore_backup(path, restored)
    assert [manifest["table_counts"][table] for table in OURS] == [2, 2]
    with installation(restored) as instance:
        alice = instance.login()
        assert seen(alice) == before
        ok(add(alice, made[0], "WEEKNIGHT"))
        assert counts(alice) == {"Mom’s 🎄": 1, "Weeknight": 2}
    for number, change in (("3", as_version_3), ("2", as_version_2), ("1", as_version_1)):
        moved = tmp_path / f"moved-{number}.sqlite"
        restore_backup(change(path), moved)
        assert upgrade.migrate(moved, tmp_path / f"archives-{number}")["from"] == number
        with installation(moved) as instance:
            alice = instance.login()
            assert seen(alice) == ({"tags": []}, {each["id"]: [] for each in made})
            ok(add(alice, made[0], "Weeknight"))


def test_what_a_rollback_would_leave_behind(platform, cook, soup, chili, tmp_path):
    """U25-A31, with the counting of `rollback`. The rehearsal runs the script itself."""
    kept = tmp_path / "kept.sqlite"
    shutil.copy(platform.path, kept)
    third = recipe(cook, "third", {"title": "Third"})
    for made, name in ((soup, "Weeknight"), (chili, "Weeknight"), (third, "Quick")):
        ok(add(cook, made, name))
    said = leftover.describe(leftover.recorded_since(platform.path, kept)).splitlines()
    assert {"recipe_tags: 2 added, 0 changed, 0 removed", "tagged_recipes: 3 added, 0 changed, 0 removed"} <= set(said)
    assert not [line for line in said if "Weeknight" in line or "Quick" in line]
    assert backup.create_platform_backup(platform.path, tmp_path / "archives")["manifest"]["table_counts"]["tagged_recipes"] == 3


@pytest.mark.alone
def test_a_large_library_with_tags_answers_in_time(large):
    """U25-A13, with twice the time that it gives: five tags on each of 2,500 recipes, 200 in all."""
    platform, alice = large
    with closing(sqlite3.connect(platform.path)) as db:
        [household] = db.execute("SELECT household_id FROM users").fetchone()
        db.executemany("INSERT INTO recipe_tags VALUES (?,?,?,?,1)", [(f"tag-{n}", household, f"Tag number {n}", f"tag number {n}") for n in range(200)])
        made = [recipe_id for recipe_id, in db.execute("SELECT id FROM recipes ORDER BY id")]
        db.executemany("INSERT INTO tagged_recipes VALUES (?,?)", [(each, f"tag-{(at * 7 + n * 41) % 200}") for at, each in enumerate(made) for n in range(5)])
        db.commit()
    try:
        shown = cards(alice)
        assert len(shown) == 2500 and {len(each["tags"]) for each in shown} == {5} and len(tags(alice)) == 200
        listed(alice)
        assert best(lambda: alice.get("/api/recipe-cards")) < 1
        assert best(lambda: alice.get("/api/recipe-summaries")) < 2
        assert best(lambda: alice.get("/api/tags")) < 0.2
    finally:
        with closing(sqlite3.connect(platform.path)) as db:
            for table in OURS[::-1]:
                db.execute(f"DELETE FROM {table}")
            db.commit()
