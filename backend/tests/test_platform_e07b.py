"""E07B: timers and the guidance pause, driven by the server's clock."""
from datetime import datetime, timezone

import pytest

from tests.platform_fixtures import (Clock, cook_session, discard_success, dish_of, fail_after_write, installation,
                                     race_writes, recipe, restore_backup)
from tests.test_platform_e05a import archive, everything, purge, removal, rows
from tests.test_platform_e07a import abandon, as_checks, check, ingredient, mash, member, opened, pasta, step

URL = "/api/cook-sessions"


def moment(text):
    """A time on the day of the test, such as 12:03 or 12:03:00.4."""
    parts = [float(part) for part in text.split(":")]
    return datetime(2026, 12, 23, tzinfo=timezone.utc).timestamp() + sum(
        part * unit for part, unit in zip(parts, (3600, 60, 1)))


def iso(text):
    return datetime.fromtimestamp(moment(text), timezone.utc).isoformat()


@pytest.fixture
def noon():
    clock = Clock()
    clock.value = moment("12:00")
    return clock


@pytest.fixture
def kitchen(tmp_path, noon):
    with installation(tmp_path / "platform.sqlite", clock=noon) as instance:
        yield instance


def write(client, identity, path, version, operation=None, **fields):
    """One timer or guidance write. `path` is what follows the cook session in the URL."""
    return client.post(f"{URL}/{identity}/{path}", json={
        "operation_id": operation or f"{path}-{version}"[-128:], "version": version, **fields})


def start(client, identity, version, label="Boil", seconds=600, operation=None, **fields):
    return write(client, identity, "timers", version, operation, label=label, duration_seconds=seconds, **fields)


def on(client, identity, timer, action, version, operation=None):
    return write(client, identity, f"timers/{timer}/{action}", version, operation)


def cooking(client):
    """A cook session of one dish `mash` with actions `melt` and `rest`."""
    made = mash(client)
    return cook_session(client, [dish_of(made, id="mash")])["id"], made


def timing(client):
    """A cook session with a 10 minute timer started now, at version 2."""
    identity, made = cooking(client)
    response = start(client, identity, 1)
    assert response.status_code == 201, response.text
    return identity, response.json()["timer_id"], made


def saved(response, version):
    assert response.is_success, response.text
    assert response.json()["version"] == version
    return response.json()


def refusal(response, code):
    detail = response.json()["detail"]
    assert (response.status_code, detail["code"]) == (409, code), response.text
    return detail


def row(identity, label="Boil", action=None, seconds=600, state="running", deadline=None, remaining=None):
    return {"id": identity, "label": label, "step": None, "action": action, "duration_seconds": seconds, "state": state,
            "deadline_at": deadline and iso(deadline), "remaining_seconds": remaining}


# Deadlines


def test_a_timer_keeps_its_server_deadline(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client)
    started = saved(start(client, identity, 1, "  Boil  "), 2)
    timer = row(started["timer_id"], deadline="12:10")
    assert started == {"id": identity, "timer_id": started["timer_id"], "version": 2, "state": "active", "checks": [],
                       "checks_version": 1, "paused_at": None, "timers": [timer],
                       "cook_records": [], "schedule_version": None,
                       "guidance": "self_paced", "task_progress": []}
    found = opened(client, identity)
    assert found["timers"] == [{**timer, "status": "running"}]
    assert found["started_at"] == found["read_at"] == iso("12:00")


def test_a_timer_names_an_action_of_its_scope(kitchen):
    client, other = kitchen.register(), kitchen.login()
    red, dinner = pasta(client)
    made = mash(client)
    identity = cook_session(client, [dish_of(made, id="mash"), dish_of(dinner, id="pasta")])["id"]
    batch, = [scope["scope_id"] for scope in opened(client, identity)["snapshot"]["scopes"] if scope["batch_id"]]
    before = everything(kitchen)
    for scope_id, action_id in (("mash", "none"), ("pasta", "melt"), (batch, "melt"), ("none", "melt"),
                                ("mash", step(made)), ("mash", "melted")):
        wrong = start(client, identity, 1, action={"scope_id": scope_id, "action_id": action_id})
        assert (wrong.status_code, wrong.json()["detail"]["code"]) == (422, "invalid_request"), (scope_id, action_id)
    assert everything(kitchen) == before
    link = {"scope_id": "mash", "action_id": "rest"}
    started = saved(start(client, identity, 1, action=link), 2)
    assert opened(other, identity)["timers"] == [
        {**row(started["timer_id"], action=link, deadline="12:10"), "status": "running"}]


def test_timers_follow_the_server_clock(kitchen, noon):
    client, other = kitchen.register(), kitchen.login()
    identity, boil, _ = timing(client)
    noon.value = moment("12:09:59")
    assert [t["status"] for t in opened(client, identity)["timers"]] == ["running"]
    for time in ("12:10", "12:12"):
        noon.value = moment(time)
        found = opened(other, identity)
        # Nothing is stored when it expires.
        assert (found["version"], found["read_at"]) == (2, iso(time))
        assert found["timers"] == [{**row(boil, deadline="12:10"), "status": "overdue"}]
    # Two more timers, each paused after three minutes.
    for version, late in ((2, 180), (5, 180.4)):
        noon.value = moment("12:00")
        timer = saved(start(client, identity, version, "Rest"), version + 1)["timer_id"]
        noon.advance(late)
        paused = saved(on(client, identity, timer, "pause", version + 1), version + 2)
        assert paused["timers"][-1] == row(timer, "Rest", state="paused", remaining=420)
        noon.value = moment("12:12")
        assert opened(other, identity)["timers"][-1]["status"] == "paused"
        resumed = saved(on(other, identity, timer, "resume", version + 2), version + 3)
        assert resumed["timers"][-1] == row(timer, "Rest", deadline="12:19")


def test_timer_replies_replay_after_later_changes(kitchen, noon):
    client = kitchen.register()
    identity, made = cooking(client)
    replies = [start(client, identity, 1, operation="start")]
    timer = saved(replies[0], 2)["timer_id"]
    noon.value = moment("12:03")
    replies.append(on(client, identity, timer, "pause", 2))
    noon.value = moment("12:12")
    discard_success(lambda: on(client, identity, timer, "resume", 3))
    noon.value = moment("12:15")
    replies.append(on(client, identity, timer, "resume", 3))
    assert replies[-1].json()["timers"] == [row(timer, deadline="12:19")]
    replies += [write(client, identity, "pause", 4), write(client, identity, "resume", 5)]
    noon.value = moment("12:19")
    replies.append(on(client, identity, timer, "acknowledge", 6))
    replies.append(start(client, identity, 7, operation="second"))
    second = saved(replies[-1], 8)["timer_id"]
    replies.append(on(client, identity, second, "cancel", 8))
    before = everything(kitchen)
    noon.value = moment("13:00")
    again = [start(client, identity, 1, operation="start"), on(client, identity, timer, "pause", 2),
             on(client, identity, timer, "resume", 3), write(client, identity, "pause", 4),
             write(client, identity, "resume", 5), on(client, identity, timer, "acknowledge", 6),
             start(client, identity, 7, operation="second"), on(client, identity, second, "cancel", 8)]
    assert [(r.status_code, r.json()) for r in again] == [(r.status_code, r.json()) for r in replies]
    assert [r.json()["version"] for r in again] == list(range(2, 10))
    assert everything(kitchen) == before
    assert opened(client, identity)["timers"] == []


# Transitions


@pytest.mark.parametrize("time, state, legal", [
    ("12:03", "running", {"pause", "cancel"}),
    ("12:03", "paused", {"resume", "cancel"}),
    ("12:10", "overdue", {"acknowledge"}),
    ("12:12", "paused", {"resume", "cancel"}),
    ("12:03", "cancelled", set()),
    ("12:12", "cancelled", set()),
    ("12:12", "acknowledged", set()),
])
def test_refused_transitions_change_nothing(kitchen, noon, time, state, legal):
    client = kitchen.register()
    identity, timer, _ = timing(client)
    version = 2
    noon.value = moment("12:03")
    if state in ("paused", "cancelled"):
        version = saved(on(client, identity, timer, {"paused": "pause", "cancelled": "cancel"}[state], 2), 3)["version"]
    noon.value = moment(time)
    if state == "acknowledged":
        version = saved(on(client, identity, timer, "acknowledge", 2), 3)["version"]
    before = everything(kitchen)
    for action in {"pause", "resume", "cancel", "acknowledge"} - legal:
        detail = refusal(on(client, identity, timer, action, version, "no-" + action), "wrong_state")
        assert (detail["timer_id"], detail["status"]) == (timer, state), action
        assert everything(kitchen) == before
    for action in sorted(legal)[:1]:
        saved(on(client, identity, timer, action, version, "yes-" + action), version + 1)


def test_pause_and_cancel_race_one_version(kitchen):
    a, b = kitchen.register(), kitchen.login()
    identity, timer, _ = timing(a)
    replies = race_writes(kitchen.app.state.engine, lambda: on(a, identity, timer, "pause", 2),
                          lambda: on(b, identity, timer, "cancel", 2))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    won = next(reply for reply in replies if reply.status_code == 200).json()
    detail = refusal(next(reply for reply in replies if reply.status_code == 409), "cook_session_changed")
    assert detail == {"code": "cook_session_changed", "message": detail["message"], **{
        name: won[name] for name in ("version", "checks", "checks_version", "paused_at", "timers", "cook_records",
                                        "schedule_version", "guidance", "task_progress")}}
    assert (won["version"], [t["state"] for t in won["timers"]]) in ((3, ["paused"]), (3, []))
    assert opened(a, identity)["version"] == 3


def test_a_key_belongs_to_one_timer(kitchen):
    client = kitchen.register()
    identity, first, _ = timing(client)
    second = saved(start(client, identity, 2, label="Rest"), 3)["timer_id"]
    saved(on(client, identity, first, "pause", 3, "same"), 4)
    refusal(on(client, identity, second, "pause", 3, "same"), "key_reused")
    assert {t["id"]: t["state"] for t in opened(client, identity)["timers"]} == {first: "paused", second: "running"}


def test_two_devices_start_one_timer(kitchen):
    a, b = kitchen.register(), kitchen.login()
    identity, _ = cooking(a)
    first, second = race_writes(kitchen.app.state.engine, lambda: start(a, identity, 1, operation="same"),
                                lambda: start(b, identity, 1, operation="same"))
    assert first.status_code == second.status_code == 201 and first.json() == second.json()
    assert len(opened(a, identity)["timers"]) == 1


# Guidance


def test_guidance_pauses_apart_from_timers(kitchen, noon):
    client = kitchen.register()
    identity, timer, made = timing(client)
    noon.value = moment("12:03")
    timers = [row(timer, deadline="12:10")]
    paused = saved(write(client, identity, "pause", 2), 3)
    assert (paused["paused_at"], paused["timers"], paused["state"]) == (iso("12:03"), timers, "active")
    noon.value = moment("12:05")
    before = everything(kitchen)
    assert refusal(write(client, identity, "pause", 3, "twice"), "wrong_state")["paused_at"] == iso("12:03")
    assert everything(kitchen) == before
    assert saved(check(client, identity, 3, ("mash", "step", step(made))), 4)["paused_at"] == iso("12:03")
    assert saved(on(client, identity, timer, "pause", 4), 5)["paused_at"] == iso("12:03")
    assert saved(on(client, identity, timer, "resume", 5), 6)["paused_at"] == iso("12:03")
    noon.value = moment("12:12")
    found = opened(client, identity)
    assert (found["paused_at"], found["state"], found["checks"]) == (
        iso("12:03"), "active", as_checks(("mash", "step", step(made))))
    assert found["timers"] == [{**timers[0], "status": "overdue"}]
    assert [entry["id"] for entry in client.get(URL).json()["cook_sessions"]] == [identity]
    resumed = saved(write(client, identity, "resume", 6), 7)
    assert (resumed["paused_at"], resumed["timers"]) == (None, timers)
    assert refusal(write(client, identity, "resume", 7, "twice"), "wrong_state")["paused_at"] is None


def test_only_checks_move_the_checks_version(kitchen, noon):
    client = kitchen.register()
    identity, timer, made = timing(client)
    first, second = ("mash", "step", step(made)), ("mash", "ingredient", ingredient(made))
    seen = [saved(check(client, identity, 2, first), 3), saved(on(client, identity, timer, "pause", 3), 4),
            saved(on(client, identity, timer, "resume", 4), 5), saved(write(client, identity, "pause", 5), 6),
            saved(write(client, identity, "resume", 6), 7), saved(start(client, identity, 7, "Rest"), 8),
            saved(on(client, identity, timer, "cancel", 8), 9), saved(check(client, identity, 9, second), 10)]
    assert [reply["checks_version"] for reply in seen] == [3, 3, 3, 3, 3, 3, 3, 10]
    assert (opened(client, identity)["checks_version"], opened(client, identity)["version"]) == (10, 10)
    # A check refused after a timer write, and a timer write refused after a check, each say which one moved.
    late = refusal(check(client, identity, 8, first, checked=False), "cook_session_changed")
    assert (late["version"], late["checks_version"], late["checks"]) == (10, 10, as_checks(first, second))
    saved(write(client, identity, "pause", 10), 11)
    late = refusal(check(client, identity, 10, first, checked=False), "cook_session_changed")
    assert (late["version"], late["checks_version"]) == (11, 10)


def test_only_a_read_tells_the_time(kitchen, noon):
    client = kitchen.register()
    identity, timer, made = timing(client)
    noon.value = moment("12:12")
    replies = [saved(check(client, identity, 2, ("mash", "step", step(made))), 3),
               saved(on(client, identity, timer, "acknowledge", 3), 4), saved(start(client, identity, 4, "Rest"), 5),
               saved(write(client, identity, "pause", 5), 6)]
    stale = refusal(write(client, identity, "resume", 5, "old"), "cook_session_changed")
    parts = {"version", "checks", "checks_version", "paused_at", "timers", "cook_records", "schedule_version",
             "guidance", "task_progress"}
    for reply in replies:
        assert reply.keys() - {"timer_id"} == {"id", "state", *parts}
        assert all("status" not in entry for entry in reply["timers"])
    assert stale.keys() == {"code", "message", *parts}
    assert [[entry["label"] for entry in reply["timers"]] for reply in replies] == [["Boil"], [], ["Rest"], ["Rest"]]
    found = opened(client, identity)
    assert (found["read_at"], [entry["status"] for entry in found["timers"]]) == (iso("12:12"), ["running"])


# Who may, and when


def test_a_second_member_runs_the_timers(kitchen, noon):
    client = kitchen.register()
    identity, timer, _ = timing(client)
    mia = member(kitchen)
    saved(write(mia, identity, "pause", 2), 3)
    saved(write(mia, identity, "resume", 3), 4)
    saved(on(mia, identity, timer, "pause", 4), 5)
    saved(on(mia, identity, timer, "resume", 5), 6)
    noon.value = moment("12:10")
    saved(on(mia, identity, timer, "acknowledge", 6), 7)
    rest = saved(start(mia, identity, 7, "Rest"), 8)["timer_id"]
    assert saved(on(mia, identity, rest, "cancel", 8), 9)["timers"] == []


def test_timers_stay_in_their_household(kitchen):
    client, stranger, guest = kitchen.register(), kitchen.register("bob"), kitchen.client()
    identity, timer, _ = timing(client)
    saved(on(client, identity, timer, "pause", 2), 3)
    second = cook_session(client, [dish_of(recipe(client, "soup"), id="soup")], "second")["id"]
    before = everything(kitchen)
    for who, status in ((stranger, 404), (guest, 401)):
        assert start(who, identity, 3).status_code == status
        for action in ("pause", "resume"):
            assert write(who, identity, action, 3).status_code == status
        for action in ("pause", "resume", "cancel", "acknowledge"):
            assert on(who, identity, timer, action, 3).status_code == status
    for action in ("pause", "resume", "cancel", "acknowledge"):
        # The timer of another cook session, and one that does not exist.
        assert on(client, second, timer, action, 1).status_code == 404
        assert on(client, identity, "none", action, 3).status_code == 404
    assert everything(kitchen) == before


def test_invalid_timers_start_nothing(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client)
    before = everything(kitchen)
    good = {"label": "Boil", "duration_seconds": 600}
    for changes in ({"label": ""}, {"label": "   "}, {"label": "x" * 101}, {"label": None}, {"duration_seconds": 0},
                    {"duration_seconds": -1}, {"duration_seconds": 604801}, {"duration_seconds": 1.5},
                    {"duration_seconds": 600.0}, {"duration_seconds": "600"}, {"duration_seconds": True},
                    {"duration_seconds": None}, {"action": {"scope_id": "mash"}}, {"deadline_at": iso("12:10")}):
        assert write(client, identity, "timers", 1, **{**good, **changes}).status_code == 422, changes
    assert everything(kitchen) == before
    assert saved(start(client, identity, 1, "  " + "x" * 100 + " ", 604800), 2)["timers"][0]["label"] == "x" * 100
    assert saved(start(client, identity, 2, "x", 1), 3)["timers"][1]["duration_seconds"] == 1


@pytest.mark.parametrize("action", ["timers", "pause", "resume", "timer/pause", "timer/resume", "timer/cancel",
                                    "timer/acknowledge", "abandon"])
def test_failed_timer_writes_leave_nothing(kitchen, noon, action):
    client = kitchen.register()
    identity, timer, _ = timing(client)
    version = 2
    if action == "resume":
        version = saved(write(client, identity, "pause", 2), 3)["version"]
    if action == "timer/resume":
        version = saved(on(client, identity, timer, "pause", 2), 3)["version"]
    if action == "timer/acknowledge":
        noon.value = moment("12:10")
    fields = {"label": "Rest", "duration_seconds": 60} if action == "timers" else {}
    path = action.replace("timer/", f"timers/{timer}/")
    before = everything(kitchen)
    with fail_after_write(kitchen.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        write(client, identity, path, version, "failed", **fields)
    assert everything(kitchen) == before
    saved(write(client, identity, path, version, "failed", **fields), version + 1)


def test_timers_write_nothing_else(kitchen, noon):
    client = kitchen.register()
    identity, made = cooking(client)
    before, plain = everything(kitchen), opened(client, identity)
    timer = saved(start(client, identity, 1, action={"scope_id": "mash", "action_id": "melt"}), 2)["timer_id"]
    saved(write(client, identity, "pause", 2), 3)
    saved(write(client, identity, "resume", 3), 4)
    noon.value = moment("12:12")
    found = opened(client, identity)
    assert found["checks"] == [] and found["snapshot"] == plain["snapshot"]
    # What it holds is what was asked for. Nothing is planned from it.
    assert found.keys() == plain.keys()
    saved(on(client, identity, timer, "acknowledge", 4), 5)
    after = everything(kitchen)
    assert {name for name in after if after[name] != before[name]} == {
        "cook_sessions", "cook_session_timers", "operations"}


# Closing and removal


def test_abandoning_closes_timers(kitchen, noon):
    client = kitchen.register()
    identity, _, _ = timing(client)
    rest = saved(start(client, identity, 2, "Rest", 3600), 3)["timer_id"]
    saved(on(client, identity, rest, "pause", 3), 4)
    chill = saved(start(client, identity, 4, "Chill", 3600), 5)["timer_id"]
    noon.value = moment("12:12")
    closed = saved(abandon(client, identity, 5), 6)
    assert (closed["state"], closed["timers"]) == ("abandoned", [])
    assert rows(kitchen, "SELECT DISTINCT state FROM cook_session_timers") == [("cancelled",)]
    assert opened(client, identity)["timers"] == []
    before = everything(kitchen)
    for version in (1, 6, 9):
        tries = [start(client, identity, version, operation=f"late-{version}"),
                 write(client, identity, "pause", version, f"late-pause-{version}"),
                 write(client, identity, "resume", version, f"late-resume-{version}"),
                 *(on(client, identity, chill, action, version, f"late-{action}-{version}")
                   for action in ("pause", "resume", "cancel", "acknowledge"))]
        for late in tries:
            refusal(late, "already_closed")
    assert everything(kitchen) == before


def test_removal_erases_timers(kitchen, noon):
    client = kitchen.register()
    made = mash(client)
    identity = cook_session(client, [dish_of(made, id="mash")])["id"]

    def writes():
        timer = start(client, identity, 1, "Secret sauce")
        yield timer
        ids.append(timer.json().get("timer_id") or ids[0])
        yield on(client, identity, ids[0], "pause", 2)
        yield on(client, identity, ids[0], "resume", 3)
        yield write(client, identity, "pause", 4)
        yield write(client, identity, "resume", 5)
        yield on(client, identity, ids[0], "cancel", 6)
        second = start(client, identity, 7, "Secret sauce")
        yield second
        ids.append(second.json().get("timer_id") or ids[1])
        noon.value = moment("13:00")
        yield on(client, identity, ids[1], "acknowledge", 8)

    ids = []
    assert [reply.is_success for reply in writes()] == [True] * 8
    assert abandon(client, identity, 9).status_code == 200
    kept = cook_session(client, [dish_of(recipe(client, "soup"), id="soup")], "kept")["id"]
    saved(start(client, kept, 1, "Kept", operation="kept-timer"), 2)
    archive(client, made)
    assert purge(client, made, removal(client, made)["preview_digest"], "gone").status_code == 200
    assert rows(kitchen, "SELECT label FROM cook_session_timers") == [("Kept",)]
    assert "Secret sauce" not in "".join(map(str, everything(kitchen)["operations"]))
    noon.value = moment("12:00")
    assert [reply.status_code for reply in writes()] == [410] * 8
    assert client.get(f"{URL}/{identity}").status_code == 404


def test_timers_survive_sign_out_restart_and_restore(tmp_path, noon):
    path, restored = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    link = {"scope_id": "mash", "action_id": "melt"}
    with installation(path, clock=noon) as instance:
        client = instance.register()
        identity, made = cooking(client)
        saved(start(client, identity, 1, action=link), 2)
        rest = saved(start(client, identity, 2, "Rest"), 3)["timer_id"]
        noon.value = moment("12:03")
        saved(on(client, identity, rest, "pause", 3), 4)
        saved(check(client, identity, 4, ("mash", "step", step(made))), 5)
        saved(write(client, identity, "pause", 5), 6)
        before = opened(client, identity)
        assert [(t["action"], t["deadline_at"], t["remaining_seconds"]) for t in before["timers"]] == [
            (link, iso("12:10"), None), (None, None, 420)]
        assert (before["paused_at"], before["checks_version"]) == (iso("12:03"), 5)
        stored = rows(instance, "SELECT * FROM cook_session_timers ORDER BY id")
        assert client.post("/api/logout").status_code == 200
        assert client.get(f"{URL}/{identity}").status_code == 401
        assert opened(instance.login(), identity) == before
    restore_backup(path, restored)
    for file in (path, restored):
        with installation(file, clock=noon) as instance:
            client = instance.login()
            assert opened(client, identity) == before
            assert rows(instance, "SELECT * FROM cook_session_timers ORDER BY id") == stored
            assert saved(on(client, identity, rest, "resume", 6), 7)["timers"][1]["deadline_at"] == iso("12:10")
