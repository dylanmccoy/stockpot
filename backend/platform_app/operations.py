"""Saved replies: the stored answer to each client write, so a repeated idempotency key gets it again."""
import hashlib
import json

from fastapi import HTTPException

from platform_app.database import one, write_transaction
from platform_app.persistence import encode, execute
from platform_app.refusals import refuse

REUSED = "Idempotency key was used for different input"


def sent(payload, **target):
    """What makes two requests the same: the record named in the URL and the fields the client sent.

    A field added later is unset in an older client's request, so it cannot change that request.
    """
    return {"target": target, "fields": payload.model_dump(exclude={"operation_id"}, exclude_unset=True)}


def client_key(key):
    """Refuse a key the server keeps for its own work."""
    if key.startswith("internal:"):
        raise HTTPException(422, "Reserved idempotency key")


def _hash(action, data):
    return hashlib.sha256(encode([action, data]).encode()).hexdigest()


def prior(connection, actor, key, action, data):
    """The saved reply to this same request, or None. Refuses a key that was used for anything else."""
    client_key(key)
    saved = one(connection, """SELECT payload_hash, response FROM operations
        WHERE actor_id = :actor AND operation_id = :key""", actor=actor["id"], key=key)
    if not saved:
        return None
    if saved["payload_hash"] != _hash(action, data):
        raise refuse(409, "key_reused", REUSED)
    return _kept(saved)


def replied(connection, actor, key):
    """The saved reply to this person's earlier write as it was stored, or None. Refuses one that was erased."""
    saved = one(connection, "SELECT response FROM operations WHERE actor_id = :actor AND operation_id = :key", actor=actor["id"], key=key)
    return _kept(saved) if saved else None


def _kept(saved):
    response = json.loads(saved["response"])
    if "_forgotten" in response:
        raise HTTPException(410, response["_forgotten"])
    return response


def complete(engine, actor, key, reply, field):
    """Add `field`, which was worked out after the commit, to the saved reply. Returns the reply as it is stored.

    The first one stays, so the same request sent again gets that one, whatever has changed by then.
    """
    with write_transaction(engine) as connection:
        stored = replied(connection, actor, key)
        assert stored is not None  # `run` has saved it.
        if field in stored:
            return stored
        execute(connection, "UPDATE operations SET response = :response WHERE actor_id = :actor AND operation_id = :key",
                actor=actor["id"], key=key, response=encode({**stored, field: reply[field]}))
        return reply


def used(connection, actor, key):
    return one(connection, "SELECT 1 FROM operations WHERE actor_id = :actor AND operation_id = :key",
               actor=actor["id"], key=key) is not None


def forget(connection, record, reason):
    """Erase every reply about a record that is being removed. A retry then gets 410 with this reason."""
    execute(connection, """UPDATE operations SET response = :forgotten
        WHERE EXISTS (SELECT 1 FROM json_each(about) WHERE value = :record)
        AND json_type(response, '$._forgotten') IS NULL""", record=record, forgotten=encode({"_forgotten": reason}))


def run(engine, actor, key, action, data, change, *, about, rebuild=None):
    """Return the saved reply to this same request, or commit change(connection) and its reply together.

    `data` is what makes the request the same one, usually `sent(payload, ...)`. The feature checks
    versions and ownership and records its observations inside `change`, on the connection it is given.
    A write made inside another one takes that write's key and saves no reply of its own.

    `about` lists the ids of the records whose removal must erase this reply, or is a function that
    reads them from the reply. List every recipe the reply names. With `rebuild`, what `change` returns
    is stored and rebuild(connection, stored) makes the reply, the first time and on every retry.
    """
    with write_transaction(engine) as connection:
        result = prior(connection, actor, key, action, data)
        if result is None:
            result = change(connection)
            records = about(result) if callable(about) else about
            execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response, about)
                VALUES (:actor, :key, :hash, :response, :about)""", actor=actor["id"], key=key,
                hash=_hash(action, data), response=encode(result), about=encode(records))
        return rebuild(connection, result) if rebuild else result
