"""Who may sign in, and to which household.

A session token, join code or password leaves this module only as a hash, except in the reply that
gives a new token and the one that repeats a code to the member who sent it.
"""
from datetime import datetime, timezone
import hashlib
import hmac
import secrets

from fastapi import HTTPException
from pwdlib import PasswordHash
from pydantic import Field
from sqlalchemy.exc import OperationalError

from platform_app import operations
from platform_app.contracts import StrictModel
from platform_app.database import brief_write_transaction, is_busy, one, read_transaction, write_transaction
from platform_app.persistence import encode, execute, uid
from platform_app.refusals import refuse

passwords = PasswordHash.recommended()

DAY = 86400
JOIN_CODE_LIFE = DAY
LONGEST_PASSWORD = 128
NewPassword = Field(min_length=8, max_length=LONGEST_PASSWORD)
Key = Field(min_length=1, max_length=128)


class Credentials(StrictModel):
    username: str = Field(pattern=r"^[A-Za-z0-9_.-]{3,50}$")
    password: str = NewPassword


class Registration(Credentials):
    # Any text, so that every bad code gets the same refusal.
    join_code: str | None = None


class PasswordChange(StrictModel):
    operation_id: str = Key
    # Any text: one that breaks the rules is wrong, not invalid.
    current_password: str
    new_password: str = NewPassword


class JoinCode(StrictModel):
    """The browser makes the code, so repeating the request brings it back although no reply stores it."""

    operation_id: str = Key
    code: str = Field(pattern=r"^[0-9A-HJKMNP-TV-Z]{16}$")


class CancelJoinCode(StrictModel):
    operation_id: str = Key


def secret_hash(secret):
    """For a token or join code only. Both are random, so a fast hash cannot be guessed back."""
    return hashlib.sha256(_bytes(secret)).hexdigest()


def _bytes(text):
    """Any text a request can hold. JSON can name half a character, which UTF-8 alone refuses."""
    return text.encode(errors="surrogatepass")


def moment(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat()


# --- Sessions -------------------------------------------------------------------

def _session_end(now):
    """Use counts in whole UTC days: a session lasts the day of its last use and the 30 after it."""
    return (now // DAY + 31) * DAY


def _start_session(connection, user_id, now):
    token = secrets.token_urlsafe(32)
    execute(connection, "DELETE FROM sessions WHERE expires_at <= :now", now=now)
    execute(connection, "INSERT INTO sessions VALUES (:hash, :user, :expires)",
            hash=secret_hash(token), user=user_id, expires=_session_end(now))
    return {"token": token}


def actor_for(engine, token, now):
    """The member this token signs in, or None. The first use on a day keeps the session for longer."""
    hashed = secret_hash(token)
    with read_transaction(engine) as connection:
        found = one(connection, """SELECT u.id, u.household_id, u.username, s.expires_at FROM sessions s
            JOIN users u ON u.id = s.user_id WHERE s.token_hash = :token AND s.expires_at > :now""",
            token=hashed, now=now)
    if not found:
        return None
    if found["expires_at"] < _session_end(now):
        try:
            with brief_write_transaction(engine) as connection:
                # Never an insert, so a session that ended meanwhile stays ended.
                execute(connection, """UPDATE sessions SET expires_at = :expires
                    WHERE token_hash = :token AND expires_at > :now AND expires_at < :expires""",
                    token=hashed, now=now, expires=_session_end(now))
        except OperationalError as exc:
            if not is_busy(exc):
                raise
            # The next request today tries again.
    return {name: found[name] for name in ("id", "household_id", "username")}


def sign_in(engine, payload, now):
    refused = refuse(401, "invalid_credentials", "Invalid credentials")
    with read_transaction(engine) as connection:
        user = one(connection, "SELECT id, password_hash FROM users WHERE username = :username",
                   username=payload.username)
    if not user or not passwords.verify(payload.password, user["password_hash"]):
        raise refused
    with write_transaction(engine) as connection:
        if not _password_is(connection, user["id"], user["password_hash"]):
            raise refused
        return _start_session(connection, user["id"], now)


def sign_out(engine, actor, token):
    with write_transaction(engine) as connection:
        execute(connection, "DELETE FROM sessions WHERE token_hash = :token AND user_id = :user",
                token=secret_hash(token), user=actor["id"])
    return {"ok": True}


# --- Registration ---------------------------------------------------------------

def register(engine, payload, now):
    """Add a person to the household that made the join code, or to a new one without a code."""
    code = None if payload.join_code is None else secret_hash(_plain(payload.join_code))
    if code:
        with read_transaction(engine) as connection:
            _open_code(connection, code, now)  # Before the slow password hash.
    hashed = passwords.hash(payload.password)
    with write_transaction(engine) as connection:
        # The code comes first, so a bad one says nothing about the username.
        found = _open_code(connection, code, now) if code else None
        if one(connection, "SELECT 1 FROM users WHERE username = :username", username=payload.username):
            raise refuse(409, "already_exists", "Username already exists")
        if found:
            household = found["household_id"]
            execute(connection, "UPDATE join_codes SET state = 'used' WHERE id = :id", id=found["id"])
        else:
            household = uid()
            execute(connection, "INSERT INTO households VALUES (:id)", id=household)
        user = uid()
        execute(connection, "INSERT INTO users VALUES (:id, :household, :username, :hash)",
                id=user, household=household, username=payload.username, hash=hashed)
        return _start_session(connection, user, now)


# --- Join codes -----------------------------------------------------------------

def _plain(code):
    """A code as people type it: any case, with or without the hyphens it is shown with."""
    return "".join(code.split()).replace("-", "").upper()


def _open_code(connection, code_hash, now):
    found = one(connection, """SELECT id, household_id FROM join_codes
        WHERE code_hash = :code AND state = 'open' AND expires_at > :now""", code=code_hash, now=now)
    if not found:
        raise refuse(403, "invalid_join_code", "This join code cannot be used. Ask for a new one. "
                                               "If you have already registered, sign in instead.")
    return found


def list_join_codes(connection, actor, now):
    rows = execute(connection, """SELECT c.id, u.username, c.created_at, c.expires_at
        FROM join_codes c JOIN users u ON u.id = c.created_by
        WHERE c.household_id = :household AND c.state = 'open' AND c.expires_at > :now
        ORDER BY c.created_at, c.rowid""", household=actor["household_id"], now=now).mappings()
    return {"join_codes": [{"id": row["id"], "created_by": row["username"], "created_at": moment(row["created_at"]),
                            "expires_at": moment(row["expires_at"])} for row in rows]}


def create_join_code(engine, actor, payload, now):
    def change(connection):
        identity, code = uid(), secret_hash(payload.code)
        if one(connection, "SELECT 1 FROM join_codes WHERE code_hash = :code", code=code):
            raise refuse(409, "already_exists", "This join code exists already. Make another.")
        execute(connection, """INSERT INTO join_codes (id, household_id, created_by, code_hash, state, created_at,
            expires_at) VALUES (:id, :household, :actor, :code, 'open', :now, :expires)""", id=identity,
            household=actor["household_id"], actor=actor["id"], code=code, now=now, expires=now + JOIN_CODE_LIFE)
        return {"id": identity, "expires_at": moment(now + JOIN_CODE_LIFE)}
    return operations.run(engine, actor, payload.operation_id, "join_code.create", operations.sent(payload), change,
                          about=[], rebuild=lambda connection, saved: {**saved, "code": payload.code})


def cancel_join_code(engine, actor, join_code_id, payload, now):
    """Any member may, because an open code lets someone into the household."""
    def change(connection):
        found = one(connection, """SELECT state, expires_at FROM join_codes
            WHERE id = :id AND household_id = :household""", id=join_code_id, household=actor["household_id"])
        if not found:
            raise HTTPException(404, "Join code not found")
        state = "expired" if found["state"] == "open" and found["expires_at"] <= now else found["state"]
        if state != "open":
            raise refuse(409, "already_closed", f"This join code is already {state}.", state=state)
        execute(connection, "UPDATE join_codes SET state = 'cancelled' WHERE id = :id", id=join_code_id)
        return {"id": join_code_id, "state": "cancelled"}
    return operations.run(engine, actor, payload.operation_id, "join_code.cancel",
                          operations.sent(payload, join_code_id=join_code_id), change, about=[])


# --- Passwords ------------------------------------------------------------------

def _password_is(connection, user_id, password_hash):
    """Whether the password checked before this transaction is still the one in use."""
    return one(connection, "SELECT 1 FROM users WHERE id = :id AND password_hash = :hash",
               id=user_id, hash=password_hash) is not None


def change_password(engine, actor, token, payload):
    """Set a new password and end this person's other sessions."""
    refused = refuse(403, "wrong_password", "That is not your current password. Nothing was changed.")
    # A saved reply keeps a fast hash of its request, which would let someone with a backup guess
    # passwords. The token is stored nowhere, so its key makes that hash useless to them.
    request = hmac.new(token.encode(), _bytes(encode([payload.current_password, payload.new_password])),
                       hashlib.sha256).hexdigest()
    with read_transaction(engine) as connection:
        # One snapshot of both, so the second of two identical requests either finds the reply or passes the check.
        saved = operations.prior(connection, actor, payload.operation_id, "account.password", request)
        if saved is not None:
            return saved
        checked = one(connection, "SELECT password_hash FROM users WHERE id = :id", id=actor["id"])["password_hash"]
    if len(payload.current_password) > LONGEST_PASSWORD or not passwords.verify(_bytes(payload.current_password), checked):
        raise refused
    hashed = passwords.hash(payload.new_password)

    def change(connection):
        if not _password_is(connection, actor["id"], checked):
            raise refused
        execute(connection, "UPDATE users SET password_hash = :hash WHERE id = :id", hash=hashed, id=actor["id"])
        execute(connection, "DELETE FROM sessions WHERE user_id = :user AND token_hash != :current",
                user=actor["id"], current=secret_hash(token))
        return {"ok": True}
    return operations.run(engine, actor, payload.operation_id, "account.password", request, change, about=[])


class UnknownUser(Exception):
    """Nobody has this username."""


def reset_password(engine, username, password):
    """Set a password for someone who forgot theirs, and end all of their sessions. For the operator only."""
    hashed = passwords.hash(password)
    with write_transaction(engine) as connection:
        user = one(connection, "SELECT id, username FROM users WHERE username = :username", username=username)
        if not user:
            raise UnknownUser
        execute(connection, "UPDATE users SET password_hash = :hash WHERE id = :id", hash=hashed, id=user["id"])
        ended = execute(connection, "DELETE FROM sessions WHERE user_id = :user", user=user["id"]).rowcount
    return {"username": user["username"], "sessions_ended": ended}
