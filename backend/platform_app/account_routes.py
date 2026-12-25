"""Sign-in, registration and the account of the person signed in."""
import secrets
from typing import TypedDict

from fastapi import Depends, Header, HTTPException

from platform_app import accounts
from platform_app.database import read_transaction

BEARER = "Bearer "


class Account(TypedDict):
    """The account of the person signed in."""

    username: str


def install(app, engine, registration_code, clock):
    """Returns the dependency that every other feature signs its caller in with."""

    def now():
        return int(clock())

    def authenticate(authorization: str | None = Header(default=None)):
        actor = (accounts.actor_for(engine, authorization.removeprefix(BEARER), now())
                 if authorization and authorization.startswith(BEARER) else None)
        if not actor:
            raise HTTPException(401, "Sign in required")
        return actor

    def bearer(authorization: str = Header(default="")):
        return authorization.removeprefix(BEARER)

    @app.post("/api/register", status_code=201)
    def register(payload: accounts.Registration, x_registration_code: str | None = Header(default=None)):
        if payload.join_code is None and not (registration_code and secrets.compare_digest(
                (x_registration_code or "").encode(), registration_code.encode())):
            raise HTTPException(403, "Registration disabled or invalid code")
        return accounts.register(engine, payload, now())

    @app.post("/api/login")
    def login(payload: accounts.Credentials):
        return accounts.sign_in(engine, payload, now())

    @app.post("/api/logout")
    def logout(actor=Depends(authenticate), token=Depends(bearer)):
        return accounts.sign_out(engine, actor, token)

    @app.get("/api/account", responses={200: {"model": Account}})
    def read_account(actor=Depends(authenticate)):
        return {"username": actor["username"]}

    @app.post("/api/account/password")
    def change_password(payload: accounts.PasswordChange, actor=Depends(authenticate), token=Depends(bearer)):
        return accounts.change_password(engine, actor, token, payload)

    @app.get("/api/join-codes")
    def list_join_codes(actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            return accounts.list_join_codes(connection, actor, now())

    @app.post("/api/join-codes", status_code=201)
    def create_join_code(payload: accounts.JoinCode, actor=Depends(authenticate)):
        return accounts.create_join_code(engine, actor, payload, now())

    @app.post("/api/join-codes/{join_code_id}/cancel")
    def cancel_join_code(join_code_id: str, payload: accounts.CancelJoinCode, actor=Depends(authenticate)):
        return accounts.cancel_join_code(engine, actor, join_code_id, payload, now())

    return authenticate
