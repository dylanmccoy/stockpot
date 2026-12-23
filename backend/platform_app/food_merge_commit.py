"""Save a reviewed food merge: its stock, saved values, redirect and journal, all in one transaction.

The preview runs again inside the write, so nothing is saved that the member did not see. One value is
left in each place, under the survivor. Everything else keeps the ID it was saved with and is read
through the redirect.

The journal in `food_merges` is all that a later undo or split may go by. `effects` holds

- `mode`: how each food was tracked, and how the survivor is tracked now
- `rows`: each stored row of either food, before and after, or null where there is none. One that stayed the
  same is there too, or nobody could tell later whether it changed since. A category is there only if it changed
- `references`: the open records that still name the retired food, with their version or a hash
- `known`: the IDs of the aliases, relationships and measurements that either food had

It names other members' records, which no reply may show. It never holds what a record says.
"""
from datetime import datetime, timezone
import json
from typing import NamedTuple

from fastapi import HTTPException
from pydantic import Field

from platform_app import food_merge, merge_preview, preferences, stock, stock_settings
from platform_app.catalog import retired_relations
from platform_app.database import one
from platform_app.food_uses import IMMUTABLE
from platform_app.persistence import encode, execute, uid
from platform_app.preference_subjects import with_food
from platform_app.stale import stale_edit


class Commit(merge_preview.Preview):
    """What was previewed, with its decisions and the digest of what the member saw."""
    preview_digest: str = Field(min_length=1, max_length=128)
    operation_id: str = Field(min_length=1, max_length=128)


class Saved(NamedTuple):
    """A table with a value for each food and place. The values are what a merge can move."""
    table: str
    # The kind of its rows in a preview.
    kind: str
    # The column that names the food, and the others that tell its rows apart.
    food: str
    place: tuple[str, ...]
    values: tuple[str, ...]


BALANCES = Saved("stock_balances", "balance", "food_id", ("unit", "state", "basis"), ("value", "estimated", "stale", "version"))
CHOICES = Saved("learning_overrides", "manual_preference", "subject", ("owner_id", "capability"), ("value",))
SETTLED = (
    Saved("stock_settings", "setting", "target", ("scope",), ("mode", "version")),
    Saved("purchase_defaults", "default", "food_id", ("unit", "state", "basis"), ("size", "version")),
    Saved("measurement_preferences", "accounting_unit", "food_key", ("state", "basis"), ("unit",)),
    CHOICES,
)


class Row(NamedTuple):
    """One stored row about one of the foods."""
    food: str
    # What tells its rows apart, without the food. The same for each food whose rows compete.
    place: tuple
    key: dict
    values: dict


def stored_rows(connection, household, saved, foods):
    """The rows of one table about any of these foods, also those of other members."""
    if saved is CHOICES:
        return [Row(choice.food, (choice.owner, choice.capability, *choice.rest),
                    {"owner_id": choice.owner, "capability": choice.capability, "subject": choice.subject}, {"value": choice.value})
                for choice in preferences.every_override(connection, household) if choice.food and choice.food in foods]
    named = {name_in(saved, food): food for food in foods}
    # The names come from the constants above.
    return [Row(named[row[saved.food]], tuple(row[name] for name in saved.place),
                {name: row[name] for name in (saved.food, *saved.place)}, {name: row[name] for name in saved.values})
            for row in execute(connection, f"""SELECT * FROM {saved.table} WHERE household_id=:h
                AND {saved.food} IN (SELECT value FROM json_each(:named))""", h=household, named=encode(list(named))).mappings()]


def name_in(saved, food):
    """How a table spells a food's ID."""
    return "id:" + food if saved.table == "measurement_preferences" else food


def everything(connection, household, foods, survivor):
    """Every row that a merge of these foods can change, as its values by table and key."""
    found = {(saved.table, encode(row.key)): row.values
             for saved in (BALANCES, *SETTLED) for row in stored_rows(connection, household, saved, foods)}
    category = one(connection, "SELECT category_id FROM foods WHERE id=:id", id=survivor)
    return {**found, ("foods", encode({"id": survivor})): dict(category)}


def journaled(before, after):
    """What `everything` was and is, as a journal keeps it."""
    rows = []
    for table, key in sorted(before.keys() | after.keys()):
        was, now = (then.get((table, key)) for then in (before, after))
        if was != now or table != "foods":
            rows.append({"table": table, "key": json.loads(key), "before": was, "after": now})
    return rows


def remove_row(connection, household, saved, key):
    execute(connection, f"DELETE FROM {saved.table} WHERE household_id=:h AND "
            + " AND ".join(f"{name}=:{name}" for name in key), h=household, **key)


def insert_row(connection, household, saved, key, values):
    new = {"household_id": household, **key, **values}
    execute(connection, f"INSERT INTO {saved.table}({','.join(new)}) VALUES ({','.join(':' + name for name in new)})", **new)


def commit(connection, actor, payload):
    """Apply the merge that was previewed, and return its reply."""
    changed = stale_edit("preview_changed", "These foods changed. Preview the merge again.")
    try:
        shown, merge, uses = merge_preview.work_out(connection, actor, payload)
    except food_merge.UnknownDecision as gone:
        raise changed from gone
    if shown["preview_digest"] != payload.preview_digest:
        raise changed
    if not shown["confirmable"]:
        raise HTTPException(422, "Decide every conflict before merging these foods.")
    return _Commit(connection, actor, merge, shown, uses).save(payload.decisions)


class _Commit:
    def __init__(self, connection, actor, merge, shown, uses):
        self.connection, self.actor, self.merge, self.shown, self.uses = connection, actor, merge, shown, uses
        self.household, self.source, self.survivor = actor["household_id"], merge.source.food, merge.survivor.food
        self.id, self.time = uid(), datetime.now(timezone.utc).isoformat()

    def save(self, decisions):
        before = self._everything()
        moved = stock.transfer(
            self.connection, self.actor, self.merge.members,
            {(bucket["unit"], bucket["state"], bucket["basis"]): bucket["needs_count"] for bucket in self.shown["buckets"]},
            merge=self.id, time=self.time,
            reasons=(f"Merged into {self.survivor['name']}", f"Merged with {self.source['name']}"))
        self._settle_values()
        self._set_category()
        tracking = self.shown["tracking"]
        if tracking["proposed"] != tracking["survivor"]:
            # Which amounts then need a count is settled above, as the preview said.
            stock_settings.log_mode_change(self.connection, self.actor, self.survivor["id"], tracking["survivor"], tracking["proposed"])
        self._retire_relationships()
        execute(self.connection, "INSERT INTO food_redirects(household_id,source_id,target_id,version) VALUES (:h,:s,:t,1)",
                h=self.household, s=self.source["id"], t=self.survivor["id"])
        effects = {
            "mode": {"source": tracking["source"], "survivor": tracking["survivor"], "after": tracking["proposed"]},
            "rows": journaled(before, self._everything()),
            "known": sorted(row["id"] for row in self.merge.rows if row["kind"] in ("alias", "relationship", "evidence")),
            "references": [self._reference(use) for use in self.uses
                           # A recipe revision never changes, and a recipe can have hundreds of them.
                           if use.group != IMMUTABLE and use.kind != "recipe_revision"]}
        last = one(self.connection, "SELECT COALESCE(MAX(sequence),0) AS sequence FROM stock_changes")
        execute(self.connection, """INSERT INTO food_merges(id,household_id,actor_id,created_at,source_id,survivor_id,decisions,
            effects,redirect_version,stock_sequence) VALUES (:id,:h,:a,:time,:source,:survivor,:decisions,:effects,1,:sequence)""",
            id=self.id, h=self.household, a=self.actor["id"], time=self.time, source=self.source["id"],
            survivor=self.survivor["id"], decisions=encode(decisions), effects=encode(effects), sequence=last["sequence"])
        return {"id": self.id, "created_at": self.time, "source_id": self.source["id"], "survivor_id": self.survivor["id"],
                "version": 1, "transfer_count": moved}

    def _everything(self):
        return everything(self.connection, self.household, self.merge.members, self.survivor["id"])

    def _settle_values(self):
        """Leave the value that counts in each place under the survivor, and none under any other food."""
        chosen = {(row["kind"], encode(row["key"])) for row in self.merge.rows if row["proposed"] and "key" in row}
        for saved in SETTLED:
            places = {}
            for row in stored_rows(self.connection, self.household, saved, self.merge.members):
                places.setdefault(row.place, {})[row.food] = row
            for rows in places.values():
                if rows.keys() == {self.survivor["id"]}:
                    continue
                nearest = next(rows[food] for food in self.merge.members if food in rows)
                if saved is CHOICES and nearest.key["owner_id"] not in (self.actor["id"], self.household):
                    winner = nearest  # Another member's own choice, which nobody else was asked about.
                else:
                    winner = next((row for row in rows.values() if (saved.kind, encode(_preview_key(row.key))) in chosen), None)
                self._keep(saved, rows, winner)

    def _keep(self, saved, rows, winner):
        for row in rows.values():
            remove_row(self.connection, self.household, saved, row.key)
        if winner is None:
            return  # The survivor goes on without a tracking setting of its own.
        key = {**winner.key, saved.food: with_food(winner.key["capability"], winner.key["subject"], self.survivor["id"])
               if saved is CHOICES else name_in(saved, self.survivor["id"])}
        values = dict(winner.values)
        if "version" in values:
            # Above every version anyone read, for whichever of the foods.
            values["version"] = sum(row.values["version"] for row in rows.values()) + 1
        insert_row(self.connection, self.household, saved, key, values)

    def _set_category(self):
        if self.merge.category != self.survivor["category_id"]:
            execute(self.connection, "UPDATE foods SET category_id=:category WHERE id=:id AND household_id=:h",
                    category=self.merge.category, id=self.survivor["id"], h=self.household)

    def _retire_relationships(self):
        before = retired_relations(self.connection, self.household)
        for row in self.merge.rows:
            if row["kind"] == "relationship" and row["proposed"] is None and row["id"] not in before:
                execute(self.connection, "INSERT INTO retired_relations(household_id,relation_id,merge_id) VALUES (:h,:r,:m)",
                        h=self.household, r=row["id"], m=self.id)

    @staticmethod
    def _reference(use):
        """One open record that keeps the ID it was saved with. Its title and wording stay out."""
        return {"kind": use.kind, "group": use.group, "ref": use.place, "owner_id": use.owner,
                **({"hash": merge_preview.digest_of(use.content)} if use.version is None else {"version": use.version})}


def _preview_key(key):
    """A row's key as its preview has it. Whose choice it is follows from the capability."""
    return {name: value for name, value in key.items() if name != "owner_id"}
