"""Household stock balances and immutable, transactional changes.

A food that others were merged into can have several rows for one unit, state and basis, one for
each food, and one food can have several whose state or basis is only spelled differently. `balances` reads
them as one balance and `write` changes them as one. A merge moves what
they hold to the survivor's row through `transfer`, and undoing it moves that back through `transfer_back`. Nothing else may read or write `stock_balances`,
apart from the merge preview, its journal and its undo, which list the rows themselves, and a change of tracking
mode, which marks them all as needing a count.
"""
from collections import defaultdict
from datetime import datetime, timezone
from fractions import Fraction
from functools import partial
from itertools import groupby
import re
from typing import Annotated, Any, Literal, NotRequired, TypedDict, get_args

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import catalog, food_redirects, operations, preferences, stocked_food
from platform_app.catalog import visible
from platform_app.catalog_values import key
from platform_app.database import one
from platform_app.food_uses import IMMUTABLE, Use
from platform_app.lists import capped
from platform_app.observations import Observation, record
from platform_app.persistence import encode, execute, uid
from platform_app.preference_subjects import split_subject
from platform_app.stale import stale_edit
from platform_app.units import ALIASES, METRIC, UK, US, unit_info

Mode = Literal["quantity", "presence", "always", "untracked"]
Presence = Literal["out", "low", "half", "available", "full", "unknown"]
Origin = Literal["food", "category", "manual", "manual_category", "learned", "learned_category", "curated", "unknown"]
# What a cook calls each level. The screens use the same words.
LEVELS: dict[str, str] = {"out": "Out", "low": "A little", "half": "Half", "available": "Plenty", "full": "Full", "unknown": "Unknown"}
# The levels that a recipe treats alike, least first.
ON_HAND = ("half", "available", "full")


class Mutation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)


class Change(Mutation):
    food_id: str = Field(min_length=1, max_length=128)
    action: Literal["add", "remove", "recalibrate", "reverse"]
    version: int = Field(ge=0)
    unit: str = Field(default="g", min_length=1, max_length=80)
    state: str = Field(default="", max_length=100)
    basis: str = Field(default="", max_length=100)
    amount: str | None = Field(default=None, max_length=200)
    presence: Presence | None = None
    estimated: bool = False
    # Left out or blank, the history says what the change did.
    reason: str | None = Field(default=None, max_length=500)
    reverse_id: str | None = Field(default=None, max_length=128)


class StockChanged(TypedDict):
    id: str
    value: str
    unit: str
    state: str
    basis: str
    estimated: bool
    version: int
    alternatives: NotRequired[list[Presence]]
    needs_count: NotRequired[Annotated[bool, Field(description="Sent when nobody counted what an undo left.")]]


def mutate(engine, actor, payload, action, perform):
    def change(c):
        result = perform(c)
        record(c, "stock:" + payload.operation_id, action, Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action=action, source=result.get("id"), revision=None, result=encode(result), choice="deliberate",
            suggestion=result.get("suggestion"), alternatives=result.get("alternatives")))
        return result

    return operations.run(engine, actor, payload.operation_id, action, operations.sent(payload), change, about=[])


def tracking_preferences(c, household):
    """Read once and pass to `setting` when asking about several foods."""
    return preferences.read(c, {"household_id": household}, "stock.tracking")


def setting(c, h, food, tracking=None):
    """How a food is tracked, where that came from, and the version its own setting is at."""
    visible(c, "foods", food, h)
    tracking = tracking or tracking_preferences(c, h)
    food = food_redirects.resolve(tracking.redirects, food)
    found = tracking.choose(food)
    return found["value"], found["origin"].removeprefix("explicit_"), tracking.saved_version(food)


def together(words):
    """One word for what several foods were said to have: the fullest if all are on hand, or None if they disagree."""
    if len(set(words)) == 1:
        return words[0]
    return max(words, key=ON_HAND.index) if set(words) <= set(ON_HAND) else None


def combined(rows):
    """The rows of one unit, state and basis as one balance, under the food of the first.

    One row that needs a count, or words that disagree, make the whole balance need one. Its version is
    the sum of theirs, so a change to any row makes an earlier version old.
    """
    if len(rows) == 1:
        return dict(rows[0])
    presence = rows[0]["unit"] == "presence"
    word = together([row["value"] for row in rows]) if presence else None
    differ = presence and word is None
    value = word or "unknown" if presence else str(sum(Fraction(row["value"]) for row in rows))
    return {**rows[0], "value": value, "estimated": int(any(row["estimated"] for row in rows)),
            "version": sum(row["version"] for row in rows), "stale": int(differ or any(row["stale"] for row in rows))}


def tidy(words):
    """A state or basis as it is kept: as typed, without needless spaces."""
    return " ".join(words.split())


def _as_kept(unit, state, basis):
    place = stocked_food.place(unit, state, basis)
    return {"state": tidy(place.state), "basis": tidy(place.basis)}


def place_of(row):
    """Which balance of its food a row or entry is of. Recipes compare states and packages without case and spaces too."""
    place = stocked_food.place(row["unit"], row["state"], row["basis"])
    return place.unit, key(place.state), key(place.basis)


def typed_as(row):
    """`place_of`, apart from a row that says what is done at home, or a size. That one holds more of the same food."""
    return row["unit"], key(row["state"]), key(row["basis"])


def _held(rows):
    """The stored rows of one balance as it stands, spelled as the first of them.

    Before spellings were one balance, a food could get two amounts for the same thing. Nobody knows whether the later one
    was more of it or a new count, so both together need a count. What was bought for “1 onion, chopped” was more of it.
    """
    holding = [(row["food_id"], typed_as(row)) for row in rows if row["unit"] != "presence" and row["value"] != "0"]
    now = combined(rows)
    return {**now, **_as_kept(now["unit"], now["state"], now["basis"]),
            "stale": int(now["stale"] or len(holding) > len(set(holding)))}


def _rows(c, household, redirects, foods=None):
    """The stored rows of each balance, by live food and `place_of`. The survivor's own row comes first, and one with an amount
    before an empty one of the same food. Of empty ones the last that was used is first, so that stock and an undo meet there."""
    stored = execute(c, """SELECT * FROM stock_balances WHERE household_id=:h
        AND (:foods IS NULL OR food_id IN (SELECT value FROM json_each(:foods)))""",
        h=household, foods=None if foods is None else encode(foods)).mappings()
    found = {}
    for row in stored:
        found.setdefault((food_redirects.resolve(redirects, row["food_id"]), *place_of(row)), []).append(row)
    for (food, *_), rows in found.items():
        if len(rows) > 1:
            nearest = food_redirects.standing_for(redirects, food)
            empty = [row for row in rows if row["value"] == "0"]
            used = _last_used(c, household, empty) if len({row["food_id"] for row in empty}) < len(empty) else {}
            rows.sort(key=lambda row: (nearest.index(row["food_id"]), row in empty, -used.get((row["food_id"], *_spelled(row)), 0),
                                       row["state"], row["basis"]))
    return found


def _spelled(row):
    return row["state"], row["basis"]


def _last_used(c, household, rows):
    """The last entry of each of these rows that moved something, by food and spelling."""
    return {(row["food_id"], *_spelled(row)): row["sequence"] for row in execute(c, """SELECT food_id,state,basis,MAX(sequence) AS sequence
        FROM stock_changes WHERE household_id=:h AND unit=:u AND before_value<>after_value
        AND food_id IN (SELECT value FROM json_each(:foods)) GROUP BY food_id,state,basis""",
        h=household, u=rows[0]["unit"], foods=encode(sorted({row["food_id"] for row in rows}))).mappings()}


def balances(c, household, food=None, redirects=None):
    """Every balance of the household, or of one food, each under the food it belongs to now."""
    redirects = food_redirects.saved(c, household) if redirects is None else redirects
    foods = None if food is None else food_redirects.alike(redirects, food)
    return [{**_held(rows), "food_id": place[0]}
            for place, rows in sorted(_rows(c, household, redirects, foods).items())]


def balance(c, household, food, unit, state="", basis=""):
    """One balance as it stands now, or None. Any ID of the food and any spelling of its state and basis find it."""
    place = place_of({"unit": unit, "state": state, "basis": basis})
    return next((row for row in balances(c, household, food) if place_of(row) == place), None)


def as_tracked(c, household, food, tracking):
    """How a food is tracked and each balance that counts that way. A row from another way of tracking is left out."""
    mode = setting(c, household, food, tracking)[0]
    held = balances(c, household, food, tracking.redirects) if mode in ("quantity", "presence") else []
    return {"mode": mode, "stock": [as_shown(row) for row in held if (row["unit"] == "presence") == (mode == "presence")]}


def as_shown(row):
    """A balance without its food."""
    return {**{name: row[name] for name in ("unit", "state", "basis", "value", "version")}, **{name: bool(row[name]) for name in ("estimated", "stale")}}


def as_read(c, household, food, tracking):
    """`as_tracked` as a cook reads it, where a 0 that nobody said needs a count."""
    now = as_tracked(c, household, food, tracking)
    marked = with_unsaid(c, household, [{**row, "food_id": food} for row in now["stock"]], tracking.redirects)
    return {**now, "stock": [{**row, "stale": bool(read["stale"])} for row, read in zip(now["stock"], marked)]}


def with_unsaid(c, household, held, redirects):
    """These balances with each 0 that nobody said marked as needing a count.

    Never store the mark. Whatever is bought or kept is still added to such a 0 without a count.
    """
    if not any(row["value"] == "0" for row in held):
        return held
    counted = counted_foods(c, household, redirects)
    return [{**row, "stale": 1} if nobody_said(row, row["food_id"], counted) else row for row in held]


def older_counts(c, household, redirects, foods):
    """The counts that still say what there is of these foods by level, each with `stale` as a recipe reads it.

    They say it until somebody gives a level. A change of tracking marks every balance as needing a count and nobody
    notes whether it needed one before. So only the history tells that the last thing said of a balance was an amount, and
    that the food went from “By amount” to “By level” since and nothing else. Any other marked balance stays stale.
    """
    alike = {food: food_redirects.alike(redirects, food) for food in foods}
    if not alike:
        return {}
    every = [each for some in alike.values() for each in some]
    entries = defaultdict(list)
    for entry in execute(c, """SELECT food_id,unit,state,basis,action,before_value,after_value FROM stock_changes WHERE household_id=:h
            AND food_id IN (SELECT value FROM json_each(:foods)) ORDER BY sequence""", h=household, foods=encode(every)).mappings():
        entries[food_redirects.resolve(redirects, entry["food_id"])].append(entry)
    found = defaultdict(list)
    held = sorted(_rows(c, household, redirects, every).items())
    given = {food for (food, unit, *_), rows in held if unit == "presence" and _level_given(_held(rows), entries[food])}
    for (food, unit, *_), rows in held:
        if unit != "presence" and food not in given:
            found[food].append({**_held([{**row, "stale": int(row["stale"] and not _only_by_level_since(row, food, entries[food]))} for row in rows]),
                                "food_id": food})
    return {food: with_unsaid(c, household, rows, redirects) for food, rows in found.items()}


def _level_given(level, entries):
    """Whether somebody said this level since the food was tracked by level, and did not undo it. “Unknown” is an answer too.

    An undo, or a merge and its undo, says nothing itself. Then the level counts only if it is known.
    """
    last = next((entry for entry in reversed(entries) if entry["unit"] in ("presence", "mode")), None)
    return not last or last["unit"] == "presence" and (
        last["action"] not in ("reverse", "transfer", "transfer_back", "split") or level["value"] != "unknown" and not level["stale"])


def _only_by_level_since(row, survivor, entries):
    """Whether this stored row held an amount that counted until its food was tracked by level, which nothing has changed since.

    What was done to another food that was merged into this one since does not matter.
    """
    of = {row["food_id"], survivor}
    place = ("food_id", "unit", "state", "basis")
    last = next((at for at, entry in reversed([*enumerate(entries)]) if all(entry[name] == row[name] for name in place)), None)
    return last is not None and entries[last]["action"] in ("add", "remove", "recalibrate") and [
        (entry["before_value"], entry["after_value"]) for entry in entries[last:]
        if entry["unit"] == "mode" and entry["food_id"] in of] == [("quantity", "presence")]


def run_out(c, actor, food, tracking, *, operation_id, reason):
    """Say that nothing is left of a food, in every unit, form and package, and return each entry that this wrote.

    What already says so for certain stays as it is. A counted food without a balance has nothing to change. An entry
    says whether its balance waited for a count, since this ends that and nothing else tells. One with a 0 that nobody
    said does not wait: an undo of the entry leaves it so again.
    """
    now, entries = as_tracked(c, actor["household_id"], food, tracking), []
    unsaid = [row["stale"] for row in as_read(c, actor["household_id"], food, tracking)["stock"]]
    presence = now["mode"] == "presence"
    unchecked = [{"unit": "presence", "state": "", "basis": "", "value": "unknown", "estimated": False, "stale": False, "version": 0}]
    for held, waits in zip(now["stock"], unsaid) if now["stock"] else [(row, False) for row in unchecked if presence]:
        if not waits and not held["estimated"] and (held["value"] == "out" if presence else not Fraction(held["value"])):
            continue
        place = {name: held[name] for name in ("unit", "state", "basis")}
        _, written = write(c, actor, Change(operation_id=operation_id, food_id=food, action="recalibrate", version=held["version"],
                                            presence="out" if presence else None, reason=reason, **place),
                           None if presence else Fraction(), tracking)
        entries += [{"id": each["id"], **place, "before": each.get("before", held["value"]), "after": each.get("after", "out"),
                     "stale": held["stale"]}
                    for each in written]
    return entries


def recent(c, household, food):
    """What is on hand of one food as it is tracked now, and its latest changes, also those made to a food merged into it."""
    tracking = tracking_preferences(c, household)
    changes = execute(c, """SELECT * FROM stock_changes WHERE household_id=:h
        AND food_id IN (SELECT value FROM json_each(:foods)) ORDER BY sequence DESC""",
        h=household, foods=encode(food_redirects.alike(tracking.redirects, food))).mappings().all()
    known = said(reversed(changes))
    latest = [{**{name: row[name] for name in ("id", "action", "unit", "after_value", "created_at")}, "after_said": known[row["id"]][1]}
              for row in changes[:catalog.HISTORY_LIMIT + 1]]
    return {"stock": [{**{name: row[name] for name in ("unit", "state", "basis", "value")},
                       **{name: int(row[name]) for name in ("estimated", "stale")}}
                      for row in as_read(c, household, food, tracking)["stock"]],
            **capped("history", latest, catalog.HISTORY_LIMIT)}


# Said of an amount that is no plain number, or one too large or too precise to keep.
UNBOUNDED = "Enter a bounded nonnegative quantity"
OPAQUE = ("clove", "bulb", "can", "jar", "bunch", "bag", "bottle", "box", "package")
# What the screens call a plain count. In a recipe a piece can be a part, as in “1 piece of ginger”, so it stays unknown there.
PIECES = ("piece", "pieces")


def opaque_unit(raw):
    token = " ".join((raw or "").lower().strip().rstrip(".").split())
    for unit in OPAQUE:
        if token in (unit, unit + "s") or unit in ("box", "bunch") and token == unit + "es":
            return unit
    return None


def canonical(amount, unit, *shown) -> tuple[Fraction, str]:
    """A typed amount in the unit stock counts it in. The exact ones `shown`, in that unit, can be sent back."""
    normalized = " ".join(unit.lower().strip().rstrip(".").split())
    explicit = any(normalized.startswith(prefix) for prefix in ("us ", "metric ", "uk ", "imperial "))
    if normalized in PIECES:
        unit = normalized = "unit"
    token = ALIASES.get(normalized, normalized)
    if not explicit and token in (set(US) | set(METRIC) | set(UK)):
        raise HTTPException(422, "Specify the regional convention for volume units")
    info = unit_info(unit, "metric")
    opaque = opaque_unit(unit)
    if not info and not opaque:
        raise HTTPException(422, "Use a compatible mass, volume, count or named package unit")
    try:
        if not isinstance(amount, str) or not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", amount):
            raise ValueError()
        value = Fraction(amount)
        known = value * (info[2] if info else 1) in shown
        if value < 0 or not known and (value > 10**12 or value.denominator > 10**12):
            raise ValueError()
    except (ValueError, TypeError, ZeroDivisionError):
        raise HTTPException(422, UNBOUNDED)
    if not info:
        assert opaque
        return value, opaque
    return value * info[2], {"mass": "g", "volume": "ml", "count": "unit"}[info[1]]


def change(c, actor, p):
    """Change one balance and return it as it is now, with the ID of the first ledger entry."""
    return write(c, actor, p)[0]


def write(c, actor, p, exact=None, tracking=None, checked=False):
    """`change`, with every ledger entry it wrote.

    `exact` is an amount that the app worked out, in the balance's own unit. It replaces the typed one of `p`.
    Pass `tracking` when changing several foods, as for `setting`. `checked` says that `protections` allows this reversal.

    An addition goes to the survivor's row. A removal empties that one first, then those of the retired
    foods, nearest first. A count puts everything on the survivor's row. Each entry says what the whole
    balance was before and after it, while the ledger keeps the numbers of its own row.
    """
    h = actor["household_id"]
    redirects = food_redirects.saved(c, h)
    mode, _, _ = setting(c, h, p.food_id, tracking)
    foods = food_redirects.alike(redirects, p.food_id)
    if mode not in ("quantity", "presence"):
        raise HTTPException(409, "This food does not track a balance")
    if mode == "quantity" and p.presence is not None:
        raise HTTPException(422, "Quantity cannot include a presence state")
    if p.action != "reverse" and p.reverse_id:
        raise HTTPException(422, "Only reversals reference a previous change")
    targets = []
    if p.action == "reverse":
        targets = _entries(c, h, foods, p.reverse_id)
        if not targets:
            raise HTTPException(404, "Stock change not found")
        unit, state, basis = (targets[0][name] for name in ("unit", "state", "basis"))
        if targets[0]["action"] in ("transfer", "transfer_back", "split"):
            raise HTTPException(409, "This stock moved with a food merge. Make a present-day adjustment.")
        if targets[0]["mode"] != mode or targets[0]["action"] not in ("add", "remove", "recalibrate"):
            raise HTTPException(409, "This change cannot be reversed in the current mode")
    else:
        unit = canonical("1", p.unit)[1] if mode == "quantity" else "presence"
        state, basis = _as_kept(unit, p.state, p.basis).values()
    if unit == "presence" and (state or basis):
        raise HTTPException(422, "Presence has no quantity state or package basis")
    place = dict(unit=unit, state=state, basis=basis)
    rows = _rows(c, h, redirects, foods).get((foods[0], *place_of(place)), [])
    held = _held(rows) if rows else None
    if held:
        place = {name: held[name] for name in place}
    # An undo can take back the second of two amounts for the same thing, so those alone do not stop it.
    uncounted = held is not None and bool((combined(rows) if targets else held)["stale"])
    if p.action != "reverse" and mode == "quantity" and exact is None:
        # The screen sends the whole balance back to remove all of it.
        exact, _ = canonical(p.amount, p.unit, *([Fraction(held["value"])] if held and p.action == "remove" else []))
    version = held["version"] if held else 0
    if version != p.version:
        raise stale_edit("stock_changed", "Stock changed. Reload the current balance.", version=version)
    ledger = _Ledger(c, actor, p, mode, place, foods, rows)
    if targets:
        if not checked:
            _refuse_reversal(c, h, redirects, targets, mode)
        if mode == "quantity":
            _undo_amounts(ledger, targets)
        else:
            _undo_presence(ledger, targets)
    elif mode == "presence":
        if p.amount is not None or (p.action == "recalibrate" and not p.presence) or (p.action != "recalibrate" and p.presence):
            raise HTTPException(422, "Presence uses a checked state or an add/remove action")
        full = held is not None and held["value"] == "full"
        ledger.say(p.presence if p.action == "recalibrate" else "out" if p.action == "remove" else
                   "full" if full else "available")
    else:
        assert exact is not None
        if p.action == "recalibrate":
            ledger.count(exact)
        elif p.action == "add":
            ledger.add(exact)
        elif exact > ledger.total and not uncounted:  # An uncounted balance is refused below.
            # The version matched, so reloading cannot help.
            raise HTTPException(422, "Removal exceeds available stock")
        else:
            ledger.remove(exact)
    if uncounted and p.action != "recalibrate":
        raise HTTPException(409, "Count this stock before using it again")
    entries = ledger.save()
    if uncounted:
        _note_first_count(c, actor, p.operation_id, entries[0]["id"])
    waits = bool(targets) and not checked and _was_first_count(c, targets[0])
    if waits:
        ledger.wait_for_a_count()
    now = _held(ledger.rows)
    result = dict(id=entries[0]["id"], value=now["value"], unit=unit, state=now["state"], basis=now["basis"],
                  estimated=bool(now["estimated"]), version=now["version"])
    if mode == "presence" and p.action == "recalibrate":
        result["alternatives"] = list(get_args(Presence))
    if now["stale"] or targets and not checked and nobody_said(result, foods[0], counted_foods(c, h, redirects)):
        result["needs_count"] = True
    return result, entries


_FIRST_COUNT = "stock.first_count"


def _note_first_count(c, actor, operation_id, identity):
    """Remember that this change counted a balance that needed it. Its entry cannot say so, and an undo has to know."""
    record(c, operation_id, f"{_FIRST_COUNT}:{identity}", Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
        action=_FIRST_COUNT, source=identity, revision=None, result="counted", choice="deliberate"))


def _was_first_count(c, target):
    return one(c, "SELECT id FROM observations WHERE actor_id=:actor AND household_id=:h AND event_key=:key",
               actor=target["actor_id"], h=target["household_id"], key=f"{_FIRST_COUNT}:{target['id']}") is not None


def _reason(p):
    """What the cook typed, or else what the change did."""
    if p.reason and p.reason.strip():
        return p.reason
    if p.action == "recalibrate":
        return "Set to " + LEVELS[p.presence] if p.presence else "Counted"
    return {"add": "Added", "remove": "Removed", "reverse": "Undone"}[p.action]


def _entries(c, household, foods, identity):
    """The entries of the change that this one belongs to, in order, or none if it is not of these foods."""
    return execute(c, """SELECT e.* FROM stock_changes asked JOIN stock_changes e
        ON COALESCE(e.first_id,e.id)=COALESCE(asked.first_id,asked.id)
        WHERE asked.id=:id AND asked.household_id=:h AND asked.food_id IN (SELECT value FROM json_each(:foods))
        ORDER BY e.sequence""", id=identity, h=household, foods=encode(foods)).mappings().all()


def _refuse_reversal(c, household, redirects, targets, mode):
    """Refuse to undo a change twice, or one that a later check or merge already settled.

    A later change that was undone settled nothing. Undoing a cook or a purchase is stricter, see `_protection`.
    """
    if _reversed(c, targets):
        raise HTTPException(409, "Change already reversed")
    if _settled_by(c, household, redirects, targets, mode, standing=True):
        raise HTTPException(409, PROTECTED)


def _reversed(c, targets):
    return one(c, "SELECT id FROM stock_changes WHERE reverses_id IN (SELECT value FROM json_each(:ids))",
               ids=encode([target["id"] for target in targets])) is not None


def _settled_by(c, household, redirects, targets, mode, standing=False):
    """The kinds of later entries that keep this change from being undone. `standing` leaves out what was undone, and each undo."""
    # A check of the survivor covers the foods merged into it. A redirect does not say when it was made,
    # so one from before the merge counts too.
    after = {food for target in targets for food in food_redirects.path(redirects, target["food_id"])}
    # Undoing any entry of a change undoes them all. No reversal names an entry of a merge.
    later = execute(c, """SELECT DISTINCT action,unit,state,basis FROM stock_changes WHERE household_id=:h
            AND food_id IN (SELECT value FROM json_each(:foods))
            AND sequence>:seq AND (action='mode' OR (unit=:u
            AND (:presence OR action IN ('recalibrate','reverse','transfer','transfer_back','split'))))
            AND NOT (:standing AND (action='reverse' OR COALESCE(first_id,id) IN (SELECT COALESCE(undone.first_id,undone.id)
                FROM stock_changes undo JOIN stock_changes undone ON undone.id=undo.reverses_id WHERE undo.household_id=:h)))""",
            h=household, foods=encode(sorted(after)), seq=targets[-1]["sequence"], u=targets[0]["unit"],
            presence=mode == "presence", standing=standing).mappings()
    return {row["action"] for row in later if row["action"] == "mode" or place_of(row) == place_of(targets[0])}


# What can have happened to a food since a change that keeps the change from being undone, in the order to say it.
Protection = Literal["merged", "tracking_changed", "reversed", "counted", "changed", "used"]
_PROTECTS: dict[str, Protection] = {
    "transfer": "merged", "transfer_back": "merged", "split": "merged", "mode": "tracking_changed", "reverse": "reversed",
    "recalibrate": "counted", "add": "changed", "remove": "changed"}


def protection(c, household, identity, tracking) -> set[Protection]:
    """Everything that keeps this change from being undone now. `take_back` can undo it when there is nothing."""
    return _protection(c, household, _entries(c, household, [entry(c, household, identity)["food_id"]], identity), tracking)


def protections(c, household, identities, tracking) -> dict[tuple, set[Protection]]:
    """What keeps each balance of these changes from being put back, by food in use and `place_of`.

    They were made together and are undone together, so none of them protects another. A balance is judged by where
    it ends: more can have been used since than one of the changes added, if another one took some.
    """
    found = {}
    for place, targets in _by_balance(c, household, identities, tracking.redirects).items():
        found[place] = _protection(c, household, targets, tracking)
        if merged_since(c, household, food_redirects.path(tracking.redirects, targets[0]["food_id"]), targets[-1]["sequence"]):
            found[place].add("merged")
    return found


def _by_balance(c, household, identities, redirects):
    """The entries of these changes by the balance that they belong to now, oldest first."""
    found = {}
    for identity in identities:
        asked = entry(c, household, identity)
        place = food_redirects.resolve(redirects, asked["food_id"]), *place_of(asked)
        found.setdefault(place, {}).update({row["id"]: row for row in _entries(c, household, [asked["food_id"]], identity)})
    return {place: sorted(rows.values(), key=lambda row: row["sequence"]) for place, rows in found.items()}


def _protection(c, household, targets, tracking) -> set[Protection]:
    """`targets` are entries of one balance, oldest first."""
    asked = targets[0]
    mode = setting(c, household, asked["food_id"], tracking)[0]
    found: set[Protection] = {_PROTECTS[action] for action in _settled_by(c, household, tracking.redirects, targets, mode)}
    if _reversed(c, targets):
        found.add("reversed")
    if mode != asked["mode"]:
        found.add("tracking_changed")
    elif mode == "quantity":
        held = balance(c, household, asked["food_id"], *(asked[name] for name in ("unit", "state", "basis")))
        added = sum(Fraction(target["after_value"]) - Fraction(target["before_value"]) for target in targets)
        if Fraction(held["value"] if held else 0) < added:
            found.add("used")
    return found


def entry(c, household, identity):
    """One entry of the household's stock history, which never loses one."""
    return execute(c, "SELECT * FROM stock_changes WHERE id=:id AND household_id=:h", id=identity, h=household).mappings().one()


def take_back(c, actor, operation_id, identity, reason, tracking):
    """Undo a change in whatever its balance is now. The caller checked `protection` in this transaction."""
    asked = entry(c, actor["household_id"], identity)
    held = balance(c, actor["household_id"], asked["food_id"], *(asked[name] for name in ("unit", "state", "basis")))
    assert held
    write(c, actor, Change(operation_id=operation_id, food_id=asked["food_id"], action="reverse", reverse_id=identity,
                           version=held["version"], reason=reason), tracking=tracking)


def take_back_all(c, actor, operation_id, identities, reason, tracking, uncounted=()):
    """Undo these changes as one. The caller checked `protections` in this transaction.

    A balance that nothing else changed since is as sure as it was before them. Otherwise it stays an estimate if it
    is one now. `uncounted` has the entries whose balance waited for a count, and it does so again.
    """
    household, redirects = actor["household_id"], tracking.redirects
    for place, targets in _by_balance(c, household, identities, redirects).items():
        food, unit, state, basis = place
        foods, own = food_redirects.alike(redirects, food), [target["id"] for target in targets]
        now = {}
        for row in _rows(c, household, redirects, foods).get(place, []):
            now[row["food_id"]] = now.get(row["food_id"]) or row["estimated"]
        others = any(place_of(row) == place[1:] for row in execute(c, """SELECT unit,state,basis FROM stock_changes
            WHERE household_id=:h AND unit=:u AND sequence>:seq AND food_id IN (SELECT value FROM json_each(:foods))
            AND id NOT IN (SELECT value FROM json_each(:own))""", h=household, u=unit, seq=targets[0]["sequence"],
            foods=encode(foods), own=encode(own)).mappings())
        changes, first = {}, {}
        for target in targets:
            changes.setdefault(target["first_id"] or target["id"], []).append(target)
            first.setdefault(target["food_id"], target["before_estimated"])
        # What was taken comes back before what was added goes, or that could run short.
        for identity in sorted(reversed(changes), key=lambda change: unit != "presence" and sum(map(_difference, changes[change])) > 0):
            held = balance(c, household, food, unit, state, basis)
            assert held
            write(c, actor, Change(operation_id=operation_id, food_id=food, action="reverse", reverse_id=identity,
                                   version=held["version"], reason=reason), tracking=tracking, checked=True)
        # All that came back is on the row of the food in use.
        estimated = {each: first.get(each, now.get(each, 0)) or others and now.get(each, 0) for each in {*now, *first, food}}
        estimated[food] = estimated[food] or any(first.values())
        first_rows = {}
        for row in _rows(c, household, redirects, foods)[place]:
            first_rows.setdefault(row["food_id"], row)
        for row in first_rows.values():
            stale = int(row["stale"] or row["food_id"] == food and not {*own}.isdisjoint(uncounted))
            execute(c, """UPDATE stock_balances SET estimated=:e,stale=:stale,version=version+1 WHERE household_id=:h AND food_id=:f
                AND unit=:u AND state=:s AND basis=:b AND (estimated<>:e OR stale<>:stale)""", e=int(bool(estimated[row["food_id"]])),
                stale=stale, h=household, f=row["food_id"], u=unit, s=row["state"], b=row["basis"])


def merged_since(c, household, foods, sequence, moment=None):
    """Whether one of these foods was merged, or a merge of it ended, after this entry. Without an entry, since `moment`.

    A merge that moves nothing leaves no entry of its own. Both tables have the last one from before them, which needs no clock.
    """
    return one(c, """SELECT m.id FROM food_merges m LEFT JOIN food_merge_undos u ON u.merge_id=m.id
        WHERE m.household_id=:h AND EXISTS (SELECT 1 FROM json_each(:foods) WHERE value IN (m.source_id,m.survivor_id))
        AND (CASE WHEN :sequence IS NULL THEN m.created_at>=:at OR u.created_at>=:at
            ELSE m.stock_sequence>=:sequence OR u.stock_sequence>=:sequence END)""",
        h=household, foods=encode(foods), at=moment, sequence=sequence) is not None


def came_in_since(c, household, food, moment, redirects, own):
    """Whether there can be stock of a food that was not there at this moment, apart from what undoing the `own` changes returned.

    It was added, counted or shared out by a split since and not undone, or an undo returned what was gone before. Or
    another food was merged with this one since, and that one had stock.
    """
    foods, newer = food_redirects.alike(redirects, food), execute(c, """SELECT source_id FROM food_merges
        WHERE household_id=:h AND created_at>=:moment""", h=household, moment=moment).scalars().all()
    then = {source: target for source, target in redirects.items() if source not in newer}
    joined = [each for each in foods if each not in food_redirects.alike(then, food)]
    return one(c, """SELECT e.id FROM stock_changes e LEFT JOIN stock_changes undone ON undone.id=e.reverses_id
        WHERE e.household_id=:h AND e.food_id IN (SELECT value FROM json_each(:foods)) AND e.created_at>=:moment
        AND e.after_value NOT IN ('0','out') AND (e.action IN ('add','recalibrate','split','transfer_back')
            AND NOT EXISTS (SELECT 1 FROM stock_changes r WHERE r.reverses_id=e.id)
            OR e.action='reverse' AND undone.created_at<:moment
            AND COALESCE(undone.first_id,undone.id) NOT IN (SELECT value FROM json_each(:own)))
        UNION ALL SELECT id FROM (SELECT id,after_value,ROW_NUMBER() OVER (PARTITION BY food_id,unit,state,basis ORDER BY sequence DESC) AS age
            FROM stock_changes WHERE household_id=:h AND food_id IN (SELECT value FROM json_each(:joined)) AND created_at<:moment
            AND action<>'mode') WHERE age=1 AND after_value NOT IN ('0','out')""",
        h=household, foods=encode(foods), moment=moment, own=encode(own), joined=encode(joined)) is not None


def tracking_changed_since(c, household, foods, moment):
    """Whether one of these foods was tracked another way since. An untracked food has no entry to count from."""
    return one(c, """SELECT id FROM stock_changes WHERE household_id=:h AND action='mode' AND created_at>=:moment
        AND food_id IN (SELECT value FROM json_each(:foods))""", h=household, moment=moment, foods=encode(foods)) is not None


# Said when an older change can no longer be undone.
PROTECTED = "A later check, correction or food merge protects this balance. Make a present-day adjustment."


def _undo_amounts(ledger, targets):
    """Put back what each entry took and take back what it added. Additions first, so nothing runs short between.

    Each amount goes to the row that it came from, as long as that is there. The undo of a food merge goes by the rows.
    """
    added = [(target, Fraction(target["after_value"]) - Fraction(target["before_value"])) for target in targets]
    if ledger.total < sum(amount for _, amount in added):
        raise HTTPException(409, "Reversal would make stock negative. Make a present-day adjustment.")
    for target, amount in sorted(added, key=lambda each: each[1]):
        estimated = bool(target["before_estimated"])
        if amount > 0:
            ledger.remove(amount, estimated=estimated, reverses=target["id"], spelled=_spelled(target))
        else:
            ledger.add(-amount, estimated=estimated, reverses=target["id"], spelled=_spelled(target))


def _undo_presence(ledger, targets):
    """Say again what was said before, unless the rows this change left alone say something else."""
    # A row that the change itself created said nothing before.
    said = [target["before_value"] for target in targets if target["version"] > 1] or [targets[0]["before_value"]]
    word = together(said) or "unknown"
    changed = {target["food_id"]: target for target in targets}
    if any(row["value"] != word for row in ledger.rows if row["food_id"] not in changed):
        raise HTTPException(409, PROTECTED)
    ledger.say(word, estimated=any(target["before_estimated"] for target in targets),
               reverses={food: target["id"] for food, target in changed.items()})


class _Ledger:
    """The rows of one balance while a change to it is worked out, and the entries it writes."""

    def __init__(self, c, actor, p, mode, place, foods, rows):
        self.c, self.actor, self.p, self.mode, self.place = c, actor, p, mode, place
        self.foods, self.rows = foods, [dict(row) for row in rows]
        # An undo goes by what was known before the change, not by what its request says.
        self.estimated = p.estimated and p.action != "reverse"
        self.steps = []

    @property
    def total(self):
        return sum((Fraction(row["value"]) for row in self.rows), Fraction())

    def _row(self, food, spelled=None):
        """The stored row of one food that is `spelled` so, or else its first. A new one goes before all, since only the survivor gets one."""
        own = [row for row in self.rows if row["food_id"] == food]
        found = next((row for row in own if _spelled(row) == spelled), own[0] if own else None)
        if found is None:
            found = {"household_id": self.actor["household_id"], "food_id": food, **self.place, "estimated": 0,
                     "version": 0, "stale": 0, "value": "0" if self.mode == "quantity" else "unknown"}
            self.rows.insert(0, found)
        return found

    def _set(self, row, value, estimated, reverses=None):
        """One entry. It is saved later, so a refusal writes nothing."""
        before = self.total if self.mode == "quantity" else None
        self.steps.append(step := dict(
            f=row["food_id"], before=row["value"], be=int(row["estimated"]), after=value, e=int(estimated), v=row["version"] + 1, rev=reverses))
        row.update(value=value, estimated=int(estimated), version=row["version"] + 1, stale=0)
        step["place"] = {name: row[name] for name in self.place}
        step["told"] = {"before": str(before), "after": str(self.total)} if self.mode == "quantity" else {}

    def add(self, amount, *, estimated=False, reverses=None, spelled=None):
        row = self._row(self.foods[0], spelled)
        self._set(row, str(Fraction(row["value"]) + amount),
                  row["estimated"] or estimated or self.estimated, reverses)

    def remove(self, amount, *, estimated=False, reverses=None, spelled=None):
        """Take from each row in turn, first from those `spelled` so. The first entry names what it reverses, since only one can."""
        holding = [row for row in self.rows if Fraction(row["value"])] or [self._row(self.foods[0], spelled)]
        holding.sort(key=lambda row: spelled is not None and _spelled(row) != spelled)
        for row in holding:
            taken = min(amount, Fraction(row["value"]))
            if taken or row is holding[0]:
                self._set(row, str(Fraction(row["value"]) - taken),
                          row["estimated"] or estimated or self.estimated, reverses)
                amount, reverses = amount - taken, None
            if not amount:
                break

    def count(self, amount):
        """The whole amount is on one row of the survivor from now on."""
        own = self._row(self.foods[0])
        self._set(own, str(amount), self.estimated)
        for row in self.rows:
            if row is not own and (Fraction(row["value"]) or row["estimated"] or row["stale"]):
                self._set(row, "0", False)

    def say(self, word, *, estimated=None, reverses=None):
        """Every row says the same, so no older one can disagree."""
        reverses = reverses or {}
        own = self._row(self.foods[0])
        for row in [own, *(row for row in self.rows if row is not own)]:
            self._set(row, word, self.estimated if estimated is None else row["estimated"] or estimated, reverses.get(row["food_id"]))

    def wait_for_a_count(self):
        """Call it after `save`, which already gave the balance a new version."""
        row = self._row(self.foods[0])
        row["stale"] = 1
        execute(self.c, """UPDATE stock_balances SET stale=1 WHERE household_id=:h AND food_id=:f
            AND unit=:unit AND state=:state AND basis=:basis""", h=self.actor["household_id"], f=row["food_id"],
            **{name: row[name] for name in self.place})

    def save(self):
        now, entries = datetime.now(timezone.utc).isoformat(), []
        for step in self.steps:
            told, place = step.pop("told"), step.pop("place")
            identity = _enter(self.c, self.actor, place, step, mode=self.mode, action=self.p.action, time=now,
                              reason=_reason(self.p), first=entries[0]["id"] if entries else None)
            entries.append({"id": identity, **told})
        return entries


def _enter(c, actor, place, step, *, mode, action, time, reason, first, stale=0, merge=None):
    """Save one row as `step` leaves it, with its ledger entry. Returns the entry's ID."""
    household = dict(h=actor["household_id"], u=place["unit"], s=place["state"], b=place["basis"])
    execute(c, """INSERT INTO stock_balances(household_id,food_id,unit,state,basis,value,estimated,version,stale)
        VALUES (:h,:f,:u,:s,:b,:after,:e,:v,:stale) ON CONFLICT(household_id,food_id,unit,state,basis)
        DO UPDATE SET value=excluded.value,estimated=excluded.estimated,version=excluded.version,stale=excluded.stale""",
        **household, **{name: step[name] for name in ("f", "after", "e", "v")}, stale=stale)
    identity = uid()
    execute(c, """INSERT INTO stock_changes(id,household_id,food_id,unit,state,basis,mode,action,before_value,
        after_value,before_estimated,estimated,version,actor_id,created_at,reason,reverses_id,first_id,merge_id)
        VALUES (:id,:h,:f,:u,:s,:b,:mode,:action,:before,:after,:be,:e,:v,:actor,:time,:reason,:rev,:first,:merge)""",
        **household, **step, id=identity, mode=mode, action=action, actor=actor["id"], time=time, reason=reason,
        first=first, merge=merge)
    return identity


def transfer(c, actor, foods, counts, *, merge, time, reasons):
    """Move what each retired food holds to the row of the survivor, `foods[0]`. Returns how many amounts moved.

    Each amount is two entries, one out of the retired food and one into the survivor. `counts` says for
    each unit, state and basis whether the whole then needs a count, also where only the survivor has a row.
    `reasons` has the words for a retired food's entry and for the survivor's. No version may fall, or a
    change read before the merge would pass.
    """
    places = {}
    for row in execute(c, """SELECT * FROM stock_balances WHERE household_id=:h
            AND food_id IN (SELECT value FROM json_each(:foods)) ORDER BY unit,state,basis""",
            h=actor["household_id"], foods=encode(foods)).mappings():
        places.setdefault((row["unit"], row["state"], row["basis"]), {})[row["food_id"]] = row
    moved = 0
    for (unit, state, basis), rows in places.items():
        presence, stale = unit == "presence", int(counts[unit, state, basis])
        enter = partial(_enter, c, actor, {"unit": unit, "state": state, "basis": basis},
                        mode="presence" if presence else "quantity", action="transfer", time=time, merge=merge)
        own = rows.get(foods[0])
        for row in (rows[food] for food in foods[1:] if food in rows):
            plain = not (presence or Fraction(row["value"]) or row["estimated"] or row["stale"])
            if plain and own and own["stale"] == stale:
                continue
            held = own or {"value": "unknown" if presence else "0", "estimated": 0, "version": 0}
            if not presence:
                value = str(Fraction(held["value"]) + Fraction(row["value"]))
            else:
                value = row["value"] if own is None else together([own["value"], row["value"]]) or "unknown"
            out = enter(dict(f=row["food_id"], before=row["value"], be=row["estimated"], after="unknown" if presence else "0",
                             e=0, v=row["version"] + 1, rev=None), reason=reasons[0], first=None)
            if presence:
                # A word cannot be 0. Left behind, it would have to agree with every later one.
                execute(c, """DELETE FROM stock_balances WHERE household_id=:h AND food_id=:f AND unit=:u AND state=:s
                    AND basis=:b""", h=actor["household_id"], f=row["food_id"], u=unit, s=state, b=basis)
            own = {"value": value, "estimated": int(held["estimated"] or row["estimated"]), "stale": stale,
                   "version": held["version"] + (row["version"] if presence else 0) + 1}
            enter(dict(f=foods[0], before=held["value"], be=held["estimated"], after=value,
                       e=own["estimated"], v=own["version"], rev=None), reason=reasons[1], first=out, stale=stale)
            moved += 1
        if own and own["stale"] != stale:
            execute(c, """UPDATE stock_balances SET stale=:stale,version=version+1
                WHERE household_id=:h AND food_id=:f AND unit=:u AND state=:s AND basis=:b""",
                stale=stale, h=actor["household_id"], f=foods[0], u=unit, s=state, b=basis)
    return moved


def transfer_back(c, actor, survivor, places, *, merge, time, reasons, action="transfer_back"):
    """Give foods their amounts from before a merge, or their shares of a `split`, out of the row of its survivor.

    Returns how many moved.

    `places` has, by unit, state and basis, the value, estimate and staleness that the row of each food then
    has, the survivor's among them. Each amount is two entries, as in `transfer`. Every one of these rows
    gets a version above that of the balance they were, also where nothing moved.
    """
    moved = 0
    for (unit, state, basis), wanted in places.items():
        rows = {row["food_id"]: row for row in execute(c, """SELECT * FROM stock_balances WHERE household_id=:h AND unit=:u
            AND state=:s AND basis=:b AND food_id IN (SELECT value FROM json_each(:foods))""", h=actor["household_id"],
            u=unit, s=state, b=basis, foods=encode(list(wanted))).mappings()}
        version, presence = sum(row["version"] for row in rows.values()) + 1, unit == "presence"
        enter = partial(_enter, c, actor, {"unit": unit, "state": state, "basis": basis},
                        mode="presence" if presence else "quantity", action=action, time=time, merge=merge)
        blank = {"value": "unknown" if presence else "0", "estimated": 0}
        own, versions, steps = rows.get(survivor, blank), dict.fromkeys(wanted, version), 0
        for food, back in wanted.items():
            held = rows.get(food, blank)
            if food == survivor or (held["value"], held["estimated"]) == (back["value"], back["estimated"]) and food in rows:
                continue
            left = {"value": wanted[survivor]["value"] if presence else
                    str(Fraction(own["value"]) - Fraction(back["value"]) + Fraction(held["value"])),
                    "estimated": wanted[survivor]["estimated"]}
            versions[survivor] = version + steps
            out = enter(dict(f=survivor, before=own["value"], be=own["estimated"], after=left["value"], e=left["estimated"],
                             v=versions[survivor], rev=None), reason=reasons[0], first=None)
            enter(dict(f=food, before=held["value"], be=held["estimated"], after=back["value"], e=back["estimated"],
                       v=version, rev=None), reason=reasons[1], first=out)
            own, steps = left, steps + 1
        moved += steps
        for food, back in wanted.items():
            execute(c, """UPDATE stock_balances SET stale=:stale,estimated=:e,version=:v
                WHERE household_id=:h AND food_id=:f AND unit=:u AND state=:s AND basis=:b""", stale=back["stale"],
                e=back["estimated"], v=versions[food], h=actor["household_id"], f=food, u=unit, s=state, b=basis)
    return moved


def mark_counted(c, household, food, places):
    """Say for each unit, state and basis of a food whether its amount needs a count, without an entry of its own."""
    for (unit, state, basis), stale in places.items():
        execute(c, """UPDATE stock_balances SET stale=:stale,version=version+1
            WHERE household_id=:h AND food_id=:f AND unit=:u AND state=:s AND basis=:b AND stale<>:stale""",
            stale=stale, h=household, f=food, u=unit, s=state, b=basis)


def later_changes(c, household, foods, sequence, undone):
    """What was done to the stock of these foods after this entry and still counts, oldest first.

    Each is the entries of one change. One that was itself undone is left out with its undo, and so is
    what the `undone` merges moved there and back. A change of tracking mode moves nothing.
    """
    return _standing(row for row in execute(c, """SELECT * FROM stock_changes WHERE household_id=:h AND sequence>:sequence
            AND action<>'mode' AND food_id IN (SELECT value FROM json_each(:foods)) ORDER BY sequence""",
            h=household, sequence=sequence, foods=encode(foods)).mappings()
        if row["merge_id"] is None or row["merge_id"] not in undone)


def last_change(c, household, foods, place):
    """The entries of the last change to a row of these foods, spelled exactly so."""
    last = one(c, """SELECT id FROM stock_changes WHERE household_id=:h AND unit=:u AND state=:s AND basis=:b
        AND food_id IN (SELECT value FROM json_each(:foods)) ORDER BY sequence DESC LIMIT 1""",
        h=household, foods=encode(foods), u=place[0], s=place[1], b=place[2])
    return _entries(c, household, foods, last["id"]) if last else []


def standing_changes(c, household):
    """Every change of the household's stock that still counts, oldest first, with each change of how a food is tracked."""
    rows = execute(c, "SELECT * FROM stock_changes WHERE household_id=:h ORDER BY sequence", h=household).mappings().all()
    return _without_undone_merges(_standing(_brought(rows)))


def counted_foods(c, household, redirects):
    """Each food with a way of tracking in which a change to its stock still counts."""
    return {(food_redirects.resolve(redirects, entry["food_id"]), entry["mode"])
            for change in standing_changes(c, household) for entry in change if entry["action"] != "mode"}


def nobody_said(balance, food, counted):
    """Whether a counted food's balance is 0 only because an undo left it so. `counted` comes from `counted_foods`."""
    return balance["unit"] != "presence" and balance["value"] == "0" and (food, "quantity") not in counted


def said(entries):
    """By ID, whether each of these entries had an amount that somebody said before it and after it.

    They are the whole history of some foods, oldest first. An amount is unsaid when it is 0 and nothing that was done
    to that balance until then still counted. `nobody_said` judges the food as a whole and as it is now.
    """
    found, standing, change_of, moved = {}, defaultdict(set), {}, defaultdict(Fraction)

    def known(entry, place, value):
        return entry["unit"] in ("mode", "presence") or value != "0" or bool(standing[place])

    for change, group in groupby(entries, key=lambda entry: entry["first_id"] or entry["id"]):
        group = [(entry, tuple(entry[name] for name in ("food_id", "unit", "state", "basis"))) for entry in group]
        before = {entry["id"]: known(entry, place, entry["before_value"]) for entry, place in group}
        for entry, place in group:
            if entry["reverses_id"]:
                undone = change_of.get(entry["reverses_id"])
                for each in standing.values():
                    each.discard(undone)
                continue
            change_of[entry["id"]], why = change, entry["merge_id"] or change
            if entry["merge_id"] and entry["before_value"] == entry["after_value"] and not any(before.values()):
                continue  # A merge brought a 0 that nobody said.
            standing[place].add(why)
            if entry["merge_id"] and entry["unit"] not in ("mode", "presence"):
                moved[why, place] += _difference(entry)
                if entry["action"] == "transfer_back" and not moved[why, place]:
                    standing[place].discard(why)  # Both foods have what they had before the merge.
        found.update({entry["id"]: (before[entry["id"]], known(entry, place, entry["after_value"])) for entry, place in group})
    return found


def _without_undone_merges(changes):
    """These changes without each merge that was undone, or split so that both foods got back what they had."""
    moved, undone = {}, set()
    for entry in (entry for change in changes for entry in change if entry["merge_id"] and entry["unit"] != "mode"):
        if entry["action"] == "transfer_back":
            undone.add(entry["merge_id"])
        if entry["unit"] != "presence":
            sums = moved.setdefault(entry["merge_id"], {})
            place = entry["food_id"], entry["unit"], entry["state"], entry["basis"]
            sums[place] = sums.get(place, Fraction()) + _difference(entry)
    for merge, sums in moved.items():
        (undone.discard if any(sums.values()) else undone.add)(merge)
    return [change for change in changes if change[0]["merge_id"] not in undone]


def _standing(entries):
    """These entries as changes, in order, without each one that was undone and its undo."""
    found = {}
    for row in entries:
        found.setdefault(row["first_id"] or row["id"], []).append(dict(row))
    change_of = {entry["id"]: first for first, entries in found.items() for entry in entries}
    for first, entries in list(found.items()):
        reversed_ = {change_of[entry["reverses_id"]] for entry in entries if entry["reverses_id"] in change_of}
        for each in {first, *reversed_} if reversed_ else ():
            del found[each]
    return list(found.values())


def fullness(c, household, held, redirects):
    """How full each of these counted balances is, from 0 to 1, by food, unit, state and basis.

    It is what is left of the most there was since there was nothing. The first count since then is also
    compared with the package size saved now. The history is replayed for that, because the totals it saved
    still hold what was undone later. A balance that needs a count has none.
    """
    sizes = preferences.read(c, {"household_id": household}, "purchase.size").saved
    packages = {}
    saved: list[Any] = [(split_subject("purchase.size", subject), size) for subject, (size, _) in sizes.items()]
    for (food, place), size in stocked_food.plain_last(saved, lambda each: each[0][1]):
        packages[food, place_of(dict(zip(("unit", "state", "basis"), place)))] = Fraction(size)

    def package(food, place):
        """A merge leaves one size, so what a retired food counted is compared with that of its survivor."""
        return packages.get((food_redirects.resolve(redirects, food), place), Fraction())

    history = {}
    for row in execute(c, """SELECT * FROM stock_changes WHERE household_id=:h AND unit NOT IN ('mode','presence')
            ORDER BY sequence""", h=household).mappings():
        history.setdefault(place_of(row), []).append(row)
    most = {}
    for place, entries in history.items():
        for food, highest in _highest(entries, partial(package, place=place)).items():
            whole = food_redirects.resolve(redirects, food), *place
            most[whole] = most.get(whole, Fraction()) + highest
    found = {}
    for row in held:
        place, value = (row["food_id"], row["unit"], row["state"], row["basis"]), Fraction(row["value"])
        highest = most.get((row["food_id"], *place_of(row)), value)
        found[place] = None if row["stale"] else value / max(value, highest) if value else Fraction()
    return found


def _highest(entries, package):
    """The most that each food's own rows of one unit, state and basis held, as `fullness` counts it.

    `package` gives the package size of a food there, or 0.
    """
    moved = {}
    for entry in entries:
        if entry["merge_id"]:
            sums = moved.setdefault(entry["merge_id"], {})
            sums[entry["food_id"]] = sums.get(entry["food_id"], Fraction()) + _difference(entry)
    # An undone merge, or a split that gives back what was brought, leaves both foods as if they never met.
    gone = {merge for merge, sums in moved.items() if not any(sums.values())}
    changes = _standing(_brought(entries))
    while used := (replay := _Replay(changes, package, gone)).used:
        # Some of what these brought was used up when another food was split off, so they left a trace after all.
        gone -= used
    return replay.highest


class _Replay:
    """The most that each food held, when the merges in `gone` leave no trace.

    What such a merge brought is a guest of its survivor until it goes back. A later merge of the survivor takes its
    guests along. That one has to end first, and then they come back with the survivor. `used` has the merges in
    `gone` for which this cannot be, because another merge or split moved some of what they brought.
    """

    def __init__(self, changes, package, gone):
        # `held` is what was there at the time, and `now` is that without guests.
        self.held, self.now, self.highest = {}, {}, {}
        # The foods with a count since there was nothing.
        self.counted = set()
        # The guests of each food, and those that went along with it, as amounts by merge and the food they came from.
        self.guests, self.along = {}, {}
        self.package, self.gone, self.used = package, gone, set()
        for change in changes:
            self._follow(change, change[0]["merge_id"] in gone)
            if self.used:
                return

    def _follow(self, change, traceless):
        # The first entry of a move is the food that the amount came from.
        source, along = change[0]["food_id"], self._move_guests(change, traceless) if change[0]["merge_id"] else Fraction()
        for entry in change:
            food, amount = entry["food_id"], _difference(entry)
            self.held[food] = self.held.get(food, Fraction()) + amount
            if traceless:
                continue
            amount -= along if amount > 0 else -along
            self.now[food] = self.now.get(food, Fraction()) + amount
            if food != source and source in self.counted:
                self.counted.add(food)
            if entry["action"] == "transfer" and food != source:
                self.highest[food] = self._most(food) + self.highest.pop(source, Fraction())
            elif entry["action"] in ("split", "transfer_back") and food != source and self.now[source] + amount > 0:
                # The same part of the highest goes along, so both foods get the same level.
                share = self.highest[source] * amount / (self.now[source] + amount)
                self.highest[food], self.highest[source] = self._most(food) + share, self.highest[source] - share
            elif entry["action"] == "recalibrate" and food not in self.counted:
                self.counted.add(food)
                self.highest[food] = max(self.package(food), self._most(food))
            if entry["action"] != "recalibrate":
                self.highest[food] = max(self.now[food], self._most(food))
        for food in {entry["food_id"] for entry in change if entry["action"] == "recalibrate" and not traceless}:
            # A count can move an amount between the rows of one balance, so only what is there after all of it counts.
            self.highest[food] = max(self.now[food], self._most(food))
        for entry in change:
            food = entry["food_id"]
            if traceless and entry["action"] == "transfer":
                continue  # What an undone merge took away did not run out.
            if self.held[food] <= 0 and self.now.get(food, 0) <= 0:
                self.highest[food] = Fraction()
                self.counted.discard(food)

    def _most(self, food):
        return self.highest.get(food, Fraction())

    def _move_guests(self, change, traceless):
        """Settle where the guests are after this part of a merge or split. Returns how much of the move they are."""
        came, went = change[0], change[-1]
        joins, amount = went["action"] == "transfer", _difference(went)
        # What a merge brought is known by the food it came from, and by the row, as older ones of one balance can be apart.
        origin = came if joins else went
        guest = came["merge_id"], origin["food_id"], origin["state"], origin["basis"]
        there, here = (self.guests.setdefault(entry["food_id"], {}) for entry in (came, went))
        if traceless:
            if joins:
                here[guest] = amount
            elif there.pop(guest, None) is None:
                self.used.add(came["merge_id"])
            return Fraction()
        moving = dict(there) if joins else self.along.pop(guest, {})
        if joins:
            self.along[guest] = moving
        for each in moving:
            there.pop(each, None)
        here.update(moving)
        along = sum(moving.values(), Fraction())
        left = self.now.get(came["food_id"], Fraction()) - (amount - along)
        if amount < along or left < 0:
            self.used |= {each[0] for each in (*moving, *there)}
        return along


def _brought(entries):
    """These entries, with a move for each change of a food that had run out, undone only after its merge.

    Its survivor got the amount back, and the merge had none to move.
    """
    owner = {entry["id"]: entry["food_id"] for entry in entries}
    for entry in entries:
        yield entry
        came_from = owner.get(entry["reverses_id"], entry["food_id"])
        if came_from != entry["food_id"]:
            back = str(_difference(entry))
            move = {**entry, "action": "transfer", "reverses_id": None, "first_id": entry["id"] + " moved"}
            yield {**move, "id": move["first_id"], "food_id": came_from, "before_value": back, "after_value": "0"}
            yield {**move, "id": move["first_id"] + " in", "before_value": "0", "after_value": back}


def _difference(entry):
    return Fraction(entry["after_value"]) - Fraction(entry["before_value"])


def modes_since(c, household, food, sequence, until=None):
    """Every other way a food was tracked after this entry, and up to the other one."""
    return set(execute(c, """SELECT after_value FROM stock_changes WHERE household_id=:h AND food_id=:f AND action='mode'
        AND sequence>:sequence AND (:until IS NULL OR sequence<=:until)""",
        h=household, f=food, sequence=sequence, until=until).scalars())


def naming(c, household, wanted):
    """Every entry in the stock history of a wanted food, latest first."""
    for row in execute(c, """SELECT * FROM stock_changes WHERE household_id=:h ORDER BY sequence DESC""", h=household).mappings():
        if row["food_id"] in wanted:
            yield Use("stock_change", IMMUTABLE, row["id"], f"{row['action']} · {row['created_at'][:10]}", content=dict(row),
                      uses=[{"field": "food_id", "wording": None, "id": row["food_id"]}])
