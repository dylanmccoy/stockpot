"""What merging one food into another would change. Reads only.

`impact` lists every catalog and stock row of both foods with the food it would belong to, adds
up the balances that match and names each conflict a person must decide. Whether a conflict exists
never depends on another decision. Until one is decided, the result shows the survivor's own value.

Foods that an earlier merge retired can still have rows. Their balances count. Any other value they
hold that disagrees is a conflict like the source's, because nothing here says it was decided before.
"""
from collections.abc import Mapping
from fractions import Fraction
import hashlib
from typing import NamedTuple

from fastapi import HTTPException

from platform_app import groceries, measurement_evidence, preferences, stock
from platform_app.catalog import retired_relations, visible
from platform_app.catalog_values import key
from platform_app.food_redirects import resolve, standing_for
from platform_app.persistence import encode, execute
from platform_app.preference_subjects import parse_subject, unit_of

# `keep` uses the survivor's value, `redirect` moves the source's over it, and `retire` stops
# using a relationship in this household. No row is deleted by any of them.
KEEP, REDIRECT, RETIRE = "keep", "redirect", "retire"


class UnknownDecision(HTTPException):
    """A decision that the foods, as they are now, do not ask for.

    Sent with a new request it is a mistake. Sent with a digest it was asked for once, so the foods changed.
    """

    def __init__(self, message):
        super().__init__(422, message)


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


def impact(connection, actor, source_id: str, survivor_id: str, *,
           redirects: Mapping[str, str], decisions: Mapping[str, str]) -> dict:
    """The effect of making `source_id` stand for `survivor_id` in the actor's household."""
    return work_out(connection, actor, source_id, survivor_id, redirects=redirects, decisions=decisions)[1]


def work_out(connection, actor, source_id, survivor_id, *, redirects, decisions):
    """The same, after the merge it was read from, which knows both sides with the foods merged into them."""
    household = actor["household_id"]
    asked = [visible(connection, "foods", identity, household) for identity in (source_id, survivor_id)]
    source, survivor = (_side(connection, household, redirects, food["id"]) for food in asked)
    if source.id == survivor.id:
        raise HTTPException(422, "Choose two different foods. These are already the same one.")
    merge = Merge(connection, actor, source, survivor, redirects, decisions)
    merge.foods()
    merge.categories()
    merge.aliases()
    merge.relationships()
    tracking = merge.settings()
    merge.defaults()
    merge.accounting_units()
    merge.manual_preferences()
    merge.resets()
    merge.evidence()
    buckets = merge.balances(tracking)
    if decisions.keys() - {conflict["id"] for conflict in merge.conflicts}:
        raise UnknownDecision("A decision names a conflict that does not exist. Preview again.")
    return merge, {"source": _named(asked[0], source), "survivor": _named(asked[1], survivor), "rows": merge.rows,
                   "buckets": buckets, "tracking": tracking, "conflicts": merge.conflicts,
                   "confirmable": all(conflict["decision"] for conflict in merge.conflicts)}


def _side(connection, household, redirects, food_id):
    members = standing_for(redirects, resolve(redirects, food_id))
    return Side([visible(connection, "foods", member, household) for member in members])


def _named(asked, side):
    return {"requested": {"id": asked["id"], "name": asked["name"]}, "id": side.id,
            "name": side.food["name"], "form": side.food["form"]}


def _reference(row):
    """What identifies a row among all of them."""
    return {name: row[name] for name in ("kind", "id", "key") if name in row}


class Merge:
    """Collects the rows and conflicts of one pair."""

    def __init__(self, connection, actor, source, survivor, redirects, decisions):
        self.connection, self.actor, self.household = connection, actor, actor["household_id"]
        self.source, self.survivor = source, survivor
        self.redirects, self.decisions = redirects, decisions
        # The survivor's own row comes first wherever only one can count.
        self.foods_listed = [*survivor.foods, *source.foods]
        self.members = [food["id"] for food in self.foods_listed]
        self.rows, self.conflicts = [], []
        # Each place with a saved value, which wins over a manual one there.
        self.saved = set()

    def _visible_rows(self, table):
        # table is always a constant supplied by this module.
        return [dict(row) for row in execute(self.connection, f"""SELECT * FROM {table}
            WHERE household_id IS NULL OR household_id=:h ORDER BY id""", h=self.household).mappings()]

    def _add(self, kind, record, binding, proposed, *, place=None, version=None):
        """List one row. `proposed` is what it would belong to, or None if it would no longer be used.

        A row that stays with its food but would say something else has `changes`. One that stays and
        does not decide, because a saved value or a setting of the food does, has `outranked`.
        """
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
            raise UnknownDecision(f"That decision is not available for this conflict: {identity}")
        self.conflicts.append({"id": identity, "kind": kind, "rows": [_reference(row) for row in rows],
                               "allowed": list(allowed), "decision": decision})
        return decision

    def _open(self):
        return {conflict["id"] for conflict in self.conflicts if not conflict["decision"]}

    def _pick(self, kind, own, others, behind=()):
        """Ask about each row that disagrees with `own`, and return the one that counts.

        `behind` holds rows that can decide what keeping means, so a change to one asks again.
        """
        chosen = [row for name, row in others if self._decide(
            f"{kind}:{name}", kind, [row, *([own] if own else []), *behind], (KEEP, REDIRECT)) == REDIRECT]
        if len(chosen) > 1:
            raise UnknownDecision("Only one value can replace the survivor's")
        return chosen[0] if chosen else own

    def _retire_if_decided(self, kind, relationship):
        if self._decide(f"{kind}:{relationship['id']}", kind, [relationship], (RETIRE,)) == RETIRE:
            relationship["proposed"] = None

    def foods(self):
        rows = {food["id"]: self._add("food", food, food["id"], self.survivor.id) for food in self.foods_listed}
        self.food_rows = [rows[self.source.id], rows[self.survivor.id]]
        named = {key(food["form"]) for food in self.foods_listed} - {""}
        self.one_form = len(named) < 2 and key(self.source.food["form"]) == key(self.survivor.food["form"])
        if not self.one_form:
            # A balance cannot record a form, so two named forms would mix.
            involved = [row for row in rows.values() if row["record"]["form"]] if len(named) > 1 else self.food_rows
            self.one_form = self._decide("form", "form", involved, () if len(named) > 1 else (KEEP,)) == KEEP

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
                self.food_rows[1]["changes"] = True
        self.category_sides = {category: side for category, side in ((theirs, self.source), (ours, self.survivor)) if category}
        for category, side in self.category_sides.items():
            self._add("category", listed[category], side.id, self.survivor.id if category == self.category else None)

    def aliases(self):
        for alias in self._visible_rows("food_aliases"):
            if alias["food_id"] in self.members:
                self._add("alias", alias, alias["food_id"], self.survivor.id)

    def relationships(self):
        """Compare the relationships of both foods as they stand now and as they would after the merge."""
        now, after = {}, {}
        relations = self._visible_rows("food_relations")
        retired = retired_relations(self.connection, self.household)
        for relation in relations:
            ends = tuple(resolve(self.redirects, relation[end]) for end in ("source_id", "target_id"))
            now[relation["id"]] = ends
            after[relation["id"]] = tuple(self.survivor.id if end == self.source.id else end for end in ends)
        used_now, used_after = ({identity: ends for identity, ends in every.items() if identity not in retired}
                                for every in (now, after))
        rows, alike = {}, {}
        for relation in relations:
            identity = relation["id"]
            if not {self.source.id, self.survivor.id} & set(now[identity]):
                continue
            row = rows[identity] = self._add("relationship", relation, _ends(relation["source_id"], relation["target_id"]),
                                             _ends(*after[identity]))
            if identity in retired:
                row["proposed"] = None  # An earlier merge decided this.
            elif after[identity][0] == after[identity][1]:
                if now[identity][0] == now[identity][1]:
                    row["proposed"] = None  # An earlier merge already closed it on itself, so it is no longer used.
                else:
                    self._retire_if_decided("self_link", row)
            elif self.source.id in now[identity] and returns_to_itself(used_after, identity) and not returns_to_itself(used_now, identity):
                self._retire_if_decided("cycle", row)
            else:
                alike.setdefault((relation["kind"], *after[identity]), []).append(row)
        for found in alike.values():
            own, *others = sorted(found, key=lambda row: self.source.id in now[row["id"]])
            winner = self._pick("duplicate", own, [(row["id"], row) for row in others])
            for row in found:
                if row is not winner:
                    row["proposed"] = None

    def settings(self):
        """How the foods are tracked now and would be after the merge."""
        tracking = stock.tracking_preferences(self.connection, self.household)
        source_mode, survivor_mode = (tracking.choose(side.id)["value"] for side in (self.source, self.survivor))
        rows = {food: self._setting(tracking, "food", food, food, None)
                for food in self.members if tracking.saved_version(food)}
        shared = [self._setting(tracking, "category", category, side.id, self.survivor.id if category == self.category else None)
                  for category, side in self.category_sides.items() if tracking.saved_version(category)]
        # The survivor may inherit another mode if it takes the source's category.
        possible = {tracking.with_category(self.survivor.id, category).choose(self.survivor.id)["value"]
                    for category in self.categories_offered}
        own = rows.get(self.survivor.id)
        others = [(food, row) for food, row in rows.items() if row is not own and row["record"]["mode"]]
        alike = [row for _, row in others if possible == {row["record"]["mode"]}]
        kept = tracking.with_category(self.survivor.id, self.category).choose(self.survivor.id)["value"]
        still = possible if "category" in self._open() else {kept}
        winner = self._pick("tracking", own, [(food, row) for food, row in others if row not in alike],
                            behind=() if own and own["record"]["mode"] else shared)
        if winner is own and alike and not (own and own["record"]["mode"]):
            winner = alike[0]  # The mode stays the same, so a setting that only another food has carries over.
        if winner:
            winner["proposed"] = self.survivor.id
            if winner is not own:
                tracking = tracking.with_saved(self.survivor.id, winner["record"]["mode"])
            for row in shared if winner["record"]["mode"] else ():
                if row["proposed"]:
                    row["outranked"] = True
        proposed = tracking.with_category(self.survivor.id, self.category).choose(self.survivor.id)["value"]
        # Every mode that the open decisions could still give, unless a setting was already chosen over the survivor's.
        asked = self._open()
        still = still | {row["record"]["mode"] for food, row in others if f"tracking:{food}" in asked}
        chosen = any(conflict["kind"] == "tracking" and conflict["decision"] == REDIRECT for conflict in self.conflicts)
        return {"source": source_mode, "survivor": survivor_mode, "proposed": proposed,
                # What the survivor would do without a setting from the source, in the category chosen so far.
                "kept": kept, "open": not chosen and still != {proposed},
                "changed": [side.id for side, mode in ((self.source, source_mode), (self.survivor, survivor_mode))
                            if mode != proposed]}

    def _setting(self, tracking, scope, target, binding, proposed):
        """A saved mode of a food, or of the category it takes its mode from. A cleared one has no mode."""
        place = {"scope": scope, "target": target}
        version = tracking.saved_version(target)
        return self._add("setting", {**place, "mode": tracking.saved_value(target), "version": version}, binding, proposed,
                         place=place, version=version)

    def defaults(self):
        found = {}
        for (food, *place), default in groceries.stored_defaults(self.connection, self.household).items():
            if food in self.members:
                row = self._add("default", default, food, None, version=default["version"],
                                place={"food_id": food, **dict(zip(("unit", "state", "basis"), place))})
                found.setdefault(tuple(place), {})[food] = row
        winners = self._one_value_each("default", found, lambda record: Fraction(record["size"]))
        self.saved |= {("purchase.size", *place) for place in winners}

    def accounting_units(self):
        """Read what was saved. `preferences.accounting_units` also returns learned units."""
        found = {}
        saved = preferences.read(self.connection, self.actor, "measurement.accounting").stored
        for subject, (unit, _) in sorted(saved.items()):
            food_key, state, basis = parse_subject(subject, "accounting", 3)
            food = food_key.removeprefix("id:")
            if food_key.startswith("id:") and food in self.members:
                place = {"food_key": food_key, "state": state, "basis": basis}
                row = self._add("accounting_unit", {**place, "unit": unit}, food, None, place=place)
                found.setdefault((state, basis), {})[food] = row
        winners = self._one_value_each("accounting_unit", found, lambda record: record["unit"])
        self.saved |= {("measurement.accounting", *place) for place in winners}

    def manual_preferences(self):
        """The choices the actor or the household set by hand. Those of other members are not read here.

        A saved value wins over a manual one, so one that carries over can replace the survivor's.
        """
        found = {}
        for choice in self._mine(preferences.every_override(self.connection, self.household)):
            record = {"capability": choice.capability, "subject": choice.subject, "value": choice.value,
                      **unit_of(choice.capability, choice.subject)}
            place = {"capability": choice.capability, "subject": choice.subject}
            if choice.food in self.members:
                row = self._add("manual_preference", record, choice.food, None, place=place)
                found.setdefault((choice.capability, *choice.rest), {})[choice.food] = row
            elif choice.names(self.source.members):
                row = self._add("manual_preference", record, choice.value, self.survivor.id, place=place)
            else:
                continue
            # A choice for another food that picks the retired one.
            if choice.food not in self.source.members and choice.value in self.source.members:
                row["changes"] = True
        for place, winner in self._one_value_each("manual_preference", found, self._meaning).items():
            if place in self.saved:
                winner["outranked"] = True

    def _mine(self, choices):
        return [choice for choice in choices if choice.owner in (self.actor["id"], self.household)]

    def _meaning(self, record):
        if record["capability"] == "purchase.size":
            return Fraction(record["value"])
        value = resolve(self.redirects, record["value"]) if record["capability"] == "food.choice" else record["value"]
        return self.survivor.id if value == self.source.id else value

    def resets(self):
        """Where learning was told to start again for one of the foods. Both stay, so nothing is asked."""
        for reset in self._mine(preferences.every_reset(self.connection, self.household)):
            if reset.food in self.members:
                place = {"capability": reset.capability, "subject": reset.subject}
                self._add("learning_reset", {**place, "cutoff": reset.value}, reset.food, self.survivor.id, place=place)

    def _one_value_each(self, kind, places, value):
        """The survivor can hold one value in each place. One that only another food has carries over.

        Returns the one that counts in each place.
        """
        winners = {}
        for place, rows in sorted(places.items()):
            own, *others = (rows[food] for food in self.members if food in rows)
            winner = self._pick(kind, own, [(encode([row["binding"], *place]), row) for row in others
                                            if value(row["record"]) != value(own["record"])])
            winner["proposed"] = self.survivor.id
            winners[place] = winner
        return winners

    def evidence(self):
        """One that a later measurement replaced is never read again, so it stays with its own food."""
        for entry in measurement_evidence.every_entry(self.connection, self.actor):
            if (food := entry.get("food_id")) in self.members:
                self._add("evidence", entry, food, food if entry["superseded"] else self.survivor.id)

    def balances(self, tracking):
        """Add amounts only where unit, state and basis are equal. Every amount stays in some bucket.

        Stock reads two spellings of a state or basis as one balance. If both have an amount, that one needs a count.
        """
        groups, forms = {}, {food["id"]: food["form"] for food in self.foods_listed}
        counted = stock.counted_foods(self.connection, self.household, self.redirects)
        for balance in execute(self.connection, """SELECT * FROM stock_balances WHERE household_id=:h
                ORDER BY unit,state,basis,food_id""", h=self.household).mappings():
            if balance["food_id"] not in self.members:
                continue
            place = {name: balance[name] for name in ("unit", "state", "basis")}
            self._add("balance", dict(balance), balance["food_id"], self.survivor.id,
                      place={"food_id": balance["food_id"], **place}, version=balance["version"])
            side = self.source if balance["food_id"] in self.source.members else self.survivor
            form = self.survivor.food["form"] if self.one_form else forms[balance["food_id"]]
            # An amount in a unit that its food's own tracking does not read is not counted now either.
            read = _reads(tracking["source" if side is self.source else "survivor"], balance["unit"])
            stale = bool(balance["stale"]) or side.id in tracking["changed"] or not read
            groups.setdefault((*place.values(), form), []).append(
                {"food_id": balance["food_id"], "value": balance["value"], "estimated": bool(balance["estimated"]),
                 "stale": stale, "unsaid": stock.nobody_said(balance, side.id, counted)})
        buckets = [_bucket(dict(zip(("unit", "state", "basis", "form"), place)), amounts, tracking["proposed"])
                   for place, amounts in groups.items()]
        spelled = {(bucket["unit"], bucket["state"], bucket["basis"]) for bucket in buckets
                   if bucket["unit"] != "presence" and Fraction(bucket["total"])}
        holding = [stock.place_of(dict(zip(("unit", "state", "basis"), place))) for place in spelled]
        return [{**bucket, "needs_count": bucket["needs_count"] or holding.count(stock.place_of(bucket)) > 1} for bucket in buckets]


def _reads(mode, unit):
    return mode == ("presence" if unit == "presence" else "quantity")


def _bucket(place, amounts, mode):
    """`in_use` is whether the proposed tracking reads this unit at all. Presence words are never added.

    `total` is the one balance that the merge leaves. All of it needs a count if any part of it does. A 0 that nobody
    said adds nothing to it and is only shown as needing one.
    """
    presence = place["unit"] == "presence"

    def combined(values):
        if not values:
            return None
        if not presence:
            return str(sum(map(Fraction, values)))
        return stock.together(values)

    active, stale = ([amount["value"] for amount in amounts if amount["stale"] == wanted] for wanted in (False, True))
    differ = presence and bool(active) and stock.together(active) is None
    return {**place, "active": combined(active), "stale": combined(stale), "total": combined([*active, *stale]),
            "estimated": any(amount["estimated"] for amount in amounts), "needs_count": bool(stale) or differ,
            "in_use": _reads(mode, place["unit"]),
            "amounts": [{**{name: amount[name] for name in ("food_id", "value", "estimated")},
                         "stale": amount["stale"] or amount["unsaid"]} for amount in amounts]}


def _ends(source, target):
    return {"source_id": source, "target_id": target}


def returns_to_itself(relations, identity):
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
