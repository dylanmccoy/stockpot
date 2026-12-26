"""Two people in one household: join codes, sessions, password changes and a busy database."""
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import io
import json
import logging
from pathlib import Path
import sqlite3
import time

from PIL import Image
import pytest
from sqlalchemy import event

from platform_app import accounts, evaluation_runs
from platform_app.database import read_transaction
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, platform
from tests.test_platform_p07 import Remote, page
from tests.test_platform_persistence_contract import dump
from tests.test_platform_write_contract import SAMPLES, Kitchen, installed, signed_up

CODE = "7K3MQ9ZT4WXA0BCD"
CODES = "/api/join-codes"
PASSWORD = "/api/account/password"
BUSY = {"detail": {"code": "busy", "message": "The database is busy. This attempt saved nothing, "
                                              "and trying again is safe."}}


def at(text):
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc).timestamp()


@pytest.fixture
def clock():
    ticking = fixtures.Clock()
    ticking.value = at("2027-03-01T12:00:00")
    return ticking


@pytest.fixture
def home(tmp_path, clock):
    with fixtures.installation(tmp_path / "platform.sqlite", clock=clock) as instance:
        yield instance


def make(client, code=CODE, key="make"):
    response = client.post(CODES, json={"operation_id": key, "code": code})
    assert response.status_code == 201, response.text
    return response.json()


def cancel(client, identity, key="cancel"):
    return client.post(f"{CODES}/{identity}/cancel", json={"operation_id": key})


def join(home, name="carol", code=CODE, password="password123", headers=None):
    sent = raw({"username": name, "password": password, "join_code": code})
    return home.client().post("/api/register", content=sent["content"], headers={**sent["headers"], **(headers or {})})


def joined(home, name="carol", code=CODE):
    response = join(home, name, code)
    assert response.status_code == 201, response.text
    return signed_in(home, response)


def signed_in(home, response):
    client = home.client()
    client.headers["Authorization"] = "Bearer " + response.json()["token"]
    return client


def sign_in(home, name="alice", password="password123"):
    return home.client().post("/api/login", json={"username": name, "password": password})


def change(client, current="password123", new="password456", key="change"):
    return client.post(PASSWORD, **raw({"operation_id": key, "current_password": current, "new_password": new}))


def raw(body):
    """JSON as a client could send it. The test client refuses half a character itself."""
    return {"content": json.dumps(body), "headers": {"Content-Type": "application/json"}}


def refused(response, status, code):
    assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
    return response.json()["detail"]


def open_codes(client):
    return client.get(CODES).json()["join_codes"]


@contextmanager
def locked(home):
    """Another connection holds the write lock, as a long save or a backup would."""
    with closing(sqlite3.connect(home.path, isolation_level=None)) as other:
        other.execute("BEGIN IMMEDIATE")
        yield
        other.execute("ROLLBACK")


@contextmanager
def impatient(engine):
    """Wait for a lock for 50 ms instead of 5 s."""
    def hurry(connection, record, proxy):
        connection.execute("PRAGMA busy_timeout=50")
    event.listen(engine, "checkout", hurry)
    try:
        yield
    finally:
        event.remove(engine, "checkout", hurry)


# --- One household --------------------------------------------------------------

def test_a_join_code_lasts_exactly_24_hours(home, clock):
    alice = home.register()
    made = make(alice)
    assert (made["code"], made["expires_at"]) == (CODE, "2027-03-02T12:00:00+00:00")
    make(alice, "8K3MQ9ZT4WXA0BCD", "second")
    clock.value = at("2027-03-02T11:59:59")
    joined(home)
    clock.value += 1
    refused(join(home, "dave", "8K3MQ9ZT4WXA0BCD"), 403, "invalid_join_code")
    assert open_codes(alice) == []
    assert refused(cancel(alice, made["id"]), 409, "already_closed")["state"] == "used"


def test_a_join_code_adds_a_member_while_registration_is_closed(tmp_path):
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path) as home:
        make(home.register())
    from platform_app.main import create_app
    app = create_app(path)  # No registration code.
    try:
        closed = fixtures.Platform(path, app, _Clients())
        refused(closed.client().post("/api/register", headers={"X-Registration-Code": "fixture-code"},
                                     json={"username": "dave", "password": "password123"}), 403, "not_allowed")
        assert joined(closed).get("/api/account").json() == {"username": "carol"}
    finally:
        app.state.engine.dispose()
    rows = dump(path)
    assert (len(rows["households"]), len(rows["users"])) == (1, 2)


class _Clients:
    def enter_context(self, client):
        return client


def test_a_new_household_still_needs_the_registration_code(home):
    home.register()
    before = dump(home.path)
    body = {"username": "dave", "password": "password123"}
    refused(home.client().post("/api/register", json=body), 403, "not_allowed")
    refused(home.client().post("/api/register", json=body, headers={"X-Registration-Code": "wrong é".encode()}),
            403, "not_allowed")
    assert dump(home.path) == before
    home.register("dave")
    assert len(dump(home.path)["households"]) == 2


# What a write changes for everyone in the household, with where it is read. The rest is one member's.
SHARED = {
    "PUT /api/recipes/{recipe_id}": ["/api/recipes", "/api/recipes/{recipe_id}", "/api/recipes/{recipe_id}/history"],
    "POST /api/catalog/foods": ["/api/catalog/foods/{id}"],
    "POST /api/stock/change": ["/api/stock", "/api/stock/history/food:butter"],
    "PUT /api/preferences/household": ["/api/preferences/household"],
    "POST /api/meals": ["/api/meals", "/api/meals/{id}"],
    "POST /api/meals/groceries": ["/api/groceries?kind=meal", "/api/groceries/{id}"],
    "POST /api/shopping-list/items": ["/api/shopping-list"],
    "POST /api/cook-sessions": ["/api/cook-sessions", "/api/cook-sessions/{id}"],
    "POST /api/cook-sessions/{cook_session_id}/cook-reviews": ["/api/cook-sessions/{cook_session_id}/cook-reviews"],
    "POST /api/cook-records": ["/api/recipes/{recipe_id}/cook-records"],
    "POST /api/imports/url": ["/api/imports", "/api/imports/{id}"],
    "PATCH /api/image-sources/{source_id}/transcript": ["/api/image-sources/{source_id}"],
    "POST /api/recipes/{recipe_id}/engineering-conversions": ["/api/engineering-conversions/{id}"],
}
PRIVATE = {
    "PUT /api/recipes/{recipe_id}/cooking-plan": "/api/recipes/{recipe_id}/cooking-plan",
    "POST /api/recipes/{recipe_id}/cooking-plan/groceries": "/api/groceries/{id}",
    "POST /api/recipes/{recipe_id}/cook-reviews": "/api/recipes/{recipe_id}/cook-reviews",
    "POST /api/preferences/display": "/api/preferences/display",
    "PATCH /api/preferences/recipe-view": "/api/preferences/recipe-view?recipe_id={recipe_id}",
    "PUT /api/preferences/kitchen-view": "/api/preferences/kitchen-view",
    "PUT /api/preferences/interface": "/api/preferences/interface",
    "PUT /api/preferences/diagram-layout":
        "/api/preferences/diagram-layout?recipe_id={recipe_id}&revision_id={base_revision}",
    "POST /api/learning/control": "/api/learning",
    "POST /api/learning/override": "/api/learning/explain?capability=food.choice&subject=food:onion",
}


@pytest.fixture
def couple(installed):
    make(installed.alice, key="couple")
    response = installed.guest.post("/api/register", json={
        "username": "carol", "password": "password123", "join_code": CODE})
    assert response.status_code == 201, response.text
    installed.bob.headers["Authorization"] = "Bearer " + response.json()["token"]
    return installed, installed.alice, installed.bob


def unread(response):
    """The reply without the moment it was read, which a cook session gives."""
    return {name: value for name, value in response.json().items() if name != "read_at"}


def performed(kitchen, route):
    """Send one sample. Returns every ID that a read of its effect could need."""
    values, body, _ = SAMPLES[route](kitchen)
    method, path = route.split(" ")

    def send():
        response = kitchen.client.request(method, path.format(**values), json={"operation_id": "key", **body})
        assert response.is_success, response.text
        reply = response.json()
        return {**{k: v for k, v in body.items() if isinstance(v, str)}, **reply, **values}
    return {**body, **values}, send


@pytest.mark.parametrize("route", SHARED)
def test_both_members_read_the_household_records(couple, route):
    home, alice, carol = couple
    _, send = performed(Kitchen(alice, home.remote), route)
    names = send()
    for url in SHARED[route]:
        mine, theirs = alice.get(url.format(**names)), carol.get(url.format(**names))
        assert mine.status_code == 200 and mine.json(), mine.text
        assert unread(theirs) == unread(mine)
    assert (alice.get("/api/account").json(), carol.get("/api/account").json()) == (
        {"username": "alice"}, {"username": "carol"})


@pytest.mark.parametrize("route", PRIVATE)
def test_personal_records_stay_with_one_member(couple, route):
    home, alice, carol = couple
    known, send = performed(Kitchen(alice, home.remote), route)
    before = None
    if "{id}" not in PRIVATE[route]:
        before = [client.get(PRIVATE[route].format(**known)).json() for client in (alice, carol)]
    names = send()
    url = PRIVATE[route].format(**names)
    mine, theirs = alice.get(url), carol.get(url)
    assert mine.status_code == 200, mine.text
    if before is None:
        assert theirs.status_code == 404
        assert carol.get("/api/groceries").json()["grocery_lists"] == []
        assert carol.request("DELETE", url, json={"operation_id": "theirs", "version": 1}).status_code == 404
        assert alice.get(url).json() == mine.json()
    else:
        assert mine.json() != before[0]
        assert theirs.json() == before[1]


def test_a_member_changes_only_their_own_settings(couple):
    _, alice, carol = couple
    for client, mode in ((alice, "metric"), (carol, "us")):
        assert client.post("/api/preferences/display", json={"operation_id": "units", "mode": mode}).is_success
    assert [client.get("/api/preferences/display").json()["mode"] for client in (alice, carol)] == [
        "metric", "us"]


def test_two_people_race_for_one_join_code(home):
    alice = home.register()
    make(alice)
    results = fixtures.race_writes(home.app.state.engine, lambda: join(home, "carol"), lambda: join(home, "dave"))
    assert sorted(result.status_code for result in results) == [201, 403]
    refused(next(r for r in results if r.status_code == 403), 403, "invalid_join_code")
    rows = dump(home.path)
    assert (len(rows["households"]), len(rows["users"]), len(rows["sessions"])) == (1, 2, 2)


def test_any_member_cancels_an_open_code(home, clock):
    alice = home.register()
    make(alice)
    carol = joined(home)
    made = make(alice, "8K3MQ9ZT4WXA0BCD", "second")
    assert cancel(carol, made["id"]).json() == {"id": made["id"], "state": "cancelled"}
    refused(join(home, "dave", "8K3MQ9ZT4WXA0BCD"), 403, "invalid_join_code")
    assert refused(cancel(alice, made["id"]), 409, "already_closed")["state"] == "cancelled"
    late = make(alice, "9K3MQ9ZT4WXA0BCD", "third")
    clock.advance(86400)
    assert refused(cancel(alice, late["id"], "late"), 409, "already_closed")["state"] == "expired"


def test_every_bad_code_gets_one_refusal(home, clock):
    alice = home.register()
    codes = {"used": "1111111111111111", "cancelled": "2222222222222222", "expired": "3333333333333333"}
    made = {state: make(alice, code, state) for state, code in codes.items()}
    joined(home, "carol", codes["used"])
    cancel(alice, made["cancelled"]["id"])
    clock.advance(86400)
    before = dump(home.path)
    bodies = set()
    for code in (*codes.values(), "4444444444444444", "", "5", "ü" * 5000, "\ud800"):
        for name in ("dave", "alice"):
            response = join(home, name, code, headers={"X-Registration-Code": "fixture-code"})
            refused(response, 403, "invalid_join_code")
            bodies.add(response.text)
    assert len(bodies) == 1
    assert dump(home.path) == before


def test_a_code_reads_as_people_type_it(home):
    make(home.register())
    joined(home, code=" 7k3m-q9zt-4wxa-0bcd ")


def test_a_taken_username_leaves_the_code_open(home):
    make(home.register())
    before = dump(home.path)
    refused(join(home, "ALICE"), 409, "already_exists")
    assert dump(home.path) == before
    joined(home)


def test_a_cancel_races_a_registration(home):
    alice = home.register()
    for turn in range(4):
        code = f"{turn}K3MQ9ZT4WXA0BCD"
        made = make(alice, code, f"make-{turn}")
        ended, added = fixtures.race_writes(
            home.app.state.engine, lambda: cancel(alice, made["id"], f"cancel-{turn}"),
            lambda: join(home, f"guest-{turn}", code))
        if added.status_code == 201:
            assert refused(ended, 409, "already_closed")["state"] == "used"
        else:
            refused(added, 403, "invalid_join_code")
            assert ended.json()["state"] == "cancelled"
    # Both orders, one after the other.
    first, second = make(alice, "AK3MQ9ZT4WXA0BCD", "a"), make(alice, "BK3MQ9ZT4WXA0BCD", "b")
    joined(home, "late-a", "AK3MQ9ZT4WXA0BCD")
    assert refused(cancel(alice, first["id"], "ca"), 409, "already_closed")["state"] == "used"
    assert cancel(alice, second["id"], "cb").status_code == 200
    refused(join(home, "late-b", "BK3MQ9ZT4WXA0BCD"), 403, "invalid_join_code")


def test_the_list_never_holds_a_code(home):
    alice = home.register()
    made = make(alice)
    listed = alice.get(CODES)
    assert listed.json() == {"join_codes": [{
        "id": made["id"], "created_by": "alice", "created_at": "2027-03-01T12:00:00+00:00",
        "expires_at": "2027-03-02T12:00:00+00:00"}]}
    assert CODE not in listed.text


def stored(path):
    """The whole file, plus every value in it as text."""
    return path.read_bytes().decode("latin-1") + str(dump(path))


def test_a_join_code_is_stored_and_logged_nowhere(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)  # Before the engine, which then logs every statement with its values.
    caplog.set_level(logging.DEBUG, "sqlalchemy.engine")
    path = tmp_path / "platform.sqlite"
    dashed = "-".join(CODE[i:i + 4] for i in range(0, 16, 4))
    other = "8K3MQ9ZT4WXA0BCD"
    with fixtures.installation(path) as home:
        alice = home.register()
        make(alice)
        make(alice)  # A repeated request reads the saved reply.
        cancel(alice, make(alice, other, "other")["id"])
        refused(join(home, "carol", "9" * 16), 403, "invalid_join_code")
        joined(home, code=dashed.lower())
        refused(alice.post(CODES, json={"operation_id": "bad", "code": CODE + "1"}), 422, "invalid_request")
        manifest, _ = fixtures.restore_backup(path, tmp_path / "restored.sqlite")
    assert "INSERT INTO join_codes" in caplog.text
    archives = [p for p in (path.parent / "backups").iterdir()]
    assert len(archives) == 2 and manifest
    everything = caplog.text + stored(path) + stored(tmp_path / "restored.sqlite") + "".join(
        p.read_bytes().decode("latin-1") for p in archives)
    for secret in (CODE, other):
        spelled = "-".join(secret[i:i + 4] for i in range(0, 16, 4))
        for form in (secret, spelled, secret.lower(), spelled.lower()):
            assert form not in everything


def test_a_restore_cancels_open_codes_and_keeps_members(tmp_path):
    path, copy = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(path) as home:
        alice = home.register()
        make(alice)
        joined(home, "carol")
        make(alice, "8K3MQ9ZT4WXA0BCD", "second")
        fixtures.restore_backup(path, copy)
        joined(home, "dave", "8K3MQ9ZT4WXA0BCD")  # Used after the backup.
        assert alice.get("/api/account").status_code == 200
    with fixtures.installation(copy) as restored:
        refused(join(restored, "erin", "8K3MQ9ZT4WXA0BCD"), 403, "invalid_join_code")
        people = [restored.login(name) for name in ("alice", "carol")]
        soup = fixtures.recipe(people[0])
        assert as_saved(people[1].get("/api/recipes/" + soup["id"]).json()) == soup
        assert open_codes(people[0]) == []
    before, after = dump(path), dump(copy)
    assert len(after["users"]) == 2 and len(before["users"]) == 3
    with closing(sqlite3.connect(copy)) as db:
        assert db.execute("SELECT state FROM join_codes ORDER BY rowid").fetchall() == [("used",), ("cancelled",)]


def test_a_restart_keeps_members_sessions_and_codes(tmp_path):
    path = tmp_path / "platform.sqlite"
    with fixtures.installation(path) as home:
        alice = home.register()
        make(alice)
        carol = joined(home)
        waiting = make(carol, "8K3MQ9ZT4WXA0BCD", "second")
        tokens = [client.headers["Authorization"] for client in (alice, carol)]
    before = dump(path)
    with fixtures.installation(path) as home:
        for token, name in zip(tokens, ("alice", "carol"), strict=True):
            client = home.client()
            client.headers["Authorization"] = token
            assert client.get("/api/account").json() == {"username": name}
            assert [code["id"] for code in open_codes(client)] == [waiting["id"]]
        assert dump(path) == before
        refused(join(home, "dave"), 403, "invalid_join_code")
        joined(home, "dave", "8K3MQ9ZT4WXA0BCD")


def test_a_retried_create_returns_the_same_code(home):
    alice, phone = home.register(), home.login()
    first = make(alice)
    joined(home)
    before = dump(home.path)
    assert make(phone) == first == make(alice)
    refused(alice.post(CODES, json={"operation_id": "make", "code": "8K3MQ9ZT4WXA0BCD"}), 409, "key_reused")
    refused(alice.post(CODES, json={"operation_id": "again", "code": CODE}), 409, "already_exists")
    assert dump(home.path) == before


def test_two_devices_create_one_code(home):
    alice, phone = home.register(), home.login()
    left, right = fixtures.race_writes(home.app.state.engine, lambda: make(alice), lambda: make(phone))
    assert left == right
    assert [code["id"] for code in open_codes(alice)] == [left["id"]]


# --- Sign-in --------------------------------------------------------------------

@pytest.mark.parametrize("used", ["2027-03-01T00:10:00", "2027-03-01T23:50:00"])
def test_a_session_ends_after_30_whole_days_without_use(home, clock, used):
    clock.value = at("2027-02-10T09:00:00")
    alice, idle = home.register(), home.login()
    clock.value = at(used)
    assert alice.get("/api/account").status_code == 200
    clock.value = at("2027-03-31T23:59:59")
    refused(idle.get("/api/account"), 401, "sign_in_required")
    with read_transaction(home.app.state.engine) as connection:
        assert accounts.one(connection, "SELECT max(expires_at) AS last FROM sessions")["last"] == at("2027-04-01T00:00:00")
    clock.value = at("2027-04-01T00:00:00")
    refused(alice.get("/api/account"), 401, "sign_in_required")
    clock.value -= 1
    assert alice.get("/api/account").status_code == 200


def test_a_session_renews_once_a_day(home, clock):
    alice = home.register()
    clock.value = at("2027-03-01T23:00:00")
    before = dump(home.path)
    alice.get("/api/account")
    assert dump(home.path) == before
    clock.value = at("2027-03-31T22:59:00")
    alice.get("/api/account")
    renewed = dump(home.path)
    assert str(int(at("2027-05-01T00:00:00"))) in str(renewed["sessions"])
    assert {**renewed, "sessions": before["sessions"]} == before
    clock.value += 60 * 60
    for url in ("/api/recipes", "/api/account", CODES):
        assert alice.get(url).status_code == 200
    assert dump(home.path) == renewed
    clock.value = at("2027-04-30T23:59:59")
    assert alice.get("/api/account").status_code == 200


@pytest.mark.alone
def test_a_due_renewal_never_holds_up_a_read(home, clock):
    alice = home.register()
    clock.advance(86400)
    before = dump(home.path)
    with locked(home):
        started = time.monotonic()
        assert alice.get("/api/recipes").json() == {"recipes": []}
        assert time.monotonic() - started < 1
    assert dump(home.path) == before
    assert alice.get("/api/recipes").status_code == 200
    assert dump(home.path)["sessions"] != before["sessions"]
    # The short wait of a renewal does not stay with the pooled connection.
    with home.app.state.engine.connect() as connection:
        assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar() == 5000


def test_a_renewal_never_brings_back_a_session(home, clock, monkeypatch):
    """Signed out on the way between the check and the renewal."""
    alice, phone = home.register(), home.login()
    clock.advance(86400)
    phone.get("/api/account")
    real = accounts.brief_write_transaction

    @contextmanager
    def late(engine):
        monkeypatch.setattr(accounts, "brief_write_transaction", real)
        with closing(sqlite3.connect(home.path)) as other:
            other.execute("DELETE FROM sessions")
            other.commit()
        with real(engine) as connection:
            yield connection
    monkeypatch.setattr(accounts, "brief_write_transaction", late)
    alice.get("/api/account")
    assert dump(home.path)["sessions"] == []


def test_signing_in_deletes_only_expired_sessions(home, clock):
    alice, bob = home.register(), home.register("bob")
    clock.value = at("2027-03-20T12:00:00")
    assert bob.get("/api/account").status_code == 200
    clock.value = at("2027-04-01T00:00:00")
    assert len(dump(home.path)["sessions"]) == 2
    carol = home.register("carol")
    assert len(dump(home.path)["sessions"]) == 2
    refused(alice.get("/api/account"), 401, "sign_in_required")
    assert bob.get("/api/account").status_code == carol.get("/api/account").status_code == 200


# --- Passwords ------------------------------------------------------------------

def test_a_password_change_follows_the_registration_rules(home):
    alice = home.register()
    before = dump(home.path)
    for new in ("a" * 7, "a" * 129):
        refused(change(alice, new=new), 422, "invalid_request")
    assert dump(home.path) == before
    for key, current, new in (("short", "password123", "a" * 8), ("long", "a" * 8, "b" * 128)):
        assert change(alice, current, new, key).json() == {"ok": True}
        assert sign_in(home, password=new).status_code == 200
        refused(sign_in(home, password=current), 401, "invalid_credentials")


def test_a_password_change_ends_only_the_other_sessions(home):
    alice, phone, bob = home.register(), home.login(), home.register("bob")
    make(alice)
    carol = joined(home)
    assert change(alice).status_code == 200
    refused(phone.get("/api/account"), 401, "sign_in_required")
    for client in (alice, bob, carol):
        assert client.get("/api/account").status_code == 200


def test_a_wrong_current_password_changes_nothing(home):
    alice, phone = home.register(), home.login()
    before = dump(home.path)
    for current, new in (("password124", "password456"), ("no", "password456"), ("", "password456"),
                         ("x" * 5000, "password456"), ("\ud800" * 9, "password456"), ("password124", "password123")):
        refused(change(alice, current, new), 403, "wrong_password")
    assert dump(home.path) == before
    assert change(alice).status_code == 200  # The refused key is free again.
    refused(phone.get("/api/account"), 401, "sign_in_required")


class Interrupted:
    """Checks passwords as usual, and runs one action just after the next check."""

    def __init__(self, action):
        self.action, self.hash = action, accounts.passwords.hash

    def verify(self, password, hashed):
        found = REAL.verify(password, hashed)
        action, self.action = self.action, None
        if action:
            action()
        return found


REAL = accounts.passwords


def test_a_sign_in_with_the_old_password_loses_the_race(home, monkeypatch):
    alice = home.register()
    monkeypatch.setattr(accounts, "passwords", Interrupted(lambda: fixtures.discard_success(lambda: change(alice))))
    refused(sign_in(home), 401, "invalid_credentials")
    assert len(dump(home.path)["sessions"]) == 1
    assert sign_in(home, password="password456").status_code == 200


def test_two_password_changes_race(home):
    alice, phone = home.register(), home.login()
    results = fixtures.race_writes(home.app.state.engine, lambda: change(alice, new="password-one", key="one"),
                                   lambda: change(phone, new="password-two", key="two"))
    assert sorted(result.status_code for result in results) == [200, 403]
    winner = "password-one" if results[0].status_code == 200 else "password-two"
    assert [sign_in(home, password=p).status_code for p in ("password-one", "password-two")] == (
        [200, 401] if winner == "password-one" else [401, 200])


def test_one_password_change_sent_twice_changes_it_once(home, monkeypatch):
    alice = home.register()
    left, right = fixtures.race_writes(home.app.state.engine, lambda: change(alice), lambda: change(alice))
    assert (left.status_code, right.status_code) == (200, 200) and left.json() == right.json()
    assert len(dump(home.path)["operations"]) == 1
    # The second is checked entirely between the check and the write of the first.
    monkeypatch.setattr(accounts, "passwords", Interrupted(
        lambda: fixtures.discard_success(lambda: change(alice, "password456", "password789", "twice"))))
    assert change(alice, "password456", "password789", "twice").json() == {"ok": True}
    assert len(dump(home.path)["operations"]) == 2


def test_a_repeated_password_change_changes_nothing(home):
    alice = home.register()
    first = change(alice)
    phone = signed_in(home, sign_in(home, password="password456"))
    before = dump(home.path)
    assert change(alice).json() == first.json()
    refused(change(alice, new="password789"), 409, "key_reused")
    refused(change(alice, current="password456"), 409, "key_reused")
    refused(change(phone), 409, "key_reused")  # Its fingerprint needs the first session's token.
    assert dump(home.path) == before
    assert phone.get("/api/account").status_code == 200


def test_a_password_is_stored_and_logged_nowhere(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    caplog.set_level(logging.DEBUG, "sqlalchemy.engine")
    path = tmp_path / "platform.sqlite"
    old, new = "password123", "correct horse battery"
    with fixtures.installation(path) as home:
        alice = home.register()
        token = alice.headers["Authorization"].removeprefix("Bearer ")
        replies = change(alice, old, new).text + change(alice, old, new).text
        replies += change(alice, "wrong horse battery", new, "wrong").text
        replies += alice.post(PASSWORD, json={"operation_id": "x", "current_password": new, "new_password": 5}).text
        replies += sign_in(home, password=new).text
    kept = stored(path)
    for secret in (old, new, "wrong horse battery"):
        assert secret not in caplog.text + kept + replies
    assert token not in kept + caplog.text
    # Nobody with only the file can test a guess against the saved request.
    with closing(sqlite3.connect(path)) as db:
        [saved] = db.execute("SELECT payload_hash FROM operations").fetchone()
        assert db.execute("SELECT count(*) FROM operations").fetchone() == (1,)
    fields = {"current_password": old, "new_password": new}
    assert saved != fixtures.request_hash("account.password", fields)


# --- Every account route --------------------------------------------------------

def test_account_routes_need_a_sign_in(home):
    made = make(home.register())
    guest = home.client()
    before = dump(home.path)
    for response in (guest.get("/api/account"), guest.get(CODES), cancel(guest, made["id"]), change(guest),
                     guest.post(CODES, json={"operation_id": "x", "code": CODE}), guest.post("/api/logout")):
        refused(response, 401, "sign_in_required")
    assert dump(home.path) == before


def test_another_household_cannot_cancel_a_code(home):
    alice, bob = home.register(), home.register("bob")
    made = make(alice)
    foreign, unknown = cancel(bob, made["id"]), cancel(bob, "nothing")
    refused(foreign, 404, "not_found")
    assert foreign.json() == unknown.json()
    assert open_codes(bob) == []
    joined(home)


def test_invalid_account_input_saves_nothing(home):
    alice = home.register()
    make(alice)
    before = dump(home.path)
    for body in ({"operation_id": "a", "current_password": "password123", "new_password": "a" * 7},
                 {"operation_id": "a", "current_password": "password123", "new_password": "a" * 129},
                 {"operation_id": "a", "new_password": "password456"},
                 {"current_password": "password123", "new_password": "password456"}):
        refused(alice.post(PASSWORD, json=body), 422, "invalid_request")
    for code in (CODE[:-1], CODE + "0", CODE.lower(), "7K3MQ9ZT4WXA0BCI", None):
        refused(alice.post(CODES, json={"operation_id": "b", "code": code}), 422, "invalid_request")
    refused(alice.post(CODES, json={"operation_id": "b"}), 422, "invalid_request")
    refused(join(home, "no spaces"), 422, "invalid_request")
    assert dump(home.path) == before
    joined(home)


def test_an_interrupted_registration_or_password_change_rolls_back(home):
    alice, _ = home.register(), home.login()
    make(alice)
    before = dump(home.path)
    engine = home.app.state.engine
    with engine.begin() as db:
        db.exec_driver_sql("""CREATE TRIGGER fixture_session AFTER INSERT ON sessions
            BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
    with pytest.raises(Exception, match="fixture failure"):
        join(home)
    with engine.begin() as db:
        db.exec_driver_sql("DROP TRIGGER fixture_session")
    assert dump(home.path) == before
    with fixtures.fail_after_write(engine), pytest.raises(Exception, match="fixture failure"):
        change(alice)
    assert dump(home.path) == before
    joined(home)
    assert change(alice).status_code == 200


# --- A busy database ------------------------------------------------------------

@pytest.mark.alone
def test_a_write_waits_five_seconds_for_the_lock(home):
    alice = home.register()
    before = dump(home.path)
    with locked(home):
        started = time.monotonic()
        response = alice.post("/api/recipes", json={"operation_id": "soup", "document": {"title": "Soup"}})
        assert 4.5 < time.monotonic() - started < 9
    assert (response.status_code, response.json()) == (503, BUSY)
    assert dump(home.path) == before


@contextmanager
def commits(engine):
    counted = []

    def count(connection):
        counted.append(connection)
    event.listen(engine, "commit", count)
    try:
        yield counted
    finally:
        event.remove(engine, "commit", count)


@pytest.mark.parametrize("route", SAMPLES)
def test_every_write_answers_busy_and_saves_nothing(installed, route):
    """Then the same request, sent again, commits once. More than one commit could save only a part."""
    values, body, _ = SAMPLES[route](Kitchen(installed.alice, installed.remote))
    method, path = route.split(" ")
    engine = installed.app.state.engine

    def send():
        return installed.alice.request(method, path.format(**values), json={"operation_id": "key", **body})
    start = installed.dump()
    home = fixtures.Platform(engine.url.database, installed.app, None)
    with impatient(engine), locked(home):
        response = send()
        assert (response.status_code, response.json()) == (503, BUSY)
    assert installed.dump() == start
    with commits(engine) as counted:
        first = send()
    assert first.is_success, first.text
    # An offline evaluation reserves its run, which a busy finish leaves to its deadline. A cooking plan is saved
    # whole, and then its reply gets a summary, which a busy finish leaves out.
    twice = ("POST /api/evaluation-runs", "PUT /api/recipes/{recipe_id}/cooking-plan")
    assert len(counted) == (2 if route in twice else 1)
    saved = installed.dump()
    assert saved != start
    assert send().json() == first.json()
    assert installed.dump() == saved


def test_an_account_write_answers_busy_and_saves_nothing(home):
    alice, phone = home.register(), home.login()
    make(alice)
    before = dump(home.path)
    sends = [lambda: join(home), lambda: sign_in(home), lambda: phone.post("/api/logout"), lambda: change(alice),
             lambda: home.client().post("/api/register", headers={"X-Registration-Code": "fixture-code"},
                                        json={"username": "dave", "password": "password123"}),
             lambda: alice.post("/api/imports", content=b"Soup", headers={
                 "Content-Type": "text/plain", "X-Operation-Key": "paste"})]
    with impatient(home.app.state.engine), locked(home):
        for send in sends:
            response = send()
            assert (response.status_code, response.json()) == (503, BUSY)
    assert dump(home.path) == before
    assert [send().is_success for send in sends] == [True] * 6


def _exchange_answer(k):
    exchange = k.exchange()
    return "POST", f"/api/prompt-exchanges/{exchange['id']}/validate", {"json": {"format": "json", "response": "{}"}}


def _check_cancel(k):
    draft = k.capture()
    stage = k.client.get(f"/api/imports/{draft['id']}/check").json()["check"]
    return "POST", f"/api/imports/{draft['id']}/check/cancel", {"json": {"job_id": stage["job_id"]}}


def _review_cancel(k):
    return "DELETE", f"/api/cook-reviews/{k.review()['id']}", {}


def _meal_review_cancel(k):
    route = "POST /api/cook-sessions/{cook_session_id}/cook-reviews"
    _, send = performed(k, route)
    review = send()
    return "DELETE", f"/api/cook-sessions/{review['cook_session_id']}/cook-reviews/{review['id']}", {}


def _picture(k):
    picture = io.BytesIO()
    Image.new("RGB", (2, 2), "white").save(picture, "PNG")
    return "POST", "/api/image-sources", {"content": picture.getvalue(), "headers": {
        "Content-Type": "image/png", "X-Operation-Key": "key"}}


def _bundle(k):
    return "POST", "/api/evaluation-bundles/import", {
        "content": (Path(__file__).parent / "fixtures/bundle_v1.json").read_bytes(),
        "headers": {"X-Operation-Key": "key"}}


@pytest.mark.parametrize("build", [_exchange_answer, _check_cancel, _review_cancel, _meal_review_cancel, _picture, _bundle])
def test_a_write_without_an_operation_id_answers_busy(installed, build):
    method, url, sent = build(Kitchen(installed.alice, installed.remote))
    engine = installed.app.state.engine
    before = installed.dump()
    with impatient(engine), locked(fixtures.Platform(engine.url.database, installed.app, None)):
        response = installed.alice.request(method, url, **sent)
        assert (response.status_code, response.json()) == (503, BUSY)
    assert installed.dump() == before
    response = installed.alice.request(method, url, **sent)
    assert response.is_success, response.text
    assert installed.dump() != before


def test_a_busy_write_commits_once_when_sent_again(home):
    alice = home.register()

    def save():
        return alice.post("/api/recipes", json={"operation_id": "soup", "document": {"title": "Soup"}})
    with impatient(home.app.state.engine), locked(home):
        assert save().json() == BUSY
    first = save()
    assert first.status_code == 201 and save().json() == first.json()
    rows = dump(home.path)
    assert (len(rows["recipes"]), len(rows["revisions"]), len(rows["operations"])) == (1, 1, 1)


def test_a_commit_that_waits_for_a_reader_saves_nothing(home):
    alice = home.register()
    before = dump(home.path)

    def save():
        return alice.post("/api/recipes", json={"operation_id": "soup", "document": {"title": "Soup"}})
    with impatient(home.app.state.engine), closing(sqlite3.connect(home.path, isolation_level=None)) as reader:
        reader.execute("BEGIN")
        reader.execute("SELECT count(*) FROM users").fetchone()
        response = save()
        assert (response.status_code, response.json()) == (503, BUSY)
        reader.execute("ROLLBACK")
    assert dump(home.path) == before
    assert save().status_code == 201


def test_a_busy_read_says_nothing_about_saving(home):
    alice = home.register()
    with impatient(home.app.state.engine), closing(sqlite3.connect(home.path, isolation_level=None)) as other:
        other.execute("BEGIN EXCLUSIVE")
        message = refused(alice.get("/api/recipes"), 503, "busy")["message"]
        other.execute("ROLLBACK")
    assert message == "The database is busy, so this could not be loaded. Trying again is safe."


def test_a_busy_read_never_claims_a_save(home, monkeypatch):
    """Opening the list closes a run whose deadline has passed, before it reads."""
    alice, engine = home.register(), home.app.state.engine

    def crash(*_):
        raise RuntimeError("fixture failure")
    monkeypatch.setattr(evaluation_runs, "_replay", crash)
    with pytest.raises(RuntimeError, match="fixture failure"):
        alice.post("/api/evaluation-runs", json={
            "operation_id": "run", "manifest_id": "p09", "baseline": "platform_cards"})
    later = time.time() + evaluation_runs.TIME_LIMIT + evaluation_runs.GRACE + 1
    monkeypatch.setattr(evaluation_runs, "now", lambda: int(later))
    with closing(sqlite3.connect(home.path, isolation_level=None, check_same_thread=False)) as other:
        def take(connection, cursor, statement, parameters, context, many):
            if statement == "BEGIN" and counted and not other.in_transaction:
                other.execute("BEGIN EXCLUSIVE")
        with impatient(engine), commits(engine) as counted:
            event.listen(engine, "before_cursor_execute", take)
            response = alice.get("/api/evaluation-runs")
            event.remove(engine, "before_cursor_execute", take)
        assert counted
        other.execute("ROLLBACK")
    assert "could not be loaded" in refused(response, 503, "busy")["message"]


def test_a_read_after_a_save_never_says_that_nothing_was_saved(installed):
    """A conversion is read again once it is saved. Another connection takes the file in between."""
    route = "POST /api/recipes/{recipe_id}/engineering-conversions"
    values, body, _ = SAMPLES[route](Kitchen(installed.alice, installed.remote))
    engine = installed.app.state.engine
    with closing(sqlite3.connect(engine.url.database, isolation_level=None, check_same_thread=False)) as other:
        def take(connection, cursor, statement, parameters, context, many):
            if statement == "BEGIN" and counted and not other.in_transaction:
                other.execute("BEGIN EXCLUSIVE")
        with impatient(engine), commits(engine) as counted:
            event.listen(engine, "before_cursor_execute", take)
            response = installed.alice.post(route.split(" ")[1].format(**values), json={"operation_id": "key", **body})
            event.remove(engine, "before_cursor_execute", take)
        other.execute("ROLLBACK")
    detail = refused(response, 503, "busy")
    assert "was saved" in detail["message"] and "nothing" not in detail["message"]
    assert installed.dump()["conversions"]


def test_another_database_error_is_not_busy(home):
    alice = home.register()
    with home.app.state.engine.begin() as db:
        db.exec_driver_sql("ALTER TABLE recipes RENAME TO misplaced")
    with pytest.raises(Exception, match="no such table"):
        alice.get("/api/recipes")
    from fastapi.testclient import TestClient
    with TestClient(home.app, raise_server_exceptions=False) as client:
        response = client.get("/api/recipes", headers=dict(alice.headers))
    assert response.status_code == 500 and "busy" not in response.text


def test_a_source_check_commits_once(tmp_path, monkeypatch):
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    with fixtures.installation(tmp_path / "platform.sqlite") as home:
        alice = home.register()
        recipe = Kitchen(alice, remote).sourced()
        url, engine = f"/api/recipes/{recipe['id']}/refresh", home.app.state.engine

        def check(key, minutes):
            remote.body = page(minutes=minutes)
            return alice.post(url, json={"operation_id": key})
        older = check("older", "40 minutes").json()
        before = dump(home.path)
        # Another connection takes the lock as soon as this check has saved anything.
        with closing(sqlite3.connect(home.path, isolation_level=None, check_same_thread=False)) as other:
            with impatient(engine), commits(engine) as counted:
                def take(connection, cursor, statement, parameters, context, many):
                    if statement.startswith("BEGIN") and counted and not other.in_transaction:
                        other.execute("BEGIN IMMEDIATE")
                event.listen(engine, "before_cursor_execute", take)
                newer = check("newer", "45 minutes")
                event.remove(engine, "before_cursor_execute", take)
            assert other.in_transaction
            other.execute("ROLLBACK")
        assert newer.status_code == 200, newer.text
        assert len(counted) == 1
        rows = dump(home.path)
        assert len(rows["imports"]) == len(before["imports"]) + 1
        assert sum("recipe.refresh_checked" in row for row in rows["observations"]) == 2
        assert alice.get("/api/imports/" + older["import"]["id"]).json()["state"] == "rejected"
        assert alice.get(url).json()["proposal"]["import"]["id"] == newer.json()["import"]["id"]
        with impatient(engine), locked(home):
            assert check("third", "50 minutes").json() == BUSY
        assert dump(home.path) == rows


def test_an_evaluation_run_survives_a_busy_finish(home, monkeypatch):
    alice = home.register()
    taken = []

    def replay(*args):
        other = sqlite3.connect(home.path, isolation_level=None, check_same_thread=False)
        other.execute("BEGIN IMMEDIATE")
        taken.append(other)
        return {"error": "evaluator_exited"}
    monkeypatch.setattr(evaluation_runs, "_replay", replay)
    body = {"operation_id": "run", "manifest_id": "p09", "baseline": "platform_cards"}
    with impatient(home.app.state.engine):
        response = alice.post("/api/evaluation-runs", json=body)
    taken[0].close()
    assert response.status_code == 201, response.text
    url = "/api/evaluation-runs/" + response.json()["run_id"]
    assert alice.get(url).json()["state"] == "running"
    later = time.time() + evaluation_runs.TIME_LIMIT + evaluation_runs.GRACE + 1
    monkeypatch.setattr(evaluation_runs, "now", lambda: int(later))
    ended = alice.get(url).json()
    assert (ended["state"], ended["error"]["code"]) == ("failed", "interrupted")
