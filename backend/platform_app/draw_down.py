"""What cooking takes out of stock: the balances a checked plan would use, then the deductions.

`stock_check` names each line's sources with `stored_sources`. A cook review keeps them until the
cook is recorded, when `take` reads the live balances and deducts. A saved review outlives a
release, so only this module knows how a source is stored, and it must keep reading old ones.
"""
from collections import defaultdict
from fractions import Fraction
import re
from typing import NamedTuple

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from platform_app import food_redirects, stock, stocked_food
from platform_app.measurements import trusted_estimates


# Why a line got less than it asked for.
LIMITED = "Current stock limited deduction"
NOT_APPROVED = "Estimate not approved"


class BalanceKey(NamedTuple):
    """The stock balance of one food in one unit, form and package basis."""

    food_id: str
    unit: str
    state: str
    basis: str


class Edit(BaseModel):
    """What the cook changed about one reviewed line."""

    model_config = ConfigDict(extra="forbid")
    requirement_id: str = Field(min_length=1, max_length=128)
    amount: str | None = Field(default=None, max_length=200)
    accept_estimate: bool = False
    skip: bool = False
    note: str = Field(default="", max_length=1000)
    proposed_text: str = Field(default="", max_length=4000)


def stored_sources(resources, order=None):
    """The balances one line draws on, in the order to use them, as its stock row keeps them."""
    ordered = resources if order is None else [resources[index] for index in order]
    return [{"key": list(resource["key"]), "factor": str(resource["factor"]),
             "conversion": resource["conversion"], "estimated": resource["estimated"],
             **({"measure_estimated": True} if resource.get("measure_estimated") else {})} for resource in ordered]


def balance_of(source):
    """The balance that a stored source names. One from an earlier version can still say what is done at home, or a size."""
    food_id, *where = source["key"]
    return BalanceKey(food_id, *stocked_food.place(*where))


def proposed(rows):
    """Checked stock rows as a cook reviews them, with what each would take."""
    result = []
    for row in rows:
        needed = row.get("needed")
        result.append({**row, "requested": needed[1] if needed else None,
                       "default_skip": not row["included"] or not row.get("food_id") or not needed})
    return result


def edited(row, edit):
    """Whether the cook decided anything about this line."""
    return bool(edit and (edit.accept_estimate or edit.skip != row["default_skip"] or edit.note or edit.proposed_text
                          or (edit.amount is not None and (row["requested"] is None or
                              Fraction(edit.amount) != Fraction(row["requested"])))))


def quantity(value, *shown):
    """An amount the cook typed, or a refusal. One of the exact amounts `shown` to them can be sent back."""
    if not value or not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", value):
        raise HTTPException(422, stock.UNBOUNDED)
    try:
        n = Fraction(value)
    except (ValueError, ZeroDivisionError):
        raise HTTPException(422, stock.UNBOUNDED)
    if n not in shown and (n > 10**12 or n.denominator > 10**12):
        raise HTTPException(422, stock.UNBOUNDED)
    return n


def shares_of(balance, shares):
    """What each food gets of a balance: an amount someone typed, all of it, or the rest beside what they typed."""
    rest = Fraction(balance) - sum(Fraction(share) for share in shares.values() if _typable(share))
    return {food: str(quantity(share, rest)) for food, share in shares.items()}


def _typable(amount):
    try:
        return quantity(amount) is not None
    except HTTPException:
        return False


def take(connection, actor, rows, edits, *, operation_id, reason, deduct=True, held=None):
    """Deduct reviewed `rows` from live stock and return one effect per row, in the order used.

    Runs in the caller's transaction, so an error undoes every deduction. Takes no more than a
    balance holds, and no estimate the household or this cook has not approved. `deduct=False`
    records what was cooked and leaves stock alone. `held` is what a plan keeps in each balance for its
    linked uses beyond their portions. Only a prepared portion can use that.
    """
    held = _held_now(connection, actor, held)
    by_requirement = {edit.requirement_id: edit for edit in edits}
    if len(by_requirement) != len(edits) or set(by_requirement) - {row["requirement_id"] for row in rows}:
        raise HTTPException(422, "Unknown or repeated requirement")
    trust = trusted_estimates(connection, actor["household_id"])["enabled"]
    effects = []
    for row in sorted(rows, key=lambda r: r.get("deduction_priority", 0)):
        edit = by_requirement.get(row["requirement_id"])
        raw = edit.amount if edit and edit.amount is not None else row["requested"]
        # What the app worked out can be a long fraction, as 1 lb of a food that is counted in ml.
        planned = [Fraction(row["requested"])] if row["requested"] is not None else []
        requested = quantity(raw, *planned) if raw is not None else None
        effect = {"requirement_id": row["requirement_id"], "food_id": row["food_id"],
                  "food": row["food"], "unit": row["unit"], "requested": str(requested) if requested is not None else None,
                  "actual": "0", "changes": [], "reason": "", "note": edit.note if edit else "",
                  "proposed_text": edit.proposed_text if edit else "", "choice_id": row["choice_id"],
                  "estimate_accepted": bool(edit and edit.accept_estimate), "estimated": row["estimated"],
                  "options": row["options"]}
        effects.append(effect)
        approved = trust or bool(edit and edit.accept_estimate)
        effect["reason"] = _untouched(connection, actor, row, edit, requested, approved, deduct)
        if not effect["reason"]:
            _deduct(connection, actor, row, effect, requested, approved, operation_id, reason, held)
    return effects


def _held_now(connection, actor, held):
    """The held amounts by the balance that each one is in now. Two foods can be one since the review."""
    redirects = food_redirects.saved(connection, actor["household_id"]) if held else {}
    found = defaultdict(Fraction)
    for key, amount in (held or {}).items():
        found[key._replace(food_id=food_redirects.resolve(redirects, key.food_id))] += amount
    return found


def _untouched(connection, actor, row, edit, requested, approved, deduct):
    """Why this line takes nothing from stock, or an empty string."""
    if not deduct:
        return "Recorded without deduction"
    if not row["included"] or row["default_skip"] or (edit and edit.skip):
        return "Omitted or unresolved"
    if row["estimated"] and not approved:
        return NOT_APPROVED
    if not requested or not row["unit"]:
        return "No measurable quantity"
    mode, _, _ = stock.setting(connection, actor["household_id"], row["food_id"])
    if mode != "quantity":
        return "Stock is not quantity tracked"
    return ""


def _deduct(connection, actor, row, effect, requested, approved, operation_id, reason, held):
    """Take `requested` from the line's sources in turn, as far as today's balances allow."""
    remaining, unapproved = requested, False
    # A review keeps the food it was made with, which can stand for another one by now.
    redirects = food_redirects.saved(connection, actor["household_id"])
    wanted = food_redirects.resolve(redirects, row["food_id"])
    for source in row.get("deduction_resources", []):
        key, factor = balance_of(source), Fraction(source["factor"])
        if factor <= 0 or food_redirects.resolve(redirects, key.food_id) != wanted:
            continue
        balance = stock.balance(connection, actor["household_id"], *key)
        if not balance or balance["stale"]:
            continue
        if balance["estimated"] and not approved:
            unapproved = True
            continue
        place = key._replace(food_id=wanted)
        kept = Fraction() if row.get("prepared") else held[place]
        amount = min(Fraction(balance["value"]) - kept, remaining / factor)
        if amount <= 0:
            continue
        changed, entries = stock.write(connection, actor, stock.Change(
            operation_id=operation_id, food_id=key.food_id, action="remove", version=balance["version"],
            unit=key.unit, state=key.state, basis=key.basis,
            estimated=bool(row["estimated"] or source.get("estimated")), reason=reason), amount)
        # One for each ledger entry. The numbers are those of the whole balance, which the cook sees.
        effect["changes"] += [{**entry, "unit": key.unit, "amount": str(Fraction(entry["before"]) - Fraction(entry["after"])),
                               "estimated": changed["estimated"], "conversion": source.get("conversion"),
                               "factor": source["factor"]} for entry in entries]
        remaining -= amount * factor
        if row.get("prepared"):
            # Using more than planned uses what was held for it.
            held[place] = max(Fraction(), held[place] - max(Fraction(), amount - Fraction(row["requested"]) / factor))
        if not remaining:
            break
    effect["actual"] = str(requested - remaining)
    effect["reason"] = ("Current stock is estimated; approval required" if remaining and unapproved else
                        LIMITED if remaining else "Deducted")
