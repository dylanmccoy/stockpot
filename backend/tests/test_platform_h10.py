"""H10: the household app updates itself each night. GitHub, the tests in WebKit and the clock are pretended. Linux only."""
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import subprocess
import sys
from threading import Thread
from types import SimpleNamespace

import pytest
from sqlalchemy import text

from platform_app import cook_sessions, readings
from platform_deploy import app, change, compare, copies, keeper, nightly, nights, processes, settings as operator, webkit
from platform_deploy.installation import Installation, holder
from platform_deploy.problems import IN_USE, Problem, Unfit
from platform_deploy.upstream import NoAnswer, Upstream
from tests import platform_fixtures as fixtures
from tests.fake_github import FORK, SYNC, FakeGitHub
from tests.household import BACKEND, CODE, PASSWORD, ROOT, Checkout, Household, alive, built_once, rows, until
from tests.test_platform_h03 import ROLLBACK_STEPS

READ = ("planned_meals", "cook_sessions_routes", "stock_routes", "shopping")  # What an update compares.
NIGHTLY = ("STOCKPOT_NIGHTLY", "STOCKPOT_NIGHTLY_TIME", "STOCKPOT_NIGHTLY_SOURCE", "STOCKPOT_NIGHTLY_PATH", "STOCKPOT_BACKUP_COPIES")


def is_now():
    """A setting for a night that began ten minutes ago."""
    return f"{datetime.now() - timedelta(minutes=10):%H:%M}"


# --- What every test starts from ---------------------------------------------------------

@pytest.fixture(scope="session")
def start(tmp_path_factory):
    """A checkout, and a home whose app has a household with a recipe and is not running."""
    def build(folder):
        checkout = Checkout(folder / "checkout", also=READ, files={
            ".github/code-key.sh": (ROOT / ".github/code-key.sh").read_text()})
        household = Household(folder / "installed", checkout)
        household.install()
        try:
            household.run()
            token = household.register()
            household.save_recipe(token, "Soup")
            household.do("backup")
            household.do("stop", "--all")
        finally:
            household.close()
        (household.home / "run/stopped").unlink()
        return {"first": checkout.first, "token": token, "newer": checkout.commit({"frontend/page": "second page\n"}, base=checkout.first),
                "migrated": checkout.next_version(checkout.first)}
    return built_once(tmp_path_factory, "h10", build)


@pytest.fixture(scope="session")
def checkout(start, tmp_path_factory):
    path = tmp_path_factory.mktemp("h10") / "checkout"
    shutil.copytree(start[0] / "checkout", path, symlinks=True)
    return Checkout(path, start[1]["first"])


@pytest.fixture(scope="session")
def newer(start):
    return start[1]["newer"]


@pytest.fixture(scope="session")
def migrated(start):
    return start[1]["migrated"]


@pytest.fixture
def github(checkout, tmp_path):
    made = FakeGitHub(tmp_path / "github", checkout)
    made.push(checkout.first)
    yield made
    made.close()


class Sleeper(Household):
    """A home whose nights are on in a second operator file, so that a test starts each one itself."""

    def __init__(self, base, checkout, github, token):
        super().__init__(base, checkout)
        self.token, self.second = token, base / "second disk"
        self.second.mkdir()
        self.nightly = {"STOCKPOT_NIGHTLY": "on", "STOCKPOT_NIGHTLY_TIME": is_now(), "STOCKPOT_NIGHTLY_SOURCE": github.url,
                        "STOCKPOT_NIGHTLY_PATH": str(base / "bin"), "STOCKPOT_BACKUP_COPIES": str(self.second)}
        self.night_file = base / "night.env"
        self.set_night()

    def set_night(self, **changes):
        self.nightly.update(changes)
        lines = {**self.settings, **self.nightly}
        self.night_file.write_text("".join(f"{name}={value}\n" for name, value in lines.items() if value is not None))
        self.night_file.chmod(0o600)

    @property
    def night_command(self):
        return [str(self.script), str(self.night_file), "night"]

    def night(self, again=False):
        """Run one night to its end and return what is known of it."""
        if again:
            self.tomorrow()
        done = subprocess.run(self.night_command, env=self.env, capture_output=True, text=True, timeout=240, cwd="/",
                              stdin=subprocess.DEVNULL)
        self.said = done.stdout + done.stderr
        assert done.returncode == 0, self.said + self.logs()
        return self.state()

    def tomorrow(self):
        """Make the last night one of the day before."""
        state = self.state()
        begun = state.get("begun") or {}
        moved = {day: (date.fromisoformat(day) - timedelta(days=1)).isoformat()
                 for day in [state["night"], *begun.get("nights", [])]}
        if begun:
            state["begun"] = {**begun, "nights": [moved[day] for day in begun["nights"]]}
        self.write_state({**state, "night": moved[state["night"]]})

    def state(self):
        return json.loads((self.home / "run/nightly.json").read_text())

    def write_state(self, state):
        (self.home / "run/nightly.json").write_text(json.dumps(state))

    def told(self):
        """What `status` says to whoever turned nights on."""
        done = subprocess.run([str(self.script), str(self.night_file), "status"], env=self.env, capture_output=True, text=True,
                              timeout=60, cwd="/")
        return dict(line.split(": ", 1) for line in done.stdout.splitlines())

    @property
    def installation(self):
        return Installation(operator.load(str(self.night_file)))

    def tested(self):
        path = self.base / "tested"
        return path.read_text().splitlines() if path.exists() else []

    def kept(self, release):
        """This release runs, with the household as it was."""
        self.settled()
        self.up(release)
        assert self.health()["build"] == release == self.record()["pairs"][-1]["release"]
        assert "Soup" in self.titles(self.token)

    def sql(self, statement, *values):
        with sqlite3.connect(self.database(), timeout=30) as db:
            db.execute(statement, values)
        db.close()


@pytest.fixture
def home(start, checkout, github, tmp_path):
    """Not running yet."""
    made = Sleeper(tmp_path / "place", checkout, github, start[1]["token"])
    shutil.copytree(start[0] / "installed/stockpot", made.home, symlinks=True)
    yield made
    made.close()


@pytest.fixture
def household(home):
    home.run()
    return home


@pytest.fixture
def here(household, monkeypatch):
    """Runs a night in this process, so that a test can replace a part of it."""
    for name in ("PATH", "HOME"):
        monkeypatch.setenv(name, household.env[name])

    def night():
        nightly.run(household.installation)
        return household.state()
    return night


# --- When a night is ------------------------------------------------------------------------

def at(text):
    return datetime.fromisoformat(text)


def nights_seen(moments, minute):
    """Goes through these times as `supervise` does, with nights that end at once. Returns the day of each night."""
    state, seen = {}, []
    for moment in moments:
        if nights.is_due(state, moment, minute):
            seen.append(nights.night_at(moment, minute))
            state = {"night": seen[-1], "state": "ended"}
    return seen


def test_a_night_runs_once_when_the_clock_goes_back():
    """A15. The wall shows 01:00 to 02:00 twice."""
    first = [at("2026-10-31T23:00") + timedelta(minutes=5 * n) for n in range(36)]  # Until 02:00.
    second = [at("2026-11-01T01:00") + timedelta(minutes=5 * n) for n in range(60)]
    assert nights_seen(first + second, 90) == ["2026-11-01"]


def test_a_night_in_the_hour_that_is_left_out_still_runs():
    """A16. The wall goes from 02:00 to 03:00."""
    before = [at("2027-03-14T01:00") + timedelta(minutes=5 * n) for n in range(12)]
    after = [at("2027-03-14T03:00") + timedelta(minutes=5 * n) for n in range(60)]
    assert nights_seen(before + after, 150) == ["2027-03-14"]


def test_a_night_goes_on_after_midnight():
    """A17, A18."""
    assert nights.night_at(at("2026-12-28T23:29"), 1410) is None
    for moment in ("2026-12-28T23:30", "2026-12-29T00:10", "2026-12-29T02:29"):
        assert nights.night_at(at(moment), 1410) == "2026-12-28"
    assert nights.night_at(at("2026-12-29T02:30"), 1410) is None
    assert nights.last_over(at("2026-12-29T02:29"), 1410) == "2026-12-27"
    assert nights.last_over(at("2026-12-29T02:30"), 1410) == "2026-12-28"


def test_a_clock_that_was_wrong_once_stops_no_night():
    ended = {"night": "2031-01-01", "state": "ended"}
    assert nights.is_due(ended, at("2026-12-28T04:00"), 240)
    later = {"night": "2026-12-28", "state": "later", "next": "2031-01-01T04:00:00+00:00"}
    assert nights.is_due(later, at("2026-12-28T04:30"), 240)
    soon = (datetime.now(timezone.utc) + timedelta(minutes=20)).isoformat()
    assert not nights.is_due({**later, "next": soon}, at("2026-12-28T04:30"), 240)


def test_the_update_begins_no_later_than_the_night_ends(here, household, github, newer, monkeypatch):
    """A18: also when the PC slept during the tests."""
    github.push(newer)
    start = datetime.now()
    clock = SimpleNamespace(ahead=timedelta(0))
    monkeypatch.setattr(nights, "wall", lambda: datetime.now() + clock.ahead)
    monkeypatch.setattr(webkit, "test", lambda *_: setattr(clock, "ahead", timedelta(hours=3)))
    found = here()
    assert (found["state"], found["outcome"]) == ("ended", "too_late") and datetime.now() - start < timedelta(minutes=10)
    household.kept(household.checkout.first)


# --- Which commit -----------------------------------------------------------------------------

@pytest.fixture
def pick(github, home, checkout):
    """Asks which commit a night would take."""
    def choose(installed=checkout.first, refused=None, marks=()):
        folder = home.home / "nightly/checkout"
        folder.parent.mkdir(exist_ok=True)
        upstream = Upstream(github.url, folder, home.home, list(marks))
        upstream.fetch()
        choice = upstream.choose(installed, refused or {})
        choice.marks = upstream.marks
        return choice
    return choose


@pytest.fixture
def then(checkout):
    """A commit on top of the last one."""
    count = iter(range(1000))

    def commit(files=None, base=None):
        return checkout.commit(files or {"frontend/page": f"page {next(count)}\n"}, base=base)
    return commit


DOCS = {"docs/a.md": lambda text: text + "more\n", "README.md": lambda text: text + "more\n"}


@pytest.fixture
def docs(checkout):
    """A commit on top of the last one that changes only docs."""
    count = iter(range(1000))

    def commit():
        return checkout.commit({"docs/a.md": f"words {next(count)}\n", "README.md": "words\n"})
    return commit


@pytest.mark.parametrize("runs, outcome", [
    ({}, ""), ({"ci": "failure"}, "not_green"), ({"checks": "failure"}, "not_green"), ({"checks": "cancelled"}, "not_green"),
    ({"checks": None}, "not_green"), ({"ci": "unfinished"}, "unfinished"), ({"checks": "unfinished"}, "unfinished"),
    ({"ci": "cancelled"}, "not_green"), ({"ci": None}, "not_green"), ({"others": [(SYNC, "failure")]}, "not_green"),
    ({"mark": None}, "no_mark"), ({"mark": FORK}, "no_mark")], ids=str)
def test_only_a_green_commit_is_taken(github, pick, then, runs, outcome):
    """A3, A54, A57."""
    commit = github.push(then(base=github.checkout.first), **runs)
    choice = pick()
    assert (choice.commit, choice.outcome) == ((commit, "") if not outcome else (None, outcome)), choice.reason
    assert choice.commit or commit in choice.reason


def test_a_check_that_is_no_run_counts_too(github, pick, then):
    """A3: such as one of another service, and one on the second page."""
    commit = github.push(then(base=github.checkout.first))
    fine = {"name": "fine", "status": "completed", "conclusion": "skipped"}
    github.checks[commit] = [fine] * 150
    assert pick().commit == commit
    github.checks[commit] = [*[fine] * 150, {"name": "scan", "status": "completed", "conclusion": "failure"}]
    assert pick().outcome == "not_green" and "“scan” ended as failure" in pick().reason


def test_a_mark_has_to_last(github, pick, then):
    """A53, A54: CI skipped the suites, because a pull request had passed them. A mark that a night saw stays known."""
    commit = github.push(then(base=github.checkout.first))
    choice = pick()
    assert choice.commit == commit
    github.mark(commit, expired=True)
    assert pick().outcome == "no_mark"
    assert pick(marks=choice.marks).commit == commit


def test_commits_of_docs_stand_on_the_code_before_them(github, pick, then, docs):
    """A19, A55."""
    code = github.push(then(base=github.checkout.first))
    github.push(docs(), ci=None, checks=None, mark=None)  # From ticket sync, which starts no run.
    assert pick().commit == code
    several = [github.push(docs(), ci=None, mark=None) for _ in range(3)]
    github.push(docs(), ci=None, checks=None, mark=None)
    assert pick().commit == several[-1]


def test_docs_can_mend_a_red_check(github, pick, then, docs):
    """A56."""
    github.push(then(base=github.checkout.first), checks="failure")
    assert pick().commit is None
    assert pick().commit is None and github.push(fix := docs(), ci=None, mark=None) and pick().commit == fix


def test_docs_prove_no_code(github, pick, then, docs):
    """A57."""
    for ended in ("cancelled", None):
        github.push(then(base=github.checkout.first), ci=ended)
        github.push(docs(), ci=None)
        assert pick().commit is None


def test_code_that_comes_back_needs_its_own_run(github, pick, checkout, then):
    """A57: the run of the same code from before another change is not its proof."""
    old = github.push(checkout.commit({"frontend/page": "old\n"}, base=checkout.first))
    github.push(then())
    github.push(checkout.commit({"frontend/page": "old\n"}), ci=None)
    assert pick().commit == old  # Its own run is the proof. Main took back what came after it (H11).
    assert pick(installed=old).commit is None


def test_the_newest_green_one_can_be_some_commits_back(github, pick, then):
    """Several merges in a row, with more runs than one page has."""
    green = github.push(then(base=github.checkout.first))
    for ended in ("failure", "cancelled", None, "unfinished"):
        github.push(then(), ci=ended)
    for _ in range(120):
        github.runs.insert(0, {**github.runs[0], "path": "another.yml"})
    assert pick().commit == green


def test_docs_alone_are_nothing_new(github, pick, docs, checkout, then):
    """A58, also when code came and went again."""
    checkout.git("checkout", "-q", "--detach", checkout.first)
    github.push(docs(), ci=None)
    assert pick().outcome == "nothing_new"
    github.push(checkout.commit({"frontend/page": "other\n"}))
    github.push(checkout.commit({"frontend/page": "first page\n"}))
    assert pick().outcome == "nothing_new"


def test_a_release_that_main_does_not_have_stays(github, pick, then, newer):
    """A21."""
    github.push(newer)
    branch = then(base=github.checkout.first)
    choice = pick(installed=branch)
    assert (choice.commit, choice.outcome) == (None, "elsewhere") and branch in choice.reason
    assert pick(installed="a" * 40).outcome == "elsewhere"


def test_a_merge_brings_no_commit_that_lacks_the_release_in_use(github, pick, checkout, then):
    """A21: the commit before the merge is green, but was made without it."""
    installed = then(base=checkout.first)
    before = github.push(then(base=checkout.first))
    checkout.git("-c", "user.name=x", "-c", "user.email=x@example.invalid", "merge", "-q", "-s", "ours", "-m", "merge", installed)
    merge = github.push(checkout.git("rev-parse", "HEAD").strip(), ci="failure")
    assert (choice := pick(installed=installed)).commit is None and merge in choice.reason and before not in choice.reason


def test_a_change_of_the_key_needs_a_person(github, pick, then, checkout):
    """A45: this release cannot work out the key any more."""
    github.push(then({".github/code-key.sh": lambda text: text + "\n"}, base=checkout.first))
    assert pick().outcome == "other_rule" and "by hand" in pick().reason


def test_the_key_is_that_of_ci(tmp_path):
    """The script and this module read the same commit of the real repository."""
    script = subprocess.run(["bash", str(ROOT / ".github/code-key.sh")], cwd=ROOT, capture_output=True, text=True, check=True)
    (tmp_path / "checkout").symlink_to(ROOT)  # What Git needs is made beside it.
    assert Upstream("https://github.com/someone/kitchen", tmp_path / "checkout", tmp_path).key("HEAD") == script.stdout.strip()


def test_a_version_of_the_database_waits(github, pick, checkout, migrated, newer):
    """A4, A20."""
    older = github.push(newer)
    later = github.push(checkout.next_version(newer))
    choice = pick()
    assert choice.commit == older
    assert choice.waits["commit"] == later and choice.waits["version"] == choice.waits["from"] + 1
    assert (pick(installed=older).commit, pick(installed=older).outcome) == (None, "waits")
    last = github.push(checkout.commit({"frontend/page": "after\n"}))
    assert pick(installed=older).waits["commit"] == last  # It contains the other one.


def test_failed_code_does_not_come_back(github, pick, then, docs):
    """A8, A22: nor does an older commit, or the same code with other docs."""
    github.push(then(base=github.checkout.first))
    failed = github.push(then())
    assert pick(refused={failed: "it was bad"}).outcome == "failed" and "it was bad" in pick(refused={failed: "it was bad"}).reason
    github.push(docs(), ci=None)
    assert pick(refused={failed: "it was bad"}).commit is None
    fixed = github.push(then())
    assert pick(refused={failed: "it was bad"}).commit == fixed


def test_many_commits_behind_a_new_version_cost_few_questions(github, pick, checkout, newer):
    """A4, A20: GitHub answers 60 questions in an hour without a login."""
    older = github.push(newer)
    github.push(checkout.next_version(newer))
    for number in range(35):
        last = github.push(checkout.commit({"frontend/page": f"behind {number}\n"}))
    github.limit = 10
    choice = pick()
    assert choice.commit == older and choice.waits["commit"] == last


def test_a_look_ends_before_github_refuses(github, pick, then):
    """Many commits without a mark, as when the marks are a week old."""
    github.push(then(base=github.checkout.first))
    for _ in range(30):
        github.push(then(), mark=None)
    github.limit = 30
    assert pick().outcome == "no_mark"


def test_an_answer_that_is_cut_off_is_none(github, pick, newer):
    """A3, A24."""
    github.push(newer)
    github.cuts_off = True
    with pytest.raises(NoAnswer):
        pick()


@pytest.mark.parametrize("damage", ["head", "objects", "empty object", "index lock", "half made"])
def test_a_damaged_checkout_is_made_again(github, home, newer, damage):
    """A35."""
    github.push(newer)
    folder = home.home / "nightly/checkout"
    folder.parent.mkdir()
    upstream = Upstream(github.url, folder, home.home)
    upstream.fetch()
    upstream.check_out(newer)
    if damage == "head":
        (folder / ".git/HEAD").write_text("nonsense")
    elif damage == "objects":
        shutil.rmtree(folder / ".git/objects")
        (folder / ".git/objects").mkdir()
    elif damage == "empty object":  # As after a power cut.
        tree = subprocess.run(["git", "rev-parse", f"{github.checkout.first}^{{tree}}"], cwd=folder, capture_output=True, text=True).stdout.strip()
        for pack in (folder / ".git/objects/pack").glob("*.pack"):
            moved = pack.rename(folder / "moved.pack")
            with moved.open("rb") as file:
                subprocess.run(["git", "unpack-objects", "-q"], cwd=folder, stdin=file, check=True)
        found = folder / ".git/objects" / tree[:2] / tree[2:]
        found.chmod(0o600)
        found.write_bytes(b"")
    elif damage == "index lock":
        (folder / ".git/index.lock").touch()
        (folder / "frontend/page").write_text("changed")
    else:
        shutil.rmtree(folder / ".git/refs")
    again = Upstream(github.url, folder, home.home)
    again.fetch()
    again.check_out(newer)
    assert (folder / "frontend/page").read_text() == "second page\n"
    assert again.choose(github.checkout.first, {}).commit == newer


def test_a_silent_github_costs_no_checkout(github, home, newer):
    """A3."""
    github.push(newer)
    folder = home.home / "nightly/checkout"
    folder.parent.mkdir()
    Upstream(github.url, folder, home.home).fetch()
    github.answers = False
    with pytest.raises(NoAnswer):
        Upstream(github.url, folder, home.home).fetch()
    assert (folder / ".git").is_dir()
    with pytest.raises(NoAnswer):
        Upstream(github.url, folder, home.home).choose(github.checkout.first, {})


def test_no_login_is_sent_when_github_asks_for_one(github, home, monkeypatch):
    """A50: a helper would answer now."""
    (Path(home.env["HOME"]) / ".gitconfig").write_text('[credential]\n helper = "!echo username=alice; echo password=hunter2; #"\n')
    monkeypatch.setenv("HOME", home.env["HOME"])
    github.wants_login = True
    (home.home / "nightly").mkdir()
    with pytest.raises(NoAnswer):
        Upstream(github.url, home.home / "nightly/checkout", home.home).fetch()
    assert github.requests and not any("uthorization" in name for _, headers in github.requests for name in headers)


def test_a_release_that_cannot_read_tells_no_record(household, github, checkout):
    """A7, A13: its own error quotes a recipe."""
    github.push(checkout.commit({"backend/platform_app/readings.py": lambda text: text.replace(
        "async def _recipes(get, _):\n", "async def _recipes(get, _):\n    int((await get('/api/recipes'))['recipes'][0]['title'])\n")},
        base=checkout.first))
    assert household.night()["outcome"] == "failed" and "ValueError" in household.said
    assert "Soup" not in household.said and "Soup" not in json.dumps(household.state())


def test_no_request_holds_a_login_or_a_name(github, home, newer):
    """A13, A50, S13: with logins in every place where Git and the requests could find one."""
    user = Path(home.env["HOME"])
    host = github.url.split("/")[2]
    (user / ".netrc").write_text("machine 127.0.0.1 login alice password hunter2\n")
    (user / ".netrc").chmod(0o600)
    (user / ".gitconfig").write_text(f'[http]\n extraHeader = "Authorization: Basic hunter2"\n[credential]\n helper = "!echo username=alice; echo password=hunter2; #"\n[user]\n name = alice\n[http "http://{host}"]\n extraHeader = "X: hunter2"\n')
    github.push(newer)
    home.run()
    assert home.night()["outcome"] == "installed"
    assert len(github.requests) > 5
    for path, headers in github.requests:
        sent = json.dumps([path, headers])
        assert "uthorization" not in sent and not any(word in sent for word in ("hunter2", "alice", "Soup", str(home.home), os.environ.get("USER", "nobody-here")))
    found = home.home / "nightly/checkout"
    logs = "".join(path.read_text(errors="replace") for path in (home.home / "run").iterdir() if path.is_file())
    said = home.said + logs + subprocess.run(["grep", "-rl", "-e", home.token, "-e", "Soup", found], capture_output=True, text=True).stdout
    assert not any(word in said for word in (home.token, "Soup", "alice", CODE, PASSWORD, "hunter2"))


# --- Whether somebody cooks --------------------------------------------------------------------

def test_another_order_reads_the_same(tmp_path, monkeypatch):
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path) as platform:
        fixtures.linked_recipes(platform.register())
    before = readings.read(path)

    async def backwards(get, days, read=readings.PARTS["recipes"].read):
        return (await read(get, days))[::-1]
    monkeypatch.setitem(readings.PARTS, "recipes", readings.Part(1, backwards))
    assert readings.read(path) == before


PLAN = ("INSERT INTO planned_meals(id, household_id, version, created_by, created_at, planned_on, slot, position, kind, recipe_id, scale) "
        "SELECT :id, household_id, 1, id, :now, :day, 'dinner', 0, 'cook', :recipe, '1' FROM users WHERE username = 'bob'")


def test_each_part_is_read_for_each_household(tmp_path):
    """A7: two households with some of everything, and then one more change."""
    path = tmp_path / "platform.sqlite"

    def read():
        copy = tmp_path / "copy.sqlite"
        copy.unlink(missing_ok=True)
        compare.snapshot(path, copy)
        return dict(readings.read(copy))
    with fixtures.installation(path) as platform:
        alice, bob = platform.register(), platform.register("bob")
        for client in (alice, bob):
            soup = fixtures.recipe(client)
            fixtures.stock(client)
            fixtures.cook_session(client, [fixtures.dish_of(soup, id="1")])
        with platform.app.state.engine.begin() as db:
            for day in ("2026-01-01", "2026-12-28"):  # Further apart than one page of the plan.
                db.execute(text(PLAN), {"id": day, "day": day, "recipe": soup["id"], "now": day})
        before = read()
        assert set(before) == {"households/1/all", *(f"{part}/1/{number}" for part in readings.PARTS for number in (1, 2))}
        counts = {name: found.split()[0] for name, found in before.items()}
        assert counts["households/1/all"] == "2" and {counts[f"recipes/1/{n}"] for n in (1, 2)} == {"1"}
        assert {counts["plans/1/1"], counts["plans/1/2"]} == {"0", "2"} and counts["cooks/1/1"] == counts["cooks/1/2"] == "1"
        assert read() == before  # Signing in or the time changes nothing.
        fixtures.stock(alice, operation="again", version=1, amount="5")
        changed = {name for name, found in read().items() if found != before[name]}
        assert len(changed) == 1 and changed.pop().startswith("stock/1/")


NOW = datetime(2026, 12, 28, 9, tzinfo=timezone.utc)


def ago(**time):
    return (NOW - timedelta(**time)).isoformat()


@pytest.mark.parametrize("state, touched, timer, deadline, cooks", [
    ("active", ago(hours=2, minutes=59), None, None, True), ("active", ago(hours=3), None, None, False),
    ("active", ago(days=20), None, None, False), ("completed", ago(minutes=5), None, None, False),
    ("active", ago(days=1), "running", ago(hours=-9), True), ("active", ago(days=1), "running", ago(hours=2), True),
    ("active", ago(days=20), "running", ago(days=20), False), ("active", ago(days=1), "acknowledged", ago(minutes=1), False),
    ("abandoned", ago(days=1), "running", ago(hours=-9), False)])
def test_what_counts_as_cooking(tmp_path, state, touched, timer, deadline, cooks):
    """A5, A28."""
    db = sqlite3.connect(tmp_path / "x.sqlite")
    db.execute("CREATE TABLE cook_sessions (id, state, touched_at)")
    db.execute("CREATE TABLE cook_session_timers (cook_session_id, state, deadline_at)")
    db.execute("INSERT INTO cook_sessions VALUES ('a', ?, ?)", (state, touched))
    if timer:
        db.execute("INSERT INTO cook_session_timers VALUES ('a', ?, ?)", (timer, deadline))
    assert bool(cook_sessions.somebody_cooks(db, NOW, timedelta(hours=3))) == cooks
    db.close()


COOK = ("INSERT INTO cook_sessions SELECT 'cook', households.id, users.id, '{0}', '{0}', 'active', 1, 1, NULL, 'self_paced', "
        "'{{}}' FROM households JOIN users")


def test_a_cook_holds_the_night_up(household, github, newer):
    """A5, A24: and the same night goes on once nobody cooks."""
    github.push(newer)
    household.sql(COOK.format(datetime.now(timezone.utc).isoformat()))
    found = household.night()
    assert (found["state"], found["outcome"]) == ("later", "cooking") and "a cook was used" in found["message"]
    assert "somebody cooks" in household.told()["last_night"] and "tried again at" in household.told()["last_night"]
    assert not household.tested() and household.health()["build"] == household.checkout.first
    household.sql("DELETE FROM cook_sessions")
    assert household.night()["outcome"] == "installed"
    household.kept(newer)


# --- A whole night ----------------------------------------------------------------------------------

@pytest.mark.long
def test_the_household_has_it_the_next_morning(home, github, newer):
    """A2, A12, A39, S19: started by what Windows started, as it happens at home."""
    github.push(newer)
    home.set(**home.nightly)
    process = home.run()
    before = {table: rows(home.database(), table) for table in ("recipes", "revisions", "users", "sessions")}
    until(lambda: (home.home / "run/nightly.json").exists() and home.state()["state"] == "ended", 120, "the end of the night")
    found = home.status(code=0)
    assert found["release"] == newer and found["last_night"].endswith(f"release {newer} was installed")
    assert found["nightly"].startswith("on, each night at ")
    home.kept(newer)  # With the session from before.
    assert {table: rows(home.database(), table) for table in before} == before
    supervised = until(lambda: json.loads((home.home / "run/supervisor.json").read_text())["release"] == newer)
    assert supervised and process.poll() is None
    asked = len(github.requests)
    home.do("stop", "--all")
    home.close()
    (home.home / "run/stopped").unlink()
    home.run()
    assert not nights.runs(home.installation) and home.state()["starts"] == 1  # The night is over.
    assert len(github.requests) == asked and len(home.tested()) == 1
    assert {table: rows(home.database(), table) for table in before} == before


def test_without_the_setting_nothing_happens(home, github, newer):
    """A1: with the operator file from before."""
    github.push(newer)
    assert not set(NIGHTLY) & set(home.settings)
    asked = len(github.requests)
    home.run()
    until(lambda: (home.home / "run/backup.json").exists() and not home.pids("backup"), message="the daily backup")
    assert home.status(code=0).keys().isdisjoint({"nightly", "last_night", "copies", "update_waits"})
    names = {path.name for path in (home.home / "run").iterdir()}
    assert not {name for name in names if "night" in name or name.startswith("copies")} and not (home.home / "nightly").exists()
    assert len(github.requests) == asked and home.health()["build"] == home.checkout.first


def test_a_night_does_not_begin_with_the_switch_off(household, github, newer):
    github.push(newer)
    household.set_night(STOCKPOT_NIGHTLY="off")
    subprocess.run(household.night_command, env=household.env, check=True, cwd="/")
    assert not (household.home / "run/nightly.json").exists()


def during(commit_files, *lines):
    """Lets the tests of a commit do something to the household meanwhile."""
    return {**commit_files, "frontend/during-tests": "\n".join(("set -e", *lines)) + "\n"}


OTHER = {"frontend/page": "another page\n"}


def test_a_night_that_is_turned_off_does_not_switch(household, github, checkout):
    """A14."""
    commit = checkout.commit(during(OTHER, f"sed -i s/NIGHTLY=on/NIGHTLY=off/ '{household.night_file}'"), base=checkout.first)
    github.push(commit)
    assert household.night()["outcome"] == "turned_off" and len(household.tested()) == 1
    household.kept(checkout.first)


@pytest.mark.long
def test_everything_works_during_the_tests(household, github, checkout):
    """A31, A32, A33."""
    script = household.home / "platform.sh"
    port = household.port
    commit = checkout.commit(during(
        OTHER, f"curl -fsS http://127.0.0.1:{port}/api/health > '{household.base}/health'",
        *(f"'{script}' '{household.file}' {command} > '{household.base}/{command}'" for command in ("backup", "stop", "start", "status"))),
        base=checkout.first)
    github.push(commit)
    assert household.night()["outcome"] == "installed", household.said + (household.home / "run/night-tests.log").read_text()
    assert checkout.first in (household.base / "health").read_text() and "app: running" in (household.base / "status").read_text()
    _, api, web = household.tested()[0].split()
    assert len({api, web, "8019", "5179", str(port)}) == 5
    assert not processes.running(household.home, webkit.ROLE)
    household.kept(commit)


def test_a_cook_that_starts_during_the_tests_is_left_alone(household, github, checkout):
    """A27."""
    statement = COOK.format(datetime.now(timezone.utc).isoformat()).replace('"', '\\"')
    commit = checkout.commit(during(OTHER, f"python3 -c \"import sqlite3; db = sqlite3.connect('{household.database()}'); "
                                           f"db.execute(\\\"\\\"\\\"{statement}\\\"\\\"\\\"); db.commit()\""), base=checkout.first)
    github.push(commit)
    app, = household.pids("app")
    assert (found := household.night())["outcome"] == "cooking" and found["state"] == "later"
    assert household.pids("app") == [app]
    household.sql("DELETE FROM cook_sessions")
    assert household.night()["outcome"] == "installed" and len(household.tested()) == 1  # The tests do not run twice.


@pytest.mark.long
@pytest.mark.parametrize("phase", ["build", "wait for a backup"])
def test_a_cook_that_starts_later_is_left_alone(here, household, github, checkout, monkeypatch, phase):
    """A27."""
    slow = github.push(checkout.commit({"frontend/slow-node": ""} if phase == "build" else OTHER, base=checkout.first))
    app_, = household.pids("app")

    def cook():
        household.sql(COOK.format(datetime.now(timezone.utc).isoformat()))
    if phase == "build":
        def start_and_go_on():
            sleeper = household.home / "releases" / slow / "frontend/sleeper"
            asleep = int(until(lambda: sleeper.exists() and sleeper.read_text(), 120))
            cook()
            os.kill(asleep, signal.SIGTERM)
        Thread(target=start_and_go_on, daemon=True).start()
    else:
        monkeypatch.setattr(change, "_let_backup_finish", lambda _: cook())
    assert here()["outcome"] == "cooking"
    assert household.pids("app") == [app_] and household.health()["build"] == checkout.first


def test_the_last_half_hour_promises_no_other_try(here, household, github, newer, monkeypatch):
    """A12."""
    github.push(newer)
    household.sql(COOK.format(datetime.now(timezone.utc).isoformat()))
    monkeypatch.setattr(nights, "wall", lambda: datetime.now() + timedelta(hours=2, minutes=30))
    found = here()
    assert (found["state"], found["outcome"], found["next"]) == ("ended", "cooking", None) and "The night is over" in found["message"]


def test_an_app_that_is_stopped_stays_so(here, household, github, newer, monkeypatch):
    """A29."""
    github.push(newer)
    household.do("stop")
    assert household.night()["outcome"] == "stopped"
    assert household.record()["pairs"][-1]["release"] == household.checkout.first and not household.pids("app")
    household.do("start")
    pid, = household.pids("app")
    monkeypatch.setattr(nightly, "START_SECONDS", 0)
    os.kill(pid, signal.SIGSTOP)
    assert here()["outcome"] == "down"
    os.kill(pid, signal.SIGCONT)
    assert household.pids("app") == [pid]


def test_too_little_room_builds_nothing(here, household, github, newer, monkeypatch):
    """A24, A30."""
    github.push(newer)
    monkeypatch.setattr(nightly, "ROOM", 10**18)
    assert (found := here())["outcome"] == "no_room" and "begun" not in found
    assert "is free in" in household.told()["last_night"]
    assert [path.name for path in (household.home / "releases").iterdir()] == [household.checkout.first]


# --- What the commit is blamed for --------------------------------------------------------------------

def test_a_failed_test_ends_the_night(household, github, checkout, then):
    """A6, A8."""
    bad = github.push(checkout.commit({**OTHER, "frontend/failing-test": ""}, base=checkout.first))
    found = household.night()
    assert (found["state"], found["outcome"]) == ("ended", "failed") and bad in found["message"]
    household.kept(checkout.first)
    assert household.night(again=True)["outcome"] == "failed" and len(household.tested()) == 1
    assert bad in household.told()["last_night"]
    good = github.push(checkout.commit({"frontend/page": "fixed\n", "frontend/failing-test": ""}))
    checkout.git("rm", "-q", "frontend/failing-test")
    good = github.push(checkout.commit({"frontend/page": "fixed\n"}))
    assert household.night(again=True)["outcome"] == "installed"
    household.kept(good)


@pytest.mark.parametrize("missing", ["webkit", "npm"])
def test_a_missing_program_blames_no_commit(household, github, checkout, missing):
    """A6, A24: also not after many nights."""
    github.push(checkout.commit(OTHER, base=checkout.first))
    node = household.base / "bin/node"
    works = node.read_text()
    if missing == "webkit":
        node.write_text(works.replace("test ! -e no-webkit", "false"))
        assert node.read_text() != works
    else:
        household.set_night(STOCKPOT_NIGHTLY_PATH="/nowhere")
        household.env["PATH"] = "/usr/bin:/bin"
    for number in range(nightly.MOST_NIGHTS + 1):
        assert household.night(again=number > 0)["outcome"] == ("no_browser" if missing == "webkit" else "no_tools")
    assert ("WebKit does not start" if missing == "webkit" else "npm") in household.told()["last_night"]
    household.kept(checkout.first)
    node.write_text(works)
    household.set_night(STOCKPOT_NIGHTLY_PATH=str(household.base / "bin"))
    assert household.night(again=True)["outcome"] == "installed"


@pytest.mark.parametrize("limit", [("MINUTES", 0.02), ("MOST_MEMORY", 1000)], ids=["time", "memory"])
def test_a_limit_ends_the_tests(here, household, github, checkout, monkeypatch, limit):
    """A6, A23, A33: and the commit gets three nights."""
    github.push(checkout.commit({**OTHER, "frontend/slow-tests": ""}, base=checkout.first))
    original = webkit._go

    def only_the_tests(installation, command, *rest):
        with monkeypatch.context() as patch:
            if "test:e2e:webkit" in command:
                patch.setattr(webkit, *limit)
                rest = (rest[0], webkit.MINUTES * 60, *rest[2:])
            return original(installation, command, *rest)
    monkeypatch.setattr(webkit, "_go", only_the_tests)
    for number in range(nightly.MOST_NIGHTS):
        assert here()["outcome"] == "over_limit"
        sleeper = household.base / "tested.sleeper"
        assert not processes.running(household.home, webkit.ROLE) and not (sleeper.exists() and alive(int(sleeper.read_text())))
        household.tomorrow()
    count = len(household.tested())
    assert (found := here())["outcome"] == "failed" and "3 nights" in found["message"] and len(household.tested()) == count
    household.kept(checkout.first)


def reads_wrongly(when):
    """A release that leaves a recipe out. `copy.sqlite` is what it is tried on, and `read.sqlite` what it is compared on
    after the switch."""
    return {"backend/platform_app/readings.py": lambda text: text.replace(
        '    app = create_app(path)\n',
        f'    if path.name == "{when}":\n        PARTS["recipes"] = Part(1, _nothing)\n    app = create_app(path)\n').replace(
        "PARTS = {", "async def _nothing(get, _):\n    return []\n\n\nPARTS = {")}


@pytest.mark.long
@pytest.mark.parametrize("when", ["copy.sqlite", "read.sqlite"], ids=["before the switch", "after it"])
def test_a_release_that_reads_wrongly_goes(household, github, checkout, when):
    """A7."""
    bad = github.push(checkout.commit(reads_wrongly(when), base=checkout.first))
    before = rows(household.database(), "revisions")
    found = household.night()
    assert (found["state"], found["outcome"]) == ("ended", "failed"), household.said
    assert "recipes" in found["message"] and "Soup" not in found["message"]
    assert household.said.count("-- switching") == (when == "read.sqlite")
    household.kept(checkout.first)
    assert rows(household.database(), "revisions") == before
    assert household.night(again=True)["outcome"] == "failed" and bad in household.told()["last_night"]


def test_the_routes_themselves_are_read(household, github, checkout):
    """A7: a route that fails is a wrong reading."""
    bad = checkout.commit({"backend/platform_app/shopping.py": lambda text: text.replace(
        "    def shopping_list(actor=Depends(authenticate)):\n",
        "    def shopping_list(actor=Depends(authenticate)):\n        raise RuntimeError('broken')\n")}, base=checkout.first)
    github.push(bad)
    assert (found := household.night())["outcome"] == "failed" and "cannot read" in found["message"]
    household.kept(checkout.first)


def fails_live(checkout, also=""):
    """Passes its trial and then does not start. Only the real app gets a registration code."""
    return checkout.commit({"backend/platform_app/main.py": lambda text: text.replace(
        "def from_environment():\n", "def from_environment():\n    if os.environ.get('STOCKPOT_PLATFORM_REGISTRATION_CODE'):\n"
        f"{also}        raise SystemExit(9)\n")}, base=checkout.first)


@pytest.mark.long
def test_no_answer_after_the_switch(household, github, checkout):
    """A8, A25."""
    bad = github.push(fails_live(checkout))
    assert household.night()["outcome"] == "failed"
    household.kept(checkout.first)
    assert bad in nights.refused(household.installation)


@pytest.mark.long
def test_a_broken_way_back_blames_nobody(household, github, checkout):
    """A25: the release from before does not answer either."""
    complete, ruined = household.home / "releases" / checkout.first / "complete.json", household.home / "ruined"
    bad = github.push(fails_live(checkout, f"        os.path.exists({str(ruined)!r}) or os.rename({str(complete)!r}, {str(ruined)!r})\n"))
    assert household.night()["outcome"] == "broken"
    assert bad not in nights.refused(household.installation)
    ruined.rename(complete)


@pytest.mark.long
@pytest.mark.parametrize("fault", ["full disk after the switch", "nothing starts", "killed while it reads", "no room"])
def test_a_fault_of_the_pc_blames_no_commit(here, household, github, newer, monkeypatch, fault):
    """A24, A25."""
    github.push(newer)

    def fails(problem):
        def fail(*_):
            raise problem
        return fail
    with monkeypatch.context() as patch:
        if fault == "full disk after the switch":
            patch.setattr(compare, "snapshot", fails(sqlite3.OperationalError("database or disk is full")))
        elif fault == "nothing starts":
            patch.setattr(app, "try_out", fails(Problem("it did not answer")))
        elif fault == "killed while it reads":
            patch.setattr(compare, "admin", lambda *_, **__: (137, {}))
        else:
            patch.setattr(app, "try_out", fails(Unfit("it did not answer")))
            patch.setattr(nights, "LITTLE_ROOM", 10**18)
        found = here()
    assert (found["state"], found["outcome"]) == ("later", "no_room" if fault == "no room" else "not_done"), found
    assert not nights.refused(household.installation)
    household.kept(household.checkout.first)
    assert household.night()["outcome"] == "installed"
    household.kept(newer)


def test_a_way_back_that_was_cut_off_is_judged_later(here, household, github, newer, monkeypatch):
    """A25, A26: a kill came before the release from before could answer."""
    github.push(newer)
    nights.refuse(household.installation, newer, "it did not answer", open=True)
    assert here()["outcome"] == "failed" and not nights.is_open(household.installation)
    (household.home / "run/refused.json").unlink()
    nights.refuse(household.installation, newer, "it did not answer", open=True)
    household.tomorrow()
    monkeypatch.setattr(nightly, "START_SECONDS", 0)
    pid, = household.pids("app")
    os.kill(pid, signal.SIGSTOP)
    assert here()["outcome"] == "down" and not nights.refused(household.installation)
    os.kill(pid, signal.SIGCONT)


def test_a_build_that_fails_gets_three_nights(household, github, checkout):
    """A23."""
    github.push(checkout.commit({**OTHER, "backend/uv.lock": "", "frontend/broken-npm": ""}, base=checkout.first))
    for number in range(nightly.MOST_NIGHTS):
        assert household.night(again=number > 0)["outcome"] == "not_done"
    assert household.night(again=True)["outcome"] == "failed"


# --- With commands by hand -----------------------------------------------------------------------------

def by_hand(household, *command):
    return f"'{household.home}/platform.sh' '{household.file}' {' '.join(map(str, command))}"


@pytest.mark.long
def test_an_update_by_hand_during_the_tests_wins(household, github, checkout, newer):
    """A11, A38."""
    commit = checkout.commit(during(OTHER, by_hand(household, "update", "--checkout", checkout.path, "--commit", newer)), base=checkout.first)
    github.push(commit)
    assert household.night()["outcome"] == "by_hand"
    household.kept(newer)


@pytest.mark.long
def test_a_rollback_by_hand_during_the_tests_wins(household, github, checkout, newer):
    """A11, A38."""
    household.update(newer)
    commit = github.push(checkout.commit(during(OTHER, by_hand(household, "rollback")), base=newer))
    assert household.night()["outcome"] == "by_hand"
    household.kept(checkout.first)
    assert household.night(again=True)["outcome"] == "installed" and household.health()["build"] == commit


@pytest.mark.long
def test_a_restore_by_hand_during_the_tests_wins(household, github, checkout):
    """A11, A38."""
    archive = household.do("backup")["archive"]
    commands = (("stop",), ("restore", "--archive", archive), ("start",))
    commit = checkout.commit(during(OTHER, *(by_hand(household, *command) for command in commands)), base=checkout.first)
    github.push(commit)
    assert household.night()["outcome"] == "by_hand"
    household.up(checkout.first)
    household.token = household.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})["token"]
    household.kept(checkout.first)


@pytest.mark.long
def test_a_rollback_stays(household, github, checkout, newer, docs):
    """A11, A22: what `rollback` left does not come back by itself."""
    github.push(newer)
    assert household.night()["outcome"] == "installed"
    assert household.do("rollback")["release"] == checkout.first
    assert household.night(again=True)["outcome"] == "failed" and "rollback left it" in household.told()["last_night"]
    checkout.git("checkout", "-q", "--detach", newer)
    github.push(docs(), ci=None)
    assert household.night(again=True)["outcome"] == "failed"
    household.kept(checkout.first)
    later = github.push(checkout.commit({"frontend/page": "third\n"}))
    assert household.night(again=True)["outcome"] == "installed"
    household.kept(later)


@pytest.mark.long
def test_a_branch_that_was_left_does_not_come_back_through_main(household, github, checkout):
    """A22: the night's checkout has only main, so the release itself has to tell its code."""
    branch = checkout.commit({"frontend/page": "of a branch\n"}, base=checkout.first)
    household.update(branch)
    household.do("rollback")
    github.push(checkout.commit({"frontend/page": "of a branch\n", "docs/a.md": "squashed\n"}, base=checkout.first))
    assert household.night()["outcome"] == "failed" and "rollback left it" in household.told()["last_night"]
    household.kept(checkout.first)


@pytest.fixture
def three(home, checkout, newer):
    """Three releases in turn, with the last in use and everything stopped."""
    third = checkout.commit({"frontend/page": "third page\n"}, base=newer)
    home.run()
    home.update(newer)
    home.update(third)
    home.do("stop")
    return home, newer, third


@pytest.mark.long
@pytest.mark.parametrize("then_do", ["restore", "rollback", "update", "migrate"])
def test_a_rollback_while_stopped_stays_after_the_next_command(three, checkout, then_do):
    """A22: the next start confirms the rollback, and another command can come before that."""
    home, second, third = three
    archive = home.do("backup")["archive"]
    home.do("rollback")
    assert set(nights.refused(home.installation)) == {third}
    fourth = checkout.commit({"frontend/page": "fourth page\n"}, base=third)
    home.do(*{"restore": ("restore", "--archive", archive), "rollback": ("rollback",), "migrate": ("migrate",),
              "update": ("update", "--checkout", checkout.path, "--commit", fourth)}[then_do])
    home.do("start")
    home.settled()
    assert set(nights.refused(home.installation)) == ({second, third} if then_do == "rollback" else {third})


@pytest.mark.long
def test_a_rollback_that_goes_back_does_no_harm_later(household, github, checkout, then):
    """A22, A25: the release before it does not answer, so the one in use stays. Its code can come again."""
    ruined = household.home / "ruined"
    broken_ = checkout.commit({"backend/platform_app/main.py": lambda text: text.replace(
        "def from_environment():\n", "def from_environment():\n    if os.environ.get('STOCKPOT_PLATFORM_REGISTRATION_CODE') and "
        f"os.path.exists({str(ruined)!r}):\n        raise SystemExit(9)\n")}, base=checkout.first)
    household.update(broken_)
    good = then({"frontend/page": "good\n"}, base=checkout.first)
    household.update(good)
    ruined.touch()
    household.do("rollback", code=1)
    household.kept(good)
    other = then({"frontend/page": "other\n"})
    github.push(other)
    assert household.night()["outcome"] == "installed"
    github.push(then({"frontend/page": "good\n"}))
    assert household.night(again=True)["outcome"] == "installed", household.state()


def test_what_a_refusal_turns_into(home):
    """A8, A25: a doubt never weakens what is known, and going on from a release takes back only a rollback."""
    here = home.installation
    nights.refuse(here, "a", "a test failed")
    nights.refuse(here, "a", "it did not answer", open=True)
    nights.refuse(here, "b", "it did not answer", open=True)
    nights.refuse(here, "b", nights.LEFT)
    nights.refuse(here, "c", "it did not answer", open=True)
    nights.judge(here, answers=False)
    assert set(nights.refused(here)) == {"a", "b"}
    nights.allow(here, "a")
    nights.allow(here, "b")
    assert set(nights.refused(here)) == {"a"}


@pytest.mark.parametrize("fault", ["cannot be written", "cannot be read"])
def test_a_rollback_that_cannot_note_what_it_leaves_changes_nothing(household, checkout, newer, monkeypatch, fault):
    household.update(newer)
    before = household.record()
    path = household.home / "run/refused.json"
    path.mkdir() if fault == "cannot be written" else path.write_text("{")
    household.do("rollback", code=1)
    assert household.record() == before
    household.kept(newer)


@pytest.mark.long
@pytest.mark.parametrize("bad", ["reads wrongly", "does not answer"])
def test_a_restore_after_a_cut_off_night_still_compares(household, github, checkout, night_steps, bad):
    """A26, A37: the app is stopped before anyone saw the new release work."""
    commit = github.push(checkout.commit(reads_wrongly("read.sqlite"), base=checkout.first) if bad == "reads wrongly" else fails_live(checkout))
    archive = household.do("backup")["archive"]
    done = broken_night(household, "kill", night_steps.index("waiting") + 1)
    assert "breaking at waiting" in done.stderr
    household.close()
    household.do("stop")
    household.do("restore", "--archive", archive)
    (household.home / "run/stopped").unlink()
    household.run(up=False)
    until(lambda: household.record()["pairs"][-1]["release"] == checkout.first, 150, "the way back")
    household.up(checkout.first)
    assert commit in nights.refused(household.installation)
    assert "is kept" in household.record()["note"]


@pytest.mark.long
def test_a_damaged_list_of_refusals_does_not_stop_the_way_back(household, checkout, github, night_steps):
    """A37: an app that answers matters more than what the next night knows."""
    github.push(checkout.commit(reads_wrongly("read.sqlite"), base=checkout.first))
    done = broken_night(household, "kill", night_steps.index("waiting") + 1)
    assert "breaking at waiting" in done.stderr
    household.close()
    (household.home / "run/refused.json").write_text("{")
    household.run(up=False)
    until(lambda: "before" not in household.record(), 150, "the way back")
    household.up(checkout.first)
    assert household.record()["pairs"][-1]["release"] == checkout.first


@pytest.mark.long
def test_a_rollback_that_was_killed_stays_too(household, github, checkout, newer):
    """A22, A26: killed before it confirmed, so the next start does that."""
    github.push(newer)
    assert household.night()["outcome"] == "installed"
    number = ROLLBACK_STEPS.index("confirming") + 1
    done = subprocess.run([sys.executable, str(BACKEND / "tests/household_break.py"), "kill", str(number), str(household.file), "rollback"],
                          cwd=household.home / "releases" / newer / "backend", env=household.env, stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, timeout=240)
    assert "breaking at confirming" in done.stderr, done.stderr
    household.close()
    household.run()
    household.settled()
    assert household.night(again=True)["outcome"] == "failed"
    household.kept(checkout.first)


@pytest.mark.long
def test_commands_during_the_update_of_a_night(household, github, checkout):
    """A11: the night has the lock, so each of them says so and changes nothing."""
    slow = checkout.commit({"frontend/slow-node": ""}, base=checkout.first)
    github.push(slow)
    night = subprocess.Popen(household.night_command, env=household.env, cwd="/", stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sleeper = household.home / "releases" / slow / "frontend/sleeper"
    asleep = int(until(lambda: sleeper.exists() and sleeper.read_text()))
    before = household.record()
    archive = household.do("backup")["archive"]
    for command in (("update", "--checkout", checkout.path, "--commit", slow), ("restore", "--archive", archive), ("stop",)):
        done = household.try_to(*command)
        assert done.returncode == IN_USE and "another command is running" in done.stderr
    assert household.record() == before
    os.kill(asleep, signal.SIGTERM)  # The build goes on.
    assert night.wait(120) == 0
    household.kept(slow)


@pytest.mark.long
def test_stopping_everything_ends_an_update_of_the_night(household, github, checkout):
    """A34: also while the night has the lock."""
    slow = github.push(checkout.commit({"frontend/slow-node": ""}, base=checkout.first))
    night = processes.start_alone(household.home, "night", household.night_command, environment=household.env, log=subprocess.DEVNULL)
    sleeper = household.home / "releases" / slow / "frontend/sleeper"
    asleep = int(until(lambda: sleeper.exists() and sleeper.read_text()))
    household.do("stop", "--all")
    assert night.wait(10) and not household.state()["begun"]["nights"]
    assert not alive(asleep) and not processes.running(household.home, "night", "task", "app")
    assert "was cut off" in household.told()["last_night"]
    (household.home / "run/stopped").unlink()
    household.run()
    household.kept(checkout.first)


@pytest.mark.long
def test_stopping_everything_ends_the_night(home, github, checkout):
    """A33, A34, A46."""
    commit = github.push(checkout.commit({**OTHER, "frontend/slow-tests": ""}, base=checkout.first))
    home.set(**home.nightly)
    home.run()
    sleeper = home.base / "tested.sleeper"
    asleep = int(until(lambda: sleeper.exists() and sleeper.read_text(), 120, "the tests"))
    assert home.state()["state"] == "running" and commit in home.status()["last_night"] and "cut off" not in home.status()["last_night"]
    home.do("stop", "--all")
    until(lambda: not alive(asleep), message="the tests to end")
    assert not processes.running(home.home, "night", webkit.ROLE) and holder(home.home / "run/night.lock") is None
    assert "was cut off" in home.status()["last_night"]
    # The next boot goes on with the same night.
    (home.home / "run/stopped").unlink()
    sleeper.unlink()
    home.run()
    asleep = int(until(lambda: sleeper.exists() and sleeper.read_text(), 120, "the tests again"))
    pid = holder(home.home / "run/night.lock")
    os.kill(pid, signal.SIGKILL)
    until(lambda: not alive(asleep) and not processes.running(home.home, webkit.ROLE), message="the tests to end with it")


# --- Cut off ------------------------------------------------------------------------------------------------

def broken_night(household, how, number):
    """Break off a night at one of its steps, as in H03."""
    release = household.home / "releases" / household.record()["pairs"][-1]["release"]
    return subprocess.run([sys.executable, str(BACKEND / "tests/household_break.py"), how, str(number), str(household.night_file), "night"],
                          cwd=release / "backend", env=household.env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=240)


@pytest.fixture(scope="session")
def night_steps(start, checkout, newer, tmp_path_factory):
    """The names of all steps of a night that installs a commit."""
    folder = tmp_path_factory.mktemp("h10-steps")
    github = FakeGitHub(folder / "github", checkout)
    made = Sleeper(folder / "place", checkout, github, start[1]["token"])
    try:
        github.push(checkout.first)
        github.push(newer)
        shutil.copytree(start[0] / "installed/stockpot", made.home, symlinks=True)
        made.run()
        done = broken_night(made, "list", 0)
        assert done.returncode == 0 and made.state()["outcome"] == "installed", done.stderr
        return done.stdout.splitlines()
    finally:
        made.close()
        github.close()


PARTS = 5


@pytest.mark.long
@pytest.mark.parametrize("part", range(PARTS))
def test_a_kill_at_any_step_of_a_night(household, github, checkout, night_steps, part):
    """A10, A26, A37: a kill of everything, as when the power goes, and then the boot command and the same night again."""
    assert {"commit", "running", "release", "stopping", "migrating", "switching", "comparing", "confirming"} <= set(night_steps)
    for number in range(part + 1, len(night_steps) + 1, PARTS):
        name = night_steps[number - 1]
        old = household.record()["pairs"][-1]["release"]
        target = github.push(checkout.commit({"frontend/page": f"{part} {number}\n"}, base=old))
        done = broken_night(household, "kill", number)
        assert f"breaking at {name}" in done.stderr and done.returncode == -signal.SIGKILL, (name, done.stderr)
        household.close()
        household.run()
        household.settled(message=f"the change to be settled after {name}")
        household.kept(household.record()["pairs"][-1]["release"])
        assert household.night()["outcome"] == "installed", (name, household.said)
        household.kept(target)
        assert not [path for path in (household.home / "data").glob(".trial-*")], name
        household.tomorrow()


@pytest.mark.long
@pytest.mark.parametrize("bad", ["reads wrongly", "does not answer"])
def test_a_kill_after_the_switch_to_a_bad_release(household, github, checkout, night_steps, bad):
    """A26, A37: the next start compares too, and notes what it went back from."""
    commit = github.push(checkout.commit(reads_wrongly("read.sqlite"), base=checkout.first) if bad == "reads wrongly" else fails_live(checkout))
    waiting = night_steps.index("waiting") + 1
    done = broken_night(household, "kill", waiting)
    assert "breaking at waiting" in done.stderr and household.record()["pairs"][-1]["release"] == commit
    household.close()
    household.run(up=False)
    until(lambda: household.record()["pairs"][-1]["release"] == checkout.first, 150, "the way back")
    household.kept(checkout.first)
    assert commit in nights.refused(household.installation)
    assert household.night()["outcome"] == "failed" and len(household.tested()) == 1


@pytest.mark.long
def test_what_is_saved_during_the_switch_counts(here, household, github, newer, monkeypatch):
    """A36."""
    github.push(newer)
    snapshot = compare.snapshot

    def save_first(database, copy):
        household.save_recipe(household.token, "Bread")
        snapshot(database, copy)
        household.save_recipe(household.token, "Cake")
    monkeypatch.setattr(compare, "snapshot", save_first)
    assert here()["outcome"] == "installed"
    household.kept(newer)
    assert household.titles(household.token) == ["Bread", "Cake", "Soup"]


@pytest.mark.long
def test_an_update_by_hand_compares_nothing(household, checkout):
    """It can be the way out of a wrong reading."""
    commit = checkout.commit(reads_wrongly("read.sqlite"), base=checkout.first)
    assert household.update(commit)["release"] == commit
    household.do("rollback")
    household.kept(checkout.first)


def test_a_part_of_another_version_is_not_compared():
    before = {"households/1/all": "1", "recipes/1/1": "2 a", "stock/1/1": "1 b"}
    changed = {"households/1/all": "1", "recipes/2/1": "9 z", "stock/1/1": "1 b"}
    assert compare.difference(before, changed) is None
    assert "stock" in compare.difference(before, {**changed, "stock/1/1": "0 c"})
    assert "households" in compare.difference(before, {**before, "households/1/all": "2"})
    assert compare.difference(before, None) and compare.difference(before, {"other/1/1": "1 a"})


# --- An update that waits ------------------------------------------------------------------------------------

@pytest.mark.long
def test_an_update_that_waits_is_named_until_it_is_there(household, github, checkout, newer):
    """A4, A20, A48, A59."""
    github.push(newer)
    waiting = github.push(checkout.next_version(newer))
    assert household.night()["outcome"] == "installed"
    told = household.told()
    assert told["release"] == newer and waiting in told["update_waits"] and "by hand" in told["update_waits"]
    github.marks.clear()
    assert household.night(again=True)["outcome"] == "waits" and waiting in household.told()["last_night"]
    github.answers = False
    assert household.night(again=True)["outcome"] == "no_answer"
    assert waiting in household.told()["update_waits"]
    household.do("update", "--checkout", checkout.path, "--commit", waiting)
    assert "update_waits" not in household.told()


@pytest.mark.long
def test_a_version_that_the_files_hide_is_not_installed(here, household, github, checkout, migrated, monkeypatch):
    """A4: the copy of the database tells too."""
    github.push(migrated)
    monkeypatch.setattr(Upstream, "version", lambda *_: (4, "same"))
    assert here()["outcome"] == "failed"
    household.kept(checkout.first)


# --- The second folder ------------------------------------------------------------------------------------------

def copied(household):
    done = subprocess.run([str(household.script), str(household.night_file), "copy"], env=household.env, capture_output=True, text=True, cwd="/")
    return done.returncode


@pytest.mark.long
def test_each_backup_has_a_copy_that_restores(home):
    """A9, S20: of the daily backup, of one by hand and of an update."""
    home.set(STOCKPOT_BACKUP_COPIES=str(home.second))
    home.run()
    home.save_recipe(home.token, "Bread")
    archive = Path(home.do("backup")["archive"])
    home.update(home.checkout.commit(OTHER, base=home.checkout.first))
    until(lambda: {path.name for path in home.second.iterdir()} == {path.name for path in (home.home / "archives").iterdir()}, 90, "the copies")
    until(lambda: home.status(code=0).get("copies", "").startswith(str(home.second)))
    for path in home.second.iterdir():
        assert path.read_bytes() == (home.home / "archives" / path.name).read_bytes()
    home.do("stop")
    shutil.rmtree(home.home / "archives")
    (home.home / "archives").mkdir()
    home.save = home.do("restore", "--archive", home.second / archive.name)
    home.do("start")
    home.token = home.ask("POST", "/api/login", {"username": "alice", "password": PASSWORD})["token"]
    assert home.titles(home.token) == ["Bread", "Soup"]


@pytest.mark.parametrize("trouble, says", [("missing", "is missing"), ("read-only", "is read-only"), ("full", "is full")])
def test_a_second_folder_in_trouble_stops_nights_only(here, household, github, newer, monkeypatch, trouble, says):
    """A9, A41."""
    github.push(newer)
    if trouble == "missing":
        household.second.rmdir()
    elif trouble == "read-only":
        household.second.chmod(0o500)
    else:
        def full(installation, *_):  # As if the drive had no room. The rehearsal fills a real one.
            def put(*_):
                raise OSError(28, "No space left on device")
            with monkeypatch.context() as patch:
                patch.setattr(copies, "_put", put)
                copies.run(installation)
        monkeypatch.setattr(copies, "bring_up", full)
    assert here()["outcome"] == "no_copies"
    told = household.told()
    assert says in told["copies_problem"] and str(household.second) in told["copies_problem"]
    assert says in told["last_night"]
    assert household.status(code=0) and household.health()["build"] == household.checkout.first
    if trouble == "missing":
        assert not household.second.exists()
    else:
        household.second.chmod(0o700)
        assert not list(household.second.iterdir())


def test_no_second_folder_no_night(household, github, newer):
    """A40."""
    github.push(newer)
    household.set_night(STOCKPOT_BACKUP_COPIES=None)
    assert household.night()["outcome"] == "no_copies"
    assert "no second folder" in household.told()["nightly_problem"]
    household.kept(household.checkout.first)


def test_old_copies_are_not_enough(household, github, newer):
    """A9: without one of the last day."""
    github.push(newer)
    assert copied(household) == 0
    path = household.home / "run/copies.json"
    for archive in (household.home / "archives").glob("*.manifest.json"):
        found = json.loads(archive.read_text())
        archive.write_text(json.dumps({**found, "created_at": (datetime.now(timezone.utc) - timedelta(hours=27)).isoformat()}))
    assert household.night()["outcome"] == "no_copies" and "26 hours" in household.told()["last_night"]
    assert json.loads(path.read_text())["problem"] is None


def test_a_bad_copy_is_made_again(home):
    """A42."""
    assert copied(home) == 0
    snapshot = max(home.second.glob("*.sqlite"))
    good = snapshot.read_bytes()
    snapshot.write_bytes(b"x" * len(good))
    assert copied(home) == 0 and snapshot.read_bytes() == good
    snapshot.write_bytes(good[:100])
    (home.second / f".platform-old{copies.UNFINISHED}").write_text("half")
    assert copied(home) == 0 and snapshot.read_bytes() == good
    assert {path.name for path in home.second.iterdir()} == {path.name for path in (home.home / "archives").iterdir()}
    manifest = max(home.second.glob("*.manifest.json"))
    manifest.unlink()
    assert copied(home) == 0 and manifest.exists()


def test_a_damaged_backup_is_no_copy(home):
    """Its copy is none either, and the folder is not at fault."""
    first, *others = (home.home / "archives").glob("*.sqlite")
    for snapshot in others:
        snapshot.unlink()
        snapshot.with_name(snapshot.name.replace(".sqlite", ".manifest.json")).unlink()
    snapshot = first
    snapshot.write_bytes(b"x" * snapshot.stat().st_size)
    assert copied(home) == 0 and not list(home.second.iterdir())
    assert "newest" not in home.told()["copies"]
    snapshot.unlink()
    assert copied(home) == 0 and not list(home.second.iterdir())


@pytest.mark.long
def test_a_folder_that_never_answers_holds_nothing_up(home, monkeypatch):
    """A43: `copy` hangs, as on a drive that is gone."""
    home.set(STOCKPOT_BACKUP_COPIES=str(home.second))
    os.mkfifo(home.second / "pipe")
    source = home.home / "releases" / home.checkout.first / "backend/platform_deploy/copies.py"
    text = source.read_text()
    source.write_text(text.replace("    names = {entry.name", f"    open({str(home.second / 'pipe')!r}).read()\n    names = {{entry.name", 1))
    home.run()
    until(lambda: home.pids("copy"), message="the copying")
    until(lambda: "backup" in home.status() and home.status()["backup"].endswith(".json"), message="the daily backup")
    home.do("backup")
    path = home.home / "run/copies.json"
    noted = json.loads(path.read_text())
    path.write_text(json.dumps({**noted, "began": (datetime.now().astimezone() - timedelta(minutes=11)).isoformat()}))
    assert "does not answer" in home.status(code=0)["copies_problem"]
    home.do("stop")
    home.do("start")
    home.kept(home.checkout.first)


def test_the_same_disk_is_named(home):
    """A44."""
    assert copied(home) == 0
    assert "same file system" in home.told()["copies_note"]


# --- What status says ------------------------------------------------------------------------------------------------

def test_status_tells_why_a_night_did_nothing(household, github, checkout, then, docs):
    """A3, A12, A45, A49."""
    code = household.try_to("status").returncode
    checkout.git("checkout", "-q", "--detach", checkout.first)
    seen = {}
    for name, change_it in {
            "nothing_new": lambda: None, "not_green": lambda: github.push(then(), ci="failure"),
            "no_mark": lambda: github.push(then(), mark=None), "unfinished": lambda: github.push(then(), ci="unfinished")}.items():
        change_it()
        assert household.night(again=bool(seen))["outcome"] == name
        seen[name] = household.told()["last_night"]
    github.answers = False
    assert household.night(again=True)["outcome"] == "no_answer"
    seen["no_answer"] = household.told()["last_night"]
    assert len(set(seen.values())) == len(seen) and "does not answer" in seen["no_answer"]
    assert household.try_to("status").returncode == code == 0
    assert not household.tested()
    household.kept(checkout.first)


def test_a_night_that_did_not_take_place_is_named(home):
    """A46, A47. Nothing runs, because `supervise` would note the switch of its own operator file."""
    minute = (datetime.now() - timedelta(hours=4)).hour * 60
    home.set_night(STOCKPOT_NIGHTLY_TIME=f"{minute // 60:02}:00")
    installation = home.installation
    assert home.told()["last_night"] == "none yet"
    nights.note_switch(installation, True, minute)
    assert home.told()["last_night"] == "none yet"  # They were off until now.
    path = home.home / "run/nightly-on.json"
    path.write_text(json.dumps({"since": "2026-01-01T00:00:00", "minute": minute}))
    over = nights.last_over(datetime.now(), minute)
    assert home.told()["last_night"].startswith(f"{over}: did not take place")
    home.write_state({"night": over, "state": "running", "message": "it tests commit x"})
    assert "was cut off" in home.told()["last_night"]
    nights.note_switch(installation, False, minute)
    assert not path.exists()


def test_a_night_that_is_always_cut_off_ends(household, github, newer):
    github.push(newer)
    household.night()
    day = household.state()["night"]
    household.write_state({"night": day, "state": "running", "message": "it runs", "starts": nightly.MOST_STARTS})
    assert household.night()["outcome"] == "cut_off"


@pytest.mark.parametrize("line, says", [
    ("STOCKPOT_NIGHTLY=yes", "on or off"), ("STOCKPOT_NIGHTLY_TIME=4", "such as 04:00"), ("STOCKPOT_NIGHTLY_SOURCE=http://example.com/a/b", "repository"),
    ("STOCKPOT_NIGHTLY_PATH=bin", "absolute"), ("STOCKPOT_BACKUP_COPIES=copies", "absolute"), ("STOCKPOT_BACKUP_COPIES={home}/archives", "outside")])
def test_a_wrong_setting_is_refused(home, line, says):
    with home.file.open("a") as file:
        file.write(line.format(home=home.home) + "\n")
    assert says in home.try_to("status").stderr


def test_an_odd_file_of_the_nights_leaves_the_app_alone(home):
    for name, text in (("nightly.json", "[]"), ("nightly-on.json", '{"since": 1}'), ("copies.json", '{"folder": 3}')):
        (home.home / "run" / name).write_text(text)
    home.set(**home.nightly)
    home.run()
    until(lambda: "no night for now" in (home.home / "run/keeper.log").read_text(), message="the supervisor to say so")
    pid, = home.pids("app")
    home.do("backup")
    assert home.pids("app") == [pid] and home.health()


def test_the_supervisor_starts_one_night(home, github, newer, monkeypatch):
    """A39: it leaves one alone that runs already."""
    home.set(**home.nightly)
    started = []
    monkeypatch.setattr(processes, "start_alone", lambda *command, **_: started.append(command) or SimpleNamespace(poll=lambda: None))
    part = keeper.Nights(home.installation)
    with open(home.home / "run/night.lock", "a") as lock:
        import fcntl
        fcntl.flock(lock, fcntl.LOCK_EX)
        part.turn(True, home.installation.settings)
        assert not started
    part.next_try = 0
    part.turn(False, home.installation.settings)
    assert not started
    part.next_try = 0
    part.turn(True, home.installation.settings)
    assert len(started) == 1


@pytest.mark.docs
def test_the_guide_says_what_dylan_has_to_know():
    """A51, A52."""
    guide = (ROOT / "docs/platform/operations.md").read_text().split("\n## Update each night\n")[1].split("\n## ")[0]
    for words in ("Whoever can push to main can run any program as Dylan’s Linux user on this PC within a day, and read and change every "
                  "record and backup", "--with-deps webkit", "STOCKPOT_NIGHTLY=on", "STOCKPOT_NIGHTLY=off", "Before a rollback", "/mnt/c"):
        assert words in guide
    status = (BACKEND / "platform_deploy/status.py").read_text()
    named = {line.split("`")[1] for line in guide.splitlines() if line.startswith("| `")}
    assert named == {"nightly", "nightly_problem", "last_night", "update_waits", "copies", "copies_problem", "copies_note"}
    assert all(f'("{name}"' in status for name in named)
