"""Operation receipts: the stored reply to each client write, so a repeated idempotency key gets it again.

Always "operation receipt" in full. A grocery receipt is a delivery.
"""
import hashlib
import json

from fastapi import HTTPException

from platform_app.database import one, write_transaction
from platform_app.persistence import encode, execute

REUSED = "Operation key was used for different input"


def sent(payload, **target):
    """What makes two requests the same: the record named in the URL and the fields the client sent.

    A field added later is unset in an older client's request, so it cannot change that request.
    """
    return {"target": target, "fields": payload.model_dump(exclude={"operation_id"}, exclude_unset=True)}


def client_key(key):
    """Refuse a key the server keeps for its own work."""
    if key.startswith("internal:"):
        raise HTTPException(422, "Reserved operation key")


def _hash(action, data):
    return hashlib.sha256(encode([action, data]).encode()).hexdigest()


def prior(connection, actor, key, action, data):
    """The stored reply to this same request, or None. Refuses a key that was used for anything else."""
    client_key(key)
    for store in ("lifecycle_operations", "import_operations"):  # Their writes save recipes under the same key.
        if one(connection, f"SELECT 1 FROM {store} WHERE actor_id = :actor AND operation_id = :key",
               actor=actor["id"], key=key):
            raise HTTPException(409, REUSED)
    receipt = one(connection, """SELECT payload_hash, response FROM operations
        WHERE actor_id = :actor AND operation_id = :key""", actor=actor["id"], key=key)
    if not receipt:
        return None
    if receipt["payload_hash"] != _hash(action, data):
        raise HTTPException(409, REUSED)
    response = json.loads(receipt["response"])
    if response.get("_cancelled_review"):
        raise HTTPException(410, "This cook review was cancelled")
    if response.get("_removed"):
        raise HTTPException(410, "The recipe was permanently removed")
    return response


def run(engine, actor, key, action, data, change):
    """Return the stored reply to this same request, or commit change(connection) and its receipt together.

    `data` is what makes the request the same one, usually `sent(payload, ...)`. The feature checks
    versions and ownership and records its observations inside `change`, on the connection it is given.
    A write made inside another one takes that write's key and stores no receipt of its own.
    """
    with write_transaction(engine) as connection:
        replay = prior(connection, actor, key, action, data)
        if replay is not None:
            return replay
        result = change(connection)
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :key, :hash, :response)""",
            actor=actor["id"], key=key, hash=_hash(action, data), response=encode(result))
        return result
