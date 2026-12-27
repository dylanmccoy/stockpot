"""Undo a food merge, as long as nobody has since changed what both foods had.

A place is one unit, state and basis of stock, or one saved value. The merge's journal says which places the
retired food had something in. A later change there could belong to either food, so it blocks the undo. In any
other place only the surviving food can have changed, and the change stays with it.

The work is done once, by `Work`, without writing anything. A preview shows it and an undo saves it after
checking the digest. Merges of the same foods are undone newest first. One that was undone in the meantime
counts for nothing, which its journal and that of its undo show. `food_split` asks about each thing that
belongs to both, where this module blocks.

Lists, plans, meals, reviews, cook sessions and recipes are never rewritten. One that would then use a food
for an ingredient it does not fit blocks the undo. Another member's shows its kind only, as in `merge_preview`.
"""
from dataclasses import dataclass
from datetime import datetime, timezone
from fractions import Fraction
import json

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import (
    catalog, cook_plan, cook_records, cook_sessions, food_merge_commit, food_redirects, groceries, meals, measurement_evidence,
    preferences, recipes, shopping, stock, stock_settings,
)
from platform_app.catalog import visible
from platform_app.database import one
from platform_app.food_merge import returns_to_itself
from platform_app.food_merge_commit import BALANCES, CHOICES, SETTLED, Row
from platform_app.food_redirects import alike, standing_for
from platform_app.ingredient_models import every_requirement
from platform_app.lists import capped
from platform_app.merge_preview import LIMIT, Hidden, Names, digest_of, reference
from platform_app.persistence import encode, execute
from platform_app.preference_subjects import split_subject, unit_of
from platform_app.refusals import refuse
from platform_app.stale import stale_edit

LISTED = 20
# The modules with work that is still open. A recipe counts by its latest revision.
OPEN_WORK = (groceries, shopping, cook_plan, meals, cook_records, cook_sessions, recipes)
# Whether a place, or what is in it, goes back as it was, stays with the surviving food or belongs to both.
SEPARABLE, INDEPENDENT, SHARED = "separable", "independent", "shared"
# A relationship that stays retired after a split.
UNUSED = "unused"
MISFIT = "It uses a food for an ingredient that this food would no longer fit."
# Of another member's record. It does not say what they did with it.
PRIVATE_MISFIT = "It would be left with the wrong food."


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Undo(Preview):
    """The digest of the undo that was previewed."""
    preview_digest: str = Field(min_length=1, max_length=128)
    operation_id: str = Field(min_length=1, max_length=128)


def listed(connection, actor, food_id):
    """The newest merges of a food and of the foods it stands for."""
    household = actor["household_id"]
    visible(connection, "foods", food_id, household)
    foods = alike(food_redirects.saved(connection, household), food_id)
    rows = execute(connection, """SELECT m.id, m.created_at, a.username AS actor, m.source_id, s.name AS source,
            m.survivor_id, t.name AS survivor, u.created_at AS undone_at, json_type(u.effects,'$.assigned') IS NOT NULL AS split
        FROM food_merges m JOIN users a ON a.id=m.actor_id JOIN foods s ON s.id=m.source_id JOIN foods t ON t.id=m.survivor_id
        LEFT JOIN food_merge_undos u ON u.merge_id=m.id
        WHERE m.household_id=:h AND (m.source_id IN (SELECT value FROM json_each(:foods))
            OR m.survivor_id IN (SELECT value FROM json_each(:foods)))
        ORDER BY m.rowid DESC LIMIT :limit""", h=household, foods=encode(foods), limit=LISTED + 1).mappings()
    return capped("merges", [{**{name: row[name] for name in ("id", "created_at", "actor", "undone_at")}, "split": bool(row["split"]), **{
        side: {"id": row[side + "_id"], "name": row[side]} for side in ("source", "survivor")}} for row in rows], LISTED)


def preview(connection, actor, merge_id):
    """What undoing the merge would give back, leave and be blocked by. Writes nothing."""
    return opened(connection, actor, merge_id).reply()


def undo(connection, actor, merge_id, payload):
    """Undo the merge as it was previewed, and return the reply to keep."""
    work = opened(connection, actor, merge_id)
    if work.reply()["preview_digest"] != payload.preview_digest:
        raise stale_edit("preview_changed", "These foods changed. Preview the undo again.")
    if work.blockers:
        raise HTTPException(409, "Later changes belong to both foods. This merge cannot be undone.")
    return work.save()


@dataclass
class _Journal:
    """A saved merge or undo: each row it found and left, by table and key."""
    rows: dict[tuple[str, str], tuple[dict | None, dict | None]]
    # Its place among everything that merged or parted foods here.
    order: tuple[int, int]
    # The last stock entry of a merge, or the last before an undo's own.
    stock_sequence: int
    created_at: str
    # Each unit, state and basis that a split shared out. The amounts need not be what either food had.
    assigned: list[tuple]


@dataclass
class _Merge(_Journal):
    id: str
    source: str
    survivor: str
    effects: dict
    undone: _Journal | None


def _merges(connection, household):
    """Every merge of the household, oldest first. Merges are never deleted, so their number says when an undo came."""
    found = []
    for number, row in enumerate(execute(connection, """SELECT m.*, u.effects AS undo, u.stock_sequence AS undo_sequence, u.created_at AS undone_at
            FROM food_merges m LEFT JOIN food_merge_undos u ON u.merge_id=m.id
            WHERE m.household_id=:h ORDER BY m.rowid""", h=household).mappings(), 1):
        effects, undo = json.loads(row["effects"]), row["undo"] and json.loads(row["undo"])
        # Several merges can be undone with no merge between them. The newest is always first.
        undone = _Journal(_rows(undo), (undo["merges"], -number), row["undo_sequence"], row["undone_at"],
                          [tuple(place) for place in undo.get("assigned", ())]) if undo else None
        found.append(_Merge(_rows(effects), (number, -number - 1), row["stock_sequence"], row["created_at"], [], row["id"],
                            row["source_id"], row["survivor_id"], effects, undone))
    return found


def _rows(effects):
    return {(row["table"], encode(row["key"])): (row["before"], row["after"]) for row in effects["rows"]}


def opened(connection, actor, merge_id, work=None):
    """The merge with what ending it would do, as an undo or as other `work`, or a refusal when it has ended."""
    merges = _merges(connection, actor["household_id"])
    merge = next((merge for merge in merges if merge.id == merge_id), None)
    if not merge:
        raise HTTPException(404, "Food merge not found")
    if merge.undone:
        raise refuse(409, "already_closed", "This merge was already undone or split.")
    return (work or Work)(connection, actor, merge, [later for later in merges if later.order > merge.order], len(merges))


@dataclass
class _Place:
    """One saved value of the foods: what each had before the merge and what the survivor has now."""
    before: dict[str, Row]
    now: dict[str, Row]
    changed: bool
    # Whether the merge touched it at all.
    settled: bool
    # What a split asks about it.
    question: str | None = None


class Work:
    """One merge, what changed since, and what undoing it would leave."""

    # What the stock history calls the amounts that move, and what it says of either food's.
    action, reasons = "transfer_back", ("Merge with {} undone", "Merge into {} undone")

    def __init__(self, connection, actor, merge, later, merge_count):
        self.connection, self.actor, self.household, self.merge = connection, actor, actor["household_id"], merge
        self.merge_count, self.names = merge_count, Names(connection, self.household)
        self.hidden = Hidden(connection, merge.source, merge.survivor)
        self.redirects = food_redirects.saved(connection, self.household)
        # Which food stands for which once this merge is undone.
        self.after = {old: new for old, new in self.redirects.items() if old != merge.source}
        self.sources, self.survivors = (standing_for(self.after, food) for food in (merge.source, merge.survivor))
        self.foods = [*self.survivors, *self.sources]
        self.later = [each for each in later if each.undone]
        self.balances, self.bindings, self.blockers = [], [], []
        # The relationships that stay retired.
        self.unused = set()
        # Everything the digest covers that a reply leaves out.
        self.marks = []
        # An older merge of a food that joined later is not in the way.
        together, on_top = {merge.survivor}, []
        for each in later:
            if not each.undone and {each.source, each.survivor} & together:
                together |= {each.source, each.survivor}
                on_top.append(each)
        for each in reversed(on_top):
            self._block("food_merge", each.id, f"{self.names.foods[each.source]} → {self.names.foods[each.survivor]} · "
                        + each.created_at[:10], "This later merge has to be undone or split first.", each.order)
        if on_top:
            return  # What this merge left was moved again. Only undoing that shows what changed here.
        self.current = food_merge_commit.everything(connection, self.household, self.foods, merge.survivor)
        self._saved_values()
        self._tracking()
        self._stock()
        self._relationships()
        self._later_knowledge()
        self._manual_picks()
        self._open_work()

    def reply(self):
        source, survivor = ({"id": food, "name": self.names.foods[food]} for food in (self.merge.source, self.merge.survivor))
        blockers = _private_last(self.blockers)
        shown = {"id": self.merge.id, "source": source, "survivor": survivor, "separable": not blockers,
                 "balances": self.balances, "bindings": _private_last(self.bindings), "blockers": blockers[:LIMIT],
                 "blocker_count": len(blockers)}
        return {**shown, "preview_digest": digest_of([shown, blockers, self.marks])}

    def _block(self, kind, ref, name, reason, mark, **told):
        self.blockers.append({"kind": kind, "ref": ref, "name": name, "reason": reason, **told})
        self.marks.append([kind, ref, mark])

    # What changed since

    def _journals(self):
        """The later merges that were undone, and their undos, in the order they were saved."""
        return sorted((journal for each in self.later for journal in (each, each.undone)), key=lambda journal: journal.order)

    def _changed(self, place):
        """Whether anyone changed this row since the merge. A later merge and its undo are not such a change."""
        left = self.merge.rows.get(place, (None, None))[1]
        for journal in self._journals():
            if place in journal.rows:
                found, leaves = journal.rows[place]
                if found != left:
                    return True
                left = leaves
        return self.current.get(place) != left

    # Saved values

    def _saved_values(self):
        """Compare each size, unit, setting and manual choice with what the merge left there."""
        self.places = {}
        for saved in SETTLED:
            before, left = (self._by_place(saved, {key: row[side] for (table, key), row in self.merge.rows.items()
                                                   if table == saved.table and row[side] is not None}) for side in (0, 1))
            now = self._by_place(saved, {key: values for (table, key), values in self.current.items() if table == saved.table})
            for place in sorted(before.keys() | left.keys() | now.keys()):
                was, held = before.get(place, {}), now.get(place, {})
                rows = {(saved.table, encode(row.key)) for each in (was, left.get(place, {}), held) for row in each.values()}
                found = _Place(was, held, changed=any(self._changed(row) for row in rows),
                               settled=any(row in self.merge.rows and self.merge.rows[row][0] != self.merge.rows[row][1] for row in rows))
                self.places[saved.table, place] = saved, found
                self._bind(saved, found)
        # The category it had, if the merge gave it another. It may have had none.
        self.category = [was["category_id"] for (table, _), (was, _) in self.merge.rows.items() if table == "foods" and was]
        if self.category:
            self.bindings.append({"kind": "category", "ref": self.merge.survivor, "name": self.names.foods[self.merge.survivor],
                                  "label": SEPARABLE, "source": None, "survivor": self.names.categories.get(self.category[0])})

    def _by_place(self, saved, rows):
        """Rows as a journal keeps them, by the place they compete for and their food."""
        found = {}
        for key, values in rows.items():
            key = json.loads(key)
            if saved is CHOICES:
                food, rest = split_subject(key["capability"], key["subject"])
                place = (key["owner_id"], key["capability"], *rest)
            else:
                food = next(food for food in self.foods if food_merge_commit.name_in(saved, food) == key[saved.food])
                place = tuple(key[name] for name in saved.place)
            assert food, "Only a choice about one of the foods is kept"
            found.setdefault(place, {})[food] = Row(food, place, key, values)
        return found

    def _bind(self, saved, place):
        theirs = self._nearest(self.sources, place.before)
        # A setting that was cleared says nothing, so nobody could mean it.
        had = theirs is not None and value_of(theirs) is not None
        label = SEPARABLE if not place.changed else SHARED if had and saved is not CHOICES else INDEPENDENT
        if not (had or place.settled or place.changed):
            return
        ours = self._nearest(self.survivors, place.before if label == SEPARABLE else place.now)
        row = ours or theirs or self._nearest(self.foods, place.now)
        if row is None:
            return  # Its owner cleared it.
        shown = {"kind": saved.kind, "label": label}
        if saved is CHOICES and row.key["owner_id"] not in (self.actor["id"], self.household):
            if place.settled:  # The merge listed it. Whether its owner changed it since is theirs to know.
                hidden = self.hidden.row(row.key["owner_id"], saved.kind, [row.key["capability"], (theirs or row).key["subject"]],
                                         label, [each.values for each in place.now.values()])
                self.marks.append(hidden)
                self.bindings.append({"kind": saved.kind, "label": SEPARABLE, "ref": hidden["ref"], "private": True})
            return
        ref, name = self._named(saved, row)
        self.marks.append([ref, [[food, each.values] for food, each in sorted(place.now.items())]])
        earlier = self._worded(saved, theirs, theirs and value_of(theirs))
        self.bindings.append({**shown, "ref": ref, "name": name, "source": earlier if label == SEPARABLE else None,
                              "survivor": None if label == SHARED else self._worded(saved, ours, ours and value_of(ours)),
                              # Only a manual choice can be lost: its owner changed the one that took its place.
                              **({"lost": earlier} if earlier and label == INDEPENDENT else {})})
        if label == SHARED:
            self._shared_value(saved, place, ref, name)

    def _shared_value(self, saved, place, ref, name):
        """A saved value that both foods had and that changed later."""
        self._block(saved.kind, ref, name, "It was changed after the merge, and both foods had one.",
                    [each.values for each in place.now.values()])

    @staticmethod
    def _nearest(foods, rows):
        return next((rows[food] for food in foods if food in rows), None)

    def _named(self, saved, row):
        record = {**row.key, **row.values}
        about = {"kind": saved.kind, "binding": row.food, "record": record}
        key = {name: value for name, value in row.key.items() if name != "owner_id"}
        return reference({"key": key}), self.names.of({**about, "record": {**record, "value": None}} if saved is CHOICES else about)

    def _worded(self, saved, row, value):
        """A value as a member reads it."""
        if value is None or row is None:
            return None
        if saved.kind == "default":
            return f"{value} {row.key['unit']}"
        if saved is CHOICES:
            return f"{self.names.foods.get(value, value)} {unit_of(row.key['capability'], row.key['subject']).get('unit', '')}".strip()
        return value

    # Tracking and stock

    def _tracking(self):
        """How both foods are tracked now and will be, and every way they were since the merge."""
        mode, tracking = self.merge.effects["mode"], stock.tracking_preferences(self.connection, self.household)
        self.mode_now = tracking.choose(self.merge.survivor)["value"]
        after = tracking.with_redirects(self.after)
        if self.category:
            after = after.with_category(self.merge.survivor, self.category[0])
        for (table, _), (_, place) in self.places.items():
            if table == "stock_settings":
                for food in self.foods:
                    row = self._row_after(place, food)
                    after = after.with_saved(food, row and value_of(row))
        self.mode_after = {food: after.choose(food)["value"] for food in (self.merge.source, self.merge.survivor)}
        self.mode_before = {self.merge.source: mode["source"], self.merge.survivor: mode["survivor"]}
        self.modes = {mode["after"], self.mode_now}
        # Which food held the stock, and since which entry. Each later merge of that food moved it on, until it was undone.
        holder, since, moved = self.merge.survivor, self.merge.stock_sequence, []
        events = [(journal, each) for each in self.later for journal in (each, each.undone)]
        for journal, each in sorted(events, key=lambda event: event[0].order):
            if journal is each and each.source == holder:
                moved.append(each)
                following = each.survivor
                self.modes.add(each.effects["mode"]["after"])
            elif moved and journal is moved[-1].undone:
                following = moved.pop().source
            else:
                continue
            self.modes |= stock.modes_since(self.connection, self.household, holder, since, journal.stock_sequence)
            holder, since = following, journal.stock_sequence
        self.modes |= stock.modes_since(self.connection, self.household, holder, since)

    def _row_after(self, place, food):
        """The row this food then has. One that changed later stays with the food it is saved under."""
        if place.changed and (row := place.now.get(food)):
            return row
        return place.before.get(food) if food in self.sources or not place.changed else None

    def _needs_count(self, side, stale):
        """Whether an amount from before the merge needs a count: nobody kept it while its food was tracked otherwise."""
        return bool(stale or self.modes | {self.mode_after[side]} != {self.mode_before[side]})

    def _stock(self):
        """What each food gets back in each unit, state and basis, or what stops it."""
        before, now = ({} for _ in range(2))
        for (table, key), (was, _) in self.merge.rows.items():
            if table == BALANCES.table and was:
                _file(before, key, was)
        for (table, key), values in self.current.items():
            if table == BALANCES.table:
                _file(now, key, values)
        later = {}
        for entries in stock.later_changes(self.connection, self.household, self.foods, self.merge.stock_sequence,
                                           {each.id for each in self.later}):
            # A count can also empty a row whose state or package is spelled another way.
            for place in dict.fromkeys(tuple(entry[name] for name in BALANCES.place) for entry in entries):
                later.setdefault(place, []).append(_told(entries))
        for each in self.later:
            if {each.source, each.survivor} & set(self.foods):
                for place in each.undone.assigned:  # What the split left was decided then, also where the amount is the same.
                    later.setdefault(place, []).append({
                        "ref": each.id, "name": f"split · {each.undone.created_at[:10]}", "action": "split", "amount": None,
                        "unit": place[0], "at": each.undone.created_at})
        self.back, self.counted = {}, {}
        for place in sorted(before.keys() | now.keys()):
            was, held, changes = before.get(place, {}), now.get(place, {}), later.get(place, [])
            shared = any(food in was for food in self.sources)
            shown = {**dict(zip(BALANCES.place, place)), "now": amount_of(held)["value"] if held else None, "source": None, "survivor": None}
            if shared and not changes and place[0] != "presence" and _sum(was) != _sum(held):
                # What was undone went back to a row of the same stock that is spelled another way.
                changes = [_told(stock.last_change(self.connection, self.household, self.foods, place))]
            self.marks.append([place, sorted([food, row["version"]] for food, row in held.items())])
            if shared and changes:
                self._shared_balance(place, was, held, sorted(changes, key=lambda each: each["at"]), shown)
            elif shared:
                self.back[place] = back = self._restored(place, was, held)
                sides = {side: {food: back[food] for food in foods if food in back}
                         for side, foods in (("source", self.sources), ("survivor", self.survivors))}
                self.balances.append({**shown, "label": SEPARABLE, **{side: amount_of(rows) for side, rows in sides.items() if rows}})
            else:
                stale = any(row["stale"] for row in held.values())
                if changes or not was:
                    stale = stale or self.mode_now != self.mode_after[self.merge.survivor]
                else:
                    stale = self._needs_count(self.merge.survivor, any(row["stale"] for row in was.values()))
                self.counted[place] = int(stale)
                self.balances.append({**shown, "label": INDEPENDENT if changes else SEPARABLE,
                                      "survivor": {**amount_of(held), "needs_count": bool(stale)},
                                      **(latest(changes) if changes else {})})

    def _shared_balance(self, place, was, held, changes, shown):
        """An amount or word that both foods had, or the retired one alone, and that changed later."""
        self.balances.append({**shown, "label": SHARED})
        for told in changes:
            self._block("stock_change", mark=None, reason=f"It changed the {place[0]} that both foods had." if place[0] != "presence" else
                        "It changed what was said of both foods.", **told)

    def _restored(self, place, was, held):
        """The rows to leave in a place. The survivor keeps an empty one, or an old change to it would pass."""
        rows = {food: {**was[food], "stale": int(self._needs_count(
            self.merge.source if food in self.sources else self.merge.survivor, was[food]["stale"]))} for food in self.foods if food in was}
        if self.merge.survivor in held:
            rows.setdefault(self.merge.survivor, {"value": "unknown" if place[0] == "presence" else "0", "estimated": 0, "stale": 0})
        return rows

    # Relationships, names and measurements

    def _relationships(self):
        """Bring back what the merge retired, unless that would close a loop."""
        self.returning = set(execute(self.connection, "SELECT relation_id FROM retired_relations WHERE household_id=:h AND merge_id=:m",
                                     h=self.household, m=self.merge.id).scalars())
        self.now = catalog.live_relations(self.connection, self.household, self.redirects)
        self._leave_retired()
        self.then = catalog.live_relations(self.connection, self.household, self.after, self.returning - self.unused)
        ends = {relation["id"]: (relation["source_id"], relation["target_id"]) for relation in self.then}
        for relation in self._every("food_relations"):
            if relation["id"] in self.returning:
                name = self.names.of({"kind": "relationship", "record": relation})
                self.bindings.append({"kind": "relationship", "ref": relation["id"], "name": name,
                                      "label": UNUSED if relation["id"] in self.unused else SEPARABLE, "source": None, "survivor": None})
                if relation["id"] in ends and returns_to_itself(ends, relation["id"]):
                    self._block("relationship", relation["id"], name, "With a later relationship it would lead back to itself.", None)

    def _leave_retired(self):
        """Nothing here. An undo brings every relationship back or is blocked."""

    def _every(self, table):
        # table is always a constant from this module.
        return [dict(row) for row in execute(self.connection, f"""SELECT * FROM {table}
            WHERE household_id IS NULL OR household_id=:h ORDER BY id""", h=self.household).mappings()]

    def _later_knowledge(self):
        """List the names, relationships and measurements saved since. Each stays with the food it names."""
        known = {*self.merge.effects["known"], *(row["ref"] for row in self.bindings)}
        found = [("alias", alias, [alias["food_id"]]) for alias in self._every("food_aliases")]
        found += [("relationship", relation, [relation["source_id"], relation["target_id"]]) for relation in self._every("food_relations")]
        found += [("evidence", entry, [entry.get("food_id")]) for entry in measurement_evidence.every_entry(self.connection, self.actor)
                  if self._keeps(entry)]
        for kind, record, foods in found:
            if record["id"] not in known and (named := [food for food in foods if food in self.foods]):
                name = self.names.of({"kind": kind, "record": record, "binding": named[0]})
                stays = self.names.foods[named[0]]
                self.bindings.append({"kind": kind, "ref": record["id"], "name": name, "label": INDEPENDENT,
                                      "source": stays if named[0] in self.sources else None,
                                      "survivor": stays if named[0] in self.survivors else None})

    def _keeps(self, entry):
        """Whether a later measurement stays with the food it names."""
        return not entry["superseded"] and not entry.get("unassigned")

    def _manual_picks(self):
        """List the member's own picks of the surviving food for another one. Nobody can tell when they were made."""
        for choice in self._picked():
            if choice.owner == self.actor["id"]:
                self._manual_pick(choice, *self._named_pick(choice))

    def _picked(self):
        return [choice for choice in preferences.every_override(self.connection, self.household)
                if choice.capability == "food.choice" and choice.value == self.merge.survivor and choice.food not in self.foods]

    def _named_pick(self, choice):
        key = {"capability": choice.capability, "subject": choice.subject}
        self.marks.append([key, choice.value])
        return reference({"key": key}), self.names.of({"kind": "manual_preference", "record": {**key, "value": None}})

    def _manual_pick(self, choice, ref, name):
        self.bindings.append({"kind": "manual_preference", "ref": ref, "name": name, "label": INDEPENDENT, "source": None,
                              "survivor": self.names.foods[choice.value]})

    # Work that is still open

    def _open_work(self):
        """Block on each record that would use a food it no longer fits, or that forgot which food it named."""
        listed = {row["ref"]: row["version"] for row in self.merge.effects["references"] if row["kind"] == "grocery_list"}
        about = [relation for relation in (*self.now, *self.then) if {relation["source_id"], relation["target_id"]} & set(self.foods)]
        wanted = {*self.foods, *(relation[name] for relation in about for name in ("id", "source_id", "target_id")), *self.returning}
        asked = _Asked(self.connection)
        for module in OPEN_WORK:
            for use in module.naming(self.connection, self.household, wanted):
                misfits = [pick for pick in use.picks if self._misfit(asked.foods(pick), pick.food)]
                if resaved := use.kind == "grocery_list" and use.version != listed.get(use.place, use.version):
                    reason = "It was saved after the merge, which replaced the food it named before."
                elif use.kind == "recipe_revision":
                    if not (use.content[0] and self._valid(use.content[1], self.redirects) and not self._valid(use.content[1], self.after)):
                        continue
                    reason = "Its latest revision uses a name or relationship that only one of the foods has."
                elif misfits:
                    reason = MISFIT
                else:
                    continue
                self._unsettled(use, asked, misfits, resaved, reason)

    def _unsettled(self, use, asked, misfits, resaved, reason):
        """A record that would be left with the wrong food, or that forgot which food it named."""
        mark = [use.version, digest_of(use.content)]
        if use.owner not in (None, self.actor["id"]):
            hidden = self.hidden.row(use.owner, use.kind, use.place, mark)
            self.blockers.append({"kind": use.kind, "ref": hidden["ref"], "private": True, "reason": PRIVATE_MISFIT})
            self.marks.append(hidden)
        else:
            self._block(use.kind, use.place if isinstance(use.place, str) else encode(use.place), use.name, reason, mark)

    def _misfit(self, asked, picked):
        """Whether a food fits none of those asked for once the merge is undone, while it fits one now."""
        return self._fits(asked, picked, self.redirects, self.now) and not self._fits(asked, picked, self.after, self.then)

    @staticmethod
    def _fits(asked, picked, redirects, relations):
        return any(catalog.stands_in(redirects, relations, food, picked) for food in asked)

    def _valid(self, document, redirects):
        try:
            catalog.validate_choices(self.connection, json.loads(document), self.household, redirects)
        except HTTPException:
            return False
        return True

    # The write

    def save(self):
        time = datetime.now(timezone.utc).isoformat()
        source, survivor = self.merge.source, self.merge.survivor
        last = one(self.connection, "SELECT COALESCE(MAX(sequence),0) AS sequence FROM stock_changes")
        moved = stock.transfer_back(
            self.connection, self.actor, survivor, self.back, merge=self.merge.id, time=time,
            action=self.action,
            reasons=tuple(reason.format(self._name(food)) for reason, food in zip(self.reasons, (source, survivor))))
        stock.mark_counted(self.connection, self.household, survivor, self.counted)
        for saved, place in self.places.values():
            self._put_back(saved, place)
        if self.category:
            execute(self.connection, "UPDATE foods SET category_id=:category WHERE id=:id AND household_id=:h",
                    category=self.category[0], id=survivor, h=self.household)
        for food, before in ((survivor, self.mode_now), (source, self.mode_before[source])):
            if before != self.mode_after[food]:
                stock_settings.log_mode_change(self.connection, self.actor, food, before, self.mode_after[food])
        execute(self.connection, """DELETE FROM retired_relations WHERE household_id=:h AND merge_id=:m
            AND relation_id NOT IN (SELECT value FROM json_each(:unused))""", h=self.household, m=self.merge.id, unused=encode(sorted(self.unused)))
        execute(self.connection, "DELETE FROM food_redirects WHERE household_id=:h AND source_id=:s", h=self.household, s=source)
        shopping.parted(self.connection, self.household, self.sources)
        after = food_merge_commit.everything(self.connection, self.household, self.foods, survivor)
        execute(self.connection, """INSERT INTO food_merge_undos(merge_id,household_id,actor_id,created_at,effects,stock_sequence)
            VALUES (:id,:h,:a,:time,:effects,:sequence)""", id=self.merge.id, h=self.household, a=self.actor["id"], time=time,
            effects=encode({"rows": food_merge_commit.journaled(self.current, after), "merges": self.merge_count, **self._journal_more()}), sequence=last["sequence"])
        return {"id": self.merge.id, "source_id": source, "survivor_id": survivor, "undone_at": time, "transfer_count": moved}

    def _journal_more(self):
        return {}

    def _name(self, food):
        return visible(self.connection, "foods", food, self.household)["name"]

    def _put_back(self, saved, place):
        """Give each food its row from before the merge. A later one stays, and so does a choice its owner changed."""
        if saved is CHOICES and place.changed:
            return
        rows = [row for row in place.before.values() if not place.changed or row.food in self.sources]
        if not (rows if place.changed else place.settled):
            return
        version = self._next_version(place)
        for row in () if place.changed else place.now.values():
            food_merge_commit.remove_row(self.connection, self.household, saved, row.key)
        for row in rows:
            food_merge_commit.insert_row(self.connection, self.household, saved, row.key, {
                **row.values, **({"version": version} if "version" in row.values else {})})

    @staticmethod
    def _next_version(place):
        """Above every version that anyone read, for either food."""
        return max(sum(row.values.get("version", 0) for row in held.values()) for held in (place.before, place.now)) + 1


class _Asked:
    """Reads what recipes asked for, as each revision was saved."""

    def __init__(self, connection):
        self.connection, self.documents = connection, {}

    def _document(self, revision):
        if revision not in self.documents:
            row = one(self.connection, "SELECT document FROM revisions WHERE id=:id", id=revision)
            self.documents[revision] = json.loads(row["document"]) if row else {}
        return self.documents[revision]

    def _named(self, pick):
        """The alternatives or outputs behind a pick, each with the words of its line."""
        document, output = self._document(pick.revision), pick.output
        for identity in pick.path:
            entry = next((each for each in document.get("components") or [] if each["id"] == identity), {})
            document, output = self._document(entry.get("revision_id")), entry.get("output_id")
        if pick.requirement:
            return [(line["text"], choice) for line, requirement in every_requirement(document) if requirement["id"] == pick.requirement
                    for choice in requirement["choices"] if pick.choice in (None, choice["id"])]
        return [(each["label"], each) for each in document.get("outputs") or [] if output in (None, each["id"])]

    def foods(self, pick):
        """The foods that the ingredient or output behind a pick names."""
        return [choice["food_id"] for _, choice in self._named(pick) if choice.get("food_id")]

    def words(self, pick):
        """How the recipe words the ingredient or output, or None for a line that came from no recipe."""
        return next((words for words, _ in self._named(pick)), None)


def _private_last(rows):
    """What belongs to other members comes last, in an order that says nothing about it."""
    return [row for row in rows if not row.get("private")] + sorted(
        (row for row in rows if row.get("private")), key=lambda row: (row["kind"], row["ref"]))


def value_of(row):
    """The one value of a saved row, apart from its version."""
    return next(value for name, value in row.values.items() if name != "version")


def _file(places, key, values):
    key = json.loads(key)
    places.setdefault(tuple(key[name] for name in BALANCES.place), {})[key["food_id"]] = {**values, "unit": key["unit"]}


def amount_of(rows):
    """Several rows of one place as the balance they are together."""
    whole = stock.combined([{"version": 0, **row} for row in rows.values()])
    return {"value": whole["value"], "estimated": bool(whole["estimated"]), "needs_count": bool(whole["stale"])}


def _sum(rows):
    return sum(Fraction(row["value"]) for row in rows.values())


def _told(entries):
    """One change to the stock, as a member reads it. Its entries are those of each food's row that it touched."""
    first = entries[0]
    if first["unit"] == "presence":
        amount = first["after_value"]
    elif first["action"] == "recalibrate":
        amount = str(sum(Fraction(entry["after_value"]) for entry in entries))
    else:
        moved = sum(Fraction(entry["after_value"]) - Fraction(entry["before_value"]) for entry in entries)
        amount = str(abs(moved) if first["action"] in ("add", "remove") else moved)
    return {"ref": first["id"], "name": f"{first['action']} · {first['created_at'][:10]}", "action": first["action"],
            "amount": amount, "unit": first["unit"], "at": first["created_at"]}


def latest(changes):
    return {"later": changes[-LIMIT:], "later_truncated": len(changes) > LIMIT}
