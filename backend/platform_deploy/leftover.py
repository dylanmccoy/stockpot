"""What was recorded in a database since a copy of it was made."""
from contextlib import closing
import sqlite3

IGNORED = {"sessions", "sqlite_sequence"}  # Signing in records nothing.


def recorded_since(database, baseline):
    """The rows added, changed and removed in each table: `{table: (added, changed, removed)}`."""
    with closing(sqlite3.connect(f"{database.as_uri()}?mode=rw", uri=True, timeout=30)) as db:
        db.execute("ATTACH ? AS old", (f"{baseline.as_uri()}?mode=ro",))
        db.execute("BEGIN")
        found = {}
        # A full-text table is a copy of rows that are counted, and its helper tables are no records either.
        tables = [name for name, in db.execute("SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT IN ("
                                               "SELECT name FROM pragma_table_list WHERE type IN ('virtual', 'shadow')) ORDER BY name")]
        for table in tables:
            if table not in IGNORED:
                if any(counts := _count(db, table)):
                    found[table] = counts
        return found


def _count(db, table):
    columns = list(db.execute(f'PRAGMA main.table_info("{table}")'))
    keys = [column[1] for column in columns if column[5]] or [column[1] for column in columns]
    same = " AND ".join(f'a."{key}" IS b."{key}"' for key in keys)

    def one(sql):
        return db.execute(sql).fetchone()[0]

    def only_in(one_side, other):
        return one(f'SELECT count(*) FROM {one_side}."{table}" a WHERE NOT EXISTS '
                   f'(SELECT 1 FROM {other}."{table}" b WHERE {same})')
    added = only_in("main", "old")
    different = one(f'SELECT count(*) FROM (SELECT * FROM main."{table}" EXCEPT SELECT * FROM old."{table}")')
    return added, max(different - added, 0), only_in("old", "main")


def describe(found, separator="\n"):
    if not found:
        return "nothing"
    return separator.join(f"{table}: {added} added, {changed} changed, {removed} removed"
                          for table, (added, changed, removed) in found.items())
