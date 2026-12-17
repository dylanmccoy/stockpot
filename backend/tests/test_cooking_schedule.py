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


def test_legacy_linked_snapshots_and_partial_timing():
    dishes = [
        {"recipe_id": 1, "title": "Dinner", "source": {"components": [
            {"recipe_id": 2, "batch": "Sauce"}, {"recipe_id": 2, "batch": "Sauce"},
        ]}, "steps": [step(1, 2, 0), step(2, 3, 0, [1])]},
        {"recipe_id": 2, "title": "Sauce", "source": {"components": []},
         "steps": [step(3, 1, 20)]},
        {"recipe_id": 3, "title": "Unknown", "steps": [step(4, 1, None)]},
    ]
    plan = plan_schedule(dishes, {"mode": "start_now", "anchor": NOW.isoformat(),
                                  "component_consumers": {"1": [2]}})
    tasks = {task["step_id"]: task for task in plan["tasks"]}
    assert plan["incomplete"] and plan["finish"] is None
    assert tasks[1]["start"] is not None
    assert tasks[4]["start"] is None
    assert datetime.fromisoformat(tasks[2]["start"]) >= datetime.fromisoformat(tasks[3]["end"])
    assert datetime.fromisoformat(tasks[1]["start"]) < datetime.fromisoformat(tasks[3]["end"])
    target = NOW + timedelta(minutes=1)
    ready = plan_schedule(dishes, {"mode": "ready_by", "anchor": NOW.isoformat(),
                                  "target": target.isoformat(), "component_consumers": {"1": [2]}})
    assert ready["incomplete"] and ready["delay_minutes"] > 0


def test_inconsistent_legacy_links_do_not_produce_a_complete_plan():
    dishes = [{"recipe_id": 1, "title": "Dinner", "source": {"components": [
        {"recipe_id": 2, "batch": "Sauce"},
    ]}, "steps": [step(1, 5, 0)]}]
    plan = plan_schedule(dishes, {"mode": "start_now", "anchor": NOW.isoformat()})
    assert plan["incomplete"] and plan["finish"] is None


def test_linked_batches_are_scheduled_before_their_parent(auth_client, monkeypatch, test_engine):
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW)

    def create(title, minutes, **fields):
        response = auth_client.post("/api/recipes", json={
            "title": title, "yield_quantity": 1, "yield_unit": "unit",
            "steps": [{"text": title, "action": {
                "label": title, "active_minutes": minutes, "passive_minutes": 0,
            }}], **fields,
        })
        assert response.status_code == 201, response.text
        return response.json()

    def link(recipe, batch):
        return {"recipe_id": recipe["id"], "recipe_created_at": recipe["created_at"],
                "amount": 1, "unit": "unit", "batch": batch}

    sauce = create("Sauce", 5)
    filling = create("Filling", 3, components=[link(sauce, "Sauce"), link(sauce, "Sauce")])
    dinner = create("Dinner", 4, components=[link(filling, "Filling"), link(sauce, "Extra")])
    dish = {"recipe_id": dinner["id"], "recipe_created_at": dinner["created_at"]}
    response = auth_client.post("/api/cooking-sessions", json={"dishes": [dish, dish]})
    assert response.status_code == 201, response.text
    session = response.json()
    dishes = session["snapshot"]["dishes"]
    assert [d["component_parent_index"] for d in dishes] == [None, 0, 1, 0, None, 4, 5, 4]
    response = change_schedule(auth_client, session)
    assert response.status_code == 200, response.text
    tasks = {t["dish_index"]: t for t in response.json()["schedule"]["tasks"]}
    for child, dish in enumerate(dishes):
        parent = dish["component_parent_index"]
        if parent is not None:
            assert datetime.fromisoformat(tasks[parent]["start"]) >= datetime.fromisoformat(tasks[child]["end"])

    # A session saved before parent metadata was added remains readable.
    from sqlalchemy.orm import Session
    from app.models import CookingSession

    with Session(test_engine) as db:
        stored = db.get(CookingSession, session["id"])
        snapshot = stored.snapshot
        stored.snapshot = {**snapshot, "dishes": [
            {k: v for k, v in dish.items() if k not in ("component_parent_index", "component_path")}
            for dish in snapshot["dishes"]
        ]}
        stored.progress = {k: v for k, v in stored.progress.items() if k != "schedule_result"}
        db.commit()
    loaded = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    assert [d["component_parent_index"] for d in loaded["snapshot"]["dishes"]] == [None, 0, 1, 0, None, 4, 5, 4]
    assert loaded["snapshot"]["dishes"][2]["component_path"] == "Filling / Sauce"
    assert loaded["schedule"] == response.json()["schedule"]


def test_multiple_consumers_and_unknown_prerequisite_delay():
    dishes = [
        {"title": "Dinner", "component_parent_index": None, "steps": [
            step(1, 1, 0, [2]), step(2, 2, 0), step(3, 1, 0),
        ]},
        {"title": "Sauce", "component_parent_index": 0, "steps": [step(4, 1, 20)]},
    ]
    plan = plan_schedule(dishes, {"mode": "start_now", "anchor": NOW.isoformat(),
                                  "component_consumers": {"1": [2, 3]}})
    tasks = {task["step_id"]: task for task in plan["tasks"]}
    for identity in (2, 3):
        assert datetime.fromisoformat(tasks[identity]["start"]) >= datetime.fromisoformat(tasks[4]["end"])
    unknown = [{"title": "Soup", "steps": [step(5, None, None), step(6, 0, 20, [5])]}]
    plan = plan_schedule(unknown, {"mode": "ready_by", "anchor": NOW.isoformat(),
                                  "target": (NOW + timedelta(minutes=5)).isoformat()})
    assert plan["incomplete"] and plan["delay_minutes"] == 15


def test_large_plan_does_not_claim_an_optimal_finish():
    dishes = [{"title": "Dinner", "steps": [step(i, 1, 2) for i in range(1, 14)]}]
    plan = plan_schedule(dishes, {"mode": "start_now", "anchor": NOW.isoformat()})
    assert not plan["incomplete"] and not plan["optimal"]
    assert plan["finish"] is not None and plan["earliest_finish"] is None


def change_schedule(client, session):
    return client.patch(f"/api/cooking-sessions/{session['id']}", json={
        "revision": session["revision"], "action": "schedule", "schedule_mode": "start_now",
    })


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
