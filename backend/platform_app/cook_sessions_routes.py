"""Start, read, check, schedule, pause and abandon a cook session, report its tasks and run its timers."""
from fastapi import Depends

from platform_app import cook_sessions
from platform_app.database import read_transaction


def install(app, authenticate, engine, clock):
    @app.get("/api/cook-sessions")
    def list_cook_sessions(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_sessions": cook_sessions.list_active(connection, actor)}

    @app.post("/api/cook-sessions", status_code=201)
    def start_cook_session(payload: cook_sessions.Start, actor=Depends(authenticate)):
        return cook_sessions.start(engine, actor, payload, clock)

    @app.get("/api/cook-sessions/{cook_session_id}")
    def get_cook_session(cook_session_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_sessions.read(connection, actor, cook_session_id, clock)

    @app.patch("/api/cook-sessions/{cook_session_id}")
    def check_cook_session(cook_session_id: str, payload: cook_sessions.Checks, actor=Depends(authenticate)):
        return cook_sessions.check(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/abandon")
    def abandon_cook_session(cook_session_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.abandon(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/pause")
    def pause_cook_session(cook_session_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.pause(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/resume")
    def resume_cook_session(cook_session_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.resume(engine, actor, cook_session_id, payload, clock)

    @app.put("/api/cook-sessions/{cook_session_id}/schedule")
    def schedule_cook_session(cook_session_id: str, payload: cook_sessions.Schedule, actor=Depends(authenticate)):
        return cook_sessions.schedule(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/start")
    def start_task(cook_session_id: str, task_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "start", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/complete")
    def complete_task(cook_session_id: str, task_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "complete", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/delay")
    def delay_task(cook_session_id: str, task_id: str, payload: cook_sessions.Delay, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "delay", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/undo")
    def undo_task(cook_session_id: str, task_id: str, payload: cook_sessions.Undo, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "undo", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers", status_code=201)
    def start_timer(cook_session_id: str, payload: cook_sessions.StartTimer, actor=Depends(authenticate)):
        return cook_sessions.start_timer(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/pause")
    def pause_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "pause", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/resume")
    def resume_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "resume", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/cancel")
    def cancel_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "cancel", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/acknowledge")
    def acknowledge_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "acknowledge", clock)
