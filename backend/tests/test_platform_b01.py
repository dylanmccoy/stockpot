"""B01: chef or dev mode, the household's dinner time, and the last columns that the screens need."""
from contextlib import closing, contextmanager
import json
import sqlite3

import pytest
from sqlalchemy import event

from tests.platform_fixtures import (cook_session, discard_success, dish_of, installation, platform, race_writes, recipe,
                                     restore_backup, stock)
from tests.test_platform_e05a import archive, everything, purge, removal, rows
from tests.test_platform_e07a import abandon, check, ingredient, mash, member, opened, pasta, step
from tests.test_platform_e07b import iso, kitchen, moment, noon, on, start, write
from tests.test_platform_e08a1b import put as schedule
from tests.test_platform_e08b import amounts, guide, task
from tests.test_platform_e09b import ask_review, complete, discard, done, review
from tests.test_platform_p07 import Remote
from tests.test_platform_write_contract import Kitchen

MODE, DINNER, KITCHEN = "/api/preferences/interface", "/api/preferences/household", "/api/preferences/kitchen-view"
# Each settings route with its default, another valid value and its stale code.
SETTINGS = {
    MODE: ({"mode": "chef"}, {"mode": "dev"}, "interface_preferences_changed"),
    DINNER: ({"dinner_at": "18:30"}, {"dinner_at": "19:15"}, "household_settings_changed"),
}
BAD_TIMES = ["24:00", "18:60", "8:30", "18:30:00", "18:30 ", "18:30\n", "", 1830, None]


def put(client, url, version, operation=None, **fields):
    return client.put(url, json={"operation_id": operation or f"save-{version}", "version": version, **fields})


def saved(response, version=None):
    assert response.is_success, response.text
    assert version is None or response.json()["version"] == version
    return response.json()


def refusal(response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["detail"]["code"] == code, response.text
    return response.json()["detail"]


def events(platform, action):
    """The recorded choices of one kind, oldest first."""
    found = [json.loads(envelope) for envelope, in rows(platform, "SELECT envelope FROM observations ORDER BY rowid")]
    return [each for each in found if each["action"] == action]


# Settings


@pytest.mark.parametrize("url", SETTINGS)
def test_defaults_are_read_and_nothing_is_saved(platform, url):
    client = platform.register()
    before = everything(platform)
    assert saved(client.get(url)) == {"version": 0, **SETTINGS[url][0]}
    assert everything(platform) == before


@pytest.mark.parametrize("url", SETTINGS)
def test_settings_need_sign_in(platform, url):
    platform.register()
    before = everything(platform)
    guest = platform.client()
    assert guest.get(url).status_code == 401
    assert put(guest, url, 0, **SETTINGS[url][1]).status_code == 401
    assert everything(platform) == before


def test_a_mode_is_personal_and_a_dinner_time_is_shared(platform):
    client, other, stranger = platform.register(), member(platform), platform.register("bob")
    assert saved(put(client, MODE, 0, mode="dev")) == {"version": 1, "mode": "dev"}
    assert saved(put(client, DINNER, 0, "dinner", dinner_at="19:15")) == {"version": 1, "dinner_at": "19:15"}
    laptop = platform.login()
    assert saved(laptop.get(MODE)) == {"version": 1, "mode": "dev"}
    assert saved(other.get(MODE)) == {"version": 0, "mode": "chef"}
    for one in (laptop, other):
        assert saved(one.get(DINNER)) == {"version": 1, "dinner_at": "19:15"}
    assert saved(stranger.get(MODE)) == {"version": 0, "mode": "chef"}
    assert saved(stranger.get(DINNER)) == {"version": 0, "dinner_at": "18:30"}
    # The other member can change the household's.
    saved(put(other, DINNER, 1, dinner_at="20:00"), 2)
    assert saved(client.get(DINNER)) == {"version": 2, "dinner_at": "20:00"}


def test_the_first_and_last_minute_of_a_day_are_saved(platform):
    client = platform.register()
    for version, time in enumerate(("00:00", "18:30", "23:59")):
        assert saved(put(client, DINNER, version, dinner_at=time)) == {"version": version + 1, "dinner_at": time}
        assert saved(client.get(DINNER))["dinner_at"] == time


@pytest.mark.parametrize("url", SETTINGS)
def test_an_invalid_setting_is_refused(platform, url):
    client = platform.register()
    _, chosen, _ = SETTINGS[url]
    field, = chosen
    kept = saved(put(client, url, 0, **chosen))
    before = everything(platform)
    good = {"operation_id": "bad", "version": 1, **chosen}
    bad = [{**good, field: value} for value in (BAD_TIMES if url == DINNER else ["admin", "Dev", "", 1, None])]
    bad += [{name: value for name, value in good.items() if name != left_out} for left_out in good]
    bad += [{**good, "version": -1}, {**good, "operation_id": ""}, {**good, "operation_id": "internal:1"},
            {**good, "household_id": "other"}]
    for body in bad:
        refusal(client.put(url, json=body), 422, "invalid_request")
    assert everything(platform) == before
    assert saved(client.get(url)) == kept


@pytest.mark.parametrize("url", SETTINGS)
def test_a_stale_or_repeated_save(platform, url):
    client, laptop = platform.register(), platform.login()
    default, chosen, code = SETTINGS[url]
    discard_success(lambda: put(client, url, 0, "first", **chosen))
    first = {"version": 1, **chosen}
    before = everything(platform)
    assert refusal(put(laptop, url, 0, "late", **default), 409, code)["version"] == 1
    assert saved(put(client, url, 0, "first", **chosen)) == first
    refusal(put(client, url, 0, "first", **default), 409, "key_reused")
    refusal(put(client, url, 1, "first", **chosen), 409, "key_reused")
    assert everything(platform) == before
    saved(put(laptop, url, 1, "second", **default), 2)
    # The first reply comes back, and the newer value stays.
    assert saved(put(client, url, 0, "first", **chosen)) == first
    assert saved(client.get(url)) == {"version": 2, **default}


@pytest.mark.parametrize("url", SETTINGS)
def test_two_devices_commit_one_save(platform, url):
    client, laptop = platform.register(), platform.login()
    chosen = SETTINGS[url][1]
    replies = race_writes(platform.app.state.engine, *(
        lambda who=who: put(who, url, 0, "same", **chosen) for who in (client, laptop)))
    assert [saved(reply) for reply in replies] == [{"version": 1, **chosen}] * 2
    assert len(rows(platform, "SELECT 1 FROM operations")) == len(rows(platform, "SELECT 1 FROM observations")) == 1


def test_two_people_race_for_the_dinner_time(platform):
    client, other = platform.register(), member(platform)
    replies = race_writes(platform.app.state.engine, lambda: put(client, DINNER, 0, dinner_at="19:00"),
                          lambda: put(other, DINNER, 0, dinner_at="20:00"))
    won, lost = sorted(replies, key=lambda reply: reply.status_code)
    assert refusal(lost, 409, "household_settings_changed")["version"] == 1
    assert saved(client.get(DINNER)) == saved(won, 1)


@pytest.mark.parametrize("url, action, source", [(MODE, "display.interface", "interface.mode"),
                                                 (DINNER, "household.settings", "household.dinner_at")])
def test_one_observation_for_each_change(platform, url, action, source):
    client = platform.register()
    (field, default), (_, chosen) = (next(iter(values.items())) for values in SETTINGS[url][:2])
    saved(put(client, url, 0, **{field: default}), 1)
    assert events(platform, action) == []
    for _ in range(2):
        saved(put(client, url, 1, **{field: chosen}), 2)
    saved(put(client, url, 2, **{field: chosen}), 3)
    found, = events(platform, action)
    assert (found["source"], found["suggestion"], found["result"], found["choice"]) == (
        source, default, chosen, "deliberate")
    assert found["alternatives"] == (["chef", "dev"] if url == MODE else None)


def test_each_setting_has_its_own_version(platform):
    client = platform.register()
    recipe(client)
    urls = {MODE: {"mode": "dev"}, DINNER: {"dinner_at": "19:00"},
            "/api/preferences/recipe-view": {"format": "engineering"},
            KITCHEN: {"density": "compact", "text_size": 100, "theme": "dark", "monochrome": False}}
    revisions = rows(platform, "SELECT * FROM revisions")
    for number, (url, fields) in enumerate(urls.items()):
        others = {other: saved(client.get(other)) for other in urls if other != url}
        method = "PATCH" if url.endswith("recipe-view") else "PUT"
        saved(client.request(method, url, json={"operation_id": f"k{number}", "version": 0, **fields}), 1)
        assert {other: saved(client.get(other)) for other in others} == others
    assert rows(platform, "SELECT * FROM revisions") == revisions


# Timers


def links(timer):
    return {name: timer[name] for name in ("step", "action")}


def dinner(client):
    """Mash as two dishes, and pasta over its own sauce. Returns the cook session, both recipes and the sauce's scope."""
    red, noodles = pasta(client)
    made = mash(client)
    identity = cook_session(client, [dish_of(made, id="mash"), dish_of(made, id="more"), dish_of(noodles, id="pasta")])["id"]
    batch, = [scope["scope_id"] for scope in opened(client, identity)["snapshot"]["scopes"] if scope["batch_id"]]
    return identity, made, noodles, red, batch


def test_a_timer_names_a_step_an_action_or_neither(kitchen):
    client, laptop = kitchen.register(), kitchen.login()
    identity, made, _, red, batch = dinner(client)
    wanted = [{"step": {"scope_id": "mash", "step_id": step(made, 1)}, "action": None},
              {"step": {"scope_id": batch, "step_id": step(red)}, "action": None},
              {"step": None, "action": {"scope_id": "mash", "action_id": "rest"}},
              {"step": None, "action": None}]
    for number, sent in enumerate(wanted):
        reply = saved(start(client, identity, number + 1, **sent), number + 2)
        assert [links(timer) for timer in reply["timers"]] == wanted[:number + 1]
    # A client that knows no steps leaves the field out.
    reply = saved(start(client, identity, 5), 6)
    assert [links(timer) for timer in opened(laptop, identity)["timers"]] == [*wanted, {"step": None, "action": None}]


def test_one_recipe_as_two_dishes(kitchen):
    client = kitchen.register()
    identity, made, *_ = dinner(client)
    saved(start(client, identity, 1, step={"scope_id": "more", "step_id": step(made)}), 2)
    assert [timer["step"] for timer in opened(client, identity)["timers"]] == [{"scope_id": "more", "step_id": step(made)}]


def test_a_wrong_timer_link_starts_nothing(kitchen):
    client, stranger = kitchen.register(), kitchen.register("bob")
    identity, made, noodles, red, batch = dinner(client)
    right = {"scope_id": "mash", "step_id": step(made)}
    before = everything(kitchen)
    for scope_id, step_id in (("none", step(made)), ("mash", step(noodles)), ("pasta", step(made)), ("pasta", step(red)),
                              (batch, step(noodles)), ("mash", ingredient(made)), ("mash", "melt"), ("mash", "none")):
        refusal(start(client, identity, 1, step={"scope_id": scope_id, "step_id": step_id}), 422, "invalid_request")
    refusal(start(client, identity, 1, step=right, action={"scope_id": "mash", "action_id": "melt"}), 422, "invalid_request")
    for partial in ({"scope_id": "mash"}, {"step_id": step(made)}, {**right, "action_id": "melt"}):
        refusal(start(client, identity, 1, step=partial), 422, "invalid_request")
    assert start(stranger, identity, 1, step=right).status_code == 404
    assert everything(kitchen) == before


def test_a_reused_key_with_both_links(kitchen):
    client = kitchen.register()
    identity, made, *_ = dinner(client)
    right, action = {"scope_id": "mash", "step_id": step(made)}, {"scope_id": "mash", "action_id": "melt"}
    discard_success(lambda: start(client, identity, 1, operation="timer", step=right))
    first = start(client, identity, 1, operation="timer", step=right).json()
    before = everything(kitchen)
    for changed in ({"step": {**right, "step_id": step(made, 1)}}, {"step": {**right, "scope_id": "more"}}, {},
                    {"action": action}, {"step": right, "action": action}):
        refusal(start(client, identity, 1, operation="timer", **changed), 409, "key_reused")
    assert everything(kitchen) == before
    saved(on(client, identity, first["timer_id"], "cancel", 2), 3)
    assert start(client, identity, 1, operation="timer", step=right).json() == first
    assert first["timers"][0]["step"] == right


def test_a_step_stays_through_every_timer_action(kitchen, noon):
    client = kitchen.register()
    identity, made, *_ = dinner(client)
    link = {"scope_id": "mash", "step_id": step(made)}
    first = saved(start(client, identity, 1, step=link), 2)["timer_id"]
    assert links(saved(on(client, identity, first, "pause", 2), 3)["timers"][0]) == {"step": link, "action": None}
    assert links(saved(on(client, identity, first, "resume", 3), 4)["timers"][0]) == {"step": link, "action": None}
    second = saved(start(client, identity, 4, step=link), 5)["timer_id"]
    saved(on(client, identity, second, "cancel", 5), 6)
    noon.value = moment("13:00")
    assert opened(client, identity)["timers"][0]["status"] == "overdue"
    assert saved(on(client, identity, first, "acknowledge", 6), 7)["timers"] == []
    assert rows(kitchen, "SELECT scope_id, step_id, action_id, state FROM cook_session_timers ORDER BY state") == [
        ("mash", step(made), None, "acknowledged"), ("mash", step(made), None, "cancelled")]


def test_two_devices_start_one_step_timer(kitchen):
    client, laptop = kitchen.register(), kitchen.login()
    identity, made, *_ = dinner(client)
    link = {"scope_id": "mash", "step_id": step(made)}
    first, second = race_writes(kitchen.app.state.engine, *(
        lambda who=who: start(who, identity, 1, operation="same", step=link) for who in (client, laptop)))
    assert saved(first, 2) == saved(second, 2)
    assert [timer["step"] for timer in opened(client, identity)["timers"]] == [link]


# Last activity


def touched(platform):
    return dict(rows(platform, "SELECT id, touched_at FROM cook_sessions"))


def every_write(client, noon):
    """Each kind of write that raises the version of a cook session, in an order that works. `send` can be repeated."""
    made = mash(client)
    identity = cook_session(client, [dish_of(made, id="mash"), dish_of(made, id="more")], "main")["id"]
    other = cook_session(client, [dish_of(made, id="mash")], "other")["id"]
    timers = {}
    melt = "mash:action:melt"

    def timer(name, version):
        def send():
            response = start(client, identity, version, operation=name, step={"scope_id": "mash", "step_id": step(made)})
            timers[name] = response.json().get("timer_id")
            return response
        return send

    yield identity, "check a step", lambda: check(client, identity, 1, ("mash", "step", step(made)))
    yield identity, "guidance mode", lambda: guide(client, identity, 2, "guided")
    yield identity, "pause", lambda: write(client, identity, "pause", 3)
    yield identity, "resume", lambda: write(client, identity, "resume", 4)
    yield identity, "schedule", lambda: schedule(client, identity, 5)
    yield identity, "start a task", lambda: task(client, identity, melt, "start", 6)
    yield identity, "delay a task", lambda: task(client, identity, melt, "delay", 7, **amounts(active="5"))
    yield identity, "complete a task", lambda: task(client, identity, melt, "complete", 8)
    yield identity, "undo a task", lambda: task(client, identity, melt, "undo", 9, action="complete")
    yield identity, "pause again", lambda: write(client, identity, "pause", 10)
    yield identity, "resume with a schedule", lambda: write(client, identity, "resume", 11)
    yield identity, "start a timer", timer("first", 12)
    yield identity, "pause a timer", lambda: on(client, identity, timers["first"], "pause", 13)
    yield identity, "resume a timer", lambda: on(client, identity, timers["first"], "resume", 14)
    yield identity, "cancel a timer", lambda: on(client, identity, timers["first"], "cancel", 15)
    yield identity, "start another timer", timer("second", 16)
    noon.advance(3600)
    yield identity, "acknowledge a timer", lambda: on(client, identity, timers["second"], "acknowledge", 17)
    session = {"id": identity}
    some = review(client, session, "mash", operation="some", version=18)
    yield identity, "record a part", lambda: complete(client, session, some, operation="part", version=18, deduct=False)
    left = review(client, session, operation="left", version=19)
    yield identity, "record the last part", lambda: complete(client, session, left, operation="end", version=19, deduct=False)
    yield other, "abandon", lambda: abandon(client, other, 1)


def test_every_write_moves_touched_at(kitchen, noon):
    client = kitchen.register()
    seen = []
    for identity, name, send in every_write(client, noon):
        before = touched(kitchen)
        assert opened(client, identity)["started_at"] == iso("12:00")
        if not seen:
            assert set(before.values()) == {iso("12:00")}, "Start"
        noon.advance(60)
        version = opened(client, identity)["version"]
        saved(send(), version + 1)
        assert touched(kitchen) == {**before, identity: opened(client, identity)["read_at"]}, name
        assert touched(kitchen)[identity] > before[identity], name
        seen.append(name)
    assert len(seen) == 20
    assert {state for state, in rows(kitchen, "SELECT state FROM cook_sessions")} == {"completed", "abandoned"}


def test_reads_reviews_refusals_and_replays_leave_touched_at(kitchen, noon):
    client, laptop = kitchen.register(), kitchen.login()
    made = mash(client)
    started = cook_session(client, [dish_of(made, id="mash")])
    identity, line = started["id"], ("mash", "step", step(made))
    noon.value = moment("12:12")
    first = saved(check(client, identity, 1, line, operation="check"), 2)
    kept = touched(kitchen)
    assert kept == {identity: iso("12:12")}
    noon.value = moment("12:30")
    session = {"id": identity}
    for reader in (client, laptop):
        opened(reader, identity)
        saved(reader.get("/api/cook-sessions"))
    shown = review(client, session, version=2)
    saved(ask_review(client, session, operation="again", version=2))
    newest, = saved(client.get(f"/api/cook-sessions/{identity}/cook-reviews"))["cook_reviews"]
    assert newest["id"] != shown["id"]
    saved(discard(client, session, newest))
    assert saved(check(client, identity, 1, line, operation="check")) == first
    refusal(check(laptop, identity, 1, line, operation="late"), 409, "cook_session_changed")
    refusal(check(laptop, identity, 2, ("mash", "step", "none"), operation="wrong"), 422, "invalid_request")
    refusal(write(laptop, identity, "resume", 2), 409, "wrong_state")
    refusal(start(client, identity, 2, step={"scope_id": "mash", "step_id": "none"}), 422, "invalid_request")
    assert touched(kitchen) == kept
    saved(abandon(client, identity, 2, "abandon"), 3)
    closed = touched(kitchen)
    noon.value = moment("13:00")
    refusal(abandon(laptop, identity, 3, "twice"), 409, "already_closed")
    saved(abandon(client, identity, 2, "abandon"), 3)
    assert touched(kitchen) == closed == {identity: iso("12:30")}


def test_no_reply_names_touched_at(kitchen, noon):
    client = kitchen.register()
    for identity, name, send in every_write(client, noon):
        assert "touched_at" not in saved(send()), name
        assert "touched_at" not in opened(client, identity), name
        assert "touched_at" not in client.get("/api/cook-sessions").text, name


# Failures


@contextmanager
def failing_at(engine, number):
    """Fail the numbered change of a row. Yields the changes seen so far."""
    seen = []

    def fail(connection, cursor, statement, parameters, context, executemany):
        if statement.lstrip().split()[0].upper() in ("INSERT", "UPDATE", "DELETE"):
            seen.append(statement)
            if len(seen) == number:
                raise RuntimeError("fixture failure")

    event.listen(engine, "before_cursor_execute", fail)
    try:
        yield seen
    finally:
        event.remove(engine, "before_cursor_execute", fail)


def fail_everywhere(platform, send):
    """Fail each change of one write in turn. The last try has none left to fail, so it saves. Returns how many there are."""
    before, number = everything(platform), 1
    while True:
        with failing_at(platform.app.state.engine, number) as seen:
            try:
                saved(send())
            except RuntimeError:
                assert everything(platform) == before, seen
                number += 1
            else:
                return len(seen)


def test_a_failed_write_leaves_nothing(kitchen, noon):
    client = kitchen.register()
    for url, (_, chosen, _) in SETTINGS.items():
        for version, fields in enumerate((chosen, SETTINGS[url][0])):
            assert fail_everywhere(kitchen, lambda: put(client, url, version, url + str(version), **fields)) == 3, (
                "The setting, its observation and the reply")
    for _, name, send in every_write(client, noon):
        assert fail_everywhere(kitchen, send) >= 2, name


# Kitchen view theme


def theme(**changes):
    return {"density": "comfortable", "text_size": 100, "theme": "device", "monochrome": False, **changes}


def test_an_unknown_kitchen_theme_is_refused(platform):
    client = platform.register()
    kept = saved(put(client, KITCHEN, 0, **theme(theme="dark")), 1)
    before = everything(platform)
    for wrong in ("system", "Device", "", None):
        refusal(put(client, KITCHEN, 1, "wrong", **theme(theme=wrong)), 422, "invalid_request")
    assert everything(platform) == before
    assert saved(client.get(KITCHEN)) == kept


def test_a_theme_that_follows_the_device_is_saved(platform):
    client, laptop = platform.register(), platform.login()
    saved(put(client, KITCHEN, 0, **theme()), 1)
    assert events(platform, "display.kitchen_view") == []
    saved(put(client, KITCHEN, 1, **theme(theme="light")), 2)
    for _ in range(2):
        assert saved(put(client, KITCHEN, 2, **theme()), 3)["theme"] == "device"
    assert saved(laptop.get(KITCHEN))["theme"] == "device"
    assert [(found["suggestion"], found["result"], found["alternatives"], found["choice"])
            for found in events(platform, "display.kitchen_view")] == [
        ("device", "light", ["device", "light", "dark"], "deliberate"),
        ("light", "device", ["device", "light", "dark"], "deliberate")]


# What only the database holds


def undo(db, record, user):
    db.execute("INSERT INTO meal_cook_undos (record_id, undone_by, undone_at) VALUES (?, ?, ?)", (record, user, iso("13:00")))


def recorded(client):
    """A cook of Mash that is recorded. Returns the recipe and the record's ID."""
    made = mash(client)
    session = cook_session(client, [dish_of(made, id="mash")])
    reply = done(client, session, review(client, session), deduct=False)
    return made, reply["cook_record"]["id"]


def test_the_tables_refuse_bad_rows(platform):
    client = platform.register()
    _, record = recorded(client)
    session = cook_session(client, [dish_of(recipe(client, "soup"), id="soup")], "second")["id"]
    saved(put(client, MODE, 0, "mode", mode="dev"))
    saved(put(client, DINNER, 0, "dinner", dinner_at="19:00"))
    (user, household), = rows(platform, "SELECT id, household_id FROM users")

    def timer(scope, step_, action):
        return ("""INSERT INTO cook_session_timers (id, cook_session_id, label, scope_id, step_id, action_id,
            duration_seconds, started_at, state, deadline_at) VALUES ('t', ?, 'Boil', ?, ?, ?, 60, 'now', 'running', 'later')""",
                (session, scope, step_, action))
    refused = [("UPDATE household_settings SET dinner_at = ?", (time,)) for time in [*BAD_TIMES, "1a:00", "29:00"]]
    refused += [("UPDATE interface_preferences SET mode = ?", (mode,)) for mode in ("admin", "Dev", "", None)]
    refused += [(f"UPDATE {table} SET version = ?", (0,)) for table in ("interface_preferences", "household_settings")]
    refused += [("INSERT INTO interface_preferences VALUES (?, 1, 'chef')", (user,)),
                ("INSERT INTO household_settings VALUES (?, 1, '18:30')", (household,)),
                ("INSERT INTO interface_preferences VALUES (?, 1, 'chef')", ("nobody",)),
                ("INSERT INTO household_settings VALUES (?, 1, '18:30')", (None,)),
                ("UPDATE kitchen_view_preferences SET theme = ?", ("system",)),
                ("UPDATE cook_sessions SET touched_at = ?", (None,)),
                timer("soup", "step", "action"), timer("soup", None, None), timer(None, "step", None), timer(None, None, "action"),
                ("INSERT INTO meal_cook_undos VALUES (?, ?, 'now')", ("unknown", user)),
                ("INSERT INTO meal_cook_undos VALUES (?, ?, 'now')", (record, "nobody")),
                ("INSERT INTO meal_cook_undos VALUES (?, ?, ?)", (record, user, None))]
    saved(put(client, KITCHEN, 0, "kitchen", **theme()))
    with closing(sqlite3.connect(platform.path, isolation_level=None)) as db:
        db.execute("PRAGMA foreign_keys = ON")
        for sql, values in refused:
            with pytest.raises(sqlite3.IntegrityError):
                db.execute(sql, values)
        undo(db, record, user)
        for sql in (f"INSERT INTO meal_cook_undos VALUES ('{record}', '{user}', 'again')",
                    "UPDATE meal_cook_undos SET undone_at = 'later'", "DELETE FROM meal_cook_undos"):
            with pytest.raises(sqlite3.IntegrityError):
                db.execute(sql)
        for link in (("soup", "step", None), ("soup", None, "action"), (None, None, None)):
            db.execute(*timer(*link))
            db.execute("DELETE FROM cook_session_timers")
    assert rows(platform, "SELECT record_id, undone_by, undone_at FROM meal_cook_undos") == [(record, user, iso("13:00"))]


def test_an_undone_record_still_keeps_its_recipe(platform):
    client = platform.register()
    made = mash(client)
    session = cook_session(client, [dish_of(made, id="mash")])
    abandoned = cook_session(client, [dish_of(made, id="mash")], "abandoned")["id"]
    saved(abandon(client, abandoned, 1))
    archive(client, made)
    seen = removal(client, made)
    record = done(client, session, review(client, session), deduct=False)["cook_record"]["id"]
    with closing(sqlite3.connect(platform.path)) as db, db:
        undo(db, record, *db.execute("SELECT id FROM users").fetchone())
    before = everything(platform)
    refusal(purge(client, made, seen["preview_digest"], "stale"), 409, "preview_changed")
    now = removal(client, made)
    assert now["blocked_reason"] == "Cook records retain this recipe and its revision"
    assert purge(client, made, now["preview_digest"], "blocked").status_code == 409
    assert everything(platform) == before
    assert saved(client.get(f"/api/cook-records/meals/{record}"))["id"] == record


def test_restart_and_restore_keep_the_new_rows(tmp_path, noon):
    """One fresh file, with the planned meal of H06 that the open cook fulfils and a shopping item of H07."""
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    tables = ("interface_preferences", "household_settings", "kitchen_view_preferences", "cook_sessions",
              "cook_session_timers", "meal_cook_undos", "planned_meals", "shopping_items")
    with installation(path, clock=noon) as instance:
        client = instance.register()
        _, record = recorded(client)
        made = mash(client, "Second")
        link = {"scope_id": "mash", "step_id": step(made)}
        identity = cook_session(client, [dish_of(made, id="mash")], "second")["id"]
        noon.advance(60)
        saved(start(client, identity, 1, step=link))
        plan = saved(client.post("/api/planned-meals", json={
            "operation_id": "plan", "planned_on": "2026-12-24", "slot": "dinner", "kind": "cook", "recipe_id": made["id"]}))
        plan = saved(client.put(f"/api/planned-meals/{plan['id']}/cook", json={
            "operation_id": "cooks", "version": plan["version"], "cook_record_id": None, "cook_session_id": identity}))
        shopping = saved(client.post("/api/shopping-list/items", json={"operation_id": "shop", "items": [
            {"name": "Butter", "food_id": "food:butter", "amount": "250", "unit": "g"}]}))["items"]
        for number, (url, fields) in enumerate(((MODE, {"mode": "dev"}), (DINNER, {"dinner_at": "19:15"}), (KITCHEN, theme()))):
            saved(put(client, url, 0, f"k{number}", **fields), 1)
        with closing(sqlite3.connect(path)) as db, db:
            undo(db, record, *db.execute("SELECT id FROM users").fetchone())
        kept = {name: rows(instance, f"SELECT * FROM {name} ORDER BY 1") for name in tables}
        assert [len(kept[name]) for name in tables] == [1, 1, 1, 2, 1, 1, 1, 1]
    restore_backup(path, restored)
    for file in (path, restored):
        with installation(file, clock=noon) as instance:
            client = instance.login()
            assert {name: rows(instance, f"SELECT * FROM {name} ORDER BY 1") for name in tables} == kept
            assert saved(client.get(MODE)) == {"version": 1, "mode": "dev"}
            assert saved(client.get(DINNER)) == {"version": 1, "dinner_at": "19:15"}
            assert saved(client.get(KITCHEN)) == {"version": 1, **theme()}
            assert [timer["step"] for timer in opened(client, identity)["timers"]] == [link]
            assert saved(client.get(f"/api/planned-meals/{plan['id']}")) == plan
            assert saved(client.get("/api/shopping-list"))["items"] == shopping
            saved(put(client, DINNER, 1, "later", dinner_at="20:00"), 2)


# Mode is only a display choice


def test_dev_mode_changes_no_other_read(platform, monkeypatch):
    remote = Remote()
    monkeypatch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
    client = platform.register()
    home = Kitchen(client, remote)
    draft, imported = home.draft(), home.capture()
    stock(client)
    made, record = recorded(client)
    session = cook_session(client, [dish_of(made, id="mash")], "running")["id"]
    saved(start(client, session, 1, step={"scope_id": "mash", "step_id": step(made)}))
    urls = ["/api/recipes", "/api/imports", f"/api/imports/{imported['id']}", f"/api/imports/{imported['id']}/source",
            "/api/stock", "/api/stock?view=all", "/api/stock/history/food:butter", "/api/groceries", f"/api/groceries/{draft['id']}",
            "/api/cook-sessions", f"/api/cook-sessions/{session}", "/api/cook-records/meals", f"/api/cook-records/meals/{record}",
            "/api/meals", *(f"/api/recipes/{made['id']}{path}" for path in (
                "", "/history", "/dependencies", "/cooking-plan", "/cook-records", "/export?format=json", "/picture"))]

    def read():
        found = {url: client.get(url) for url in urls}
        assert all(reply.status_code == 200 for reply in found.values()), found
        timed = [found.pop(url).json() for url in ("/api/cook-sessions", f"/api/cook-sessions/{session}")]
        assert all(reply.pop("read_at") for reply in timed)
        return timed, {url: reply.content for url, reply in found.items()}
    before = read()
    saved(put(client, MODE, 0, mode="dev"), 1)
    assert read() == before
