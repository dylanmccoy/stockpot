"""Diagrams that the app asks the local model for by itself, after an import became a recipe.

Such a suggestion is an ordinary conversion review whose `provenance.automatic` is true. A person who changes, requests
or decides it takes it over (`conversion.take_over`). Until then a changed recipe closes it, and the worker opens one for
the latest revision.
"""
from dataclasses import replace

from platform_app import conversion, conversion_generate, conversion_jobs, owner_work, queue_client
from platform_app.database import one, read_transaction, write_transaction
from platform_app.persistence import execute
from platform_app.recipes import read_recipe

METHOD = "automatic"
MOST = 3  # for one recipe

# The recipes whose last suggestion was closed because they changed, and that no person has a draft of.
_CHANGED = f"""SELECT r.id, r.household_id, c.actor_id FROM (
        SELECT recipe_id, MAX(rowid) AS latest, COUNT(*) AS made, SUM({conversion_jobs.UNTOUCHED}) AS untouched
        FROM conversions GROUP BY recipe_id) s
    JOIN conversions c ON c.rowid = s.latest JOIN recipes r ON r.id = s.recipe_id
    WHERE s.made = s.untouched AND s.made < :most AND c.state = 'cancelled' AND c.base_revision <> r.head_id
    AND r.archived = 0 ORDER BY c.rowid"""


def start(connection, actor, key, recipe_id, provider):
    """Ask for a diagram of a recipe that an import just made, in the transaction that saves it."""
    if not queue_client.turned_off(provider):
        _ask(connection, actor, key, read_recipe(connection, actor, recipe_id), provider)


def advance(engine, now, provider):
    """Ask again for each recipe that changed. Several changes since the last turn give one request."""
    if queue_client.turned_off(provider):
        return
    with read_transaction(engine) as connection:
        if not any(_suits(recipe["document"]) for _, recipe in _changed(connection)):
            return
    with write_transaction(engine) as connection:
        for actor, recipe in _changed(connection):
            _ask(connection, actor, "internal:suggest:" + recipe["revision_id"], recipe, provider, now=now)


def _changed(connection):
    for row in execute(connection, _CHANGED, most=MOST).mappings().all():
        actor = {"id": row["actor_id"], "household_id": row["household_id"]}
        yield actor, read_recipe(connection, actor, row["id"])


def _suits(document):
    """Whether a diagram of this recipe can be asked for, and it has none yet."""
    return bool(document.get("steps") and not (document.get("engineering") or {}).get("actions")
                and not conversion_generate.too_long(document))


def _ask(connection, actor, key, recipe, provider, *, now=None):
    document, revision = recipe["document"], recipe["revision_id"]
    if not _suits(document):
        return
    provenance = {**conversion._provenance(connection, actor, recipe), "method": METHOD, "automatic": True}
    identity = conversion._insert(connection, household=actor["household_id"], recipe_id=recipe["id"], base=revision,
        actor_id=actor["id"], provenance=provenance, document=document, passages=[], source=None)
    row = one(connection, "SELECT * FROM conversions WHERE id = :id", id=identity)
    conversion_generate.enqueue(connection, actor, row, document, None, now=now, requested={
        "model_policy": provider.model_policy, "priority": provider.priority, "automatic": True})
    for name in ("opened", "generate_requested"):
        conversion._observe(connection, actor, key, name, identity, revision, choice="automatic")


owner_work.HANDLERS[conversion_jobs.OWNER] = replace(owner_work.HANDLERS[conversion_jobs.OWNER], advance=advance)
