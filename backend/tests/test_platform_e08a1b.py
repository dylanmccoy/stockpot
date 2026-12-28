"""E08A1b: a cook session's schedule on the clock, driven by the server's clock.

Local times are New York's, whatever zone and hour the tests run in.
"""
from datetime import datetime, timezone
from fractions import Fraction
from zoneinfo import ZoneInfo

import pytest

from platform_app import schedule
from tests.platform_fixtures import (Clock, cook_session, discard_success, dish_of, fail_after_write, installation,
                                     race_writes, recipe, restore_backup)
from tests.test_platform_e04b import use
from tests.test_platform_e05a import archive, everything, purge, removal, rows
from tests.test_platform_e07a import abandon, check, member, opened, step
from tests.test_platform_e07b import refusal, saved, start as start_timer, write
from tests.test_platform_e08a1a import action, four_dishes, method, pair
from tests.test_platform_e09b import done, review

URL = "/api/cook-sessions"
NEW_YORK = ZoneInfo("America/New_York")
NEW_YEAR = "2027-01-01"


def utc(text, day=NEW_YEAR):
    """A New York time in UTC, as 17:45 on the day of the test or as a full 2027-01-02 00:15."""
    local = datetime.fromisoformat(text if "-" in text else f"{day} {text}").replace(tzinfo=NEW_YORK)
    return local.astimezone(timezone.utc).isoformat()


@pytest.fixture
def dusk():
    """The server's clock, at 17:45 in New York on 1 January 2027."""
    clock = Clock()
    set_clock(clock, "17:45")
    return clock


def set_clock(clock, text):
    clock.value = datetime.fromisoformat(utc(text)).timestamp()


@pytest.fixture
def kitchen(tmp_path, dusk):
    with installation(tmp_path / "platform.sqlite", clock=dusk) as instance:
        yield instance


def cooking(client, *methods, names="mash asparagus sauce steak untimed".split()):
    """A cook session of one dish per method, each named by its scope."""
    made = [recipe(client, name, {**document, "title": name.capitalize()}) for name, document in zip(names, methods)]
    return cook_session(client, [dish_of(each, id=name) for name, each in zip(names, made)])["id"], made


def four(client, *more):
    return cooking(client, *(each["document"] for each in four_dishes()), *more)


def put(client, identity, version, operation=None, **changes):
    """Save a schedule. Ready by a time when `ready_by_at` is given, and otherwise starting now."""
    ready_by = changes.get("ready_by_at")
    return client.put(f"{URL}/{identity}/schedule", json={
        "operation_id": operation or f"schedule-{version}", "version": version,
        "mode": "ready_by" if ready_by else "start_now", "ready_by_at": None, "time_zone": "America/New_York",
        "plating_minutes": "5", "equipment_answers": [], **changes})


def planned(client, identity, version=1, **changes):
    return saved(put(client, identity, version, **changes), version + 1)["schedule"]


def lines(shown):
    """Each task's start and finish, by its scope and line."""
    return {(task["scope_id"], task["line_id"]): (task["start_at"], task["finish_at"]) for task in shown["tasks"]}


def instant(text):
    return datetime.fromisoformat(text)


# Dated dinner


def test_the_dinner_is_dated(kitchen):
    client = kitchen.register()
    identity, _ = four(client)
    before = opened(client, identity)
    assert (before["schedule"], before["schedule_version"]) == (None, None)
    reply = saved(put(client, identity, 1), 2)
    shown = reply["schedule"]
    assert (shown["start_at"], shown["finish_at"]) == (utc("17:45"), utc("18:30"))
    assert {name: shown[name] for name in ("version", "saved_at", "from_at", "mode", "ready_by_at", "time_zone",
                                           "plating_minutes", "preview_digest", "outcome", "estimate")} == {
        "version": 2, "saved_at": utc("17:45"), "from_at": utc("17:45"), "mode": "start_now", "ready_by_at": None,
        "time_zone": "America/New_York", "plating_minutes": "5", "outcome": None, "estimate": False,
        "preview_digest": before["snapshot"]["preview_digest"]}
    at = lines(shown)
    assert at["mash", "boil"] == (utc("17:45"), utc("18:20")) and at["mash", "mash"] == (utc("18:20"), utc("18:25"))
    assert at[None, None] == (utc("18:25"), utc("18:30"))
    busy = sorted((instant(task["start_at"]), Fraction(task["active_minutes"])) for task in shown["tasks"])
    assert sum(minutes for _, minutes in busy) == 35
    assert all((later - start).total_seconds() >= minutes * 60 for (start, minutes), (later, _) in zip(busy, busy[1:]))
    # Every early dish waits for the plates.
    held = {row["dish_id"]: (instant(row["ready_at"]), Fraction(row["hold_minutes"])) for row in shown["dishes"]}
    assert held.keys() == {"mash", "asparagus", "sauce", "steak"} and held["mash"][1] == 0
    assert held["asparagus"][1] > 0
    assert all((instant(utc("18:25")) - ready).total_seconds() == hold * 60 for ready, hold in held.values())
    assert opened(client, identity)["schedule"] == shown
    assert "schedule" not in saved(write(client, identity, "pause", 2), 3)


def test_preheat_rest_hold_and_assembly_are_dated(kitchen):
    client = kitchen.register()
    pie = method(action("preheat", "1", "19"), action("fill", "10"), action("bake", "1", "30", after=["preheat", "fill"]),
                 action("rest", "0", "10", after=["bake"]), action("assemble", "4", after=["rest"]))
    identity, _ = cooking(client, pie, method(action("toss", "5")))
    shown = planned(client, identity)
    assert lines(shown) == {
        ("mash", "preheat"): (utc("17:45"), utc("18:05")), ("mash", "fill"): (utc("17:46"), utc("17:56")),
        ("mash", "bake"): (utc("18:05"), utc("18:36")), ("mash", "rest"): (utc("18:36"), utc("18:46")),
        ("mash", "assemble"): (utc("18:46"), utc("18:50")), ("asparagus", "toss"): (utc("17:56"), utc("18:01")),
        (None, None): (utc("18:50"), utc("18:55"))}
    assert shown["dishes"][1] == {"dish_id": "asparagus", "ready_at": utc("18:01"), "hold_minutes": "49",
                                   "behind_minutes": "0"}


def test_a_target_dates_the_start(kitchen, dusk):
    client = kitchen.register()
    identity, _ = four(client)
    set_clock(dusk, "17:00")
    shown = planned(client, identity, ready_by_at=utc("18:30"))
    assert (shown["start_at"], shown["finish_at"], shown["ready_by_at"]) == (utc("17:45"), utc("18:30"), utc("18:30"))
    assert (shown["outcome"], shown["slack_minutes"], shown["late_minutes"]) == ("met", "45", None)
    assert min(start for start, _ in lines(shown).values()) == utc("17:45")
    moved = planned(client, identity, 2, ready_by_at=utc("19:15"))
    assert (moved["start_at"], moved["finish_at"]) == (utc("18:30"), utc("19:15"))
    # A time with its own offset is the same instant.
    midnight = planned(client, identity, 3, ready_by_at="2027-01-02T00:15:00-05:00")
    assert (midnight["start_at"], midnight["ready_by_at"]) == (utc("23:30"), utc("2027-01-02 00:15"))
    set_clock(dusk, "17:40")
    spare = planned(client, identity, 4, ready_by_at=utc("18:30"))
    assert (spare["start_at"], spare["slack_minutes"], spare["saved_at"]) == (utc("17:45"), "5", utc("17:40"))


def test_a_late_target_counts_from_the_next_minute(kitchen, dusk):
    client = kitchen.register()
    identity, _ = four(client)
    set_clock(dusk, "17:50")
    shown = planned(client, identity, ready_by_at=utc("18:30"))
    assert (shown["start_at"], shown["finish_at"], shown["ready_by_at"]) == (utc("17:50"), utc("18:35"), utc("18:30"))
    assert (shown["outcome"], shown["late_minutes"], shown["slack_minutes"]) == ("impossible", "5", None)
    assert min(start for start, _ in lines(shown).values()) == utc("17:50")
    on_time = planned(client, identity, 2, ready_by_at=utc("19:00"))
    assert [(t["id"], t["active_minutes"], t["passive_minutes"]) for t in shown["tasks"]] == [
        (t["id"], t["active_minutes"], t["passive_minutes"]) for t in on_time["tasks"]]
    set_clock(dusk, "17:49:20")
    shown = planned(client, identity, 3, ready_by_at=utc("18:30"))
    assert (shown["saved_at"], shown["from_at"], shown["start_at"]) == (utc("17:49:20"), utc("17:50"), utc("17:50"))
    assert shown["late_minutes"] == "5"
    # A target that has passed is only very late.
    assert planned(client, identity, 4, ready_by_at=utc("17:00"))["late_minutes"] == "95"


def test_a_schedule_crosses_a_clock_change(kitchen, dusk):
    set_clock(dusk, "2027-11-06 20:00")
    client = kitchen.register()
    identity, _ = four(client)
    shown = planned(client, identity, ready_by_at="2027-11-07T01:30:00-05:00")
    # The clocks go back from 02:00 to 01:00, so the start reads 1:45 AM.
    assert (shown["start_at"], shown["finish_at"]) == ("2027-11-07T05:45:00+00:00", "2027-11-07T06:30:00+00:00")
    assert instant(shown["start_at"]).astimezone(NEW_YORK).strftime("%H:%M %Z") == "01:45 EDT"


# What is not known


def step_only(*texts):
    return {"title": "Plain", "steps": [{"text": text} for text in texts]}


UNTIMED = method(action("salad", None, None, cue="Until it looks crisp"))
NOTHING = {"start_at": None, "finish_at": None, "earliest_finish_at": None, "latest_start_at": None,
           "late_minutes": None, "slack_minutes": None}


def told(shown):
    """The dates and minutes that a schedule claims."""
    return {name: shown[name] for name in NOTHING if shown[name] is not None}


def test_unknown_time_gives_no_firm_finish(kitchen):
    client = kitchen.register()
    wait = method(action("pause", "0", "0"), action("season", None, "0", after=["pause"], cue="Until it tastes right"),
                  action("serve", "5", after=["season"]))
    identity, _ = cooking(client, wait, method(action("cut", "5"), steps=["temp:admire"]))
    shown = planned(client, identity, plating_minutes="0")
    # Cutting and serving are 10 minutes for one pair of hands.
    assert told(shown) == {"earliest_finish_at": utc("17:55")}
    at = lines(shown)
    start, finish = at["mash", "pause"]
    assert start == finish == utc("17:45")
    assert at["mash", "season"] == at["mash", "serve"] == (None, None)
    found = {task["line_id"]: (task["reason"], task["cue"]) for task in shown["tasks"] if task["scope_id"] == "mash"}
    assert found == {"pause": (None, None), "season": ("no_time", "Until it tastes right"), "serve": ("waits", None)}
    assert at["asparagus", "cut"] == (utc("17:45"), utc("17:50"))
    assert all((row["ready_at"], row["hold_minutes"]) == (None, None) for row in shown["dishes"])


def test_a_target_with_missing_times_claims_only_bounds(kitchen, dusk):
    client = kitchen.register()
    identity, _ = four(client, UNTIMED)
    tomorrow = planned(client, identity, ready_by_at=utc("2027-01-02 18:30"))
    assert tomorrow["outcome"] == "unproven"
    assert told(tomorrow) == {"latest_start_at": utc("2027-01-02 17:45")}
    assert set(lines(tomorrow).values()) == {(None, None)}
    assert all(row["ready_at"] is None for row in tomorrow["dishes"])
    set_clock(dusk, "17:50")
    today = planned(client, identity, 2, ready_by_at=utc("18:30"))
    assert today["outcome"] == "impossible"
    assert told(today) == {"earliest_finish_at": utc("18:35")}
    at = lines(today)
    assert at["mash", "boil"] == (utc("17:50"), utc("18:25")) and at["untimed", "salad"] == (None, None)


@pytest.mark.parametrize("dishes, minutes", [
    ([method(action("cook", "30")), method(action("cook", "30"))], 60),
    # What follows the untimed task is work for the same hands.
    ([method(action("taste", None, "0"), action("a", "30", after=["taste"]), action("b", "30", after=["taste"]))], 60),
    # The best order takes 21 minutes, though its longest path and its hands-on time are 20.
    ([method(action("a", "19")), method(action("b", "1", "20")), method(action("c", "0", "1"), action("d", "0", "0", after=["c"]))], 21)])
def test_a_bound_counts_one_pair_of_hands(kitchen, dishes, minutes):
    client = kitchen.register()
    identity, _ = cooking(client, *dishes, UNTIMED)
    evening = planned(client, identity, plating_minutes="0", ready_by_at=utc("21:00"))
    latest = datetime.fromisoformat(utc("21:00")).timestamp() - minutes * 60
    assert instant(evening["latest_start_at"]).timestamp() == latest
    soon = planned(client, identity, 2, plating_minutes="0", ready_by_at=utc("18:00"))
    assert (soon["outcome"], soon["latest_start_at"]) == ("impossible", None)
    assert instant(soon["earliest_finish_at"]).timestamp() == datetime.fromisoformat(utc("17:45")).timestamp() + minutes * 60


def test_a_stopped_search_is_an_estimate(kitchen, monkeypatch):
    solve = schedule.solve
    monkeypatch.setattr(schedule, "solve", lambda snapshot, **options: solve(snapshot, **{**options, "node_limit": 0}))
    client = kitchen.register()
    identity, _ = cooking(client, *(each["document"] for each in pair()))
    shown = planned(client, identity, plating_minutes="0", ready_by_at=utc("18:06"))
    assert (shown["estimate"], shown["outcome"], shown["late_minutes"]) == (True, "unproven", "18")
    assert (shown["start_at"], shown["finish_at"]) == (utc("17:45"), utc("18:24"))
    assert opened(client, identity)["schedule"]["estimate"]


# What it leaves alone


def test_scheduling_leaves_progress_alone(kitchen, dusk):
    client = kitchen.register()
    identity, made = four(client)
    timer = saved(start_timer(client, identity, 1), 2)["timers"]
    saved(check(client, identity, 2, ("mash", "step", step(made[0]))), 3)
    paused = saved(write(client, identity, "pause", 3), 4)
    kept = ("checks", "checks_version", "paused_at", "timers", "cook_records", "state")
    set_clock(dusk, "17:50")
    for version in (4, 5):
        reply = saved(put(client, identity, version), version + 1)
        assert {name: reply[name] for name in kept} == {name: paused[name] for name in kept}
        assert reply["timers"] == timer and timer[0]["deadline_at"] == utc("17:55")
        assert reply["schedule"]["start_at"] == utc("17:50")
    saved(check(client, identity, 6, ("mash", "step", step(made[0], 1))), 7)
    saved(write(client, identity, "resume", 7), 8)
    saved(write(client, identity, f"timers/{timer[0]['id']}/pause", 8), 9)
    # Resuming plans again from now, which moves nothing here.
    assert opened(client, identity)["schedule"] == {**reply["schedule"], "version": 8}


def test_a_schedule_writes_nothing_else(kitchen):
    client = kitchen.register()
    identity, made = four(client)
    before = everything(kitchen)
    shown = planned(client, identity)
    after = everything(kitchen)
    assert {name for name in after if after[name] != before[name]} == {
        "cook_sessions", "cook_session_schedules", "operations"}
    changed = {**made[0]["document"], "title": "Quick mash"}
    changed["engineering"]["actions"][0]["passive_minutes"] = "1"
    response = client.put(f"/api/recipes/{made[0]['id']}", json={
        "operation_id": "edit", "base_revision": made[0]["revision_id"], "document": changed})
    assert response.status_code == 200, response.text
    assert opened(client, identity)["schedule"] == shown
    again = planned(client, identity, 2)
    assert {**again, "version": 2} == shown


def shared_sauce(client):
    """A dish with two 5 minute actions over one batch of 10 active and 20 passive minutes."""
    red = recipe(client, "red", {**method(action("simmer", "10", "20")), "title": "Red", "outputs": [
        {"id": "temp:red", "label": "Red", "yield": {"amount": "400", "unit": "g"}}]})
    uses = [use(red, "200", identity=f"temp:{name}", action_id=name) for name in ("fold", "glaze")]
    dish = recipe(client, "bake", {**method(action("fold", "5"), action("glaze", "5"), components=uses), "title": "Bake"})
    session = cook_session(client, [dish_of(dish, id="bake")])
    scopes = opened(client, session["id"])["snapshot"]["scopes"]
    batch, = [scope["scope_id"] for scope in scopes if scope["batch_id"]]
    return session, batch


def test_recorded_parts_are_not_planned_again(kitchen):
    client = kitchen.register()
    session, batch = shared_sauce(client)
    identity = session["id"]
    first = planned(client, identity, plating_minutes="0")
    assert lines(first) == {(batch, "simmer"): (utc("17:45"), utc("18:15")), ("bake", "fold"): (utc("18:15"), utc("18:20")),
                            ("bake", "glaze"): (utc("18:20"), utc("18:25"))}
    done(client, session, review(client, session, batch, version=2), version=2)
    assert opened(client, identity)["schedule"] == first  # Its record says that the batch is done.
    rest = planned(client, identity, 3, plating_minutes="0")
    assert lines(rest) == {("bake", "fold"): (utc("17:45"), utc("17:50")), ("bake", "glaze"): (utc("17:50"), utc("17:55"))}
    assert all(task["depends_on"] == [] for task in rest["tasks"])


def test_a_batch_is_planned_after_its_dish_is_recorded(kitchen):
    client = kitchen.register()
    session, batch = shared_sauce(client)
    done(client, session, review(client, session, "bake"))
    shown = planned(client, session["id"], 2, plating_minutes="5")
    assert lines(shown) == {(batch, "simmer"): (utc("17:45"), utc("18:15")), (None, None): (utc("18:15"), utc("18:20"))}
    assert shown["dishes"] == [] and shown["finish_at"] == utc("18:20")


# Refusals


INVALID_SCHEDULES = [
    {"mode": "soon"}, {"mode": None}, {"ready_by_at": utc("18:30"), "mode": "start_now"}, {"mode": "ready_by"},
    *({"mode": "ready_by", "ready_by_at": value} for value in (
        1767225600, "1767225600", "", "2027-01-01", "2027-01-01T18:30:00", "0001-01-01T00:00:00+05:00",
        "9999-12-31T23:59:00-05:00", "soon")),
    *({"time_zone": value} for value in ("Mars/Phobos", "localtime", "Factory", "", None, "../etc/passwd", "EST+5", 5)),
    *({"plating_minutes": value} for value in ("-1", "", None, 5, "soon", "1/0", "9" * 11)), {"finish_at": utc("18:30")}]


def test_invalid_schedules_are_refused(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, UNTIMED)
    planned(client, identity)
    before = everything(kitchen)
    for changes in INVALID_SCHEDULES:
        response = put(client, identity, 2, **changes)
        assert response.status_code == 422, (changes, response.text)
        assert response.json()["detail"]["code"] == "invalid_request", changes
        assert everything(kitchen) == before, changes


def test_every_field_of_a_schedule_is_required(kitchen):
    client = kitchen.register()
    identity, _ = cooking(client, UNTIMED)
    body = {"operation_id": "whole", "version": 1, "mode": "start_now", "ready_by_at": None, "time_zone": "Asia/Calcutta",
            "plating_minutes": "0", "equipment_answers": []}
    before = everything(kitchen)
    for name in body:
        part = {field: value for field, value in body.items() if field != name}
        assert client.put(f"{URL}/{identity}/schedule", json=part).status_code == 422, name
    assert everything(kitchen) == before
    assert saved(client.put(f"{URL}/{identity}/schedule", json=body), 2)["schedule"]["time_zone"] == "Asia/Calcutta"


def test_a_plan_without_a_date_is_refused(kitchen):
    client = kitchen.register()
    names = "abcde"
    identity, made = cooking(client, method(*(
        action(name, str(10**9), after=[earlier] if earlier else []) for name, earlier in zip(names, [None, *names]))))
    before = everything(kitchen)
    for number, target in enumerate((None, utc("18:30"))):
        response = put(client, identity, 1, f"far-{number}", ready_by_at=target)
        assert response.status_code == 422, response.text
        assert "past the last date" in response.json()["detail"]["message"]
    assert everything(kitchen) == before
    saved(check(client, identity, 1, ("mash", "step", step(made[0]))), 2)


@pytest.mark.parametrize("year", ["0027", "9998"])
def test_a_mistyped_year_is_named(kitchen, year):
    client = kitchen.register()
    identity, _ = four(client)
    before = everything(kitchen)
    response = put(client, identity, 1, ready_by_at=f"{year}-01-01T18:30:00+00:00")
    assert response.status_code == 422 and "nearer time to be ready by" in response.json()["detail"]["message"]
    assert everything(kitchen) == before


def test_a_stale_schedule_changes_nothing(kitchen, dusk):
    client, other = kitchen.register(), kitchen.login()
    identity, made = four(client)
    first = planned(client, identity)
    now = saved(check(other, identity, 2, ("mash", "step", step(made[0]))), 3)
    assert now["schedule_version"] == 2
    before = everything(kitchen)
    set_clock(dusk, "18:00")
    stale = refusal(put(client, identity, 2, "late"), "cook_session_changed")
    assert (stale["version"], stale["checks"], stale["schedule_version"]) == (3, now["checks"], 2)
    assert "schedule" not in stale and everything(kitchen) == before
    assert opened(client, identity)["schedule"] == first
    newer = saved(put(other, identity, 3), 4)
    assert (newer["schedule_version"], newer["schedule"]["version"]) == (4, 4)
    assert refusal(put(client, identity, 3, "later"), "cook_session_changed")["schedule_version"] == 4
    assert opened(client, identity)["schedule"] == newer["schedule"]


def test_a_repeated_save_keeps_its_first_times(kitchen, dusk):
    client = kitchen.register()
    identity, made = four(client)
    discard_success(lambda: put(client, identity, 1, "same"))
    first = opened(client, identity)["schedule"]
    set_clock(dusk, "18:05")
    again = saved(put(client, identity, 1, "same"), 2)
    assert again["schedule"] == first and first["start_at"] == utc("17:45")
    for changes in ({"ready_by_at": utc("19:30")}, {"mode": "ready_by"}, {"time_zone": "Europe/Paris"}, {"plating_minutes": "6"}):
        refusal(put(client, identity, 1, "same", **changes), "key_reused")
    refusal(put(client, identity, 2, "same"), "key_reused")
    saved(check(client, identity, 2, ("mash", "step", step(made[0]))), 3)
    assert put(client, identity, 1, "same").json() == again
    newer = planned(client, identity, 3)
    assert put(client, identity, 1, "same").json() == again
    assert opened(client, identity)["schedule"] == newer
    saved(abandon(client, identity, 4), 5)
    before = everything(kitchen)
    assert put(client, identity, 1, "same").json() == again
    assert everything(kitchen) == before


@pytest.mark.parametrize("state", ["abandoned", "completed"])
def test_a_closed_cook_session_takes_no_schedule(kitchen, state):
    client = kitchen.register()
    identity, _ = four(client)
    shown = planned(client, identity)
    if state == "abandoned":
        saved(abandon(client, identity, 2), 3)
    else:
        session = {"id": identity}
        assert done(client, session, review(client, session, version=2), version=2)["state"] == "completed"
    before = everything(kitchen)
    for version in (1, 3, 9):
        assert refusal(put(client, identity, version, f"late-{version}"), "already_closed")["state"] == state
    assert everything(kitchen) == before
    assert opened(client, identity)["schedule"] == shown


def test_schedules_stay_in_their_household(kitchen):
    client, stranger, guest = kitchen.register(), kitchen.register("bob"), kitchen.client()
    identity, _ = four(client)
    planned(client, identity)
    before = everything(kitchen)
    for who, status in ((stranger, 404), (guest, 401)):
        assert put(who, identity, 2).status_code == status
        response = who.get(f"{URL}/{identity}")
        assert response.status_code == status and "schedule" not in response.text
    assert put(client, "none", 1, "none").status_code == 404
    assert everything(kitchen) == before
    planned(member(kitchen), identity, 2)


# Devices, failures and files


def test_two_devices_save_one_schedule(kitchen):
    a, b = kitchen.register(), kitchen.login()
    identity, _ = four(a)
    replies = race_writes(kitchen.app.state.engine, lambda: put(a, identity, 1, "same"), lambda: put(b, identity, 1, "same"))
    assert saved(replies[0], 2) == saved(replies[1], 2)
    assert opened(b, identity)["schedule"] == replies[0].json()["schedule"]
    apart = race_writes(kitchen.app.state.engine, lambda: put(a, identity, 2, "a"), lambda: put(b, identity, 2, "b"))
    assert sorted(reply.status_code for reply in apart) == [200, 409]
    assert opened(a, identity)["version"] == 3


def test_a_failed_save_keeps_the_earlier_schedule(kitchen):
    client = kitchen.register()
    identity, _ = four(client)
    planned(client, identity)
    before = everything(kitchen)
    with fail_after_write(kitchen.app.state.engine), pytest.raises(Exception, match="fixture failure"):
        put(client, identity, 2, ready_by_at=utc("19:30"))
    assert everything(kitchen) == before
    planned(client, identity, 2, ready_by_at=utc("19:30"))


def test_schedules_survive_restart_and_restore(tmp_path, dusk):
    path, copy = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with installation(path, clock=dusk) as instance:
        client = instance.register()
        identity, _ = four(client)
        shown = planned(client, identity, ready_by_at=utc("2027-01-02 00:15"))
        saved(write(client, identity, "pause", 2), 3)
    restore_backup(path, copy)
    set_clock(dusk, "23:59")
    for file in (path, copy):
        with installation(file, clock=dusk) as instance:
            found = opened(instance.login(), identity)
            assert found["schedule"] == shown and (found["version"], found["schedule_version"]) == (3, 2)
            assert (shown["version"], shown["start_at"], shown["time_zone"]) == (2, utc("23:30"), "America/New_York")
            assert len(rows(instance, "SELECT * FROM cook_session_schedules")) == 1


def test_removing_a_recipe_erases_its_schedules(kitchen):
    client = kitchen.register()
    identity, made = cooking(client, method(action("Secret", "5")))
    planned(client, identity)
    saved(abandon(client, identity, 2), 3)
    archive(client, made[0])
    assert purge(client, made[0], removal(client, made[0])["preview_digest"], "gone").status_code == 200
    assert rows(kitchen, "SELECT * FROM cook_session_schedules") == []
    assert "Secret" not in "".join(everything(kitchen)["operations"])
    assert put(client, identity, 1).status_code == 410
