"""U24: recipes found by the words of their title, ingredients and steps, from a full-text table that copies them."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import random
import shutil
import sqlite3
from threading import Event
import time

from fastapi.testclient import TestClient
import pytest
from pydantic import TypeAdapter
from sqlalchemy.exc import IntegrityError

from platform_app import backup, migrations, recipe_summaries, recipe_words, schema, upgrade
from platform_app.main import create_app
from platform_deploy import leftover
from tests.platform_fixtures import fail_after_write, installation, platform, purge_preview, recipe, restore_backup, whole
from tests.test_platform_b16 import best, large, listed, ok
from tests.test_platform_e05a import archive
from tests.test_platform_p07 import Remote
from tests.test_platform_p13b2 import Kitchen, kitchen, pair
from tests.test_platform_persistence_contract import dump, full
from tests.test_platform_u23 import as_version_1, asks, named_by, noted
from tests.test_platform_write_contract import Kitchen as Writing

URL = "/api/recipe-words"
VERSION_2, VERSION_3 = migrations.versions()[1:3]
HELPERS = {"recipe_words_config", "recipe_words_content", "recipe_words_data", "recipe_words_docsize", "recipe_words_idx"}


def said_by(path):
    """What each current revision says, read without the app's own reader."""
    with closing(sqlite3.connect(path)) as db:
        heads = db.execute("SELECT r.id, v.document FROM recipes r JOIN revisions v ON v.id = r.head_id").fetchall()
    return sorted((recipe, document.get("title", ""), *("\n".join(line["text"] for line in document.get(field) or [])
                   for field in ("ingredients", "steps"))) for recipe, text in heads for document in [json.loads(text)])


def helpers(path):
    """What SQLite keeps beside the table, in its five helper tables."""
    with closing(sqlite3.connect(path)) as db:
        return {name: db.execute(f'SELECT * FROM "{name}"').fetchall()
                for name, in db.execute("SELECT name FROM pragma_table_list WHERE type='shadow'").fetchall()}


def held(path):
    """The rows of the table. A saved line of these tests has no sign that is stored otherwise."""
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]  # Which compares the index with the rows.
        rows = db.execute("SELECT recipe_id, title, ingredients, steps FROM recipe_words").fetchall()
    return sorted((recipe, title, *(field.replace(" \ue000 ", "\n") for field in fields)) for recipe, title, *fields in rows)


def make(client, title, *ingredients, steps=(), **document):
    return recipe(client, title, {"title": title, "ingredients": [line if isinstance(line, dict) else {"text": line} for line in ingredients],
                                  "steps": [{"text": text} for text in steps], **document})


def search(client, typed):
    """The found recipes by title, each with its lines."""
    reply = ok(client.get(URL, params={"q": typed}))
    TypeAdapter(recipe_words.RecipesWithWords).validate_python(reply, strict=True, extra="forbid")
    titles = {each["id"]: each["title"] for each in ok(client.get("/api/recipes?include_archived=true"))["recipes"]}
    return {titles[each["id"]]: each["lines"] for each in reply["recipes"]}


def found(client, typed):
    return sorted(search(client, typed))


# What is found


@pytest.fixture
def cook(platform):
    return platform.register()


def test_words_of_ingredients_and_steps(cook):
    """U24-A1, A6, A25 and A26."""
    make(cook, "Dal", "1 tsp cumin", "200 g lentils")
    make(cook, "Stew", "500 g beef", steps=["Brown the beef.", "Add the cumin and simmer."])
    make(cook, "Toast", "2 slices bread")
    chili = make(cook, "Chili", "1 tsp ground cumin", "2 tomatoes, diced")
    assert found(cook, "cumin") == ["Chili", "Dal", "Stew"]
    assert found(cook, "beef cumin") == found(cook, "stew cumin") == ["Stew"]
    assert found(cook, "beef lentils") == []
    assert ok(cook.get(URL, params={"q": "cumin tomatoes"})) == {"recipes": [
        {"id": chili["id"], "lines": [["1 tsp ground ", "cumin", ""], ["2 ", "tomatoes", ", diced"]]}]}
    assert search(cook, "chili") == {"Chili": []}
    assert search(cook, "chili cumin") == {"Chili": [["1 tsp ground ", "cumin", ""]]}


def test_a_repeated_last_word_may_still_be_typed(cook):
    """U24-A29."""
    make(cook, "Cookies", "peanut buttermilk", "butter")
    make(cook, "Bread", "buttermilk", "peanuts")
    assert found(cook, "butter peanut butter") == ["Bread", "Cookies"]


def test_which_line_is_shown(cook):
    """U24-A27. The first line with a word, ingredients before steps, and no line that adds nothing."""
    make(cook, "Rice", "1 onion", "2 onions and salt", "salt", steps=["Fry the onion in butter."])
    assert search(cook, "onion") == {"Rice": [["1 ", "onion", ""]]}
    assert search(cook, "salt onion") == {"Rice": [["1 ", "onion", ""], ["2 ", "onions", " and ", "salt", ""]]}
    assert search(cook, "rice butter onion") == {"Rice": [["1 ", "onion", ""], ["Fry the ", "onion", " in ", "butter", "."]]}


@pytest.mark.parametrize("typed, line, wanted", [
    ("tomato", "2 tomatoes, diced", True), ("tomatoes", "1 tomato", True), ("creme", "200 ml crème fraîche", True),
    ("crème", "200 ml CREME", True), ("creme", "200 ml cre\u0300me", True), ("berries", "1 berry", True), ("berry", "10 berries", True),
    ("leaf", "2 bay leaves", True), ("leaves", "1 bay leaf", True), ("simmeri", "simmering water", True), ("ork", "1 lb pork", False),
    ("egg salt", "2 eggs, salted", True), ("salt egg", "2 eggs, salted", False), ("Zwiebeln", "2 Zwiebeln, gehackt", True),
    ("ZWIEBELN gehackt", "2 Zwiebeln, gehackt", True), ("glass", "1 glas", False), ("as", "a pinch", False),
    ("all-purpose", "250 g all-purpose flour", True), ("all-purpose", "250 g all purpose flour", True), ("all-purpose", "purpose all", False),
    ("1/2", "1/2 cup milk", True), ("1/2", "2 eggs, 1", False), ("½", "½ cup milk", True), ("don't", "don’t stir", True),
    ("tomatoes,", "1 tomato", True), ("(berries).", "1 berry", True), ("“leaves”", "1 bay leaf", True), ("οδόσ", "1 οδός", True)])
def test_what_counts_as_a_word(cook, typed, line, wanted):
    """U24-A5, A29 and A30."""
    make(cook, "Recipe", line, "2 tomatoes")
    got = search(cook, typed)
    assert ("Recipe" in got) == wanted
    if wanted:
        texts, = got["Recipe"]
        assert "".join(texts) == line and any(texts[1::2])


@pytest.mark.parametrize("typed", [
    '"', "*", "a AND", "1/2", "salt -pepper", "NEAR(salt pepper, 2)", "title:salt", "{title}: salt", "^salt", "salt OR", "NOT", "(", '"salt', "'", "sa\0lt",
    "\0", "+", "%", "\\", "\ue000", "\ue001salt\ue002", "\ufdd0", "🍅", "́", " ", "\n", "x" * 300, "a " * 150, " ".join(f"w{n}y" for n in range(60)), "'; DROP TABLE recipes; --"])
def test_any_text_gets_an_answer(cook, typed):
    """U24-A7."""
    make(cook, "Soup", "salt", "a pinch of pepper")
    reply = cook.get(URL, params={"q": typed})
    assert reply.status_code == 200, reply.text
    assert [*reply.json()] == ["recipes"]


def test_signs_do_not_count(cook):
    """U24-A7 and A31."""
    make(cook, "Soup", "salt", "pepper")
    make(cook, "Bread", "salt")
    assert found(cook, "salt *") == found(cook, "salt") == ["Bread", "Soup"]
    assert found(cook, "salt -pepper") == found(cook, '"salt" "pepper"') == ["Soup"]
    assert found(cook, "*") == found(cook, "-") == found(cook, "🍅") == []
    assert found(cook, "salt AND pepper") == []  # “and” is a word like others.


ODD = "1 tsp\ncumin \ue000 \ue001salt\ue002 \x10\x11 a\0b <b>&amp;</b> 🍅 cre\u0300me"


def test_a_line_is_shown_as_saved(cook):
    """U24-A28. Whatever signs it holds, also those that mark a word or end a line in the table."""
    make(cook, "Odd", ODD, "last")
    for typed in ("cumin", "salt", "creme", "amp", "1 tsp", "a b"):
        (texts, *_), = search(cook, typed).values()
        assert "".join(texts) == ODD, typed
    assert search(cook, "cumin salt")["Odd"][0][1::2] == ["cumin", "salt"]
    assert search(cook, "last") == {"Odd": [["", "last", ""]]}


def test_a_long_step_is_cut(cook):
    """U24-A28."""
    long = " ".join(["Stir well,"] * 40 + ["add cumin"] + ["and wait"] * 60 + ["then salt."] + ["Serve it"] * 20)
    make(cook, "Long", steps=[long])
    for typed, marks in {"cumin": [["cumin"]], "cumin salt": [["cumin"], ["salt"]], "add cumin": [["add", "cumin"]], "stir": None, "serve": None}.items():
        lines = search(cook, typed)["Long"]
        assert marks is None or [texts[1::2] for texts in lines] == marks, typed
        for texts in lines:
            shown = "".join(texts)
            body = shown.strip("…")
            at = long.index(body)
            assert len(texts) % 2 and 130 < len(shown) <= 160
            assert (shown[0] == "…") == (at > 0) and (shown[-1] == "…") == (at + len(body) < len(long))
            assert (not at or long[at - 1] == " ") and long[at + len(body):at + len(body) + 1] in ("", " ")


def test_the_parts_of_a_line_repeat_nothing(cook):
    """U24-A28. Two words that just do not fit in one part."""
    for between in (11, 12, 25):
        step = "cumin " + "and stir well " * between + "then salt"
        made = make(cook, f"Step {between}", steps=[step])
        first, second = search(cook, "cumin salt")[made["document"]["title"]]
        assert [first[1::2], second[1::2]] == [["cumin"], ["salt"]]
        parts = ["".join(texts) for texts in (first, second)]
        assert max(map(len, parts)) <= 160 and step.startswith(parts[0][:-1]) and step.endswith(parts[1][1:])
        assert len(parts[0]) + len(parts[1]) <= len(step) + 2


def test_every_word_is_marked_beside_a_sigma(cook):
    """U24-A27. SQLite takes both forms of the letter for one."""
    make(cook, "Soup", "1 οδός", steps=["Add cups."])
    assert search(cook, "cups οδόσ") == {"Soup": [["1 ", "οδός", ""], ["Add ", "cups", "."]]}


def test_the_limit_of_a_line(cook):
    """U24-A28. Also a word that is longer than a line may be."""
    whole_line = "z " * 79 + "zz"
    make(cook, "Whole", whole_line, whole_line[:-1] + "yy", "x" * 400, "w" * 158 + " near far")
    assert len(whole_line) == 160 and "".join(search(cook, "zz")["Whole"][0]) == whole_line
    texts, = search(cook, "zy")["Whole"]
    assert "".join(texts).startswith("…z z") and texts[1:] == ["zyy", ""]
    assert search(cook, "xxx")["Whole"] == [["", "x" * 158, "…"]]
    assert search(cook, "near far")["Whole"] == [["…", "near", " ", "far", ""]]


# The table


def test_the_table_equals_the_documents(kitchen, pair, platform, monkeypatch):
    """U24-A8, A16 and A20. After each way to write a recipe the table has the words of the current revisions and nothing else."""
    client, (garden, market) = kitchen.client, pair

    def check(title, *lines):
        assert held(kitchen.path) == said_by(kitchen.path)
        assert (title, "\n".join(lines)) in {(row[1], row[2]) for row in held(kitchen.path)}

    soup = make(client, "Soup", "1 tsp cumin", asks((garden, "Garden scallions"), text="scallions"), steps=["Simmer"],
                ingredient_groups=[{"id": "temp:g", "title": "Frosting"}])
    check("Soup", "1 tsp cumin", "scallions")
    assert found(client, "frosting") == []

    def send(path, body, method="POST"):
        reply = client.request(method, f"/api/recipes/{soup['id']}{path}", json={"operation_id": next(kitchen.keys), **body})
        assert reply.is_success, reply.text
        return reply.json()
    first = soup["revision_id"]
    head = send("", {"base_revision": first, "document": whole({"title": "Broth", "ingredients": [{"text": "paprika"}], "steps": [{"text": "Boil"}]})}, "PUT")
    check("Broth", "paprika")
    assert found(client, "cumin") == found(client, "simmer") == [] and found(client, "paprika") == found(client, "boil") == ["Broth"]
    send("/variants", {"base_revision": head["revision_id"], "revision_id": first, "title": "Variant"})
    check("Variant", "1 tsp cumin", "scallions")
    assert found(client, "cumin") == ["Variant"]
    head = send("/restore", {"base_revision": head["revision_id"], "revision_id": first})
    check("Soup", "1 tsp cumin", "scallions")
    assert found(client, "paprika") == [] and found(client, "cumin") == ["Soup", "Variant"]
    archive(client, head)
    check("Soup", "1 tsp cumin", "scallions")
    assert found(client, "cumin") == ["Variant"]

    # A split of a merge revises an archived recipe too.
    merged = kitchen.merge(garden, market)
    late = make(client, "Saved while merged", asks((market, "Garden scallions"), text="late scallions"))
    archive(client, late)
    kitchen.split(merged, *kitchen.name_food(merged, garden, "recipe_revision"))
    assert ok(client.get(f"/api/recipes/{late['id']}"))["revision_id"] != late["revision_id"]
    check("Saved while merged", "late scallions")

    # An import, a diagram that a cook accepts, and an import that is undone.
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    writing = Writing(client, remote)
    made = writing.sourced()
    assert held(kitchen.path) == said_by(kitchen.path) and made["id"] in {row[0] for row in held(kitchen.path)}
    draft = writing.conversion("Simmer")
    writing.send("POST", f"/api/engineering-conversions/{draft['id']}/approve", {"version": draft["version"]})
    assert held(kitchen.path) == said_by(kitchen.path)
    ok(client.post(f"/api/imports/{made['source_import_id']}/undo", json={"operation_id": "undo"}))
    assert held(kitchen.path) == said_by(kitchen.path) and made["id"] not in {row[0] for row in held(kitchen.path)}


def test_every_retryable_write_keeps_the_table(full):
    """U24-A16."""
    path, _ = full
    assert held(path) == said_by(path) != []


def test_a_write_that_fails_leaves_the_table(platform, cook):
    """U24-S8. A save, a restore and a removal that fail after all of their writes."""
    soup, old = make(cook, "Soup", "cumin"), make(cook, "Old", "saffron")
    archive(cook, old)
    seen = purge_preview(cook, f"/api/recipes/{old['id']}")
    before, index = held(platform.path), helpers(platform.path)
    base = {"base_revision": soup["revision_id"]}
    with fail_after_write(platform.app.state.engine):
        for method, url, body in (
                ("PUT", f"/api/recipes/{soup['id']}", {**base, "document": whole({"title": "Soup", "ingredients": [{"text": "paprika"}]})}),
                ("POST", f"/api/recipes/{soup['id']}/restore", {**base, "revision_id": soup["revision_id"]}),
                ("POST", f"/api/recipes/{old['id']}/purge", {"base_revision": old["revision_id"], "preview_digest": seen["preview_digest"]})):
            with pytest.raises(IntegrityError):
                cook.request(method, url, json={**body, "operation_id": "fails"})
    assert held(platform.path) == before == said_by(platform.path)
    assert helpers(platform.path) == index


def traces(path, words):
    """Which of these words any row of any table still has. The index leaves out what a word shares with the one before
    it, and `_idx` has only its first letters."""
    with closing(sqlite3.connect(path)) as db:
        names = [name for name, in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")]
        content = {name: b"\n".join(value if isinstance(value, bytes) else str(value).encode()
                                    for row in db.execute(f'SELECT * FROM "{name}"') for value in row) for name in names}
        starts = [term[1:] for term, in db.execute("SELECT term FROM recipe_words_idx") if len(term) > 4]
    return {(name, word) for word in words for name in names if word[4:].encode() in content[name]} | {
        ("recipe_words_idx", word) for word in words for start in starts if word.encode().startswith(start)}


def test_a_removed_recipe_leaves_no_word(platform, cook, tmp_path):
    """U24-A9, A20 and S21. The words of its earlier revisions go too. All other recipes are still found."""
    pick = random.Random(24)

    def new_words(count):
        return ["".join(pick.choice("abcdefghijklmnopqrstuvwxyz") for _ in range(12)) for _ in range(count)]
    kept, gone = [], []
    for number in range(40):
        words, later = new_words(12), new_words(6)
        made = make(cook, f"Recipe {number}", *words[:6], steps=words[6:])
        if number % 2:
            kept.append((made, words))
            continue
        made = ok(cook.put(f"/api/recipes/{made['id']}", json={"operation_id": f"edit-{number}", "base_revision": made["revision_id"], "document": whole(
            {"title": made["document"]["title"], "ingredients": [{"text": word} for word in later]})})) if number % 4 else made
        gone.append((made, words + (later if number % 4 else [])))
        archive(cook, made)
    every = [word for _, words in gone for word in words]
    assert {word for _, word in traces(platform.path, every)} == {*every}
    for made, _ in gone:
        seen = purge_preview(cook, f"/api/recipes/{made['id']}")
        assert seen["blocked_reason"] is None and not [name for name in seen if "word" in name]
        ok(cook.post(f"/api/recipes/{made['id']}/purge", json={
            "operation_id": "purge-" + made["id"], "base_revision": made["revision_id"], "preview_digest": seen["preview_digest"]}))
    copied = backup.create_platform_backup(platform.path, tmp_path / "archives")["snapshot_path"]
    for path in (platform.path, copied):
        assert traces(path, every) == set() and held(path) == said_by(path)
    for made, words in kept:
        assert [each["id"] for each in ok(cook.get(URL, params={"q": pick.choice(words)}))["recipes"]] == [made["id"]]


# The check of the schema


def altered(path, *statements):
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        db.execute("PRAGMA writable_schema=ON")
        for statement in statements:
            db.execute(statement)
    return path


def reason(path):
    with pytest.raises(schema.SchemaError) as refused:
        schema.open_read_only(path, migrations.versions()[-1].features)
    return str(refused.value)


def test_a_file_with_the_search_table_opens(platform, cook, tmp_path):
    """U24-A17, S18 and S19. Its identity depends on no helper table, whose SQL another SQLite may write otherwise."""
    make(cook, "Soup", "cumin")
    before = dump(platform.path)
    with installation(platform.path) as again:
        assert found(again.login(), "cumin") == ["Soup"]
    after = dump(platform.path)
    assert {name: rows for name, rows in after.items() if name != "sessions"} == {name: rows for name, rows in before.items() if name != "sessions"}
    path = tmp_path / "other.sqlite"
    shutil.copy(platform.path, path)
    altered(path, "UPDATE sqlite_schema SET sql = replace(sql, '(id INTEGER', '( id  INTEGER') WHERE name = 'recipe_words_data'")
    with installation(path) as other:
        assert found(other.login(), "cumin") == ["Soup"]
    assert HELPERS == helpers(path).keys() and not [name for name in schema.definitions(VERSION_3.features) if name[6:] in HELPERS]
    assert schema.definitions(VERSION_3.features).keys() - schema.definitions(VERSION_2.features).keys() == {"table recipe_words"}


@pytest.mark.parametrize("problem, statements", [
    *((f"missing table {name}", [f"DROP TABLE {name}"]) for name in sorted(HELPERS)),
    ("different table recipe_words_docsize", ["ALTER TABLE recipe_words_docsize ADD COLUMN origin INTEGER"]),
    ("different table recipe_words_content", ["ALTER TABLE recipe_words_content DROP COLUMN c3"]),
    ("different table recipe_words_content", ["ALTER TABLE recipe_words_content ADD COLUMN c4 AS (c1)"]),
    ("unexpected index words", ["CREATE INDEX words ON recipe_words_content(c1)"]),
    ("unexpected trigger words", ["CREATE TRIGGER words AFTER INSERT ON recipe_words_content BEGIN SELECT 1; END"]),
    ("unexpected table recipe_words_extra", ["CREATE TABLE recipe_words_extra (id INTEGER PRIMARY KEY)"]),
    ("unexpected table other_words", ["CREATE VIRTUAL TABLE other_words USING fts5(text)"]),
    ("missing table recipe_words", ["DROP TABLE recipe_words"]),
    *(("different table recipe_words", ["DROP TABLE recipe_words", sql]) for sql in (
        "CREATE VIRTUAL TABLE recipe_words USING fts5(recipe_id UNINDEXED, title, ingredients, steps, tokenize = 'porter')",
        "CREATE VIRTUAL TABLE recipe_words USING fts5(recipe_id, title, ingredients, steps, notes)",
        "CREATE TABLE recipe_words (recipe_id, title, ingredients, steps)")),
    ("missing index revision_foods_revision", ["DROP INDEX revision_foods_revision"]),
    ("missing trigger immutable_revision_update", ["DROP TRIGGER immutable_revision_update"]),
    ("different table revision_foods", ["ALTER TABLE revision_foods ADD COLUMN note TEXT"])])
def test_the_check_refuses_changed_tables(platform, tmp_path, problem, statements):
    """U24-A11 and A18."""
    path = tmp_path / "changed.sqlite"
    shutil.copy(platform.path, path)
    schema.open_read_only(path, migrations.versions()[-1].features).close()
    assert problem in reason(altered(path, *statements))
    with pytest.raises(backup.RestoreError, match="Incompatible platform schema"):
        backup.inspect(path)


def test_helper_tables_are_not_counted(platform, cook, tmp_path):
    """U24-A19."""
    kept = tmp_path / "kept.sqlite"
    shutil.copy(platform.path, kept)
    make(cook, "Soup", "cumin")
    counts = backup.create_platform_backup(platform.path, tmp_path / "archives")["manifest"]["table_counts"]
    assert counts["recipe_words"] == counts["recipes"] == 1 and counts.keys() == dump(platform.path).keys()
    recorded = leftover.recorded_since(platform.path, kept)
    assert recorded["recipes"] == (1, 0, 0) and not [name for name in recorded if name.startswith("recipe_words")]


# A file in use


def as_version_2(path):
    """The same records in the version before, which the check of the schema confirms."""
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        for later in ("tagged_recipes", "recipe_tags"):
            db.execute(f"DROP TABLE IF EXISTS {later}")
        db.execute("DROP TABLE recipe_words")
        db.execute("UPDATE platform_version SET version = ?", (VERSION_2.identity,))
        schema.check(db, VERSION_2.features)
    return path


def test_the_migration_gives_the_words_of_the_app(full, tmp_path):
    """U24-A10 and A21. Every other row of every table stays as it was. The file is that of every retryable write."""
    path = tmp_path / "platform.sqlite"
    shutil.copy(full[0], path)
    written = held(path)
    before = dump(as_version_2(path))
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        migrations.advance(db, VERSION_2, VERSION_3)
    assert held(path) == written == said_by(path)
    after = {name: rows for name, rows in dump(path).items() if name != "recipe_words"}
    assert after.pop("platform_version") != before.pop("platform_version") and after == before


def test_a_file_restores(platform, cook, tmp_path):
    """U24-S20. A backup of this version, and one of each version before."""
    make(cook, "Soup", "1 tsp cumin", asks(("food:butter", "Butter")), steps=["Simmer"])
    before, restored = held(platform.path), tmp_path / "restored.sqlite"
    restore_backup(platform.path, restored)
    assert held(restored) == before
    with installation(restored) as other:
        assert found(other.login(), "simmer") == ["Soup"]
    old = tmp_path / "old" / "platform.sqlite"
    old.parent.mkdir()
    shutil.copy(platform.path, old)
    for number, change in (("2", as_version_2), ("1", as_version_1)):
        moved = tmp_path / f"moved-{number}.sqlite"
        restore_backup(change(old), moved)
        assert upgrade.migrate(moved, tmp_path / f"archives-{number}")["from"] == number
        assert held(moved) == before and noted(moved) == named_by(moved) != set()


# The read


def test_what_the_read_refuses(platform, cook):
    """U24-S1 and S3."""
    assert platform.client().get(URL, params={"q": "salt"}).status_code == 401
    for wanted in ({}, {"q": ""}, {"q": "é" * 301}):
        refused = cook.get(URL, params=wanted)
        assert (refused.status_code, refused.json()["detail"]["code"]) == (422, "invalid_request"), refused.text
    assert ok(cook.get(URL, params={"q": "é" * 300})) == {"recipes": []}


def test_households_share_no_words(platform, cook):
    """U24-S2."""
    bob = platform.register("bob")
    make(bob, "Bread", "rye flour")
    make(cook, "Toast", "rye bread")
    assert found(cook, "rye") == ["Toast"] and found(bob, "rye") == ["Bread"]
    assert found(cook, "flour") == []


@pytest.mark.alone
def test_the_words_do_not_wait_for_the_stock(platform, cook, monkeypatch):
    """U24-A32. Each recipe takes half a second here, right after a start of the server."""
    for number in range(8):
        make(cook, f"Soup {number}", asks(("food:butter", "Butter"), text="butter"))
    begun, check = Event(), recipe_summaries.check

    def slow(*args):
        begun.set()
        time.sleep(0.5)
        return check(*args)
    monkeypatch.setattr(recipe_summaries, "check", slow)
    with TestClient(create_app(platform.path, "fixture-code"), headers=dict(cook.headers)) as served, ThreadPoolExecutor(1) as pool:
        first = pool.submit(listed, served)
        assert begun.wait(30)
        started = time.perf_counter()
        assert len(ok(served.get(URL, params={"q": "butter"}))["recipes"]) == 8
        took = time.perf_counter() - started
        assert not first.done(), took
        first.result(60)
    assert took < 2


@pytest.mark.alone
def test_words_answer_in_time(large):
    """U24-A12, with twice the time that it gives. The recipes were put in the file by hand, so the step notes their words."""
    platform, alice = large
    with closing(sqlite3.connect(platform.path)) as db:
        db.execute("DELETE FROM recipe_words")
        migrations.STEPS[3](migrations.Move(db, VERSION_3))
        db.commit()
    for typed in ("butter", "a", "salt", "g", "food own"):
        print(typed, len(ok(alice.get(URL, params={"q": typed}))["recipes"]))
        assert best(lambda: alice.get(URL, params={"q": typed})) < 0.2
