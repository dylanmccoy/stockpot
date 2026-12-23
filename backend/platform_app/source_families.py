"""Which names stand for one source, as a household has assigned them.

A record keeps the family it was made with. An assignment lies on top: it gives a recorded family
another name, and names are followed to their end. So the order of two assignments never matters,
and taking one back restores the recorded family.
"""
from datetime import datetime, timezone

from platform_app.database import one
from platform_app.persistence import execute, uid


def key(name):
    """What two names are compared by."""
    return name.casefold().strip()


def recorded_family(origin, digest):
    """The family of a captured page or image."""
    return "url:" + origin if origin else "digest:" + digest


class Families:
    """The assignments of one household, and `pages`: the family and page hash of each page it holds."""

    def __init__(self, assignments=(), pages=()):
        self._assigned, self._typed, self.pages = {}, {}, list(pages)
        for row in assignments:  # In the order they were made.
            self._assigned[row["recorded_family"]] = row
            if row["assigned_family"]:
                self._typed[key(row["assigned_family"])] = row["assigned_family"]

    def _next(self, at):
        row = self._assigned.get(at)
        return key(row["assigned_family"]) if row and row["assigned_family"] else None

    def family(self, recorded):
        """The end of the names that start here. Two records are related if theirs are equal."""
        at, followed = key(recorded), []
        while at not in followed:
            followed.append(at)
            at = self._next(at) or at
        # A name without a next one ends in itself, and a loop in the same one of its names from anywhere.
        return min(followed[followed.index(at):])

    def name(self, recorded):
        """The same as a person wrote it."""
        return self._typed.get(self.family(recorded), recorded)

    def assignment(self, recorded):
        """The ID of the newest assignment of this recorded family, or None."""
        row = self._assigned.get(key(recorded))
        return row and row["id"]


NONE = Families()


def read(connection, household):
    """What this household assigned, with every page it imported, ran or reviewed a line of.

    A reviewed line names its page itself, so a deleted import does not unseal it.
    """
    rows = execute(connection, "SELECT * FROM challenge_families WHERE household_id = :household ORDER BY number",
                   household=household).mappings()
    pages = [(recorded_family(row["origin"], row["digest"]), row["digest"]) for row in execute(
        connection, """SELECT DISTINCT s.origin, s.digest FROM imports i JOIN import_sources s ON s.id = i.source_id
        WHERE i.household_id = :household""", household=household).mappings()]
    pages += [tuple(row) for row in execute(connection, """SELECT DISTINCT json_extract(c.frozen, '$.source_family'),
        json_extract(c.frozen, '$.input_sha256') FROM evaluation_cases c JOIN evaluation_runs r ON r.id = c.run_id
        WHERE r.household_id = :household
        UNION SELECT json_extract(frozen, '$.source_family'), json_extract(frozen, '$.source_digest')
        FROM food_proposals WHERE household_id = :household AND json_extract(frozen, '$.source_digest') IS NOT NULL""",
        household=household)]
    return Families([dict(row) for row in rows], pages)


def assign(connection, actor, recorded, name):
    """Give each of these recorded families this name, or its own again with None."""
    last = one(connection, "SELECT max(number) AS n FROM challenge_families WHERE household_id = :household",
               household=actor["household_id"])
    at = datetime.now(timezone.utc).isoformat()
    for number, family in enumerate(sorted({key(family) for family in recorded}), (last["n"] or 0) + 1):
        execute(connection, """INSERT INTO challenge_families (id, household_id, number, recorded_family,
            assigned_family, actor_id, assigned_at) VALUES (:id, :household, :number, :recorded, :name, :actor, :at)""",
            id=uid(), household=actor["household_id"], number=number, recorded=family, name=name,
            actor=actor["id"], at=at)


def forget_recipe(connection, household, recipe_id):
    """Permanent removal takes the assignment that names the recipe itself."""
    execute(connection, "DELETE FROM challenge_families WHERE household_id = :household AND recorded_family = :family",
            household=household, family=key("recipe:" + recipe_id))
