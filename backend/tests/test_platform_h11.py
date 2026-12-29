"""H11: Settings says what is new and starts an update that waits. GitHub and the tests in WebKit are pretended. Linux only."""
from contextlib import closing, nullcontext, suppress
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
import re
import shutil
import signal
import sqlite3
from threading import Barrier, Thread
import time
from types import SimpleNamespace
from typing import get_args

from pydantic import TypeAdapter
import pytest

from platform_app import updates
from platform_deploy import asked, change, nightly, nights, offers, settings as operator
from platform_deploy.installation import Installation, holder, prepare
from platform_deploy.problems import Problem
from platform_deploy.upstream import Upstream
from tests import platform_fixtures as fixtures, test_platform_h10 as h10
from tests.household import BACKEND, PASSWORD, ROOT, rows, until

platform = fixtures.platform
start, checkout, newer, migrated, github, home = h10.start, h10.checkout, h10.newer, h10.migrated, h10.github, h10.home
pick, then, household, here = h10.pick, h10.then, h10.household, h10.here

OFFER, OTHER = "0f" * 16, "ab" * 16
NOTHING = {"holds_writes": False, "updated_at": "2026-12-27T03:12:00+00:00", "looks": True, "looked_at": "2026-12-28T03:00:00+00:00",
           "update": None, "running": None, "problem": None, "whats_new": None}
WAITS = {**NOTHING, "update": {"offer": OFFER, "changes_database": True, "can_install": True}}


# --- What the app says and takes ------------------------------------------------------------

@pytest.fixture
def folder(tmp_path):
    made = tmp_path / "updates"
    made.mkdir()
    return made


@pytest.fixture
def clock():
    return fixtures.Clock()


@pytest.fixture
def kept(tmp_path, folder, clock):
    """An app that an installation keeps up to date."""
    with fixtures.installation(tmp_path / "platform.sqlite", clock=clock, updates_folder=folder) as made:
        tell(folder, WAITS)
        yield made


def tell(folder, values):
    (folder / "shown.json").write_text(json.dumps(values))


def ask(client, key="ask", offer=OFFER, digest=None, **more):
    return client.post("/api/updates", json={"operation_id": key, "offer": offer, "cooks_digest": digest, **more})


def refused(response, status=409):
    assert response.status_code == status, response.text
    return response.json()["detail"]


def left(folder):
    path = folder / "request.json"
    return json.loads(path.read_text()) if path.exists() else None


FIELDS = {"managed", "updated_at", "looks", "looked_at", "update", "running", "problem", "whats_new"}


def test_nobody_keeps_this_app_up_to_date(platform):
    """A8: as in development and in tests."""
    client = platform.register()
    found = client.get("/api/updates").json()
    assert found.keys() == FIELDS
    assert (found.pop("managed"), found.pop("looks")) == (False, False) and set(found.values()) == {None}
    assert refused(ask(client), 404)["code"] == "not_found"


def test_the_state_has_exactly_these_fields(kept, folder):
    """A1, A10: what else the installation wrote stays there."""
    client = kept.register()
    tell(folder, {**WAITS, "commit": "secret", "path": "/home/somebody"})
    found = client.get("/api/updates")
    assert found.status_code == 200 and found.json() == {"managed": True, **{
        name: WAITS[name] for name in FIELDS - {"managed"}}}
    (folder / "shown.json").write_text("[")
    assert refused(client.get("/api/updates"), 503)["code"] == "unavailable" and refused(ask(client), 503)


def test_signed_out_nobody_reads_or_asks(kept, folder):
    """A5, S1."""
    guest = kept.client()
    assert guest.get("/api/updates").status_code == 401 and ask(guest).status_code == 401
    assert left(folder) is None


@pytest.mark.parametrize("body", [
    {"offer": OFFER, "cooks_digest": None}, {"operation_id": "a", "cooks_digest": None}, {"operation_id": "a", "offer": OFFER},
    {"operation_id": "a", "offer": OFFER, "cooks_digest": None, "commit": "1" * 40}, {"operation_id": "a", "offer": 5, "cooks_digest": None},
    {"operation_id": "a", "offer": "x" * 129, "cooks_digest": None}])
def test_an_odd_request_is_refused(kept, folder, body):
    """S3."""
    assert refused(kept.register().post("/api/updates", json=body), 422)
    assert left(folder) is None


def test_a_request_names_the_offer_and_nothing_else(kept, folder, clock):
    """A22, S5, S6: and the same one again gets the first answer, also long after."""
    client = kept.register()
    first = ask(client)
    assert first.status_code == 202 and first.json().keys() == {"accepted_at"}
    assert left(folder) == {"offer": OFFER, "cooks": [], "accepted_at": first.json()["accepted_at"]}
    assert offers.read_request(folder / "request.json") == left(folder)
    assert client.get("/api/updates").json()["running"] == {
        "by": "request", "state": "checking", "started_at": first.json()["accepted_at"]}
    (folder / "request.json").unlink()
    clock.advance(9000)
    tell(folder, NOTHING)
    again = ask(client)
    assert (again.status_code, again.json()) == (202, first.json()) and left(folder) is None
    assert refused(ask(client, offer=OTHER))["code"] == "key_reused" == refused(ask(client, digest="x"))["code"]


def test_what_was_seen_is_what_is_asked_for(kept, folder):
    """A23, S4."""
    client = kept.register()
    assert refused(ask(client, offer=OTHER))["code"] == "update_changed"
    tell(folder, NOTHING)
    assert refused(ask(client))["code"] == "update_changed"
    tell(folder, {**WAITS, "update": {**WAITS["update"], "can_install": False}})
    assert refused(ask(client))["code"] == "update_not_set_up"
    assert left(folder) is None


@pytest.mark.parametrize("by", ["request", "night"])
def test_one_that_runs_takes_no_other(kept, folder, by):
    """A26."""
    tell(folder, {**WAITS, "running": {"by": by, "state": "checking", "started_at": "2026-12-28T03:00:00+00:00"}})
    assert refused(ask(kept.register()))["code"] == "update_running" and left(folder) is None


def test_two_people_press_at_once(kept, folder):
    """A4, S7."""
    people, barrier, found = [kept.register("alice"), kept.register("bob")], Barrier(2), []

    def press(client):
        barrier.wait()
        found.append(ask(client))
    threads = [Thread(target=press, args=(client,)) for client in people]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(each.status_code for each in found) == [202, 409]
    assert refused(max(found, key=lambda each: each.status_code))["code"] == "update_running"


def test_a_request_that_nothing_took_is_over(kept, folder, clock):
    """A28: and the next one can be made."""
    client = kept.register()
    at = ask(client).json()["accepted_at"]
    clock.advance(61)
    found = client.get("/api/updates").json()
    assert found["running"] is None and found["problem"] == {"at": at, "code": "cut_off"}
    assert ask(client, "second").status_code == 202


def test_a_request_that_cannot_be_written_starts_nothing(kept, folder, monkeypatch):
    client = kept.register()
    monkeypatch.setattr(os, "replace", lambda *_: (_ for _ in ()).throw(OSError("full")))
    assert refused(ask(client), 503)["code"] == "unavailable"
    monkeypatch.undo()
    assert [path.name for path in folder.iterdir()] == ["shown.json"]
    assert ask(client).status_code == 202


def test_who_would_be_interrupted(kept, folder, clock):
    """A24, A25, S2: a cook who begins between the question and the yes is asked about too."""
    sam, stranger = kept.register("sam"), kept.register("stranger")
    joined = kept.client()
    code = "ABCDEFGHJKMNPQRS"
    assert sam.post("/api/join-codes", json={"operation_id": "code", "code": code}).status_code == 201
    made = joined.post("/api/register", json={"username": "joan", "password": PASSWORD, "join_code": code})
    joined.headers["Authorization"] = "Bearer " + made.json()["token"]
    soup, curry = (fixtures.recipe(sam, title, {"title": title, "steps": [{"text": "Simmer"}]}) for title in ("Soup", "Curry"))
    theirs = fixtures.recipe(stranger, "hidden", {"title": "Hidden stew", "steps": [{"text": "Simmer"}]})
    fixtures.cook_session(sam, [fixtures.dish_of(soup, id="soup")], "one")
    one = refused(ask(sam))
    assert one["code"] == "somebody_cooks" and not one["others_cook"]
    assert one["cooks"] == [{"started_by": "sam", "dish_titles": ["Soup"]}]
    fixtures.cook_session(joined, [fixtures.dish_of(curry, id="curry")], "two")
    two = refused(ask(sam, digest=one["cooks_digest"]))
    assert sorted(cook["started_by"] for cook in two["cooks"]) == ["joan", "sam"]
    fixtures.cook_session(stranger, [fixtures.dish_of(theirs, id="stew")], "three")
    three = refused(ask(sam, digest=two["cooks_digest"]))
    assert three["others_cook"] is True and three["cooks"] == two["cooks"]
    assert "Hidden" not in json.dumps(three) and "stranger" not in json.dumps(three) and left(folder) is None
    assert ask(sam, digest=three["cooks_digest"]).status_code == 202
    assert len(left(folder)["cooks"]) == 3 and offers.read_request(folder / "request.json")
    (folder / "request.json").unlink()
    clock.advance(3 * 3600 + 1)
    assert ask(sam, "later").status_code == 202  # Those cooks are over by then.


def test_nothing_is_saved_until_the_update_is_confirmed(kept, folder):
    """A34."""
    client = kept.register()
    tell(folder, {**NOTHING, "holds_writes": True})
    found = client.post("/api/recipes", json={"operation_id": "a", "document": {"title": "Soup"}})
    assert refused(found, 503)["code"] == "busy"
    assert client.get("/api/recipes").json()["recipes"] == [] and client.get("/api/account").status_code == 200
    tell(folder, NOTHING)
    assert client.post("/api/recipes", json={"operation_id": "a", "document": {"title": "Soup"}}).status_code == 201


# --- What the installation takes from the app ---------------------------------------------------

GOOD = {"offer": OFFER, "cooks": ["0" * 16], "accepted_at": "2026-12-28T10:00:00+00:00"}


@pytest.mark.parametrize("text", [
    "", "[]", "null", "{", "[" * 4000, "x" * 1_000_000, json.dumps({**GOOD, "commit": "1" * 40}),
    *(json.dumps({name: value for name, value in GOOD.items() if name != missing}) for missing in GOOD),
    *(json.dumps({**GOOD, **change}) for change in (
        {"offer": "../../" + "a" * 26}, {"offer": OFFER.upper()}, {"offer": OFFER + "\n"}, {"offer": 5}, {"cooks": "0" * 16}, {"cooks": [5]},
        {"cooks": ["0" * 16] * 101}, {"accepted_at": "now"}, {"accepted_at": 5}, {"accepted_at": "2026-12-28T10:00:00"}))], ids=str.__len__)
def test_an_odd_request_file_is_nothing(tmp_path, text):
    """A27."""
    path = tmp_path / "request.json"
    path.write_text(text)
    assert offers.read_request(path) is None
    path.write_text(json.dumps(GOOD))
    assert offers.read_request(path) == GOOD


def test_a_request_is_a_file_of_its_own(tmp_path):
    """A27."""
    path, real = tmp_path / "request.json", tmp_path / "real.json"
    real.write_text(json.dumps(GOOD))
    path.symlink_to(real)
    assert offers.read_request(path) is None
    path.unlink()
    path.mkdir()
    assert offers.read_request(path) is None
    path.rmdir()
    os.mkfifo(path)
    assert offers.read_request(path) is None  # And does not wait for somebody to write.


# --- What's new -----------------------------------------------------------------------------------

LINES = (BACKEND / "platform_app/whats_new.txt").read_text(encoding="utf-8")


def test_each_line_is_for_a_cook():
    """A17, A18."""
    lines = LINES.splitlines()
    assert lines and LINES.endswith("\n") and len(set(lines)) == len(lines)
    for line in lines:
        assert line == line.strip() and 0 < len(line) <= 200
        assert not re.search(r"\b[A-Z]{1,2}\d{2}[A-Z]?\d?\b|#\d", line), "No ticket IDs"


def test_the_app_and_the_installation_agree():
    assert updates.COOKING == timedelta(hours=nightly.COOK_HOURS)
    assert updates.TAKEN_WITHIN == offers.TAKEN_WITHIN
    codes = set(get_args(updates.Trouble.__annotations__["code"]))
    assert set(asked.TOLD.values()) | {"not_possible"} == codes


@pytest.fixture
def releases(home):
    """Makes a record of releases with these lines. None is one from before there were news."""
    def make(*each):
        shutil.rmtree(home.home / "releases")
        pairs = []
        for number, lines in enumerate(each):
            name = f"{number:040x}"
            made = home.home / "releases" / name / "backend/platform_app"
            made.mkdir(parents=True, exist_ok=True)
            (home.home / "releases" / name / "complete.json").write_text(json.dumps({"commit": name}))
            if lines is not None:
                (made / "whats_new.txt").write_text("".join(line + "\n" for line in lines))
            pairs.append({"release": name, "since": f"2026-12-0{number + 1}T04:00:00+01:00", "database": "x"})
        return offers.news(home.installation, {"pairs": pairs})
    return make


def test_what_the_last_update_brought(releases):
    """A6, A16."""
    assert releases(["a", "b"]) is None
    assert releases(["a"], ["a", "b", "c"]) == {"came_at": "2026-12-02T03:00:00+00:00", "lines": ["c", "b"]}
    assert releases(None, ["a"])["lines"] == ["a"]
    assert releases(["a"], ["a", "b"], ["a", "b"]) == {"came_at": "2026-12-02T03:00:00+00:00", "lines": ["b"]}
    assert releases(["a"], ["a"]) is None and releases(["a"], None) is None


# --- A whole installation -----------------------------------------------------------------------

def described(found):
    """What the installation tells is what the API promises."""
    return TypeAdapter(updates.Updates).validate_python(found, strict=True, extra="forbid")


class Kitchen:
    """What a signed-in person sees and does."""

    def __init__(self, household):
        self.household = household

    def __getattr__(self, name):
        return getattr(self.household, name)

    def seen(self):
        try:
            return described(self.ask("GET", "/api/updates", token=self.token))
        except (OSError, AssertionError):  # Away, or no answer yet. What is not as described still fails.
            return None

    def see(self, condition, what, seconds=60):
        def look():
            found = self.seen()
            return found if found and condition(found) else None
        return until(look, seconds, f"{what}\n{self.seen()}\n{self.logs()}")

    def offered(self):
        return self.see(lambda found: found["update"] and not found["running"], "an offer")

    def press(self, found=None, key="press", digest=None):
        offer = (found or self.offered())["update"]["offer"]
        return self.call("POST", "/api/updates", {"operation_id": key, "offer": offer, "cooks_digest": digest}, self.token)

    def ended(self, seconds=120):
        """The request is over, and Settings knows it."""
        until(lambda: self.last().get("state") == "ended", seconds, f"the end of the update\n{self.last()}\n{self.logs()}")
        self.settled()
        self.up(self.record()["pairs"][-1]["release"])
        return self.see(lambda found: not found["running"], "the end")

    def last(self):
        path = self.home / "run/asked.json"
        return json.loads(path.read_text()) if path.exists() else {}


@pytest.fixture
def looking(home, github):
    """Looks at night and installs nothing."""
    home.set(**{**home.nightly, "STOCKPOT_NIGHTLY": "look"})
    return Kitchen(home)


@pytest.mark.long
def test_the_household_installs_it_from_settings(looking, github, checkout, migrated):
    """A2, A22, A30, A43, S5, S19: from the look to the new release, over a change of the database."""
    github.push(migrated)
    looking.run()
    before = {table: rows(looking.database(), table) for table in ("recipes", "revisions", "users", "sessions")}
    found = looking.offered()
    assert found["update"]["changes_database"] and found["update"]["can_install"] and found["looks"] and found["looked_at"]
    assert not looking.tested() and len(list((looking.home / "releases").iterdir())) == 1  # A look builds and tests nothing.
    assert migrated not in json.dumps(found) and str(looking.home) not in json.dumps(found)
    old = looking.database()
    status, text = looking.press(found)
    assert status == 202 and looking.seen()["running"]["by"] == "request"
    done = looking.ended()
    assert looking.last()["outcome"] == "done" and done["problem"] is None and done["update"] is None
    looking.kept(migrated)
    assert looking.database() != old and len(looking.tested()) == 1
    after = {table: rows(looking.database(), table) for table in before}
    sessions = before.pop("sessions")
    assert set(sessions) <= set(after.pop("sessions")) and after == before
    assert looking.press(found) == (202, text)  # The same request again starts nothing.
    looking.save_recipe(looking.token, "Stew")  # Saving works again once it is confirmed.
    told = looking.status(code=0)
    assert "was installed" in told["last_request"] and "only looks" in told["nightly"] and "update_waits" not in told


@pytest.mark.long
def test_an_update_that_keeps_the_database(looking, github, newer):
    """A21, A43: with `look` it waits for the button too."""
    github.push(newer)
    looking.run()
    found = looking.offered()
    assert found["update"]["changes_database"] is False
    assert newer in looking.status()["update_waits"] and "Settings" in looking.status()["update_waits"]
    assert looking.press(found)[0] == 202
    assert looking.ended()["problem"] is None
    looking.kept(newer)


@pytest.mark.long
@pytest.mark.parametrize("fault", ["a test", "the trial", "the migration", "after the switch"])
def test_an_update_that_fails(looking, github, checkout, start, fault):
    """A3, A35: the release from before goes on with every record, and the commit is not offered again."""
    bad = {"a test": {"frontend/failing-test": ""},
           "the trial": {"backend/platform_app/main.py": lambda text: text.replace(
               "def from_environment():\n", "def from_environment():\n    raise SystemExit(9)\n")},
           "the migration": {"backend/platform_app/migrations.py": lambda text: text + "\nSTEPS[len(versions())] = None\n"},
           "after the switch": {"backend/platform_app/main.py": lambda text: text.replace(
               "def from_environment():\n", "def from_environment():\n    if os.environ.get('STOCKPOT_PLATFORM_REGISTRATION_CODE'):\n"
                                            "        raise SystemExit(9)\n")}}[fault]
    commit = github.push(checkout.commit(bad, base=start[1]["migrated"]))
    looking.run()
    before = {table: rows(looking.database(), table) for table in ("recipes", "revisions", "users", "sessions")}
    assert looking.press()[0] == 202
    found = looking.ended()
    assert found["problem"]["code"] == "did_not_work", looking.last()
    assert found["update"] is None and commit in nights.refused(looking.installation)
    after = {table: rows(looking.database(), table) for table in before}
    sessions = before.pop("sessions")
    assert set(sessions) <= set(after.pop("sessions")) and after == before
    looking.kept(checkout.first)
    looking.tomorrow()  # The next look finds the same commit.
    until(lambda: looking.state()["state"] == "ended", 60, "the next look")
    assert looking.see(lambda found: not found["running"], "the look")["update"] is None
    assert looking.seen()["problem"]["code"] == "did_not_work"


@pytest.mark.long
def test_a_release_that_loses_something_is_not_switched_to(looking, github, checkout, start):
    """A30: both releases read one copy before the switch, also when its version changes."""
    commit = github.push(checkout.commit(h10.reads_wrongly("copy.sqlite"), base=start[1]["migrated"]))
    looking.run()
    looking.press()
    assert looking.ended()["problem"]["code"] == "did_not_work"
    assert "recipes" in nights.refused(looking.installation)[commit]["reason"]
    looking.kept(checkout.first)


@pytest.mark.long
def test_a_cook_that_begins_after_the_yes(looking, github, checkout, start):
    """A31: it stops the attempt. Asked again, the tests are not repeated and the cook may be interrupted."""
    looking.run()
    copy, script = looking.base / "copy.sqlite", looking.base / "cook.py"
    with closing(sqlite3.connect(looking.database())) as source, closing(sqlite3.connect(copy)) as target:
        source.backup(target)
    with fixtures.installation(copy) as other:  # A real cook, begun in a copy and brought over during the tests.
        client = other.client()
        client.headers["Authorization"] = "Bearer " + looking.token
        soup, = client.get("/api/recipes").json()["recipes"]
        fixtures.cook_session(client, [fixtures.dish_of(soup, id="soup")])
    script.write_text(f"import sqlite3\ndb = sqlite3.connect({str(looking.database())!r})\ndb.execute(\"ATTACH '{copy}' AS other\")\n"
                      "db.execute('INSERT INTO cook_sessions SELECT * FROM other.cook_sessions')\ndb.commit()\n")
    commit = github.push(checkout.commit(h10.during({}, f"python3 {script}"), base=start[1]["migrated"]))
    looking.see(lambda found: found["looked_at"], "the first look")
    looking.tomorrow()
    app, = looking.pids("app")
    assert looking.press()[0] == 202
    found = looking.ended()
    assert found["problem"]["code"] == "cooking" and found["update"] and looking.pids("app") == [app]
    status, text = looking.press(found, "again")
    asked_ = json.loads(text)["detail"]
    assert status == 409 and asked_["code"] == "somebody_cooks"
    assert looking.press(found, "yes", asked_["cooks_digest"])[0] == 202
    cook = rows(looking.database(), "cook_sessions")
    assert looking.ended()["problem"] is None and len(looking.tested()) == 1, looking.last()
    looking.kept(commit)
    assert rows(looking.database(), "cook_sessions") == cook and len(cook) == 1


def test_a_pc_that_is_not_set_up(looking, github, newer):
    """A14."""
    github.push(newer)
    looking.set(STOCKPOT_BACKUP_COPIES=None)
    looking.run()
    found = looking.offered()
    assert found["update"]["can_install"] is False
    status, text = looking.press(found)
    assert status == 409 and json.loads(text)["detail"]["code"] == "update_not_set_up" and not looking.last()
    told = looking.status()
    assert "second folder" in told["nightly_problem"] and "Settings" not in told["update_waits"]
    looking.set(STOCKPOT_BACKUP_COPIES=str(looking.second))
    looking.see(lambda found: found["update"]["can_install"], "that it is set up")
    assert "Install it in Settings" in looking.status()["update_waits"] and "nightly_problem" not in looking.status()


def test_a_pc_that_lacks_a_program(looking, github, newer):
    """A14, A45: `status` does not send anybody to Settings, and names what `supervise` cannot find."""
    github.push(newer)
    looking.env["PATH"] = "/usr/bin:/bin"
    looking.run()
    looking.offered()
    looking.env["PATH"] = f"{looking.base / 'bin'}:/usr/bin:/bin"  # Of a terminal, which has more than `supervise`.
    looking.set(STOCKPOT_NIGHTLY_PATH="/nowhere")
    looking.see(lambda found: not found["update"]["can_install"], "that something is missing")
    told = looking.status()
    assert "cannot find" in told["nightly_problem"] and "Settings" not in told["update_waits"]


def test_with_nights_off_nothing_is_offered(looking, github, newer):
    """A11, A44: also not what an earlier look found."""
    github.push(newer)
    looking.run()
    looking.offered()
    looking.set(STOCKPOT_NIGHTLY="off")
    found = looking.see(lambda found: not found["looks"], "that it does not look")
    assert found["update"] is None and found["updated_at"] and found["managed"]


# --- How long an offer lasts ----------------------------------------------------------------

class Cut(BaseException):
    """The PC goes off."""


@pytest.fixture
def changing(tmp_path, monkeypatch):
    """The real record and switch of an installation, with an offer of release `c`. No program runs."""
    here = Installation(SimpleNamespace(home=tmp_path / "stockpot", nightly=True, looks_only=False, sends=False, port=1))
    prepare(here)
    (here.data / "db").write_text("")
    pair = {"release": "a", "database": "db", "version": 1, "since": "2026-12-27T00:00:00+00:00", "baseline": None}
    here.save({"pairs": [pair]})
    state = SimpleNamespace(here=here, broken=None, cut=False, waits={
        "commit": "c", "changes_database": True, "offer": OFFER, "by_hand": nights.by_hand(pair)})

    def answers(_, pair):
        if state.cut:
            raise Cut
        return "it does not answer" if pair["release"] == state.broken else None
    for name in ("build", "refuse_unready", "_let_backup_finish", "stop_programs", "_launch_from", "_reads_wrongly", "ignore_signals"):
        monkeypatch.setattr(change, name, lambda *_: None)
    monkeypatch.setattr(Installation, "should_run", lambda _: True)
    monkeypatch.setattr(change.app, "try_out", lambda *_: None)
    monkeypatch.setattr(change, "_way_back", lambda *_: nullcontext())
    monkeypatch.setattr(change, "commit_of", lambda _, commit: commit)
    monkeypatch.setattr(change, "_back_up", lambda *_, **__: {"archive": ""})
    monkeypatch.setattr(change, "_agree", lambda *_: "")
    monkeypatch.setattr(change, "_left", lambda *_: "")
    monkeypatch.setattr(change, "wait_for", answers)
    monkeypatch.setattr(change, "_prepare_pair", lambda _here, _hold, release, *_: {**pair, "release": release, "since": nights.now()})
    monkeypatch.setattr(nights, "has_room", lambda _: False)  # So no commit is blamed, and the offer alone decides.
    return state


@pytest.mark.parametrize("then", ["", "rollback"])
@pytest.mark.parametrize("ends", ["confirmed", "went back", "cut off", "cut off and went back"])
@pytest.mark.parametrize("by", ["hand", "a night"])
def test_only_a_change_by_hand_ends_an_offer(changing, by, ends, then):
    """A1, A13, A15, A44: also one that a rollback undid. A way back by itself leaves everything as it was."""
    here, steps = changing.here, SimpleNamespace(before_build=lambda: None, before_stop=lambda: None, changes_database=True)
    pair, at = here.pair(), nights.now()
    offers.note(here, {}, state="ended", outcome="not_possible", message="", accepted_at=at, ended_at=at, offer=OTHER, commit="d",
                release="a", by_hand=nights.by_hand(pair))
    changing.broken, changing.cut = "b" if "went back" in ends else None, "cut off" in ends
    with suppress(Problem, Cut):
        change.update(here, None, "b", steps if by == "a night" else None)
    assert not changing.cut or "before" in here.record()
    assert not changing.cut or not offers.is_offered(here, here.settings, changing.waits, here.record())
    changing.cut = False
    with suppress(Problem):
        change.settle(here)
    stays = "went back" in ends
    assert here.pair()["release"] == ("a" if stays else "b")
    if then and not stays:
        change.rollback(here, True, None)
        assert here.pair()["release"] == "a"
    assert offers.is_offered(here, here.settings, changing.waits, here.record()) == (stays or (by == "a night" and not then))
    seen = offers.Offers(here, print, None)
    seen.record = here.record()
    seen._running({})
    assert (offers.asked(here)["outcome"] is not None) == stays


def test_an_offer_of_the_release_that_was_left_stays_away(changing):
    """A13: the way back to `a` must not look like the time when `b` was new."""
    here = changing.here
    change.update(here, None, "b", None)
    changing.waits["by_hand"] = nights.by_hand(here.pair())
    assert offers.is_offered(here, here.settings, changing.waits, here.record())
    change.rollback(here, True, None)
    assert not offers.is_offered(here, here.settings, changing.waits, here.record())
    change.update(here, None, "d", None)
    changing.waits["by_hand"] = nights.by_hand(here.pair())
    change.update(here, None, "b", None)
    change.rollback(here, True, None)
    assert here.pair()["release"] == "d" and not offers.is_offered(here, here.settings, changing.waits, here.record())


@pytest.mark.long
def test_a_night_that_went_back_leaves_the_other_offer(household, here, github, checkout, monkeypatch):
    """A1, A44: the release that the night tried does not answer, and the next one waits for somebody."""
    waiting = github.push(checkout.next_version(github.push(h10.fails_live(checkout))))
    monkeypatch.setattr(nights, "LITTLE_ROOM", 10**18)
    state = here()
    assert state["outcome"] == "not_done" and state["waits"]["commit"] == waiting, state
    household.kept(checkout.first)
    household.set(**household.nightly)  # The next try is half an hour away.
    assert Kitchen(household).offered()["update"]["changes_database"]


@pytest.mark.long
def test_a_change_by_hand_takes_the_offer_away(looking, github, checkout, newer, migrated):
    """A13, A15: and what is known of a request that failed. A rollback leaves nothing that comes back."""
    github.push(migrated)
    looking.run()
    found = looking.offered()
    offers.note(looking.installation, {}, state="ended", outcome="not_possible", message="x", accepted_at=nights.now(),
                ended_at=nights.now(), release=checkout.first, by_hand=nights.by_hand(looking.record()["pairs"][-1]), offer=OTHER,
                commit=migrated)
    looking.see(lambda found: found["problem"], "the problem")
    looking.do("update", "--checkout", checkout.path, "--commit", newer)
    changed = looking.see(lambda found: not found["update"] and not found["problem"], "that it is gone")
    assert changed["updated_at"] >= found["updated_at"]
    status, text = looking.press(found)
    assert status == 409 and json.loads(text)["detail"]["code"] == "update_changed"
    looking.do("rollback")
    until(lambda: looking.seen() and offers.asked(looking.installation)["outcome"] is None)
    until(lambda: looking.seen() and looking.seen()["updated_at"] == found["updated_at"], message="the release from before")
    back = looking.see(lambda found: not found["running"], "the state")
    assert back["problem"] is None and back["update"] is None and looking.press(found)[0] == 409
    looking.tomorrow()  # The next look makes an offer of its own.
    assert looking.offered()["update"]["offer"] != found["update"]["offer"]


@pytest.mark.long
@pytest.mark.parametrize("how", ["killed", "stop --all"])
def test_a_request_that_is_cut_off(looking, github, checkout, start, how):
    """A36, A37: nothing goes on by itself, and nobody is told that it runs."""
    github.push(checkout.commit({"frontend/slow-tests": ""}, base=start[1]["migrated"]))
    looking.run()
    looking.press()
    until(looking.tested, 60, "the tests")
    looking.see(lambda found: found["running"], "that it runs")
    if how == "killed":
        for pid in looking.pids("night"):
            os.kill(pid, signal.SIGKILL)
    else:
        looking.do("stop", "--all")
        looking.close()
        assert "cut off" in looking.status()["last_request"]
        (looking.home / "run/stopped").unlink()
        looking.run()
    found = looking.see(lambda found: not found["running"], "that it is over")
    assert found["problem"]["code"] == "cut_off" and found["update"]
    looking.kept(checkout.first)
    assert len(looking.tested()) == 1 and looking.last()["state"] == "ended"


@pytest.mark.long
def test_an_update_by_hand_takes_a_cut_off_request_away(looking, github, checkout, start, newer):
    """A13, A15: also one that came before the app could tell that the request was cut off."""
    github.push(checkout.commit({"frontend/slow-tests": ""}, base=start[1]["migrated"]))
    looking.run()
    looking.press()
    until(looking.tested, 60, "the tests")
    looking.do("stop", "--all")
    looking.close()
    (looking.home / "run/stopped").unlink()
    looking.do("update", "--checkout", checkout.path, "--commit", newer)
    looking.run()
    looking.settled(120)
    assert looking.see(lambda found: not found["running"], "the end")["problem"] is None


@pytest.mark.long
@pytest.mark.parametrize("known", [True, False])
@pytest.mark.parametrize("how", ["reverted", "removed"])
def test_what_main_took_back_is_not_installed(looking, github, checkout, how, known):
    """A29, A43: neither after the next look, nor by a press before it."""
    bad = github.push(checkout.commit({"frontend/page": "a bad page\n"}, base=checkout.first))
    looking.run()
    found = looking.offered()
    page = checkout.git("show", f"{checkout.first}:frontend/page") + "\n"
    # The checks of a revert can still run. Its code is known all the same.
    github.push(checkout.commit({"frontend/page": page}, base=bad) if how == "reverted" else checkout.first, ci="unfinished")
    if known:
        before = looking.state()["looked_at"]
        time.sleep(1)
        looking.tomorrow()
        until(lambda: looking.state()["looked_at"] != before and looking.state()["state"] == "ended", 60, "the next look")
    else:
        assert looking.press(found)[0] == 202
        assert looking.ended()["problem"]["code"] == "cut_off" and "took commit" in looking.status()["last_request"]
    looking.see(lambda found: not found["update"], "that it is gone")
    assert not looking.tested()
    looking.kept(checkout.first)


@pytest.mark.parametrize("ci", ["success", "unfinished"])
def test_a_revert_to_a_commit_between_counts_too(github, pick, then, checkout, home, ci):
    """A29, A43: the household can be some commits behind. What main has now is the good one, whatever CI says of the revert."""
    good = github.push(then({"frontend/page": "good\n"}, base=checkout.first))
    bad = github.push(then({"frontend/page": "bad\n"}))
    assert pick().commit == bad
    back = github.push(then({"frontend/page": "good\n"}), ci=ci)
    choice = pick()
    assert choice.commit == (back if ci == "success" else good)
    upstream = Upstream(github.url, home.home / "nightly/checkout", home.home)
    assert upstream.went_back(bad, checkout.first) and not upstream.went_back(good, checkout.first)


def test_a_request_beside_a_night_is_not_lost(home):
    """A28: the app did not know of that night yet."""
    folder = home.home / "run/updates"
    folder.mkdir(parents=True, exist_ok=True)
    late = {**GOOD, "accepted_at": (datetime.now(timezone.utc) - timedelta(seconds=61)).isoformat()}
    (folder / "request.json").write_text(json.dumps(late))
    with open(nights.lock_file(home.installation), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        offers.Offers(home.installation, print, None).turn(home.installation.settings, True)
    assert offers.asked(home.installation)["outcome"] == "cut_off" and not (folder / "request.json").exists()


@pytest.mark.long
@pytest.mark.parametrize("works", [True, False])
def test_a_kill_after_the_switch(looking, github, checkout, start, works):
    """A36: the next start confirms it or goes back, and Settings says which."""
    files = {} if works else {"backend/platform_app/main.py": lambda text: text.replace(
        "def from_environment():\n", "def from_environment():\n    if os.environ.get('STOCKPOT_PLATFORM_REGISTRATION_CODE'):\n"
                                     "        raise SystemExit(9)\n")}
    commit = github.push(checkout.commit(files, base=start[1]["migrated"]))
    process = looking.run()
    looking.press()
    until(lambda: "before" in looking.record(), 60, "the switch")
    process.kill()
    looking._kill()
    looking.close()
    assert "before" in looking.record()
    looking.run(up=False)
    looking.settled(120)
    found = looking.see(lambda found: not found["running"], "the end")
    assert (found["problem"] or {}).get("code") == (None if works else "did_not_work"), looking.last()
    looking.kept(commit if works else checkout.first)


@pytest.mark.long
def test_what_is_saved_during_the_switch_is_refused(looking, github, checkout, start):
    """A34: until the new release is confirmed, since it has a database file of its own."""
    commit = github.push(checkout.commit({"backend/platform_app/health.py": lambda text: text.replace(
        '    def health(response: Response):\n', '    def health(response: Response):\n        import os, pathlib\n'
        f'        if os.environ.get("STOCKPOT_PLATFORM_UPDATES") and not pathlib.Path({str(looking.base / "go")!r}).exists():\n'
        '            raise HTTPException(503, "later")\n')}, base=start[1]["migrated"]))
    looking.run()
    looking.press()

    def new_one_refuses():
        if "before" not in looking.record():  # The old one would save it.
            return False
        try:
            status, text = looking.call("POST", "/api/recipes", {"operation_id": "x", "document": {"title": "Late"}}, looking.token)
        except OSError:
            return False
        return status == 503 and "updated a moment ago" in text
    until(new_one_refuses, 90, "the refusal")
    assert looking.titles(looking.token) == ["Soup"]
    (looking.base / "go").touch()
    assert looking.ended()["problem"] is None
    looking.kept(commit)
    until(lambda: looking.call("POST", "/api/recipes", {"operation_id": "x", "document": {"title": "Late"}}, looking.token)[0] == 201, 10)


@pytest.mark.parametrize("change, outcome", [
    ("off", "cut_off"), ("stopped", "cut_off"), ("late", "cut_off"), ("by hand", "cut_off"), ("no room", "not_possible"), ("no answer", "not_possible"),
    ("hidden version", "did_not_work")])
def test_what_ends_a_request_without_a_switch(looking, github, checkout, start, newer, monkeypatch, change, outcome):
    """A32, A33: and the app is not touched."""
    commit = start[1]["migrated"]
    github.push(commit)
    looking.set(STOCKPOT_NIGHTLY="look")
    looking.run()
    found = looking.offered()
    app, = looking.pids("app")
    waits = looking.state()["waits"]
    accepted = datetime.now(timezone.utc) - (timedelta(hours=2, seconds=1) if change == "late" else timedelta(0))
    request = {"state": "running", "step": "checking", "outcome": None, "message": "it begins", "accepted_at": accepted.isoformat(),
               "release": checkout.first, "by_hand": waits["by_hand"], "offer": waits["offer"], "commit": commit, "cooks": [],
               "ended_at": None,
               "changes_database": change != "hidden version"}
    if change == "off":
        looking.set(STOCKPOT_NIGHTLY="off")
    elif change == "stopped":
        looking.do("stop")
    elif change == "no answer":
        github.answers = False
    elif change == "no room":
        monkeypatch.setattr(nightly, "ROOM", 10**18)
    elif change == "by hand":
        request["release"] = newer
    for name in ("PATH", "HOME"):
        monkeypatch.setenv(name, looking.env[name])
    here = type(looking.installation)(operator.load(str(looking.file)))
    offers.note(here, request)
    asked.run(here)
    last = looking.last()
    # What a change by hand cut off is told no more once `supervise` saw it.
    assert last["state"] == "ended" and last["outcome"] in (outcome, None if change == "by hand" else outcome), last
    if outcome == "not_possible":  # A fault of the PC takes no offer away.
        assert looking.offered()["update"] == found["update"]
    if change == "stopped":
        assert not looking.pids("app")
        looking.do("start")
    elif outcome != "did_not_work":
        assert looking.pids("app") == [app]
    looking.kept(checkout.first)
    assert found


@pytest.mark.long
def test_a_newer_commit_is_not_what_was_asked_for(looking, github, checkout, start):
    """A29."""
    commit = start[1]["migrated"]
    github.push(commit)
    looking.run()
    found = looking.offered()
    github.push(checkout.commit({"frontend/page": "even newer\n"}, base=commit))
    looking.press(found)
    assert looking.ended()["problem"] is None
    looking.kept(commit)


@pytest.mark.long
def test_a_night_and_a_request(home, github, checkout, start):
    """A4, A26, A44: a night installs what it may, leaves the other for the button, and takes no request while it runs."""
    looking, first = Kitchen(home), checkout.commit(h10.during({"frontend/page": "x\n"}, "sleep 4"), base=checkout.first)
    github.push(first)
    waiting = github.push(checkout.next_version(first, {"frontend/page": "y\n", "frontend/during-tests": "true\n"}))
    home.set(**home.nightly)
    home.run()
    running = looking.see(lambda found: found["running"] and found["update"], "the night", 90)
    assert running["running"]["by"] == "night"
    status, text = looking.press(running)
    assert status == 409 and json.loads(text)["detail"]["code"] == "update_running"
    until(lambda: home.state()["state"] == "ended", 120, "the end of the night")
    home.kept(first)
    found = looking.offered()
    assert found["update"]["changes_database"] and looking.press(found)[0] == 202
    looking.ended()
    home.kept(waiting)
    assert len(home.tested()) == 2 and holder(home.home / "run/night.lock") is None


@pytest.mark.parametrize("text", ["{", json.dumps({**GOOD, "commit": "1" * 40}), "x" * 1_000_000], ids=["cut off", "a commit", "too long"])
def test_an_odd_request_starts_nothing(looking, github, newer, text):
    """A27: and is not repeated in a log."""
    github.push(newer)
    looking.run()
    looking.offered()
    path = looking.home / "run/updates/request.json"
    path.write_text(text)
    until(lambda: not path.exists(), 20, "the request to be dropped")
    assert not looking.last() and "1" * 40 not in looking.logs() and "xxxx" not in looking.logs()
    path.mkdir()
    until(lambda: not path.exists(), 20, "the folder to be dropped")
    looking.kept(looking.checkout.first)


def test_an_odd_file_does_not_stop_the_app_from_saving(looking):
    """A damaged note about updates must neither hold the writes back nor stop the app."""
    for name in ("nightly.json", "asked.json", "refused.json"):
        (looking.home / "run" / name).write_text("[")
    looking.run()
    assert looking.see(lambda found: found["managed"], "the state")["updated_at"]
    looking.save_recipe(looking.token, "Stew")


# --- The guides -------------------------------------------------------------------------------------

@pytest.mark.docs
def test_the_guides_say_it():
    """A19, A46, A47."""
    guide = (ROOT / "docs/platform/operations.md").read_text().split("\n## Install an update from Settings\n")[1].split("\n## ")[0]
    for words in ("STOCKPOT_NIGHTLY=look", "anyone who is signed in", "as Dylan’s Linux user", "Before a rollback", "`last_request`"):
        assert words in guide, words
    assert "whats_new.txt" in (ROOT / "docs/platform/implementation.md").read_text()
