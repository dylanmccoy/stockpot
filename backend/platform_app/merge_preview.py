"""What a member sees before merging two foods: every saved record it touches, and one digest over all of it.

`food_merge` works out the catalog, stock and preferences. Each owning module names its own records through
`naming`. This module gives every row its treatment and a mark that changes with it, cuts long categories
short and hides what belongs to another member. It reads only.

Another member's list, plan, review or preference shows its kind and treatment. Its `ref` and `mark` are
keyed by that member's password hash, so nobody can check a guess against them, and by the pair of foods,
so previews of many foods cannot be joined into one member's plan. No treatment depends on a private value.
"""
import hashlib
import hmac
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from platform_app import (
    conversion, cook_plan, cook_records, cook_sessions, food_merge, food_redirects, food_resolution, groceries, grocery_meals,
    imports, learning_evidence, meal_completion, meals, preferences, prompt_exchange, recipes, shopping, stock,
)
from platform_app.food_uses import EDITABLE, IMMUTABLE
from platform_app.persistence import encode, execute
from platform_app.preference_subjects import split_subject, unit_of
from platform_app.stocked_food import in_words

LIMIT = 50
# In the order they are shown. Every table that can hold a food ID has a kind, apart from `NOT_LISTED`.
KINDS = (
    "food", "category", "alias", "relationship", "setting", "balance", "default", "accounting_unit", "evidence",
    "manual_preference", "learned_preference", "learning_reset", "grocery_list", "grocery_meal", "shopping_item",
    "cooking_plan", "meal", "recipe_revision", "import_draft", "engineering_conversion", "prompt_exchange", "food_proposal", "cook_review",
    "cook_session", "meal_cook_review", "cook_record", "meal_cook_record", "leftover_credit", "stock_change",
)
# Copies of what was once sent, seen or worked out. None is ever read back as a live record of a food.
NOT_LISTED = ("saved_replies", "observations", "learning_runs", "background_jobs")
OWNERS = (groceries, grocery_meals, shopping, cook_plan, meals, recipes, imports, conversion, prompt_exchange, food_resolution,
          cook_records, cook_sessions, meal_completion, stock)
LEARNED = ("food.choice", "food.identity", "food.substitution", "purchase.size", "measurement.accounting",
           "measurement.estimate")
# Used for rows with a food of their own, which carry over by being read as the survivor.
READ_AS_SURVIVOR = {"evidence", "learning_reset"}


class Preview(BaseModel):
    """The body a merge will take, without its key."""
    model_config = ConfigDict(extra="forbid")
    source_id: str = Field(min_length=1, max_length=128)
    survivor_id: str = Field(min_length=1, max_length=128)
    decisions: dict[str, Literal["keep", "redirect", "retire"]] = Field(default_factory=dict, max_length=1000)


def preview(connection, actor, payload):
    """Everything the merge would touch, for this member. Compare the digest only with one made for the same member.

    Another member reads other rows, so theirs can differ. An equal one proves nothing about who asked.
    """
    return work_out(connection, actor, payload)[0]


def work_out(connection, actor, payload):
    """The preview, the merge behind it and each saved record it found, also those of other members.

    Only the first may be shown. The others are for saving the merge.
    """
    merge, found = food_merge.work_out(
        connection, actor, payload.source_id, payload.survivor_id,
        redirects=food_redirects.saved(connection, actor["household_id"]), decisions=payload.decisions)
    preview = _Preview(connection, actor, merge)
    return preview.reply(found), merge, preview.uses


def digest_of(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


class Hidden:
    """Lists the rows of other members without anything that says what is in them.

    `ref` and `mark` are keyed by the owner's password hash and by the pair of foods. The mark changes with
    the row, so a digest over it does too.
    """

    def __init__(self, connection, source_id, survivor_id):
        self.connection, self.pair, self.keys = connection, (source_id, survivor_id), {}

    def row(self, owner, kind, place, *content):
        """The reference and the mark of one row."""
        if owner not in self.keys:
            self.keys[owner] = execute(self.connection, "SELECT password_hash FROM users WHERE id=:id", id=owner).scalar_one()
        about = [*self.pair, kind, place]

        def keyed(*parts):
            return hmac.new(self.keys[owner].encode(), encode([*parts]).encode(), hashlib.sha256).hexdigest()
        return {"ref": keyed("ref", about), "mark": keyed("mark", about, *content)}


class _Preview:
    def __init__(self, connection, actor, merge):
        self.connection, self.actor, self.merge = connection, actor, merge
        self.household, self.survivor = actor["household_id"], merge.survivor.id
        self.retired = set(merge.source.members)
        self.rows = {kind: [] for kind in KINDS}
        self.private = {kind: [] for kind in KINDS}
        self.hidden = Hidden(connection, merge.source.id, self.survivor)
        self.uses = []

    def reply(self, found):
        names = Names(self.connection, self.household)
        for row in found["rows"]:
            self._list({**row, "group": IMMUTABLE if row["kind"] == "evidence" else EDITABLE,
                        "treatment": self._treatment(row), "name": names.of(row)})
        self._learned(names)
        self._records()
        self._others_preferences()
        conflicts = [{**conflict, "rows": [{"kind": row["kind"], "ref": reference(row)} for row in conflict["rows"]]}
                     for conflict in found["conflicts"]]
        shown = {name: found[name] for name in ("source", "survivor", "buckets", "tracking", "confirmable")}
        return {**shown, "conflicts": conflicts, "not_listed": list(NOT_LISTED),
                "categories": self._categories({(row["kind"], row["ref"]) for conflict in conflicts for row in conflict["rows"]}),
                "preview_digest": self._digest(shown, conflicts)}

    def _treatment(self, row):
        """Where a row of the household or this member would go. What an amount is then worth is only in the buckets."""
        changes, outranked = row.pop("changes", False), row.pop("outranked", False)
        if outranked:
            return "outranked"
        if row["kind"] == "evidence" and row["record"]["superseded"]:
            return "unchanged"
        if row["kind"] == "food" and row["binding"] in self.merge.redirects:
            return "keep"  # An earlier merge already retired it.
        if row["proposed"] is None or row["kind"] == "food" and row["binding"] != self.survivor:
            return "retire"
        if changes:
            return "change"
        if row["binding"] == row["proposed"]:
            return "keep"
        return "resolve" if row["kind"] in READ_AS_SURVIVOR else "move"

    def _list(self, row):
        self.rows[row["kind"]].append({**row, "ref": reference(row), "mark": digest_of([row.get("version") or row["hash"], row["group"]])})

    def _hide(self, owner, kind, group, treatment, place, content):
        """List a row of another member without anything that says what is in it."""
        self.private[kind].append({"kind": kind, "group": group, "treatment": treatment, "private": True,
                                   **self.hidden.row(owner, kind, place, group, content)})

    def _learned(self, names):
        """What past choices taught about either food. It is worked out again on every read."""
        for capability in LEARNED:
            for subject, entry in learning_evidence.learned(self.connection, self.actor, capability).items():
                about, value = split_subject(capability, subject)[0], entry["value"]
                if value is not None and (about in self.merge.members or
                        capability in ("food.choice", "food.identity", "food.substitution") and value in self.merge.members):
                    record = {"capability": capability, "subject": subject, "value": value, **unit_of(capability, subject)}
                    row = {"kind": "learned_preference", "key": {"capability": capability, "subject": subject},
                           "hash": digest_of(record), "record": record}
                    self._list({**row, "name": names.of(row), "group": EDITABLE, "treatment": "recompute"})

    def _records(self):
        """The saved records that name the retired food or one of its relationships."""
        wanted = self.retired | {row["id"] for row in self.rows["relationship"] if self.retired & set(row["binding"].values())}
        for module in OWNERS:
            for use in module.naming(self.connection, self.household, wanted):
                self.uses.append(use)
                treatment = "unchanged" if use.group == IMMUTABLE else "resolve"
                if use.owner not in (None, self.actor["id"]):
                    self._hide(use.owner, use.kind, use.group, treatment, use.place, [use.version, use.content])
                    continue
                self._list({"kind": use.kind, **({"id": use.place} if isinstance(use.place, str) else {"key": use.place}),
                            **({"hash": digest_of(use.content)} if use.version is None else {"version": use.version}),
                            "name": use.name, "group": use.group, "treatment": treatment, "uses": use.uses})

    def _others_preferences(self):
        """Their choice for the surviving food stays. Without one, that of a food merged into it or the nearest other counts."""
        def theirs(choices):
            return [choice for choice in choices if choice.owner not in (self.household, self.actor["id"])]

        choices = theirs(preferences.every_override(self.connection, self.household))
        own, taken = ({(choice.owner, choice.capability, choice.rest) for choice in choices if choice.food in foods}
                      for foods in ({self.survivor}, self.merge.survivor.members))
        nearest = {food: place for place, food in enumerate(self.merge.source.members)}
        for choice in sorted(choices, key=lambda choice: nearest.get(choice.food, len(nearest))):
            if choice.names(self.retired):
                treatment, place = "move", (choice.owner, choice.capability, choice.rest)
                if choice.food in self.retired:
                    treatment = "retire" if place in own else "outranked" if place in taken else "move"
                    taken.add(place)
                self._hide(choice.owner, "manual_preference", EDITABLE, treatment, [choice.capability, choice.subject], choice.value)
        for reset in theirs(preferences.every_reset(self.connection, self.household)):
            if reset.food in self.retired:
                self._hide(reset.owner, "learning_reset", EDITABLE, "resolve", [reset.capability, reset.subject], reset.value)

    def _all(self, kind):
        """The rows this member may read, then the hidden ones in an order that says nothing."""
        return [*self.rows[kind], *sorted(self.private[kind], key=lambda row: row["ref"])]

    def _categories(self, asked):
        """At most `LIMIT` rows of each kind and any that a conflict names, with a mark for every one."""
        categories = []
        for kind in KINDS:
            if rows := self._all(kind):
                shown = [row for place, row in enumerate(rows) if place < LIMIT or (kind, row["ref"]) in asked]
                categories.append({
                    "kind": kind, "row_count": len(rows), "rows": shown, "rows_truncated": len(shown) < len(rows),
                    "marks": [{"ref": row["ref"], "mark": row["mark"], "name": row.get("name")} for row in rows]})
        return categories

    def _digest(self, shown, conflicts):
        """A hash of the pair, every row, each decision and the result. Names are left out, since they decide nothing."""
        rows = sorted([kind, row["ref"], row["mark"], row["treatment"], encode(row.get("proposed"))]
                      for kind in KINDS for row in self._all(kind))
        return digest_of([self.merge.source.id, self.survivor, rows, shown["buckets"], shown["tracking"], conflicts])


def reference(row):
    """The ID of a row, or its key as text. Unique within its kind."""
    return row["id"] if "id" in row else encode(row["key"])


class Names:
    """Words for a row that say which one it is, also when only its mark is sent."""

    def __init__(self, connection, household):
        self.foods = {row["id"]: row["name"] + (f" ({row['form']})" if row["form"] else "") for row in execute(connection,
            "SELECT id,name,form FROM foods WHERE household_id IS NULL OR household_id=:h", h=household).mappings()}
        self.categories = dict(execute(connection, "SELECT id,name FROM food_categories WHERE household_id IS NULL OR household_id=:h",
                                       h=household).all())

    def of(self, row):
        record, food = row["record"], self.foods
        match row["kind"]:
            case "food":
                return food[record["id"]]
            case "category" | "alias":
                return record["name"]
            case "relationship":
                verb = "satisfies" if record["kind"] == "satisfies" else "can replace"
                return f"{food[record['source_id']]} {verb} {food[record['target_id']]}"
            case "setting":
                return (food if record["scope"] == "food" else self.categories)[record["target"]]
            case "balance" | "default":
                return _joined(food[record["food_id"]], record["unit"], in_words(record["state"]), record["basis"])
            case "accounting_unit":
                return _joined(food[row["binding"]], in_words(record["state"]), record["basis"])
            case "evidence":
                return _joined(food[row["binding"]], record["source"])
        about, rest = split_subject(record["capability"], record["subject"])
        value = record.get("value")
        return _joined(food.get(about), *rest, food.get(value, value) if record["capability"].startswith("food.") else None)


def _joined(*parts):
    return " · ".join(part for part in parts if part)
