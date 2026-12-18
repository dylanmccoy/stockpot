"""Pure inventory math services (spec.md §4).

Pure: imports only ``units``, ``normalize``, and stdlib. **No ORM, no
``Session``.** Every function takes / returns the frozen dataclasses below —
except ``deduct_calc`` / ``_entry``, whose log entries are plain ``dict``s by
the §4.5 / N7 contract (``DeductProposal.log_entries: list[dict]``). A function
**proposes**; the router **applies** inside the request transaction.

Phase status (``docs/plan.md`` §Independent contract-test gate):

- ``phase-4b`` — the frozen DTOs and ``add_to_inventory_calc`` (§4.4).
- ``phase-4d`` — ``aggregate`` / ``check_availability`` (§4.1 / §4.2).
- ``phase-4e`` — ``deduct_calc`` / ``_entry`` (§4.5).
- ``phase-6b`` — ``generate_lines`` / ``GroceryLineDTO`` (§4.3).

The §7 oracle cases in ``tests/test_inventory_math.py`` were authored and
locked at ``phase-4a``: add-to-inventory passes from ``phase-4b`` on,
availability from ``phase-4d`` on, deduction from ``phase-4e`` on. The
grocery-generation rows were authored and locked at ``phase-6a`` and pass from
``phase-6b`` on.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.normalize import normalize_name
from app.units import (
    Quantity,
    add_quantities,
    bucket_of,
    canon_unit,
    normalize_unit_token,
    to_base,
)

# --------------------------------------------------------------------------- #
# Frozen DTOs (spec.md §4). Every service takes / returns these.
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class ReqLine:
    """One recipe ingredient, multiplier already applied."""

    ingredient_id: int
    item: str
    normalized_name: str
    quantity: float | None  # * M already; None = to taste
    unit: str | None


@dataclass(frozen=True)
class StockRow:
    """One ``inventory_items`` row, ORM-free."""

    id: int
    match_name: str
    unit_bucket: str
    quantity_base: float


@dataclass(frozen=True)
class AvailabilityLineDTO:
    ingredient_id: int
    item: str
    need: float | None
    need_unit: str
    group_key: str
    group_unit: str
    group_need: float | None
    group_have: float | None
    group_short: float | None
    status: str  # ok | short | missing | to_taste | have_uncertain
    nettable: bool


@dataclass(frozen=True)
class GroceryLineDTO:
    """One consolidated grocery-generation output line (§4.3)."""

    item: str
    normalized_name: str
    quantity: float | None  # canonical; None = no amount to claim
    # Canonical unit label; None only for the entirely-to-taste line.
    unit: str | None
    nettable: bool


@dataclass(frozen=True)
class InventoryDelta:
    """Proposal for the additive upsert (spec.md §4.4 / §5.5)."""

    match_name: str
    unit_bucket: str
    item: str
    normalized_name: str
    add_base: float  # >= 0, canonical
    display_unit: str | None
    canonical_added: Quantity  # (add_base, canon_unit(bucket))


@dataclass(frozen=True)
class RowDeduction:
    row_id: int
    new_quantity_base: float


@dataclass(frozen=True)
class DeductProposal:
    row_updates: list[RowDeduction]  # inventory rows to write
    log_entries: list[dict]  # the full CookLog.deductions list (all branches)


# --------------------------------------------------------------------------- #
# 4.4 add_to_inventory_calc
# --------------------------------------------------------------------------- #


def canonical_quantity_base(amount: float, unit: str | None) -> tuple[str, float]:
    """Return ``(unit_bucket, canonical_base_amount)`` with ``amount`` floored at 0."""
    # `bucket_of` maps `None` or an empty token to COUNT, while `to_base` on a raw
    # whitespace / "." unit returns `None`; normalize first so both stay in step.
    tok = normalize_unit_token(unit)
    bucket = bucket_of(tok)
    clamped = max(amount, 0.0)
    if bucket.startswith("opaque:") or not tok:
        return bucket, clamped
    return bucket, to_base(clamped, tok)[0]


def add_to_inventory_calc(
    match_name: str | None,
    display_item: str,
    amount: float,
    unit: str | None,
) -> InventoryDelta:
    """Propose the additive upsert for ``POST /api/inventory`` (spec.md §4.4).

    The canonical key is the normalized supplied ``match_name`` or, when it was
    not supplied, the normalized display item. A supplied value is always
    normalized — including an explicit ``""`` — so it can round-trip through the
    router's ``not delta.match_name`` -> 422 check (spec.md §1: "every value
    (default or supplied) is ``normalize_name``ed before store"; decision N5).
    ``amount`` is floored at 0 here; HTTP validation rejects a negative input
    separately.
    """
    bucket, add_base = canonical_quantity_base(amount, unit)
    canon = canon_unit(bucket)
    normalized_item = normalize_name(display_item)
    normalized_match_name = (
        normalize_name(match_name)
        if match_name is not None
        else normalized_item
    )
    return InventoryDelta(
        match_name=normalized_match_name,
        unit_bucket=bucket,
        item=display_item,
        normalized_name=normalized_item,
        add_base=add_base,
        display_unit=unit,  # opaque token or known unit or None, as supplied
        canonical_added=Quantity(add_base, canon),
    )


# --------------------------------------------------------------------------- #
# 4.1 aggregate
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class GroupAgg:
    """An aggregate group keyed by normalized name and unit bucket (§4.1)."""

    norm: str
    bucket: str
    # Sum of member needs in the canonical unit.
    need_base: float
    # (ingredient_id, own_need_base) pairs in position order.
    members: list[tuple[int, float]]
    # Ingredient ids with no quantity, in position order.
    to_taste_members: list[int]
    display_item: str  # first member's item, any kind (decision S4)


def _own_need_base(quantity: float, unit: str | None) -> float:
    """One requirement's need in the group's canonical unit.

    ``to_base`` already handles every known token — including the bare COUNT
    tokens (``None`` / ``unit`` / ``dozen`` / ``pair``). It returns ``None``
    only for an opaque / unknown unit, where the raw amount *is* canonical
    (spec.md §4.1: "``to_base(qty*M, unit).amount`` (known dims) or ``qty*M``
    (opaque / count)").
    """
    converted = to_base(quantity, unit)
    return quantity if converted is None else converted[0]


def aggregate(
    reqs: list[ReqLine], multiplier: float = 1.0
) -> dict[tuple[str, str], GroupAgg]:
    """Group requirements by name and ``bucket_of(unit)`` (spec.md §4.1).

    ``ReqLine.quantity`` already has the recipe multiplier folded in (the router
    builds it that way), so ``multiplier`` defaults to ``1.0``;
    ``check_availability`` and cook call this without it. Groups are returned in
    first-seen order; within a group, members keep stored (position) order.
    """
    groups: dict[tuple[str, str], dict] = {}
    for ing in reqs:
        key = (ing.normalized_name, bucket_of(ing.unit))
        slot = groups.get(key)
        if slot is None:
            slot = groups[key] = {
                "members": [],
                "to_taste": [],
                "need_base": 0.0,
                "display_item": ing.item,  # first writer wins (decision S4)
            }
        if ing.quantity is None:
            slot["to_taste"].append(ing.ingredient_id)
            continue
        own = _own_need_base(ing.quantity * multiplier, ing.unit)
        slot["members"].append((ing.ingredient_id, own))
        slot["need_base"] += own
    return {
        key: GroupAgg(
            norm=key[0],
            bucket=key[1],
            need_base=slot["need_base"],
            members=slot["members"],
            to_taste_members=slot["to_taste"],
            display_item=slot["display_item"],
        )
        for key, slot in groups.items()
    }


# --------------------------------------------------------------------------- #
# 4.2 check_availability
# --------------------------------------------------------------------------- #


def check_availability(
    reqs: list[ReqLine], stock: list[StockRow]
) -> list[AvailabilityLineDTO]:
    """Per-ingredient availability against current stock (spec.md §4.2).

    One line per requirement. To-taste members of a group emit first (vacuous
    line, decision SD1), then the quantified members repeat the group's
    ``group_*`` / ``status`` / ``nettable`` verbatim. Stock is aggregated once
    per group, never spent per member.
    """
    items = {r.ingredient_id: r.item for r in reqs}
    out: list[AvailabilityLineDTO] = []
    for g in aggregate(reqs).values():
        canon = canon_unit(g.bucket)
        group_key = f"{g.norm}|{g.bucket}"

        for ing_id in g.to_taste_members:
            out.append(
                AvailabilityLineDTO(
                    ingredient_id=ing_id,
                    item=items[ing_id],
                    need=None,
                    need_unit=canon,
                    group_key=group_key,
                    group_unit=canon,
                    group_need=None,
                    group_have=None,
                    group_short=None,
                    status="to_taste",
                    nettable=False,
                )
            )

        if not g.members:  # group had only to-taste rows
            continue

        pos = [
            r
            for r in stock
            if r.match_name == g.norm and r.quantity_base > 0
        ]
        compat = [r for r in pos if r.unit_bucket == g.bucket]
        incomp = [r for r in pos if r.unit_bucket != g.bucket]

        if compat:
            have = sum(r.quantity_base for r in compat)  # already canonical
            short = g.need_base - have
            if short <= 0:
                gstatus, nettable, ghave, gshort = "ok", True, have, 0.0
            elif incomp:
                gstatus, nettable, ghave, gshort = (
                    "have_uncertain",
                    False,
                    have,
                    short,
                )
            else:
                gstatus, nettable, ghave, gshort = "short", True, have, short
        elif incomp:
            gstatus, nettable, ghave, gshort = (
                "have_uncertain",
                False,
                0.0,
                g.need_base,
            )
        else:
            gstatus, nettable, ghave, gshort = (
                "missing",
                False,
                0.0,
                g.need_base,
            )

        for ing_id, own_need_base in g.members:
            out.append(
                AvailabilityLineDTO(
                    ingredient_id=ing_id,
                    item=items[ing_id],
                    need=own_need_base,
                    need_unit=canon,
                    group_key=group_key,
                    group_unit=canon,
                    group_need=g.need_base,
                    group_have=ghave,
                    group_short=gshort,
                    status=gstatus,
                    nettable=nettable,
                )
            )
    return out


# --------------------------------------------------------------------------- #
# 4.3 generate_lines
# --------------------------------------------------------------------------- #


def generate_lines(
    reqs_by_recipe: list[list[ReqLine]], stock: list[StockRow]
) -> list[GroceryLineDTO]:
    """Consolidated, canonical, netted grocery shortfalls (spec.md §4.3).

    Requirements consolidate by ``normalized_name`` across every recipe (order:
    ``recipe_ids`` order, then position within a recipe — decision S4 gives the
    display item to the first writer). Within a name, ``add_quantities``
    partitions by bucket and sums each partition in its canonical unit — a food
    requested in two incompatible units (e.g. `can` and `g`) gets one line per
    partition, in first-seen order. Each partition then nets against positive
    stock per the §4.3 table: a covered partition emits no line; a to-taste-only
    name (no quantified partition at all) emits one ``quantity=null, unit=null``
    line.
    """
    reqs: dict[str, dict] = {}
    for recipe_reqs in reqs_by_recipe:
        for ing in recipe_reqs:
            slot = reqs.setdefault(
                ing.normalized_name,
                {"quantities": [], "display_item": ing.item, "to_taste": False},
            )
            # Keep the first non-empty display item.
            slot["display_item"] = slot["display_item"] or ing.item
            if ing.quantity is None:
                slot["to_taste"] = True
                continue
            slot["quantities"].append(Quantity(ing.quantity, ing.unit))

    out: list[GroceryLineDTO] = []
    for norm, slot in reqs.items():
        display_item = slot["display_item"]
        emitted = False
        for q in add_quantities(slot["quantities"]):
            bucket = bucket_of(q.unit)
            canon = canon_unit(bucket)
            pos = [
                iv
                for iv in stock
                if iv.match_name == norm and iv.quantity_base > 0
            ]
            compat = [iv for iv in pos if iv.unit_bucket == bucket]
            incomp = [iv for iv in pos if iv.unit_bucket != bucket]
            need_base = (
                q.amount
                if (bucket.startswith("opaque:") or q.unit is None)
                else to_base(q.amount, q.unit)[0]
            )

            if q.amount is None:
                line = GroceryLineDTO(display_item, norm, None, canon, False)
                out.append(line)
                emitted = True
            elif not compat:
                out.append(
                    GroceryLineDTO(
                        display_item,
                        norm,
                        need_base,
                        canon,
                        nettable=not pos,
                    )
                )
                emitted = True
            else:
                have = sum(iv.quantity_base for iv in compat)
                short = need_base - have
                if short <= 0:
                    continue  # covered -> no line
                out.append(
                    GroceryLineDTO(
                        display_item, norm, short, canon, nettable=not incomp
                    )
                )
                emitted = True

        if slot["to_taste"] and not emitted:
            out.append(GroceryLineDTO(display_item, norm, None, None, False))

    return out


# --------------------------------------------------------------------------- #
# 4.5 deduct_calc
# --------------------------------------------------------------------------- #


def deduct_calc(reqs: list[ReqLine], stock: list[StockRow]) -> DeductProposal:
    """Propose inventory draw-down when cooking a recipe (spec.md §4.5).

    Pure: builds a working copy ``live`` of every stock row's ``quantity_base``
    and never mutates ``stock``. Per ``(normalized_name, bucket)`` group, it
    draws
    the compatible bucket down in **ascending row-id order** (decision SD2),
    clamping each row at zero and logging ``"clamped to 0"`` for any unmet
    remainder — even when incompatible-bucket stock exists (cook does **not**
    take the #N3 uncertainty split). To-taste members emit one vacuous entry and
    no row update.

    ``requested`` is carried only on the first log entry of a group; ``None`` on
    the rest. Every entry is a plain ``dict`` with all eleven keys (``_entry``).
    """
    items = {r.ingredient_id: r.item for r in reqs}
    live = {r.id: r.quantity_base for r in stock}
    row_updates: list[RowDeduction] = []
    log: list[dict] = []

    for g in aggregate(reqs).values():
        canon = canon_unit(g.bucket)

        for ing_id in g.to_taste_members:
            log.append(
                _entry(
                    item=items[ing_id],
                    normalized_name=None,
                    requested=None,
                    requested_unit=None,
                    deducted=None,
                    deducted_unit=None,
                    inventory_unit=None,
                    before=None,
                    after=None,
                    applied=False,
                    reason="to taste",
                )
            )

        if not g.members:  # group had only to-taste rows
            continue

        pos = [r for r in stock if r.match_name == g.norm and live[r.id] > 0]
        compat = sorted(
            (r for r in pos if r.unit_bucket == g.bucket), key=lambda r: r.id
        )

        if not pos:
            log.append(
                _entry(
                    item=g.display_item,
                    normalized_name=g.norm,
                    requested=g.need_base,
                    requested_unit=canon,
                    deducted=0.0,
                    deducted_unit=canon,
                    inventory_unit=canon,
                    before=None,
                    after=None,
                    applied=False,
                    reason="not in inventory",
                )
            )
            continue
        if not compat:
            log.append(
                _entry(
                    item=g.display_item,
                    normalized_name=g.norm,
                    requested=g.need_base,
                    requested_unit=canon,
                    deducted=0.0,
                    deducted_unit=canon,
                    inventory_unit=canon,
                    before=None,
                    after=None,
                    applied=False,
                    reason="have uncertain (incompatible unit)",
                )
            )
            continue

        remaining = g.need_base
        for i, r in enumerate(compat):
            before = live[r.id]
            take = min(remaining, before)
            live[r.id] = before - take
            remaining -= take
            row_updates.append(RowDeduction(r.id, live[r.id]))
            log.append(
                _entry(
                    item=g.display_item,
                    normalized_name=g.norm,
                    requested=(g.need_base if i == 0 else None),
                    requested_unit=canon,
                    deducted=take,
                    deducted_unit=canon,
                    inventory_unit=canon,
                    before=before,
                    after=live[r.id],
                    applied=True,
                    reason=("ok" if remaining <= 0 else "clamped to 0"),
                )
            )
            if remaining <= 0:
                break

    return DeductProposal(row_updates=row_updates, log_entries=log)


def _entry(
    *,
    item: str,
    normalized_name: str | None,
    requested: float | None,
    requested_unit: str | None,
    deducted: float | None,
    deducted_unit: str | None,
    inventory_unit: str | None,
    before: float | None,
    after: float | None,
    applied: bool,
    reason: str,
) -> dict:
    """One ``CookLog.deductions`` entry as a plain ``dict`` (spec.md §4.5 / N7).

    Signature names all eleven keys as required keyword args (no defaults) — a
    missing one is a ``TypeError`` at cook time, not a silently absent key. The
    returned dict always carries all eleven keys, ``None`` where the branch does
    not populate one; the read path validates each through ``CookDeductionRead``
    (§5.4).
    """
    return {
        "item": item,
        "normalized_name": normalized_name,
        "requested": requested,
        "requested_unit": requested_unit,
        "deducted": deducted,
        "deducted_unit": deducted_unit,
        "inventory_unit": inventory_unit,
        "before": before,
        "after": after,
        "applied": applied,
        "reason": reason,
    }
