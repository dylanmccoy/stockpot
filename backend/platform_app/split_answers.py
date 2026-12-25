"""Which food a saved record means since a split, for the readers of records that never change.

A split of two merged foods asks what each unclear record is about and keeps the answers in `food_split_routes`.
The records keep the ID they were saved with. A reader asks here first and follows the redirects after that, since
a later merge can retire the answer. Nothing else may read that table.
"""
from typing import NamedTuple

from platform_app import food_redirects
from platform_app.persistence import execute


class Answer(NamedTuple):
    """What one split said of one record or line. `food` is None for neither of the two."""
    food: str | None
    name: str | None
    merged: tuple[str, str]
    # A third food that a line was planned with, if the answer took its place.
    replaces: str | None

    def moves(self) -> dict[str, str]:
        """The other of the two foods, as if it stood for the one that was meant."""
        meant = self.food
        return {food: meant for food in self.merged if food != meant} if meant else {}


def of_records(connection, household, kind) -> dict[str, list[Answer]]:
    """The answers about whole records of one kind, by record and oldest split first."""
    return {record: answers for (record, _, _), answers in _read(connection, household, kind).items()}


def of_lines(connection, household, kind, record_id) -> "Lines":
    """The answers about the lines of one cook session."""
    return Lines({(scope, line): answers for (_, scope, line), answers in _read(connection, household, kind, record_id).items()})


def of_sessions(connection, household) -> dict[str, "Lines"]:
    """The answers about the lines of every cook session, by its ID."""
    found = {}
    for (record, scope, line), answers in _read(connection, household, "cook_session").items():
        found.setdefault(record, {})[scope, line] = answers
    return {record: Lines(lines) for record, lines in found.items()}


def _read(connection, household, kind, record_id=None):
    found = {}
    for row in execute(connection, """SELECT r.record_id,r.scope_id,r.line_id,r.food_id,r.replaces,f.name,m.source_id,m.survivor_id
            FROM food_split_routes r JOIN food_merges m ON m.id=r.merge_id LEFT JOIN foods f ON f.id=r.food_id
            WHERE r.household_id=:h AND r.kind=:kind AND (:record IS NULL OR r.record_id=:record) ORDER BY r.rowid""",
            h=household, kind=kind, record=record_id).mappings():
        found.setdefault((row["record_id"], row["scope_id"], row["line_id"]), []).append(
            Answer(row["food_id"], row["name"], (row["source_id"], row["survivor_id"]), row["replaces"]))
    return found


class Lines:
    """The answers about the lines of one record. Each split read the line as the one before it left it."""

    def __init__(self, answers: dict[tuple[str | None, str], list[Answer]]):
        self.answers = answers

    def __bool__(self):
        return bool(self.answers)

    def __contains__(self, place):
        return place in self.answers

    def food(self, place, food_id):
        """The food to read in this line instead of this one. A food of neither merge stays."""
        for answer in self.answers.get(place, ()):
            food_id = food_redirects.resolve(answer.moves(), food_id) if food_id else food_id
        return food_id

    def moves(self, place, food_id) -> bool:
        """Whether this line no longer means the food it was saved with."""
        return self.food(place, food_id) != food_id or any(answer.replaces == food_id for answer in self.answers.get(place, ()))

    def last(self, place) -> Answer:
        return self.answers[place][-1]


def everything(connection, household):
    """Every answer about what was measured or learned, to notice a new one."""
    return [list(row) for row in execute(connection, """SELECT merge_id,record_id,food_id FROM food_split_routes
        WHERE household_id=:h AND kind IN ('evidence','observation') ORDER BY rowid""", h=household)]
