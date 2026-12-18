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


def test_prepared_stock_only_schedules_the_batch_that_needs_making(auth_client, monkeypatch):
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW)

    def create(title, **fields):
        response = auth_client.post("/api/recipes", json={"title": title, **fields})
        assert response.status_code == 201, response.text
        return response.json()

    sauce = create("Sauce", yield_quantity=200, yield_unit="g", steps=[
        {"text": "Simmer", "action": {"label": "Simmer", "active_minutes": 5, "passive_minutes": 10}},
    ])
    link = {"recipe_id": sauce["id"], "recipe_created_at": sauce["created_at"],
            "amount": 200, "unit": "g", "batch": "Sauce"}
    dinner = create("Pasta", components=[link], steps=[
        {"text": "Serve", "action": {"label": "Serve", "active_minutes": 3, "passive_minutes": 0}},
    ])
    credit = auth_client.post("/api/prepared-stock/yield", json={
        "request_key": "schedule-sauce", "recipe_id": sauce["id"],
        "recipe_created_at": sauce["created_at"], "actual": 150,
        "used_now": 0, "retained": 150, "unit": "g",
    })
    assert credit.status_code == 201, credit.text
    response = auth_client.post("/api/cooking-sessions", json={"recipe_id": dinner["id"]})
    assert response.status_code == 201, response.text
    session = response.json()
    assert [(d["title"], d["multiplier"], d["component_parent_index"])
            for d in session["snapshot"]["dishes"]] == [("Pasta", 1, None), ("Sauce", 0.25, 0)]
    assert session["snapshot"]["components"][0]["used"] == 150
    scheduled = change_schedule(auth_client, session)
    assert scheduled.status_code == 200, scheduled.text
    tasks = {task["dish_index"]: task for task in scheduled.json()["schedule"]["tasks"]}
    assert datetime.fromisoformat(tasks[0]["start"]) >= datetime.fromisoformat(tasks[1]["end"])
    assert auth_client.get("/api/prepared-stock").json()[0]["quantity"] == 150

    smaller = create("Small pasta", components=[{**link, "amount": 100}], steps=[
        {"text": "Serve", "action": {"label": "Serve", "active_minutes": 3, "passive_minutes": 0}},
    ])
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": smaller["id"]}).json()
    assert [dish["title"] for dish in session["snapshot"]["dishes"]] == ["Small pasta"]
    assert len(change_schedule(auth_client, session).json()["schedule"]["tasks"]) == 1


def test_legacy_nested_prepared_allocations_and_fractional_full_stock(auth_client, test_engine):
    from sqlalchemy.orm import Session
    from app.models import CookingSession

    def create(title, **fields):
        response = auth_client.post("/api/recipes", json={"title": title, **fields})
        assert response.status_code == 201, response.text
        return response.json()

    sauce = create("Sauce", yield_quantity=1, yield_unit="lb")
    filling = create("Filling", yield_quantity=1, yield_unit="unit", components=[{
        "recipe_id": sauce["id"], "recipe_created_at": sauce["created_at"],
        "amount": 0.93, "unit": "lb", "batch": "Sauce",
    }], steps=[{"text": "Fill", "action": {"label": "Fill", "active_minutes": 3, "passive_minutes": 0}}])
    dinner = create("Dinner", components=[{
        "recipe_id": filling["id"], "recipe_created_at": filling["created_at"],
        "amount": 1, "unit": "unit", "batch": "Filling",
    }], steps=[{"text": "Serve", "action": {"label": "Serve", "active_minutes": 1, "passive_minutes": 0}}])
    credit = auth_client.post("/api/prepared-stock/yield", json={
        "request_key": "fractional-sauce", "recipe_id": sauce["id"],
        "recipe_created_at": sauce["created_at"], "actual": 0.93,
        "used_now": 0, "retained": 0.93, "unit": "lb",
    })
    assert credit.status_code == 201, credit.text
    response = auth_client.post("/api/cooking-sessions", json={"recipe_id": dinner["id"]})
    assert response.status_code == 201, response.text
    session = response.json()
    assert [dish["title"] for dish in session["snapshot"]["dishes"]] == ["Dinner", "Filling"]
    assert session["snapshot"]["components"][1]["make"] == 0
    with Session(test_engine) as db:
        stored = db.get(CookingSession, session["id"])
        snapshot = stored.snapshot
        stored.snapshot = {**snapshot, "dishes": [
            {k: v for k, v in dish.items() if k not in ("component_parent_index", "component_path")}
            for dish in snapshot["dishes"]
        ]}
        db.commit()
    scheduled = change_schedule(auth_client, session)
    assert scheduled.status_code == 200, scheduled.text
    assert [task["dish"] for task in scheduled.json()["schedule"]["tasks"]] == ["Filling · Filling", "Dinner"]
    assert scheduled.json()["snapshot"]["dishes"][1]["component_parent_index"] == 0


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
    change("check", item="0:ingredient:0")
    change("timer_start", label="Simmer", seconds=600)
    timer = session["progress"]["timers"][0]
    change("schedule", schedule_mode="ready_by", ready_by=(NOW + timedelta(minutes=60)).isoformat())
    assert datetime.fromisoformat(session["schedule"]["start"]) == NOW + timedelta(minutes=45)
    loaded = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    assert loaded["schedule"] == session["schedule"]
    change("schedule", schedule_mode="off")
    assert session["schedule"] is None
    assert session["progress"]["checks"] == ["0:ingredient:0"]
    assert session["progress"]["timers"] == [timer]
    invalid = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
        "revision": session["revision"], "action": "schedule", "schedule_mode": "ready_by",
        "ready_by": "2026-12-18T01:00",
    })
    assert invalid.status_code == 422



def test_adaptive_preserves_actuals_and_uses_slack_before_delaying_finish():
    from app.services.cooking_schedule import adaptive_schedule

    dishes = [{"title": "Dinner", "steps": [
        step(1, 0, 30), step(2, 5, 0, [1]), step(3, 0, 10), step(4, 1, 0, [3]),
    ]}]
    request = {"mode": "start_now", "anchor": NOW.isoformat()}
    timings = {"0:1": {"started_at": NOW.isoformat(), "finished_at": None},
               "0:3": {"started_at": NOW.isoformat(), "finished_at": None}}
    early = adaptive_schedule(dishes, request, timings=timings, now=NOW + timedelta(minutes=15))
    assert early["delay_minutes"] == 0
    late = adaptive_schedule(dishes, request, timings=timings, now=NOW + timedelta(minutes=40))
    tasks = {t["step_id"]: t for t in late["tasks"]}
    assert datetime.fromisoformat(tasks[1]["start"]) == NOW
    assert datetime.fromisoformat(tasks[3]["start"]) == NOW
    assert datetime.fromisoformat(tasks[2]["start"]) >= NOW + timedelta(minutes=40)
    assert late["delay_minutes"] == 11
    timings["0:1"]["finished_at"] = (NOW + timedelta(minutes=40)).isoformat()
    finished = adaptive_schedule(dishes, request, timings=timings, now=NOW + timedelta(minutes=42))
    assert datetime.fromisoformat(next(t for t in finished["tasks"] if t["step_id"] == 1)["end"]) == NOW + timedelta(minutes=40)


def test_equipment_warnings_overlap_and_compatible_oven_temperatures():
    from app.services.cooking_schedule import equipment_warnings

    steps = [step(i, 0, 20) for i in range(1, 5)]
    for s, temp, tools in zip(steps, ["356 F", "180 C", "220 C", None],
                              [["Oven", "Mixer"], ["oven", "mixer"], ["Oven"], []], strict=True):
        s["action"].update(temperature=temp, equipment=tools)
    dishes = [{"title": "Dinner", "steps": steps}]
    tasks = [{"dish_index": 0, "step_id": i, "dish": "Dinner", "label": f"Step {i}",
              "start": NOW.isoformat(), "end": (NOW + timedelta(minutes=20)).isoformat()}
             for i in range(1, 5)]
    warnings = equipment_warnings(dishes, tasks)
    assert len(warnings) == 3
    assert any(w["equipment"] == "mixer" for w in warnings)
    assert not any(w["tasks"] == ["Dinner · Step 1", "Dinner · Step 2"] and w["equipment"] == "Oven" for w in warnings)
    tasks[1]["start"] = tasks[1]["end"]
    assert not any(w["equipment"] == "mixer" for w in equipment_warnings(dishes, tasks))


def test_task_timing_persists_without_changing_timer_deadlines(auth_client, monkeypatch):
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW)
    recipe = auth_client.post("/api/recipes", json={"title": "Soup", "steps": [
        {"text": "Simmer", "action": {"label": "Simmer", "active_minutes": 2, "passive_minutes": 10}},
    ]}).json()
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"]}).json()
    session = change_schedule(auth_client, session).json()

    def change(action, **kwargs):
        nonlocal session
        response = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
            "revision": session["revision"], "action": action, **kwargs,
        })
        assert response.status_code == 200, response.text
        session = response.json()

    change("timer_start", label="Simmer", seconds=600)
    deadline = session["progress"]["timers"][0]["deadline"]
    change("task_start", dish_index=0, step_id=1)
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW + timedelta(minutes=17))
    change("schedule_refresh")
    assert session["schedule"]["delay_minutes"] == 5
    assert session["progress"]["timers"][0]["deadline"] == deadline
    change("task_finish", dish_index=0, step_id=1)
    loaded = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    assert loaded["progress"]["task_timings"]["0:1"]["finished_at"] is not None
    assert loaded["progress"]["timers"][0]["deadline"] == deadline



def test_adaptive_keeps_slack_and_releases_unknown_completed_work():
    from app.services.cooking_schedule import adaptive_schedule

    dishes = [{"title": "Dinner", "steps": [
        step(1, 0, 5), step(2, 5, 0, [1]), step(3, 0, 15), step(4, 5, 30, [3]),
    ]}]
    request = {"mode": "start_now", "anchor": NOW.isoformat()}
    timing = {"0:3": {"started_at": NOW.isoformat()},
              "0:1": {"started_at": (NOW + timedelta(minutes=12)).isoformat()}}
    result = adaptive_schedule(dishes, request, timings=timing, now=NOW + timedelta(minutes=12))
    assert result["delay_minutes"] == 0
    assert not result["optimal"] and result["earliest_finish"] is None

    unknown = [{"title": "Dinner", "steps": [step(1, None, None), step(2, 5, 0, [1])]}]
    timing = {"0:1": {"started_at": NOW.isoformat(),
                      "finished_at": (NOW + timedelta(minutes=12)).isoformat()}}
    result = adaptive_schedule(unknown, request, timings=timing, now=NOW + timedelta(minutes=12))
    assert not result["incomplete"]
    assert datetime.fromisoformat(result["finish"]) == NOW + timedelta(minutes=17)


def test_paused_schedule_does_not_advance_and_checks_are_preserved(auth_client, monkeypatch):
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW)
    recipe = auth_client.post("/api/recipes", json={"title": "Soup", "steps": [
        {"text": "Heat", "action": {"label": "Heat", "active_minutes": 2, "passive_minutes": 10}},
        {"text": "Serve", "action": {"label": "Serve", "active_minutes": 1, "passive_minutes": 0}},
    ]}).json()
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"]}).json()

    def change(action, **fields):
        nonlocal session
        response = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
            "revision": session["revision"], "action": action, **fields,
        })
        assert response.status_code == 200, response.text
        session = response.json()

    change("check", item="0:step:0")
    change("schedule", schedule_mode="start_now")
    assert session["progress"]["task_timings"]["0:1"]["finished_at"]
    change("pause")
    frozen = session["schedule"]
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW + timedelta(minutes=60))
    assert auth_client.get(f"/api/cooking-sessions/{session['id']}").json()["schedule"] == frozen



def test_large_adaptive_plan_preserves_better_original_order():
    from app.services.cooking_schedule import adaptive_schedule

    dishes = [{"title": "Dinner", "steps": [
        step(1, 10, 0), step(2, 1, 8), *[step(i, 0, 0) for i in range(3, 13)],
    ]}]
    request = {"mode": "start_now", "anchor": NOW.isoformat()}
    timing = {"0:3": {"started_at": NOW.isoformat(), "finished_at": NOW.isoformat()}}
    result = adaptive_schedule(dishes, request, timings=timing, now=NOW)
    assert result["delay_minutes"] == 0
    assert datetime.fromisoformat(result["finish"]) == NOW + timedelta(minutes=11)


def test_check_finishes_started_task_and_uncheck_survives_guidance_toggle(auth_client, monkeypatch):
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW)
    recipe = auth_client.post("/api/recipes", json={"title": "Soup", "steps": [
        {"text": "Heat", "action": {"label": "Heat", "active_minutes": 2, "passive_minutes": 10}},
    ]}).json()
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"]}).json()

    def change(action, **fields):
        nonlocal session
        response = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
            "revision": session["revision"], "action": action, **fields,
        })
        assert response.status_code == 200, response.text
        session = response.json()

    change("schedule", schedule_mode="start_now")
    change("task_start", dish_index=0, step_id=1)
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW + timedelta(minutes=3))
    change("check", item="0:step:0")
    assert session["progress"]["task_timings"]["0:1"]["finished_at"]
    change("schedule", schedule_mode="off")
    change("uncheck", item="0:step:0")
    change("schedule", schedule_mode="start_now")
    assert session["progress"]["task_timings"]["0:1"]["finished_at"] is None



def test_unchecking_last_step_recalculates_from_current_time(auth_client, monkeypatch):
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: NOW)
    recipe = auth_client.post("/api/recipes", json={"title": "Soup", "steps": [
        {"text": "Heat", "action": {"label": "Heat", "active_minutes": 2, "passive_minutes": 10}},
    ]}).json()
    session = auth_client.post("/api/cooking-sessions", json={"recipe_id": recipe["id"]}).json()
    session = change_schedule(auth_client, session).json()
    for action, minute in (("check", 10), ("uncheck", 20)):
        monkeypatch.setattr(cooking_sessions, "_utcnow", lambda minute=minute: NOW + timedelta(minutes=minute))
        response = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
            "revision": session["revision"], "action": action, "item": "0:step:0",
        })
        assert response.status_code == 200, response.text
        session = response.json()
    assert datetime.fromisoformat(session["schedule"]["tasks"][0]["start"]) == NOW + timedelta(minutes=20)


def test_four_dish_ready_by_meal_shifts_and_adapts():
    from app.services.cooking_schedule import adaptive_schedule

    dishes = [
        {"title": "Steak", "steps": [step(1, 3, 12), step(2, 2, 5, [1])]},
        {"title": "Potatoes", "steps": [step(1, 5, 30), step(2, 5, 5, [1])]},
        {"title": "Asparagus", "steps": [step(1, 2, 12)]},
        {"title": "Sauce", "steps": [step(1, 3, 12)]},
    ]
    anchor = datetime(2026, 12, 17, 17, 0, tzinfo=timezone.utc)
    target = anchor + timedelta(minutes=90)
    request = {"mode": "ready_by", "anchor": anchor.isoformat(), "target": target.isoformat()}
    plan = plan_schedule(dishes, request)
    assert datetime.fromisoformat(plan["start"]) == anchor + timedelta(minutes=45)
    assert datetime.fromisoformat(plan["finish"]) == target
    shifted = plan_schedule(dishes, {**request, "target": (target + timedelta(minutes=45)).isoformat()})
    assert datetime.fromisoformat(shifted["start"]) == datetime.fromisoformat(plan["start"]) + timedelta(minutes=45)
    started = datetime.fromisoformat(plan["start"])
    late = adaptive_schedule(dishes, request, timings={"1:1": {"started_at": started.isoformat()}},
                             now=started + timedelta(minutes=40), baseline=plan)
    assert datetime.fromisoformat(late["finish"]) > target
    assert late["delay_minutes"] > 0


def test_guided_meal_starts_with_frozen_schedule_and_validates_target(auth_client):
    recipes = []
    for title in ("Steak", "Potatoes", "Asparagus", "Sauce"):
        response = auth_client.post("/api/recipes", json={
            "title": title, "servings": 4,
            "steps": [{"text": "Cook", "action": {"label": "Cook", "active_minutes": 5, "passive_minutes": 10}}],
        })
        assert response.status_code == 201
        recipes.append(response.json())
    dishes = [{"recipe_id": r["id"], "recipe_created_at": r["created_at"], "portions": 4} for r in recipes]
    invalid = auth_client.post("/api/cooking-sessions", json={
        "dishes": dishes, "initial_schedule": {"mode": "ready_by"},
    })
    assert invalid.status_code == 422
    target = datetime.now(timezone.utc) + timedelta(hours=3)
    response = auth_client.post("/api/cooking-sessions", json={
        "title": "Dinner", "dishes": dishes,
        "initial_schedule": {"mode": "ready_by", "ready_by": target.isoformat()},
    })
    assert response.status_code == 201, response.text
    session = response.json()
    assert len(session["snapshot"]["dishes"]) == 4
    assert len(session["schedule"]["tasks"]) == 4
    assert datetime.fromisoformat(session["schedule"]["target"]) == target
    reloaded = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    assert reloaded["schedule"] == session["schedule"]
    assert reloaded["progress"]["schedule_request"] == session["progress"]["schedule_request"]


def test_four_dish_session_shift_delay_resume_and_frozen_sources(auth_client, monkeypatch):
    clock = [datetime(2026, 12, 17, 17, 0, tzinfo=timezone.utc)]
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: clock[0])
    recipes = []
    for title, active, passive in [
        ("Steak", 3, 12), ("Potatoes", 5, 30), ("Asparagus", 2, 12), ("Sauce", 3, 12),
    ]:
        steps = [{"text": "Prepare " + title, "action": {
            "label": "Prepare " + title, "active_minutes": active, "passive_minutes": passive,
        }}]
        if title == "Potatoes":
            steps.append({"text": "Mash", "action": {
                "label": "Mash", "active_minutes": 5, "passive_minutes": 5,
                "prerequisite_step_positions": [0],
            }})
        response = auth_client.post("/api/recipes", json={"title": title, "servings": 4, "steps": steps})
        assert response.status_code == 201
        recipes.append(response.json())
    target = clock[0] + timedelta(minutes=90)
    dishes = [{"recipe_id": r["id"], "recipe_created_at": r["created_at"], "portions": 4} for r in recipes]
    meal = auth_client.post("/api/meals", json={"name": "Dinner", "dishes": dishes}).json()
    response = auth_client.post("/api/cooking-sessions", json={
        "meal_id": meal["id"],
        "initial_schedule": {"mode": "ready_by", "ready_by": target.isoformat()},
    })
    assert response.status_code == 201, response.text
    session = response.json()
    parse = datetime.fromisoformat
    assert parse(session["schedule"]["start"]) == clock[0] + timedelta(minutes=45)
    assert parse(session["schedule"]["serve_at"]) == target
    assert len(session["schedule"]["serving"]) == 4
    assert any(row["hold_minutes"] > 0 for row in session["schedule"]["serving"])

    def change(action, **fields):
        nonlocal session
        response = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
            "revision": session["revision"], "action": action, **fields,
        })
        assert response.status_code == 200, response.text
        session = response.json()

    change("schedule", schedule_mode="ready_by", ready_by=(target + timedelta(minutes=45)).isoformat())
    assert parse(session["schedule"]["start"]) == clock[0] + timedelta(minutes=90)
    frozen = session["snapshot"]["dishes"]
    updated_meal = auth_client.put(f"/api/meals/{meal['id']}", json={"name": "Changed dinner", "dishes": dishes[:1]})
    assert updated_meal.status_code == 200, updated_meal.text
    changed = auth_client.put(f"/api/recipes/{recipes[1]['id']}", json={
        "title": "Changed potatoes", "servings": 4, "steps": ["New method"],
    })
    assert changed.status_code == 200, changed.text
    clock[0] += timedelta(minutes=90)
    step_id = frozen[1]["steps"][0]["id"]
    change("task_start", dish_index=1, step_id=step_id)
    change("timer_start", label="Potatoes", seconds=1800)
    deadline = session["progress"]["timers"][0]["deadline"]
    clock[0] += timedelta(minutes=10)
    change("pause")
    clock[0] += timedelta(minutes=30)
    change("resume")
    change("task_finish", dish_index=1, step_id=step_id)
    reloaded = auth_client.get(f"/api/cooking-sessions/{session['id']}").json()
    assert reloaded["snapshot"]["dishes"] == frozen
    assert reloaded["progress"]["timers"][0]["deadline"] == deadline
    assert parse(reloaded["schedule"]["finish"]) > target + timedelta(minutes=45)
    assert reloaded["schedule"]["delay_minutes"] > 0


def test_resume_before_first_task_replans_after_serving_target(auth_client, monkeypatch):
    clock = [NOW]
    monkeypatch.setattr(cooking_sessions, "_utcnow", lambda: clock[0])
    recipe = auth_client.post("/api/recipes", json={"title": "Soup", "steps": [
        {"text": "Heat", "action": {"label": "Heat", "active_minutes": 5, "passive_minutes": 10}},
    ]}).json()
    target = NOW + timedelta(minutes=30)
    session = auth_client.post("/api/cooking-sessions", json={
        "recipe_id": recipe["id"], "initial_schedule": {"mode": "ready_by", "ready_by": target.isoformat()},
    }).json()
    for action in ("pause", "resume"):
        clock[0] += timedelta(minutes=25)
        response = auth_client.patch(f"/api/cooking-sessions/{session['id']}", json={
            "revision": session["revision"], "action": action,
        })
        assert response.status_code == 200
        session = response.json()
    assert session["schedule"]["delay_minutes"] > 0
    assert datetime.fromisoformat(session["schedule"]["finish"]) > target
    assert auth_client.get(f"/api/cooking-sessions/{session['id']}").json()["schedule"] == session["schedule"]


def test_serving_summary_includes_linked_preparations_and_distinguishes_duplicates():
    from app.services.cooking_schedule import serving_summary

    dishes = [
        {"title": "Dinner", "component_parent_index": None},
        {"title": "Sauce", "component_parent_index": 0},
        {"title": "Dinner", "component_parent_index": None},
    ]
    finish = NOW + timedelta(minutes=30)
    schedule = {"finish": finish.isoformat(), "target": finish.isoformat(), "tasks": [
        {"dish_index": 0, "end": (NOW + timedelta(minutes=5)).isoformat()},
        {"dish_index": 1, "end": (NOW + timedelta(minutes=25)).isoformat()},
        {"dish_index": 2, "end": (NOW + timedelta(minutes=10)).isoformat()},
    ]}
    result = serving_summary(dishes, schedule)["serving"]
    assert result[0]["hold_minutes"] == 5
    assert result[1]["hold_minutes"] == 20
    assert result[0]["dish"] != result[1]["dish"]
