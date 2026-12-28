"""Every version of the stored tables, and the steps from each one to the next.

A version is a file in `schema_versions/` with the complete definitions and starter rows. The last one is what
this build uses. `docs/platform/implementation.md#schema-changes` says how to add one. This module changes a
connection. `upgrade` decides when that is safe and puts the result in place.
"""
from dataclasses import dataclass
from functools import lru_cache
from itertools import groupby
import json
from pathlib import Path
from typing import Callable

from platform_app import schema
from platform_app.ingredient_models import foods_named
from platform_app.recipe_words import INSERT, columns_of
from platform_app.schema import Feature

FOLDER = Path(__file__).with_name("schema_versions")


@dataclass(frozen=True)
class Version:
    """`number` is None while a changed schema has no file yet."""
    number: int | None
    identity: str
    features: tuple[Feature, ...]

    @property
    def label(self):
        return str(self.number or "unfrozen")


class Move:
    """What a step may use to change a copy of one version into the next.

    New tables, indexes, triggers and starter rows follow from the two versions, so a step only says what
    happens to tables that hold records. No index or trigger exists while a step runs and foreign keys are off.
    The result is checked against the next version afterwards.
    """

    def __init__(self, connection, target):
        self.connection, self._definitions = connection, schema.definitions(target.features)

    def run(self, sql, values=()):
        return self.connection.execute(sql, values)

    def rebuild(self, table, values=None, removed=()):
        """Give a table its new definition and copy every row.

        `values` maps a new or changed column to an SQL expression over the old columns. Name every column
        that goes away in `removed`. A changed table always needs this, because `ALTER TABLE` leaves other SQL
        text behind than a fresh file has.
        """
        values, old = values or {}, self._columns(table)
        # In this mode the other tables keep naming this one, not its old copy.
        self.run("PRAGMA legacy_alter_table=ON")
        self.run(f'ALTER TABLE "{table}" RENAME TO _former')
        self.run("PRAGMA legacy_alter_table=OFF")
        self.run(self._definitions[f"table {table}"])
        new = self._columns(table)
        self._explain(table, old, new, values, removed)
        copied = {name: values.get(name, f'"{name}"') for name in new if name in values or name in old}
        if [kind for kind, key, _ in new.values() if key] != ["INTEGER"]:
            copied = {"rowid": "rowid", **copied}  # Several lists are in the order rows were added.
        names = ", ".join(f'"{name}"' if name != "rowid" else name for name in copied)
        self.run(f'INSERT INTO "{table}" ({names}) SELECT {", ".join(copied.values())} FROM _former ORDER BY rowid')
        if "AUTOINCREMENT" in self._definitions[f"table {table}"].upper():
            # Otherwise the number of a deleted last row would be given out again.
            self.run("DELETE FROM sqlite_sequence WHERE name = ?", (table,))
            self.run("INSERT INTO sqlite_sequence SELECT ?, seq FROM sqlite_sequence WHERE name = '_former'", (table,))
        self.run("DROP TABLE _former")

    def _columns(self, table):
        """Each column with its type, its place in the primary key and its default."""
        return {name: (kind.upper(), key, default) for _, name, kind, _, default, key in
                self.run(f'PRAGMA table_info("{table}")')}

    @staticmethod
    def _explain(table, old, new, values, removed):
        """Refuse to lose or guess a value."""
        lost = [name for name in old if name not in new and name not in removed]
        unknown = [name for name in new if name not in old and name not in values and new[name][2] is None]
        stray = [name for name in (*values, *removed) if name not in new and name not in old]
        for names, problem in ((lost, "would lose"), (unknown, "has no value for the new"), (stray, "has no")):
            if names:
                raise schema.SchemaError(f"the step for {table} {problem} {', '.join(names)}")


def _note_the_foods_of_each_recipe(move):
    """Fill `revision_foods` as `recipe_foods.copy` does for a new revision."""
    for revision, document in move.run("SELECT v.id, v.document FROM recipes r JOIN revisions v ON v.id = r.head_id").fetchall():
        for food in sorted(foods_named(json.loads(document))):
            move.run("INSERT INTO revision_foods (food_id, revision_id) VALUES (?, ?)", (food, revision))


def _note_the_words_of_each_recipe(move):
    """Fill `recipe_words` as `recipe_words.copy` does for a new revision."""
    for recipe, document in move.run("SELECT r.id, v.document FROM recipes r JOIN revisions v ON v.id = r.head_id").fetchall():
        move.run(INSERT, {"recipe": recipe, **columns_of(json.loads(document))})


# The step that makes each version from the one before. Never change a step or version file that has been merged.
STEPS: dict[int, Callable[[Move], None]] = {2: _note_the_foods_of_each_recipe, 3: _note_the_words_of_each_recipe,
                                         4: lambda move: None}


@lru_cache(maxsize=1)
def versions() -> tuple[Version, ...]:
    """Every known version, oldest first."""
    return tuple(read_version(path) for path in sorted(FOLDER.glob("*.json")))


def read_version(path):
    content = json.loads(path.read_text(encoding="utf-8"))
    rows = tuple((group["sql"], tuple(row)) for group in content["starter_rows"] for row in group["rows"])
    features = (Feature(tuple(content["definitions"]), rows),)
    found = schema.identity_of(features)
    if found != content["identity"]:
        raise schema.SchemaError(f"{path.name} was changed. Restore it from Git")
    return Version(int(path.stem), found, features)


def version_text(features):
    """What a version file holds, with one definition or starter row on each line."""
    def lines(values):
        return ",\n  ".join(json.dumps(value, ensure_ascii=False) for value in values)

    seeds = [seed for feature in features for seed in feature.seeds]
    groups = [f'{{"sql": {json.dumps(sql)}, "rows": [\n  {lines(values for _, values in group)}]}}'
              for sql, group in groupby(seeds, key=lambda seed: seed[0])]
    return (f'{{"identity": "{schema.identity_of(features)}",\n"definitions": [\n  '
            f'{lines(sql for feature in features for sql in feature.ddl)}],\n"starter_rows": [\n{",\n".join(groups)}]}}\n')


def find(identity) -> Version | None:
    return next((version for version in versions() if version.identity == identity), None)


def version_of(features) -> Version:
    """The version that these definitions are."""
    identity = schema.identity_of(features)
    return find(identity) or Version(None, identity, features)


def advance(connection, source: Version, target: Version):
    """Take an open copy from one version to a later one. It commits after each step that passes its check."""
    known = {version.number: version for version in versions()}
    assert source.number is not None and target.number is not None
    for number in range(source.number + 1, target.number + 1):
        _step(connection, known[number - 1], known[number])


def _step(connection, source, target):
    before, after = (schema.definitions(version.features) for version in (source, target))
    connection.execute("PRAGMA foreign_keys=OFF")
    connection.execute("BEGIN IMMEDIATE")
    try:
        for name in before:
            kind, plain = name.split(" ", 1)
            if kind != "table":
                # These hold no records, so all are made again. A trigger would also act on every copied row.
                connection.execute(f'DROP {kind} "{plain}"')
        for name, sql in after.items():
            if name.startswith("table ") and name not in before:
                connection.execute(sql)
        STEPS[target.number](Move(connection, target))
        _starter_rows(connection, source, target)
        for sql in (sql for name, sql in after.items() if not name.startswith("table ")):
            connection.execute(sql)
        connection.execute("UPDATE platform_version SET version = ?", (target.identity,))
        schema.check(connection, target.features)
        connection.execute("COMMIT")
    except BaseException:
        connection.rollback()
        raise


def _starter_rows(connection, source, target):
    """Add and correct starter rows by ID. One that is gone from the list stays, because records may name it."""
    before, after = schema.seed_rows(source.features), schema.seed_rows(target.features)
    for table, rows in after.items():
        for identity, row in rows.items():
            if before.get(table, {}).get(identity) == row:
                continue
            # A row that an earlier version dropped and this one brings back is still there.
            names = ", ".join(f'"{name}"' for name in row)
            changes = ", ".join(f'"{name}" = excluded."{name}"' for name in row)
            connection.execute(f'INSERT INTO "{table}" ({names}) VALUES ({", ".join("?" * len(row))}) '
                               f'ON CONFLICT(id) DO UPDATE SET {changes}', tuple(row.values()))
