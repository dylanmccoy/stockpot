"""Start, read, check, move, schedule, pause and abandon a cook session, report its tasks and run its timers."""
from fastapi import Depends

from platform_app import cook_replies, cook_sessions, cook_start, cook_undo
from platform_app.database import read_transaction


def install(app, authenticate, engine, clock):
    saved = {200: {"model": cook_replies.SavedCook}}
    planned = {200: {"model": cook_replies.ScheduledCook}}

    @app.get("/api/cook-sessions", responses={200: {"model": cook_replies.CookList}})
    def list_cook_sessions(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_sessions.list_active(connection, actor, clock)

    @app.post("/api/cook-sessions", status_code=201, responses={201: {"model": cook_replies.StartedCook}})
    def start_cook_session(payload: cook_start.Start, actor=Depends(authenticate)):
        return cook_start.start(engine, actor, payload, clock)

    @app.get("/api/cook-sessions/{cook_session_id}", responses={200: {"model": cook_replies.ReadCook}})
    def get_cook_session(cook_session_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {**cook_sessions.read(connection, actor, cook_session_id, clock),
                    **cook_undo.of_session(connection, actor, cook_session_id)}

    @app.patch("/api/cook-sessions/{cook_session_id}", responses=saved)
    def check_cook_session(cook_session_id: str, payload: cook_sessions.Checks, actor=Depends(authenticate)):
        return cook_sessions.check(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/abandon", responses=saved)
    def abandon_cook_session(cook_session_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.abandon(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/pause", responses=saved)
    def pause_cook_session(cook_session_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.pause(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/resume", responses={200: {"model": cook_replies.ResumedCook}})
    def resume_cook_session(cook_session_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.resume(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/move", responses=saved)
    def move_to_step(cook_session_id: str, payload: cook_sessions.Move, actor=Depends(authenticate)):
        return cook_sessions.move(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/still-cooking", responses=saved)
    def keep_cooking(cook_session_id: str, payload: cook_sessions.StillCooking, actor=Depends(authenticate)):
        return cook_sessions.still_cooking(engine, actor, cook_session_id, payload, clock)

    @app.put("/api/cook-sessions/{cook_session_id}/schedule", responses=planned)
    def schedule_cook_session(cook_session_id: str, payload: cook_sessions.Schedule, actor=Depends(authenticate)):
        return cook_sessions.schedule(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/start", responses=planned)
    def start_task(cook_session_id: str, task_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "start", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/complete", responses=planned)
    def complete_task(cook_session_id: str, task_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "complete", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/delay", responses=planned)
    def delay_task(cook_session_id: str, task_id: str, payload: cook_sessions.Delay, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "delay", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/tasks/{task_id}/undo", responses=planned)
    def undo_task(cook_session_id: str, task_id: str, payload: cook_sessions.Undo, actor=Depends(authenticate)):
        return cook_sessions.change_task(engine, actor, cook_session_id, task_id, payload, "undo", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers", status_code=201, responses={201: {"model": cook_replies.StartedTimer}})
    def start_timer(cook_session_id: str, payload: cook_sessions.StartTimer, actor=Depends(authenticate)):
        return cook_sessions.start_timer(engine, actor, cook_session_id, payload, clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/pause", responses=saved)
    def pause_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "pause", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/resume", responses=saved)
    def resume_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "resume", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/cancel", responses=saved)
    def cancel_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "cancel", clock)

    @app.post("/api/cook-sessions/{cook_session_id}/timers/{timer_id}/acknowledge", responses=saved)
    def acknowledge_timer(cook_session_id: str, timer_id: str, payload: cook_sessions.Change, actor=Depends(authenticate)):
        return cook_sessions.change_timer(engine, actor, cook_session_id, timer_id, payload, "acknowledge", clock)
