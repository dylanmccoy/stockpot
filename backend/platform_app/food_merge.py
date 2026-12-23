"""What merging one food into another would change. Reads only.

`impact` lists every catalog and stock row of both foods with the food it would belong to, adds
up the balances that match and names each conflict a person must decide. A conflict exists or not
whatever has been decided, so one decision never makes another invalid. Until it is decided, the
result shows the survivor's own value.
"""
from collections.abc import Mapping
from fractions import Fraction
import hashlib
from typing import NamedTuple

from fastapi import HTTPException

from platform_app import groceries, measurement_evidence, preferences, stock
from platform_app.catalog import visible
from platform_app.catalog_values import key
from platform_app.food_redirects import resolve, standing_for
from platform_app.persistence import encode, execute
from platform_app.preference_subjects import parse_subject

# `keep` uses the survivor's value, `redirect` moves the source's over it, and `retire` stops
# using a relationship in this household. No row is deleted by any of them.
KEEP, REDIRECT, RETIRE = "keep", "redirect", "retire"


class Side(NamedTuple):
    """One of the two foods, with the foods that already redirect to it, nearest first."""
    foods: list[dict]

    @property
    def food(self):
        return self.foods[0]

    @property
    def id(self):
        return self.food["id"]

    @property
    def members(self):
        return [food["id"] for food in self.foods]

    def nearest(self, rows):
        """The row that counts for this food. An earlier merge left any behind it unused."""
        return next((rows[food] for food in self.members if food in rows), None)


def impact(connection, actor, source_id: str, survivor_id: str, *,
           redirects: Mapping[str, str], decisions: Mapping[str, str]) -> dict:
    """The effect of making `source_id` stand for `survivor_id` in the actor's household."""
    household = actor["household_id"]
    asked = [visible(connection, "foods", identity, household) for identity in (source_id, survivor_id)]
    source, survivor = (_side(connection, household, redirects, food["id"]) for food in asked)
    if source.id == survivor.id:
        raise HTTPException(422, "Choose two different foods. These are already the same one.")
    merge = _Merge(connection, actor, source, survivor, redirects, decisions)
    merge.foods()
    merge.categories()
    merge.aliases()
    merge.relationships()
    tracking = merge.settings()
    merge.defaults()
    merge.accounting_units()
    merge.evidence()
    buckets = merge.balances(tracking)
    if unknown := sorted(decisions.keys() - {conflict["id"] for conflict in merge.conflicts}):
        raise HTTPException(422, f"There is no such conflict to decide: {unknown[0]}")
    return {"source": _named(asked[0], source), "survivor": _named(asked[1], survivor), "rows": merge.rows,
            "buckets": buckets, "tracking": tracking, "conflicts": merge.conflicts,
            "confirmable": all(conflict["decision"] for conflict in merge.conflicts)}


def _side(connection, household, redirects, food_id):
    members = standing_for(redirects, resolve(redirects, food_id))
    return Side([visible(connection, "foods", member, household) for member in members])


def _named(asked, side):
    return {"requested": {"id": asked["id"], "name": asked["name"]}, "id": side.id,
            "name": side.food["name"], "form": side.food["form"]}


def _reference(row):
    return {name: row[name] for name in ("kind", "id", "key") if name in row}


class _Merge:
    """Collects the rows and conflicts of one pair."""

    def __init__(self, connection, actor, source, survivor, redirects, decisions):
        self.connection, self.actor, self.household = connection, actor, actor["household_id"]
        self.source, self.survivor = source, survivor
        self.redirects, self.decisions = redirects, decisions
        self.members = [*source.members, *survivor.members]
        self.rows, self.conflicts = [], []

    def _visible_rows(self, table):
        # table is always a constant supplied by this module.
        return [dict(row) for row in execute(self.connection, f"""SELECT * FROM {table}
            WHERE household_id IS NULL OR household_id=:h ORDER BY id""", h=self.household).mappings()]

    def _add(self, kind, record, binding, proposed, *, place=None, version=None):
        """List one row. `proposed` is what it would belong to, or None if it would no longer be used."""
        content = {name: value for name, value in record.items() if name != "household_id"}
        row = {"kind": kind, **({"id": record["id"]} if place is None else {"key": place}),
               **({"hash": hashlib.sha256(encode(record).encode()).hexdigest()} if version is None else {"version": version}),
               "curated": "household_id" in record and record["household_id"] is None,
               "binding": binding, "proposed": proposed, "record": content}
        self.rows.append(row)
        return row

    def _decide(self, identity, kind, rows, allowed):
        """Name a conflict and return its decision, or None while it is open."""
        decision = self.decisions.get(identity)
        if identity in self.decisions and decision not in allowed:
            raise HTTPException(422, f"That decision is not available for this conflict: {identity}")
        self.conflicts.append({"id": identity, "kind": kind, "rows": [_reference(row) for row in rows],
                               "allowed": list(allowed), "decision": decision})
        return decision

    def foods(self):
        rows = {food["id"]: self._add("food", food, food["id"], self.survivor.id)
                for food in [*self.source.foods, *self.survivor.foods]}
        self.food_rows = [rows[self.source.id], rows[self.survivor.id]]
        forms = [key(side.food["form"]) for side in (self.source, self.survivor)]
        self.same_form = forms[0] == forms[1]
        if not self.same_form:
            # A balance cannot record a form, so two named forms would mix.
            self.same_form = self._decide("form", "form", self.food_rows, () if all(forms) else (KEEP,)) == KEEP

    def categories(self):
        """Category is part of the food, so a curated survivor keeps its own."""
        listed = {category["id"]: category for category in self._visible_rows("food_categories")}
        ours, theirs = (side.food["category_id"] for side in (self.survivor, self.source))
        self.categories_offered = [ours]
        self.category = ours
        if ours != theirs:
            allowed = (KEEP,)
            if self.survivor.food["household_id"] is not None:
                allowed = (KEEP, REDIRECT)
                self.categories_offered.append(theirs)
            if self._decide("category", "category", self.food_rows, allowed) == REDIRECT:
                self.category = theirs
        for category, side in {theirs: self.source, ours: self.survivor}.items():
            if category is not None:
                self._add("category", listed[category], side.id, self.survivor.id if category == self.category else None)

    def aliases(self):
        for alias in self._visible_rows("food_aliases"):
            if alias["food_id"] in self.members:
                self._add("alias", alias, alias["food_id"], self.survivor.id)

    def relationships(self):
        """Compare the relationships of both foods as they stand now and as they would after the merge."""
        now, after = {}, {}
        relations = self._visible_rows("food_relations")
        for relation in relations:
            ends = tuple(resolve(self.redirects, relation[end]) for end in ("source_id", "target_id"))
            now[relation["id"]] = ends
            after[relation["id"]] = tuple(self.survivor.id if end == self.source.id else end for end in ends)
        rows, alike = {}, {}
        for relation in relations:
            identity = relation["id"]
            if not {self.source.id, self.survivor.id} & set(now[identity]):
                continue
            row = rows[identity] = self._add("relationship", relation, _ends(relation["source_id"], relation["target_id"]),
                                             _ends(*after[identity]))
            if after[identity][0] == after[identity][1]:
                # One that an earlier merge already closed on itself is no longer used.
                if now[identity][0] == now[identity][1] or self._decide(
                        "self-link:" + identity, "self_link", [row], (RETIRE,)) == RETIRE:
                    row["proposed"] = None
            elif self.source.id in now[identity] and _returns(after, identity) and not _returns(now, identity):
                if self._decide("cycle:" + identity, "cycle", [row], (RETIRE,)) == RETIRE:
                    row["proposed"] = None
            else:
                alike.setdefault((relation["kind"], *after[identity]), []).append(row)
        for (kind, *ends), found in alike.items():
            theirs = [row for row in found if self.source.id in now[row["id"]]]
            ours = [row for row in found if row not in theirs]
            if theirs and ours:
                decision = self._decide("duplicate:" + encode([kind, *ends]), "duplicate_relationship",
                                        [*theirs, *ours], (KEEP, REDIRECT))
                for row in ours if decision == REDIRECT else theirs:
                    row["proposed"] = None

    def settings(self):
        """How the foods are tracked now and would be after the merge."""
        tracking = stock.tracking_preferences(self.connection, self.household)
        saved = {row["target"]: dict(row) for row in execute(self.connection, """SELECT target,mode,version
            FROM stock_settings WHERE household_id=:h AND scope='food'""", h=self.household).mappings()}
        own = {side.id: side.nearest(saved) for side in (self.source, self.survivor)}
        for food, setting in own.items():
            if setting:
                tracking = tracking.with_saved(food, setting["mode"])
        source_mode, survivor_mode = (tracking.choose(side.id)["value"] for side in (self.source, self.survivor))
        rows = {food: self._add("setting", saved[food], food, None, place={"scope": "food", "target": food},
                                version=saved[food]["version"]) for food in self.members if food in saved}
        source_setting = own[self.source.id]
        # The survivor may inherit another mode if it takes the source's category.
        possible = {tracking.with_category(self.survivor.id, category).choose(self.survivor.id)["value"]
                    for category in self.categories_offered}
        winner = own[self.survivor.id]
        if source_setting and source_setting["mode"]:
            if possible != {source_setting["mode"]}:
                involved = [rows[setting["target"]] for setting in (source_setting, winner) if setting]
                moves = self._decide("tracking", "tracking", involved, (KEEP, REDIRECT)) == REDIRECT
            else:  # The mode stays the same, so a setting that only the source has carries over.
                moves = not (winner and winner["mode"])
            if moves:
                winner = source_setting
                tracking = tracking.with_saved(self.survivor.id, source_setting["mode"])
        if winner:
            rows[winner["target"]]["proposed"] = self.survivor.id
        proposed = tracking.with_category(self.survivor.id, self.category).choose(self.survivor.id)["value"]
        return {"source": source_mode, "survivor": survivor_mode, "proposed": proposed,
                "changed": [side.id for side, mode in ((self.source, source_mode), (self.survivor, survivor_mode))
                            if mode != proposed]}

    def defaults(self):
        found = {}
        for (food, *place), default in groceries.defaults(self.connection, self.household).items():
            if food in self.members:
                row = self._add("default", default, food, None, version=default["version"],
                                place={"food_id": food, **dict(zip(("unit", "state", "basis"), place))})
                found.setdefault(tuple(place), {})[food] = row
        self._one_value_each("default", found, lambda record: Fraction(record["size"]))

    def accounting_units(self):
        """Read what was saved. `preferences.accounting_units` also returns learned units."""
        found = {}
        saved = preferences.read(self.connection, self.actor, "measurement.accounting").saved
        for subject, (unit, _) in sorted(saved.items()):
            food_key, state, basis = parse_subject(subject, "accounting", 3)
            food = food_key.removeprefix("id:")
            if food_key.startswith("id:") and food in self.members:
                place = {"food_key": food_key, "state": state, "basis": basis}
                row = self._add("accounting_unit", {**place, "unit": unit}, food, None, place=place)
                found.setdefault((state, basis), {})[food] = row
        self._one_value_each("accounting_unit", found, lambda record: record["unit"])

    def _one_value_each(self, kind, places, value):
        """The survivor can hold one value in each place. One that only the source has carries over."""
        for place, rows in sorted(places.items()):
            theirs, ours = self.source.nearest(rows), self.survivor.nearest(rows)
            winner = ours or theirs
            if theirs and ours and value(theirs["record"]) != value(ours["record"]):
                if self._decide(f"{kind}:{encode(place)}", kind, [theirs, ours], (KEEP, REDIRECT)) == REDIRECT:
                    winner = theirs
            winner["proposed"] = self.survivor.id

    def evidence(self):
        for entry in measurement_evidence.list_evidence(self.connection, self.actor):
            if entry.get("food_id") in self.members:
                self._add("evidence", entry, entry["food_id"], self.survivor.id)

    def balances(self, tracking):
        """Add amounts only where unit, state and basis are equal. Every amount stays in some bucket."""
        groups = {}
        for balance in execute(self.connection, """SELECT * FROM stock_balances WHERE household_id=:h
                ORDER BY unit,state,basis,food_id""", h=self.household).mappings():
            if balance["food_id"] not in self.members:
                continue
            place = {name: balance[name] for name in ("unit", "state", "basis")}
            self._add("balance", dict(balance), balance["food_id"], self.survivor.id,
                      place={"food_id": balance["food_id"], **place}, version=balance["version"])
            side = self.source if balance["food_id"] in self.source.members else self.survivor
            form = self.survivor.food["form"] if self.same_form else side.food["form"]
            stale = bool(balance["stale"]) or side.id in tracking["changed"]
            groups.setdefault((*place.values(), form), []).append(
                {"food_id": balance["food_id"], "value": balance["value"], "estimated": bool(balance["estimated"]),
                 "stale": stale})
        return [_bucket(dict(zip(("unit", "state", "basis", "form"), place)), amounts, tracking["proposed"])
                for place, amounts in groups.items()]


def _bucket(place, amounts, mode):
    """`in_use` is whether the proposed tracking reads this unit at all. Presence words are never added."""
    presence = place["unit"] == "presence"

    def combined(values):
        if not values:
            return None
        if not presence:
            return str(sum(map(Fraction, values)))
        return values[0] if len(set(values)) == 1 else None

    active, stale = ([amount["value"] for amount in amounts if amount["stale"] == wanted] for wanted in (False, True))
    differ = presence and len(set(active)) > 1
    return {**place, "active": combined(active), "stale": combined(stale),
            "estimated": any(amount["estimated"] for amount in amounts), "needs_count": bool(stale) or differ,
            "in_use": mode == ("presence" if presence else "quantity"), "amounts": amounts}


def _ends(source, target):
    return {"source_id": source, "target_id": target}


def _returns(relations, identity):
    """Whether following relationships from the end of this one leads back to its start."""
    start, end = relations[identity]
    pending, seen = [end], set()
    while pending:
        food = pending.pop()
        if food == start:
            return True
        if food not in seen:
            seen.add(food)
            pending.extend(target for source, target in relations.values() if source == food)
    return False
