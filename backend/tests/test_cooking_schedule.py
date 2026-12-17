from datetime import datetime, timedelta, timezone

from app.routers import cooking_sessions
from app.services.cooking_schedule import plan_schedule

NOW = datetime(2026, 12, 17, 23, 45, tzinfo=timezone.utc)


def step(identity, active, passive, deps=()):
    return {"id": identity, "text": f"Step {identity}", "action": {
        "label": f"Step {identity}", "active_minutes": active, "passive_minutes": passive,
        "prerequisite_step_ids": list(deps), "input_step_ids": [],
    }}


def test_one_cook_overlaps_passive_work_and_respects_dependencies():
    dishes = [
        {"title": "Bread", "steps": [step(1, 5, 30), step(2, 5, 0, [1])]},
        {"title": "Soup", "steps": [step(3, 10, 15), step(4, 5, 0, [3])]},
    ]
    plan = plan_schedule(dishes, {"mode": "start_now", "anchor": NOW.isoformat()})
    tasks = {t["step_id"]: t for t in plan["tasks"]}
    parse = datetime.fromisoformat
    assert parse(tasks[3]["start"]) == parse(tasks[1]["active_end"])
    assert parse(tasks[2]["start"]) >= parse(tasks[1]["end"])
    assert parse(tasks[4]["start"]) >= parse(tasks[3]["end"])
    assert parse(plan["finish"]) == NOW + timedelta(minutes=40)
    assert not plan["incomplete"]

    target = NOW + timedelta(minutes=85)
    later = plan_schedule(dishes, {"mode": "ready_by", "anchor": NOW.isoformat(), "target": target.isoformat()})
    assert parse(later["start"]) == NOW + timedelta(minutes=45)
    assert parse(later["finish"]) == target
    early = plan_schedule(dishes, {"mode": "ready_by", "anchor": NOW.isoformat(),
                                   "target": (NOW + timedelta(minutes=20)).isoformat()})
    assert early["delay_minutes"] == 20


def test_missing_durations_and_dependencies_are_visible():
    dishes = [{"title": "Soup", "steps": [step(1, None, 5), step(2, 3, 0, [999])]}]
    plan = plan_schedule(dishes, {"mode": "start_now", "anchor": NOW.isoformat()})
    assert plan["incomplete"]
    assert plan["tasks"][0]["active_minutes"] is None
    assert plan["tasks"][1]["start"] is None
    assert plan["finish"] is None
    assert plan["earliest_finish"] is None


def test_independent_branches_start_unattended_work_first():
    dishes = [{"title": "Dinner", "steps": [step(1, 20, 0), step(2, 1, 30)]}]
    plan = plan_schedule(dishes, {
        "mode": "ready_by", "anchor": NOW.isoformat(),
        "target": (NOW + timedelta(minutes=40)).isoformat(),
    })
    assert plan["delay_minutes"] == 0
    assert datetime.fromisoformat(plan["earliest_finish"]) == NOW + timedelta(minutes=31)
    tasks = {task["step_id"]: task for task in plan["tasks"]}
    assert tasks[1]["start"] != tasks[2]["start"]


def test_forward_prerequisite_does_not_create_an_implicit_cycle():
    dishes = [{"title": "Dinner", "steps": [step(1, 5, 0, [2]), step(2, 3, 0)]}]
    plan = plan_schedule(dishes, {"mode": "start_now", "anchor": NOW.isoformat()})
    assert not plan["incomplete"]
    tasks = {task["step_id"]: task for task in plan["tasks"]}
    assert tasks[1]["start"] == tasks[2]["end"]


def test_schedule_persists_and_toggling_preserves_checks_and_timers(auth_client, monkeypatch):
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW)
    recipe = auth_client.post("/api/recipes", json={
        "title": "Soup", "ingredients": ["water"], "steps": [
            {"text": "Heat", "action": {"label": "Heat", "active_minutes": 5, "passive_minutes": 10}},
        ],
    }).json()
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"]}).json()

    def change(action, **kwargs):
        nonlocal session
        response = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
            "revision": session["revision"], "action": action, **kwargs,
        })
        assert response.status_code == 200, response.text
        session = response.json()

    change("guidance", enabled=True)
    change("check", item="0:step:0")
    change("timer_start", label="Simmer", seconds=600)
    timer = session["progress"]["timers"][0]
    change("schedule", schedule_mode="ready_by", ready_by=(NOW + timedelta(minutes=60)).isoformat())
    assert datetime.fromisoformat(session["schedule"]["start"]) == NOW + timedelta(minutes=45)
    loaded = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    assert loaded["schedule"] == session["schedule"]
    change("schedule", schedule_mode="off")
    assert session["schedule"] is None
    assert session["progress"]["checks"] == ["0:step:0"]
    assert session["progress"]["timers"] == [timer]
    invalid = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
        "revision": session["revision"], "action": "schedule", "schedule_mode": "ready_by",
        "ready_by": "2026-12-18T01:00",
    })
    assert invalid.status_code == 422
