"""R01B1: a new installation, a restart with records in it, and a copy to go back to. Linux only.

The app is a real process here, so a restart is a real one. The same steps run by hand against any isolated
address, from `backend/`:

    uv run python -m tests.test_platform_r01b1 <step> --address <url> --database <file> --saved <file>

The steps are `fill`, `inventory`, `compare`, `read` and `cook-again`. docs/platform/release-report.md shows
their use.
"""
import argparse
from contextlib import closing, contextmanager
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys

import httpx
import pytest

from platform_app.backup import create_platform_backup, stage_restore
from tests.platform_fixtures import dish_of
from tests.test_platform_h02 import until
from tests.test_platform_persistence_contract import dump

BACKEND = Path(__file__).resolve().parent.parent
CODE, NAME, PASSWORD = "fixture-code", "alice", "password123"
FIRST_TITLE, SECOND_TITLE = "Sunday lemon cake", "Sunday lemon cake, less butter"

# Two recipes and the prose around them. The data of the page is what a cook would copy.
PAGE = """<!doctype html><html><head><title>Two bakes</title></head><body>
<p>My grandmother baked every Sunday, and the whole street came by. Subscribe for more stories.</p>
<h1>Lemon butter cake</h1>
<h2>Ingredients</h2><h3>Cake</h3><ul><li>200 g butter</li><li>300 g flour</li></ul>
<h3>Glaze</h3><ul><li>100 g sugar</li></ul>
<h2>Method</h2><ol><li>Melt the butter.</li><li>Stir in the flour and bake for 40 minutes.</li>
<li>Sprinkle the sugar on top.</li></ol>
<h1>Plain scones</h1>
<h2>Ingredients</h2><ul><li>250 g flour</li><li>60 g butter</li></ul>
<h2>Method</h2><ol><li>Rub the butter into the flour.</li><li>Bake for 12 minutes.</li></ol>
<p>Leave a comment below and tell me how it went!</p></body></html>"""
ORIGIN = "https://recipes.example/two-bakes"

# What a household gets before it has done anything.
COLD_START = {
    "/api/preferences/interface": {"version": 0, "mode": "chef"},
    "/api/preferences/household": {"version": 0, "dinner_at": "18:30"},
    "/api/preferences/display": {"mode": "original"},
    "/api/preferences/recipe-view": {"version": 0, "format": "traditional"},
    "/api/preferences/kitchen-view": {
        "version": 0, "density": "comfortable", "text_size": 100, "theme": "device", "monochrome": False},
    "/api/preferences/trusted-estimates": {"enabled": False},
}


# --- The steps, over HTTP -------------------------------------------------------

def ok(response):
    assert response.is_success, (str(response.request.url), response.status_code, response.text)
    return response.json()


def enter(client, action):
    """Register or sign in. The client keeps the session."""
    reply = ok(client.post(f"/api/{action}", json={"username": NAME, "password": PASSWORD},
                           headers={"X-Registration-Code": CODE}))
    client.headers["Authorization"] = "Bearer " + reply["token"]


def check_cold_start(client):
    """The defaults of a household without any history."""
    for url, expected in COLD_START.items():
        assert ok(client.get(url)) == expected, url
    for capability in ok(client.get("/api/learning")):
        found = ok(client.get("/api/learning/preferences", params={"capability": capability}))["preferences"]
        # What needs no evidence is the household's default. Nothing else has a value yet.
        assert all(each["counts"] == {"deliberate": 0, "passive": 0} for each in found), found
        assert [each["value"] for each in found] == (["original"] if capability == "display.personal_units" else [])
    empty = {"/api/recipes": "recipes", "/api/imports": "imports", "/api/cook-records/meals": "cook_records"}
    assert {url: ok(client.get(url))[name] for url, name in empty.items()} == dict.fromkeys(empty, [])


def import_first(client):
    """Paste a page, correct its title and save it. Nothing but the cook decides."""
    draft = ok(client.post("/api/imports", content=PAGE, headers={
        "X-Operation-Key": "import", "Content-Type": "text/html", "X-Source-Origin": ORIGIN}))
    assert (draft["state"], draft["document"]["title"]) == ("review", "Lemon butter cake")
    saved = ok(client.post(f"/api/imports/{draft['id']}/approve", json={
        "operation_id": "approve", "draft_id": draft["draft_id"], "document": {**draft["document"], "title": FIRST_TITLE},
        "doubts": [{"id": doubt["id"], "answer": None} for doubt in draft["doubts"]]}))
    return draft["id"], saved["recipe_id"]


def check_import(client, import_id, recipe_id):
    """The recipe has the correction, its groups, its steps in order and where it came from."""
    recipe = ok(client.get(f"/api/recipes/{recipe_id}"))
    document = recipe["document"]
    groups = {group["id"]: group["title"] for group in document["ingredient_groups"]}
    assert document["title"] == FIRST_TITLE
    assert [(groups[line["group"]], line["text"]) for line in document["ingredients"]] == [
        ("Cake", "200 g butter"), ("Cake", "300 g flour"), ("Glaze", "100 g sugar")]
    assert [step["text"] for step in document["steps"]] == [
        "Melt the butter.", "Stir in the flour and bake for 40 minutes.", "Sprinkle the sugar on top."]
    kept = ok(client.get(f"/api/imports/{import_id}"))
    assert (kept["state"], kept["recipe_id"], kept["source"]["origin"]) == ("approved", recipe_id, ORIGIN)
    assert kept["original_document"]["title"] == "Lemon butter cake"
    assert client.get(f"/api/imports/{import_id}/source").text == PAGE
    return recipe


def buy(client):
    """Butter and flour from the shopping list into stock."""
    wanted = [("Butter", "food:butter", "500"), ("Flour", "food:flour", "1000")]
    items = ok(client.post("/api/shopping-list/items", json={"operation_id": "list", "items": [
        {"name": name, "food_id": food, "amount": amount, "unit": "g"} for name, food, amount in wanted]}))["items"]
    ticked = [ok(client.post(f"/api/shopping-list/items/{item['id']}/tick", json={
        "operation_id": "tick-" + item["name"], "version": item["version"]})) for item in items]
    bought = ok(client.post("/api/shopping-list/receive", json={"operation_id": "receive", "items": [
        {"id": item["id"], "version": item["version"], "amount": amount, "unit": "g"}
        for item, (*_, amount) in zip(ticked, wanted, strict=True)]}))
    assert not bought["left_items"], bought
    return bought


def cook(client, recipe, key):
    """Cook a recipe as it is written and take it from stock."""
    dish = dish_of(recipe, id="dish")
    plan = {"multiplier": "1", "dishes": [dish]}
    digest = ok(client.post("/api/meals/preview", json=plan))["preview_digest"]
    session = ok(client.post("/api/cook-sessions", json={
        "operation_id": key, **plan, "preview_digest": digest}))
    review = ok(client.post(f"/api/cook-sessions/{session['id']}/cook-reviews", json={
        "operation_id": key + "-review", "version": session["version"]}))
    return ok(client.post(f"/api/cook-sessions/{session['id']}/complete", json={
        "operation_id": key + "-done", "version": session["version"], "review_id": review["id"], "deduct": True,
        "edits": []}))


# --- The rehearsal --------------------------------------------------------------

def fill(client):
    """A cold start, a first import, a purchase and a first cook. Returns what was saved, as the app shows it."""
    enter(client, "register")
    check_cold_start(client)
    import_id, recipe_id = import_first(client)
    recipe = check_import(client, import_id, recipe_id)
    # Nobody can send this import anywhere, and nothing waits to be sent.
    check = ok(client.get(f"/api/imports/{import_id}/check"))
    assert (check["configured"], check["check"], check["attempts"]) == (False, None, [])
    bought = buy(client)["bought_items"]
    assert sorted((item["name"], item["received_amount"], item["received_unit"]) for item in bought) == [
        ("Butter", "500", "g"), ("Flour", "1000", "g")]
    session = cook(client, recipe, "first-cook")
    record = session["cook_record"]["id"]
    assert stock(client) == {"food:butter": "300", "food:flour": "700"}
    urls = [f"/api/recipes/{recipe_id}", f"/api/recipes/{recipe_id}/history", f"/api/imports/{import_id}",
            "/api/shopping-list", "/api/stock", "/api/stock/history/food:butter", "/api/stock/history/food:flour",
            f"/api/cook-sessions/{session['id']}", "/api/cook-records/meals", f"/api/cook-records/meals/{record}"]
    return {"recipe": recipe_id, "revision": recipe["revision_id"], "import": import_id, "record": record,
            "shown": {url: answer(client, url) for url in urls}}


def answer(client, url):
    """What the app answers, without the moment of the answer."""
    return {name: value for name, value in ok(client.get(url)).items() if name != "read_at"}


def stock(client):
    return {food["id"]: food["balances"][0]["value"] for food in ok(client.get("/api/stock"))["foods"]}


def check_shown(client, saved, one_build_only=()):
    """Every page about the first cook answers as it did when it was saved. Another build may lack a field, or have
    one more. `one_build_only` names it, and it still counts where both answers have it."""
    for url, shown in saved["shown"].items():
        now, before = answer(client, url), dict(shown)
        for name in one_build_only:
            if (name in now) != (name in before):
                now.pop(name, None)
                before.pop(name, None)
        assert now == before, url
    check_import(client, saved["import"], saved["recipe"])


def cook_again(client, saved):
    """Change the recipe and cook it a second time. The first cook keeps the recipe that it was cooked from."""
    recipe_url, records_url = f"/api/recipes/{saved['recipe']}", "/api/cook-records/meals"
    recipe = ok(client.get(recipe_url))
    butter, *others = recipe["document"]["ingredients"]
    changed = {**recipe["document"], "title": SECOND_TITLE, "ingredients": [
        {"id": butter["id"], "group": butter["group"], "text": "100 g butter"}, *others]}
    edited = ok(client.put(recipe_url, json={
        "operation_id": "less-butter", "base_revision": recipe["revision_id"], "document": changed}))
    assert edited["revision_id"] != saved["revision"]
    second = cook(client, ok(client.get(recipe_url)), "second-cook")["cook_record"]["id"]
    # One entry more, and the first is as it was.
    listed = ok(client.get(records_url))["cook_records"]
    assert [entry["id"] for entry in listed] == [second, saved["record"]]
    assert listed[1:] == saved["shown"][records_url]["cook_records"]
    assert described(client, second) == (edited["revision_id"], SECOND_TITLE, "100 g butter", "100")
    first_url = f"{records_url}/{saved['record']}"
    assert ok(client.get(first_url)) == saved["shown"][first_url]
    assert described(client, saved["record"]) == (saved["revision"], FIRST_TITLE, "200 g butter", "200")
    old = [each["document"] for each in ok(client.get(recipe_url + "/history"))["revisions"]
           if each["id"] == saved["revision"]]
    assert [(each["title"], each["ingredients"][0]["text"]) for each in old] == [(FIRST_TITLE, "200 g butter")]
    assert stock(client) == {"food:butter": "200", "food:flour": "400"}
    return second


def described(client, record):
    """The revision, title, first line and amount taken of a cook."""
    dish, = ok(client.get(f"/api/cook-records/meals/{record}"))["scopes"]
    return dish["revision_id"], dish["title"], dish["lines"][0]["original"], dish["lines"][0]["actual"]


def inventory(path):
    """How many rows each table has, and a digest of all of their values. Read-only."""
    return {table: [len(rows), hashlib.sha256("\n".join(rows).encode()).hexdigest()]
            for table, rows in dump(path).items()}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


# --- The tests ------------------------------------------------------------------

# The same app ten years later, by both clocks that it reads.
TEN_YEARS_ON = """
import datetime, time
now, day, moment = time.time, datetime.timedelta(3660), datetime.datetime
time.time = lambda: now() + day.total_seconds()
class Later(moment):
    @classmethod
    def now(cls, tz=None):
        return moment.now(tz) + day
datetime.datetime = Later
import uvicorn
uvicorn.main(prog_name="uvicorn")
"""


class Apps:
    """Real app processes, each on a free port. Nothing that the shell sets for Stockpot reaches them."""

    def __init__(self, folder):
        self.folder, self.started = folder, []

    def launch(self, path, program=("-m", "uvicorn")):
        log = self.folder / f"app-{len(self.started)}.log"
        clean = {name: value for name, value in os.environ.items() if not name.startswith("STOCKPOT_")}
        with log.open("w") as output:
            process = subprocess.Popen(
                [sys.executable, *program, "platform_app.main:from_environment", "--factory", "--port", "0"],
                cwd=BACKEND, stdin=subprocess.DEVNULL, stdout=output, stderr=output,
                env={**clean, "STOCKPOT_PLATFORM_DB": str(path), "STOCKPOT_PLATFORM_REGISTRATION_CODE": CODE})
        self.started.append(process)
        return process, log

    def start(self, path, **options):
        process, log = self.launch(path, **options)
        found = until(lambda: re.search(r"running on (http://\S+)", log.read_text()) or process.poll() is not None,
                      log.read_text)
        assert found is not True, log.read_text()
        return process, httpx.Client(base_url=found[1], timeout=30)

    def stop(self, process):
        process.terminate()
        process.wait(timeout=30)


@contextmanager
def running(folder):
    """Apps with their logs in a new folder. None of them outlives a failure."""
    folder.mkdir()
    made = Apps(folder)
    try:
        yield made
    finally:
        for process in made.started:
            if process.poll() is None:
                made.stop(process)


@pytest.fixture
def apps(tmp_path):
    with running(tmp_path / "logs") as made:
        yield made


@pytest.fixture
def path(tmp_path):
    (tmp_path / "live").mkdir()
    return tmp_path / "live" / "platform.sqlite"


def test_first_import_on_an_unused_path(apps, path):
    assert not path.exists()
    process, client = apps.start(path)
    with client:
        assert client.get("/api/recipes").status_code == 401
        enter(client, "register")
        check_cold_start(client)
        check_import(client, *import_first(client))
        assert process.poll() is None
    rows = dump(path)
    assert (len(rows["recipes"]), len(rows["imports"])) == (1, 1)
    assert rows["import_stages"] == rows["owned_jobs"] == []


def test_records_survive_a_restart_of_the_process(apps, path):
    first, client = apps.start(path)
    with client:
        saved = fill(client)
    before = inventory(path)
    apps.stop(first)
    second, client = apps.start(path)
    assert second.pid != first.pid
    with client:
        assert client.get("/api/recipes").status_code == 401
        assert inventory(path) == before
        enter(client, "login")
        check_shown(client, saved)
        cook_again(client, saved)
    after = inventory(path)
    assert {table: after[table][0] - before[table][0]
            for table in ("recipes", "revisions", "imports", "shopping_items", "meal_cook_records")} == {
        "recipes": 0, "revisions": 1, "imports": 0, "shopping_items": 0, "meal_cook_records": 1}


def test_a_staged_copy_leaves_the_running_file_alone(apps, path, tmp_path):
    _, live = apps.start(path)
    with live:
        saved = fill(live)
        before = digest(path)
        archive = create_platform_backup(path, tmp_path / "archives")["manifest_path"]
        copy = tmp_path / "staged" / "platform.sqlite"
        copy.parent.mkdir()
        stage_restore(archive, copy)
        # Everyone is signed out in the copy. The rest is the same.
        assert {**inventory(path), "sessions": None} == {**inventory(copy), "sessions": None}
        _, staged = apps.start(copy)
        with staged:
            enter(staged, "login")
            check_shown(staged, saved)
            cook_again(staged, saved)
        assert digest(path) == before
        check_shown(live, saved)


def test_nothing_goes_away_with_age(apps, path):
    first, client = apps.start(path)
    with client:
        saved = fill(client)
    before = dump(path)
    apps.stop(first)
    _, client = apps.start(path, program=("-c", TEN_YEARS_ON))
    with client:
        enter(client, "login")
        check_shown(client, saved)
        cook_again(client, saved)
        edited = ok(client.get(f"/api/recipes/{saved['recipe']}/history"))["revisions"]
    # The edit was saved ten years later, and the first session has ended. So both clocks had moved.
    assert max(datetime.fromisoformat(each["created_at"]).year for each in edited) >= datetime.now().year + 10
    after = dump(path)
    assert not set(before["sessions"]) & set(after["sessions"])
    # Every other row is still there. A recipe, its foods, its words and a balance are what is current, so the second cook changed them.
    assert {table for table, rows in before.items() if not set(rows) <= set(after[table])} == {
        "sessions", "recipes", "revision_foods", "recipe_words", "stock_balances"}
    assert len(after["recipes"]) == len(before["recipes"])


def of_another_version(path):
    change(path, "UPDATE platform_version SET version = 'another build'")


def with_another_table(path):
    change(path, "CREATE TABLE another (id TEXT)")


def of_something_else(path):
    path.unlink()
    change(path, "CREATE TABLE notes (id TEXT)", "INSERT INTO notes VALUES ('kept')")


def change(path, *statements):
    with closing(sqlite3.connect(path)) as db, db:
        for statement in statements:
            db.execute(statement)


@pytest.fixture(scope="module")
def filled(tmp_path_factory):
    """A file with records, whose app has stopped."""
    folder = tmp_path_factory.mktemp("filled")
    with running(folder / "logs") as apps:
        _, client = apps.start(folder / "platform.sqlite")
        with client:
            fill(client)
    return folder / "platform.sqlite"


@pytest.mark.parametrize("spoil", [of_another_version, with_another_table, of_something_else])
def test_an_incompatible_file_is_refused_unchanged(apps, filled, path, spoil):
    shutil.copy(filled, path)
    spoil(path)
    before = digest(path)
    process, log = apps.launch(path)
    assert process.wait(timeout=30) != 0
    assert str(path) in log.read_text()
    assert "running on" not in log.read_text()
    assert {each.name: digest(each) for each in path.parent.iterdir()} == {path.name: before}


# --- By hand --------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description="One step of the release rehearsal, against an isolated installation.")
    parser.add_argument("step", choices=["fill", "inventory", "compare", "read", "cook-again"])
    parser.add_argument("--address", help="of the app, for fill, read and cook-again")
    parser.add_argument("--database", type=Path, help="for inventory and compare. It is only read")
    parser.add_argument("--saved", type=Path, required=True, help="where the steps keep what they saved")
    parser.add_argument("--one-build-only", action="append", default=[], metavar="FIELD",
                        help="for read and cook-again on another build: a field of a page that only one of the two has")
    asked = parser.parse_args()
    needed = "database" if asked.step in ("inventory", "compare") else "address"
    if not getattr(asked, needed):
        parser.error(f"{asked.step} needs --{needed}")
    if asked.step == "fill":
        with httpx.Client(base_url=asked.address, timeout=30) as client:
            saved = fill(client)
        asked.saved.write_text(json.dumps(saved, indent=1))
        print(json.dumps({name: saved[name] for name in ("recipe", "revision", "import", "record")}, indent=1))
        return 0
    saved = json.loads(asked.saved.read_text())
    if asked.step in ("inventory", "compare"):
        found = inventory(asked.database)
        for table, (count, content) in found.items():
            if count:
                print(f"{table}: {count} {content[:12]}")
        if asked.step == "inventory":
            asked.saved.write_text(json.dumps({**saved, "inventory": found}, indent=1))
            return 0
        different = [table for table in found.keys() | saved["inventory"].keys()
                     if found.get(table) != saved["inventory"].get(table)]
        print("different:", ", ".join(sorted(different)) or "nothing")
        return 1 if different else 0
    with httpx.Client(base_url=asked.address, timeout=30) as client:
        enter(client, "login")
        check_shown(client, saved, asked.one_build_only)
        print("read: every page is as it was saved", *(f"apart from {name}" for name in asked.one_build_only))
        if asked.step == "cook-again":
            print("second cook:", cook_again(client, saved))
    return 0


if __name__ == "__main__":
    sys.exit(main())
