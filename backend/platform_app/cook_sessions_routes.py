"""Start, read, check and abandon a cook session."""
from fastapi import Depends

from platform_app import cook_sessions
from platform_app.database import read_transaction


def install(app, authenticate, engine):
    @app.get("/api/cook-sessions")
    def list_cook_sessions(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return {"cook_sessions": cook_sessions.list_active(connection, actor)}

    @app.post("/api/cook-sessions", status_code=201)
    def start_cook_session(payload: cook_sessions.Start, actor=Depends(authenticate)):
        return cook_sessions.start(engine, actor, payload)

    @app.get("/api/cook-sessions/{cook_session_id}")
    def get_cook_session(cook_session_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return cook_sessions.read(connection, actor, cook_session_id)

    @app.patch("/api/cook-sessions/{cook_session_id}")
    def check_cook_session(cook_session_id: str, payload: cook_sessions.Checks, actor=Depends(authenticate)):
        return cook_sessions.check(engine, actor, cook_session_id, payload)

    @app.post("/api/cook-sessions/{cook_session_id}/abandon")
    def abandon_cook_session(cook_session_id: str, payload: cook_sessions.Abandon, actor=Depends(authenticate)):
        return cook_sessions.abandon(engine, actor, cook_session_id, payload)
