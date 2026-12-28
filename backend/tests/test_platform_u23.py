"""U23: the recipes that use a food, or several at once, from a table that copies what each current revision names."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import shutil
import sqlite3
from threading import Event
import time

from fastapi.testclient import TestClient
import pytest
from pydantic import TypeAdapter
from sqlalchemy.exc import IntegrityError

from platform_app import catalog, migrations, recipe_summaries, schema, upgrade
from platform_app.main import create_app
from tests.platform_fixtures import fail_after_write, food, installation, platform, purge_preview, recipe, restore_backup, whole
from tests.test_platform_b16 import best, large, listed, ok
from tests.test_platform_e05a import archive
from tests.test_platform_p07 import Remote
from tests.test_platform_p13b2 import Kitchen, kitchen, pair
from tests.test_platform_persistence_contract import dump, full
from tests.test_platform_write_contract import Kitchen as Writing

URL = "/api/recipe-foods"
VERSION_1, VERSION_2 = migrations.versions()[:2]


def named_by(path):
    """Each current revision with every food that its document names, read without the app's own reader."""
    with closing(sqlite3.connect(path)) as db:
        heads = db.execute("SELECT v.id, v.document FROM recipes r JOIN revisions v ON v.id = r.head_id").fetchall()
    return {(choice["food_id"], revision) for revision, document in heads for line in json.loads(document).get("ingredients") or []
            for need in (line.get("interpretation") or {}).get("requirements") or [] for choice in need["choices"] if choice.get("food_id")}


def noted(path):
    with closing(sqlite3.connect(path)) as db:
        rows = db.execute("SELECT food_id, revision_id FROM revision_foods").fetchall()
    assert len(rows) == len({*rows})
    return {*rows}


def found(client, *foods):
    """The titles of the recipes that use all of these foods, archived ones too."""
    reply = ok(client.get(URL, params={"food_id": foods}))
    titles = {each["id"]: each["title"] for each in ok(client.get("/api/recipes?include_archived=true"))["recipes"]}
    return sorted(titles[identity] for identity in reply["recipe_ids"])


def asks(*foods, text="something", optional=False, **changes):
    """A line that asks for any one of these `(food, name)`."""
    return {"text": text, "optional": optional, "interpretation": {"requirements": [
        {"choices": [{"food": name, "food_id": identity, "amount": {"value": "100", "unit": "g"}} for identity, name in foods]}], **changes}}


def make(client, title, *lines, **document):
    return recipe(client, title, {"title": title, "ingredients": [*lines], **document})


# What counts

BUTTER, OLIVE_OIL = ("food:butter", "Butter"), ("food:olive-oil", "Olive oil")
GARLIC, POWDER = ("food:garlic", "Garlic"), ("food:garlic-powder", "Garlic powder")


@pytest.fixture
def onions(kitchen):
    """Onions of the household: a yellow and a red one satisfy an onion, and a Vidalia satisfies a yellow one."""
    names = "Bulb onion", "Golden onion", "Purple onion", "Sweet Vidalia", "Long rice", "Sunday chicken"
    made = {name: (kitchen.food(name), name) for name in names}
    for source, target in (("Golden onion", "Bulb onion"), ("Purple onion", "Bulb onion"), ("Sweet Vidalia", "Golden onion")):
        kitchen.relate(made[source][0], made[target][0])
    return made


def test_what_counts(kitchen, onions):
    """U23-A1, A7 and A22. Each row of the table in the ticket, with the names of this household."""
    client = kitchen.client
    make(client, "Butter or oil", asks(BUTTER, OLIVE_OIL))
    make(client, "Butter if you like", asks(BUTTER, optional=True))
    make(client, "Garlic powder", asks(POWDER))
    make(client, "No food", {"text": "a pinch of love"}, {"text": "??", "unresolved": True})
    make(client, "Nothing")
    for name in ("Bulb onion", "Golden onion", "Purple onion", "Sweet Vidalia"):
        make(client, name, asks(onions[name]))
    make(client, "Only chicken", asks(onions["Sunday chicken"]))

    def all_with(*names):
        return found(client, *(onions[name][0] for name in names))
    assert found(client, BUTTER[0]) == ["Butter if you like", "Butter or oil"]
    assert found(client, BUTTER[0], OLIVE_OIL[0]) == ["Butter or oil"]  # One line serves both.
    assert found(client, GARLIC[0]) == []
    assert found(client, POWDER[0]) == ["Garlic powder"]
    # One step in both directions, and never two.
    assert all_with("Bulb onion") == ["Bulb onion", "Golden onion", "Purple onion"]
    assert all_with("Golden onion") == ["Bulb onion", "Golden onion", "Sweet Vidalia"]
    assert all_with("Purple onion") == ["Bulb onion", "Purple onion"]
    assert all_with("Sunday chicken", "Long rice") == []


def test_a_recipe_uses_all_of_the_foods(kitchen, onions):
    """U23-A2 and A21. A recipe with two foods that count as the first one has none that counts as the second."""
    client = kitchen.client
    onion, golden, rice = onions["Bulb onion"], onions["Golden onion"], onions["Long rice"]
    make(client, "Soup", asks(onion), asks(golden))
    pilaf = make(client, "Pilaf", asks(golden), asks(rice), asks(rice, text="more"))
    assert found(client, onion[0]) == ["Pilaf", "Soup"]
    reply = ok(client.get(URL, params={"food_id": [rice[0], onion[0], rice[0]]}))
    assert reply == {"foods": [{"id": rice[0], "name": "Long rice", "form": ""}, {"id": onion[0], "name": "Bulb onion", "form": ""}],
                     "recipe_ids": [pilaf["id"]]}
    TypeAdapter(catalog.RecipesWithFoods).validate_python(reply, strict=True, extra="forbid")


def test_merges_and_relationships_are_followed_by_one_step(kitchen, onions, pair):
    """U23-A3 and A22. A merge joins what both find, also by a relationship, and its undo parts them again."""
    client, (garden, market) = kitchen.client, pair
    make(client, "Garden", asks((garden, "Garden scallions")))
    make(client, "Market", asks((market, "Market scallions")))
    make(client, "Bulb", asks(onions["Bulb onion"]))
    kitchen.relate(garden, onions["Bulb onion"][0])
    before = {each: found(client, each) for each in pair}
    assert before == {garden: ["Bulb", "Garden"], market: ["Market"]}
    merged = kitchen.merge(garden, market)
    assert found(client, garden) == found(client, market) == ["Bulb", "Garden", "Market"]
    assert ok(client.get(URL, params={"food_id": [garden, market]}))["foods"] == [{"id": market, "name": "Market scallions", "form": ""}]
    assert found(client, onions["Bulb onion"][0]) == ["Bulb", "Garden", "Market"]
    kitchen.part(merged)
    assert {each: found(client, each) for each in pair} == before
    assert noted(kitchen.path) == named_by(kitchen.path)


def test_a_relationship_that_a_merge_retired_does_not_count(kitchen, onions):
    """U23-A22. Merging the two ends of a relationship retires it, and the merged food has the others."""
    client = kitchen.client
    make(client, "Vidalia", asks(onions["Sweet Vidalia"]))
    make(client, "Purple", asks(onions["Purple onion"]))
    kitchen.merge(onions["Golden onion"][0], onions["Bulb onion"][0])
    assert found(client, onions["Golden onion"][0]) == found(client, onions["Bulb onion"][0]) == ["Purple", "Vidalia"]
    assert found(client, onions["Sweet Vidalia"][0]) == ["Vidalia"]


def test_the_food_page_and_the_list_agree(kitchen, pair, onions):
    """U23-A6 and A24. The page lists what names the food or one merged into it, in the order in which recipes were made."""
    client, (garden, market) = kitchen.client, pair
    made = [make(client, title, asks((garden if number % 2 else market, f"{'Garden' if number % 2 else 'Market'} scallions")))
            for number, title in enumerate(["Zucchini", "Apples", "Mango", "Basil"])]
    archive(client, made[2])

    def page(identity):
        return [each["title"] for each in ok(client.get(f"/api/catalog/foods/{identity}"))["recipes"]]
    listed = {each["title"] for each in ok(client.get("/api/recipes"))["recipes"]}
    assert page(garden) == ["Apples", "Basil"] == [each for each in found(client, garden) if each in listed]
    assert page(market) == ["Zucchini"] == [each for each in found(client, market) if each in listed]
    kitchen.merge(garden, market)
    assert page(garden) == page(market) == ["Zucchini", "Apples", "Basil"]
    make(client, "Golden", asks(onions["Golden onion"]))
    assert page(onions["Bulb onion"][0]) == [] and found(client, onions["Bulb onion"][0]) == ["Golden"]
    assert client.get("/api/catalog/foods/unknown").status_code == 404


# The table


def test_the_table_equals_the_documents(kitchen, pair, platform, monkeypatch):
    """U23-A4, A7, A8 and A15. After each way to write a recipe the table has the foods of the current revisions and nothing else."""
    client, (garden, market) = kitchen.client, pair
    garden, market = (garden, "Garden scallions"), (market, "Market scallions")

    def check(*foods):
        """The table is right, and has these foods for the recipe that was written last."""
        assert noted(kitchen.path) == named_by(kitchen.path)
        head = ok(client.get(f"/api/recipes/{soup['id']}"))["revision_id"]
        assert {each for each, revision in noted(kitchen.path) if revision == head} == {each for each, _ in foods}

    soup = make(client, "Soup", asks(BUTTER, OLIVE_OIL), asks(BUTTER), {**asks(garden), "unresolved": True}, {"text": "love"},
                outputs=[{"label": "Soup", "food_id": GARLIC[0], "yield": {"amount": "400", "unit": "g"}}])
    first = soup["revision_id"]
    check(BUTTER, OLIVE_OIL, garden)

    def send(path, body, method="POST"):
        reply = client.request(method, f"/api/recipes/{soup['id']}{path}", json={"operation_id": next(kitchen.keys), **body})
        assert reply.is_success, reply.text
        return reply.json()
    head = send("", {"base_revision": first, "document": whole({"title": "Soup", "ingredients": [asks(market)], "steps": [{"text": "Simmer"}]})}, "PUT")
    check(market)
    again = send("", {"base_revision": head["revision_id"], "document": head["document"]}, "PUT")
    assert again["revision_id"] == head["revision_id"]
    check(market)
    variant = send("/variants", {"base_revision": head["revision_id"], "revision_id": first})
    check(market)
    assert found(client, BUTTER[0]) == [variant["document"]["title"]]
    head = send("/restore", {"base_revision": head["revision_id"], "revision_id": first})
    check(BUTTER, OLIVE_OIL, garden)
    archive(client, head)
    check(BUTTER, OLIVE_OIL, garden)

    # A split of a merge says which food a recipe from in between names, also an archived one.
    merged = kitchen.merge(garden[0], market[0])
    soup = make(client, "Saved while merged", asks((market[0], garden[1])))
    archive(client, soup)
    check(market)
    kitchen.split(merged, *kitchen.name_food(merged, garden[0], "recipe_revision"))
    check(garden)

    # An import, and a diagram that a cook accepts.
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    writing = Writing(client, remote)
    soup = writing.sourced()
    assert noted(kitchen.path) == named_by(kitchen.path) and soup["revision_id"] in {revision for _, revision in noted(kitchen.path)}
    draft = writing.conversion("Simmer")
    soup = {"id": draft["recipe_id"]}
    before = ok(client.get(f"/api/recipes/{soup['id']}"))["revision_id"]
    writing.send("POST", f"/api/engineering-conversions/{draft['id']}/approve", {"version": draft["version"]})
    assert ok(client.get(f"/api/recipes/{soup['id']}"))["revision_id"] != before
    check(("food:flour", "Wheat flour"))


def test_every_retryable_write_keeps_the_table(full):
    """U23-A16."""
    path, _ = full
    assert noted(path) == named_by(path) != set()


def test_an_archived_recipe_keeps_its_foods(platform):
    """U23-A8. The page leaves out what is not on a card, and there is no card of an archived recipe."""
    alice = platform.register()
    soup = make(alice, "Soup", asks(BUTTER))
    archive(alice, soup)
    assert ok(alice.get("/api/recipe-cards"))["recipes"] == [] and found(alice, BUTTER[0]) == ["Soup"]
    ok(alice.post(f"/api/recipes/{soup['id']}/unarchive", json={"operation_id": "back", "base_revision": soup["revision_id"]}))
    assert [each["id"] for each in ok(alice.get("/api/recipe-cards"))["recipes"]] == ok(
        alice.get(URL, params={"food_id": BUTTER[0]}))["recipe_ids"]


def test_removal_takes_the_rows(platform):
    """U23-A4 and S21. Rows neither block a removal nor show in its preview, also those of a recipe with several revisions."""
    alice = platform.register()
    stays = make(alice, "Stays", asks(BUTTER))
    soup = make(alice, "Soup", asks(BUTTER))
    soup = ok(alice.put(f"/api/recipes/{soup['id']}", json={
        "operation_id": "edit", "base_revision": soup["revision_id"], "document": whole({"title": "Soup", "ingredients": [asks(GARLIC)]})}))
    archive(alice, soup)
    seen = purge_preview(alice, f"/api/recipes/{soup['id']}")
    assert seen["blocked_reason"] is None and not [name for name in seen if "food" in name]
    ok(alice.post(f"/api/recipes/{soup['id']}/purge", json={
        "operation_id": "purge", "base_revision": soup["revision_id"], "preview_digest": seen["preview_digest"]}))
    assert noted(platform.path) == {(BUTTER[0], stays["revision_id"])}


def test_a_write_that_fails_leaves_the_table(kitchen, pair):
    """U23-S8. A save, a restore, a split and a removal that fail after all of their writes."""
    client, (garden, market) = kitchen.client, pair
    soup = make(client, "Soup", asks((garden, "Garden scallions")))
    merged = kitchen.merge(garden, market)
    make(client, "Saved while merged", asks((market, "Garden scallions")))
    old = make(client, "Old", asks(BUTTER))
    archive(client, old)
    url, base = f"/api/recipes/{soup['id']}", {"base_revision": soup["revision_id"]}
    writes = {
        url + "/restore": {**base, "revision_id": soup["revision_id"]},
        f"/api/foods/merges/{merged['id']}/split": kitchen.split_body(merged, *kitchen.name_food(merged, garden, "recipe_revision")),
        f"/api/recipes/{old['id']}/purge": {
            "base_revision": old["revision_id"], "preview_digest": purge_preview(client, f"/api/recipes/{old['id']}")["preview_digest"]}}
    before = noted(kitchen.path)
    with fail_after_write(kitchen.engine):
        with pytest.raises(IntegrityError):
            client.put(url, json={"operation_id": "save", **base, "document": whole({"title": "Soup", "ingredients": [asks(GARLIC)]})})
        for address, body in writes.items():
            with pytest.raises(IntegrityError):
                client.post(address, json={**body, "operation_id": "fails"})
    assert noted(kitchen.path) == before == named_by(kitchen.path)


# The first change of a file in use


def as_version_1(path):
    """The same records in the version before, which the check of the schema confirms."""
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        for later in ("recipe_words", "tagged_recipes", "recipe_tags"):
            db.execute(f"DROP TABLE IF EXISTS {later}")
        db.execute("DROP TABLE revision_foods")
        db.execute("UPDATE platform_version SET version = ?", (VERSION_1.identity,))
        schema.check(db, VERSION_1.features)
    return path


def test_the_migration_gives_the_rows_of_the_app(full, tmp_path):
    """U23-A5 and A14. Every other row of every table stays as it was. The file is that of every retryable write."""
    path = tmp_path / "platform.sqlite"
    shutil.copy(full[0], path)
    written = noted(path)
    before = dump(as_version_1(path))
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        migrations.advance(db, VERSION_1, VERSION_2)
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
        columns = [tuple(each) for each in db.execute("SELECT name, type, [notnull], pk FROM pragma_table_info('revision_foods')")]
        links = {tuple(each) for each in db.execute('SELECT [from], "table", [to] FROM pragma_foreign_key_list(\'revision_foods\')')}
        indexed = [name for name, in db.execute("SELECT name FROM pragma_index_info('revision_foods_revision')")]
    assert noted(path) == written == named_by(path)
    after = dump(path)
    assert after.pop("revision_foods") and after.pop("platform_version") != before.pop("platform_version")
    assert after == before
    assert columns == [("food_id", "TEXT", 1, 1), ("revision_id", "TEXT", 1, 2)]
    assert links == {("food_id", "foods", "id"), ("revision_id", "revisions", "id")}
    assert indexed == ["revision_id"]


def test_a_recipe_without_foods_moves_too(platform, tmp_path):
    """U23-A5 and A7. What an old document lacks or never read breaks no step."""
    alice = platform.register()
    make(alice, "Nothing")
    make(alice, "No food", {"text": "a pinch of love"}, asks(GARLIC))
    path = tmp_path / "old.sqlite"
    shutil.copy(platform.path, path)
    with closing(sqlite3.connect(as_version_1(path))) as db:
        db.executescript("""DROP TRIGGER immutable_revision_update;
            UPDATE revisions SET document = '{"title":"Older"}' WHERE document LIKE '%Nothing%';""")
        db.execute(schema.definitions(VERSION_1.features)["trigger immutable_revision_update"])
        db.commit()
        db.isolation_level = None
        migrations.advance(db, VERSION_1, VERSION_2)
    assert noted(path) == named_by(path) and len(noted(path)) == 1


def test_a_file_restarts_and_restores(platform, tmp_path):
    """U23-S18 to S20."""
    alice = platform.register()
    make(alice, "Soup", asks(BUTTER))
    before = noted(platform.path)
    with installation(platform.path) as again:
        assert found(again.login(), BUTTER[0]) == ["Soup"]
    assert noted(platform.path) == before
    restored = tmp_path / "restored.sqlite"
    restore_backup(platform.path, restored)
    assert noted(restored) == before
    with installation(restored) as other:
        assert found(other.login(), BUTTER[0]) == ["Soup"]
    # A backup of the version before, as the household has one of each day.
    old, moved = tmp_path / "old" / "platform.sqlite", tmp_path / "moved.sqlite"
    old.parent.mkdir()
    shutil.copy(platform.path, old)
    restore_backup(as_version_1(old), moved)
    assert "revision_foods" not in dump(moved)
    assert upgrade.migrate(moved, tmp_path / "archives")["from"] == "1"
    assert noted(moved) == before


# The read


def test_what_the_read_refuses(platform):
    """U23-S1 to S3."""
    alice = platform.register()
    assert platform.client().get(URL, params={"food_id": BUTTER[0]}).status_code == 401
    many = [food(alice, f"Food {number}", f"food {number}")["id"] for number in range(11)]
    assert ok(alice.get(URL, params={"food_id": many[:10]}))["recipe_ids"] == []
    for wanted in ([], many):
        refused = alice.get(URL, params={"food_id": wanted})
        assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "invalid_request"), refused.text
    for wanted in (["unknown"], [BUTTER[0], "unknown"]):
        assert alice.get(URL, params={"food_id": wanted}).status_code == 404


def test_households_share_no_foods(platform):
    """U23-S2. Neither the food of another household nor its recipes, relationships or merges."""
    alice, bob = (platform.register(name) for name in ("alice", "bob"))
    theirs = food(bob, "Rye flour")
    related = bob.post(f"/api/catalog/foods/{theirs['id']}/relations", json={
        "operation_id": "relate", "target_id": BUTTER[0], "kind": "satisfies", "note": "Here"})
    assert related.status_code == 201, related.text
    make(bob, "Bread", asks((theirs["id"], "Rye flour")))
    make(alice, "Toast", asks(BUTTER))
    assert found(alice, BUTTER[0]) == ["Toast"] and found(bob, BUTTER[0]) == ["Bread"]
    for wanted in ([theirs["id"]], [BUTTER[0], theirs["id"]]):
        assert alice.get(URL, params={"food_id": wanted}).status_code == 404


@pytest.mark.alone
def test_the_foods_do_not_wait_for_the_stock(platform, monkeypatch):
    """U23-A23. Each recipe takes half a second here, right after a start of the server."""
    alice = platform.register()
    for number in range(8):
        make(alice, f"Soup {number}", asks(BUTTER))
    begun, check = Event(), recipe_summaries.check

    def slow(*args):
        begun.set()
        time.sleep(0.5)
        return check(*args)
    monkeypatch.setattr(recipe_summaries, "check", slow)
    with TestClient(create_app(platform.path, "fixture-code"), headers=dict(alice.headers)) as served, ThreadPoolExecutor(1) as pool:
        first = pool.submit(listed, served)
        assert begun.wait(30)
        started = time.perf_counter()
        assert len(ok(served.get(URL, params={"food_id": BUTTER[0]}))["recipe_ids"]) == 8
        took = time.perf_counter() - started
        assert not first.done(), took
        first.result(60)
    assert took < 2


@pytest.mark.alone
def test_three_foods_answer_in_time(large):
    """U23-A9, with twice the time that it gives. The recipes were put in the file by hand, so the step notes their foods."""
    platform, alice = large
    with closing(sqlite3.connect(platform.path)) as db:
        db.execute("DELETE FROM revision_foods")
        migrations.STEPS[2](migrations.Move(db, VERSION_2))
        db.commit()
        three = [identity for identity, in db.execute("""SELECT food_id FROM revision_foods WHERE revision_id =
            (SELECT revision_id FROM revision_foods WHERE food_id = ? LIMIT 1) ORDER BY food_id = ? DESC LIMIT 3""", (BUTTER[0], BUTTER[0]))]
    assert len(three) == 3 and ok(alice.get(URL, params={"food_id": three}))["recipe_ids"]
    assert best(lambda: alice.get(URL, params={"food_id": three})) < 0.4
