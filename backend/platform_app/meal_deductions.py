"""What cooking a frozen meal takes from stock: each line, in the order they are used.

The cook session's snapshot fixes the recipe, amount, choice, food and prepared portions. Balances
are read now. `draw_down.take` decides every deduction, also for a proposal, which is made and undone.

The snapshot keeps the food IDs it was frozen with, and a line's ID is hashed from them. What a line
takes comes from the food that its own food stands for now.
"""
from collections import defaultdict
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from fractions import Fraction
from functools import partial
import hashlib
import json

from platform_app import catalog, component_batches, draw_down, food_redirects, split_answers, stock, stock_check, stocked_food, typical_weights
from platform_app.database import one
from platform_app.food_uses import Pick, use_line
from platform_app.ingredient_models import every_requirement, requirements
from platform_app.measurements import trusted_estimates
from platform_app.persistence import encode


@dataclass(eq=False)
class Line:
    """One thing a dish or batch uses. `row` is what `draw_down` reads, or None when nothing can be taken."""

    scope_id: str
    view: dict
    row: dict | None = None
    # The cook or the author's alternatives decided this one, not a default.
    explicit: bool = False
    suggestion: str | None = None
    alternatives: list | None = None
    reason: str = ""
    # Its place when the meal is shown. Stock is used in another order.
    position: int = 0
    # The use IDs down to the linked use, for a prepared portion.
    path: tuple = ()
    # Why nothing is taken for a prepared portion, in one word. Empty for one that has its place in stock.
    untaken: str = ""
    # The food that is used up, also when stock has no amount of it. None when it is left out, made here or nobody knows.
    food_id: str | None = None
    # What the recipe asks of it in a unit, or None when nothing tells that. Only for an ingredient that stock counts.
    asked_in: Callable[[str], str | None] | None = None

    @property
    def key(self):
        return self.scope_id, self.view["line_id"]


def lines(connection, actor, snapshot, chosen):
    """Every line of the `chosen` dishes and batches, by scope ID.

    Prepared portions come first, then raw lines in the order stock allows. The other parts of the meal
    are left out before anything is allocated, so nothing is held back for them.
    """
    prepared = [line for dish in snapshot["dishes"] for line in prepared_lines(dish) if line.scope_id in chosen]
    raw = _raw(connection, actor, snapshot, prepared, chosen)
    found = [*prepared, *raw, *(line for line in _unread(snapshot) if line.scope_id in chosen)]
    for position, line in enumerate(found):
        line.position = position
    order = {line.key: line.row["deduction_priority"] for line in raw if line.row}
    return sorted(found, key=lambda line: order.get(line.key, -1))


def parts_of(dish):
    """The dish and each of its batches, by scope ID."""
    return {dish["dish_id"]: dish, **batches_of(dish)}


def batches_of(dish):
    return {batch["batch_id"]: batch for batch in dish["batches"]}


def users_of(dish):
    """The scope that uses what each linked path brings, by the path above it. A batch that was not made is left out."""
    return {(): dish["dish_id"], **{tuple(path): batch["batch_id"] for batch in dish["batches"] for path in batch["paths"]}}


def fresh_uses(dish):
    """Each use that takes its portion straight from a batch, with the scope that uses it."""
    users = users_of(dish)
    for use in dish["uses"]:
        scope = users.get(tuple(use["path"][:-1]))
        if scope and use["batch_id"] and use["supply"]["made"] != "0":
            yield scope, use


def fresh(snapshot):
    """The portions each scope uses straight from a batch of this meal. They never come out of stock."""
    found = defaultdict(list)
    for dish in snapshot["dishes"]:
        for scope, use in fresh_uses(dish):
            found[scope].append({"batch_id": use["batch_id"], "label": use["label"], "amount": use["supply"]["made"],
                                 "unit": use["supply"]["unit"]})
    return found


def _view(line_id, kind, original, food, **values):
    return {"line_id": line_id, "kind": kind, "original": original, "food": food, "unit": None, "requested": None,
            "optional": False, "estimated": False, **values}


def _identity(*parts):
    """A stable ID short enough for `draw_down.Edit`."""
    return hashlib.sha256(encode(parts).encode()).hexdigest()


def prepared_lines(dish):
    """One line per share of a balance, so no use can take what a later one was promised.

    `dish` holds the `uses` and `batches` of one expansion. A single recipe's plan has them too.
    """
    broken = {batch["batch_id"] for batch in dish["batches"] if batch["problem"]}
    users = users_of(dish)
    for use in dish["uses"]:
        supply = use["supply"]
        # A batch that was not made has no uses of its own to supply.
        scope = users.get(tuple(use["path"][:-1]))
        if scope is None or supply["needed"] == "0":
            continue
        food = supply["food"] or {"id": None, "name": use["label"]}
        for share in supply["shares"]:
            key = draw_down.BalanceKey(food["id"], share["unit"], share["state"], share["basis"])
            # A review was made with this ID, so it says the food that was reviewed.
            line_id = _identity("share", use["path"], key._replace(food_id=supply.get("reviewed_food_id", food["id"])))
            view = _view(line_id, "prepared", use["label"], food["name"], unit=supply["unit"], requested=share["covers"])
            yield Line(scope, view, path=tuple(use["path"]), food_id=food["id"], explicit=supply["stock_amount"] is not None,
                       suggestion=food["id"], row={
                "requirement_id": line_id, "food_id": food["id"], "food": food["name"], "unit": supply["unit"],
                "requested": share["covers"], "included": True, "default_skip": False, "estimated": False,
                "choice_id": None, "options": [],
                "deduction_resources": draw_down.stored_sources([{
                    "key": key, "factor": Fraction(share["covers"]) / Fraction(share["amount"]),
                    "conversion": None, "estimated": False}])})
        for name, amount, reason in (
                ("bought", supply["bought"], "Planned to be bought, so nothing is taken"),
                ("unmeasured", supply.get("unmeasured", "0"), "Its amount was worked out with a measurement of another food, so nothing is taken"),
                ("unmade", supply["unresolved"], "Its recipe could not be worked out, so nothing is taken"),
                ("always", supply["stored"] if supply["coverage"] == "always" else "0",
                 "Always on hand, so nothing is taken"),
                ("uncounted", supply["stored"] if supply["coverage"] == "uncounted" else "0",
                 "This food was not counted when this was planned, so nothing is taken"),
                ("extra", None if use["batch_id"] in broken and supply["unresolved"] == "0" else "0",
                 "The extra planned for it could not be worked out, so nothing is taken")):
            if amount != "0":
                yield Line(scope, _view(_identity(name, use["path"]), "prepared", use["label"], food["name"],
                                        unit=supply["unit"], requested=amount), path=tuple(use["path"]), reason=reason, untaken=name,
                           food_id=None if name in ("unmade", "extra") else food["id"])


def prepared_picks(dish, scopes=None):
    """The food of each linked use, for these scopes of the dish or for all of a recipe.

    It counts too when nothing is deducted for it, since the review says which food that is. In a meal, a use
    that is all made fresh follows the output of its batch. A recipe also keeps stock for a use beyond what that takes.
    """
    users = users_of(dish) if scopes is not None else {}
    found = []
    for use in dish["uses"]:
        supply, scope = use["supply"], users.get(tuple(use["path"][:-1]))
        named = scopes is None or scope in scopes and supply["made"] != supply["needed"]
        if supply["food"] and named and (supply["needed"] != "0" or supply["set_aside"]):
            found.append(Pick(supply["food"]["id"], use["revision_id"], output=use["output_id"], portion=True, at=(scope, use_line(use["path"]))))
    return found


def supplied_by(connection, household, supply, food):
    """What a linked use takes and holds, out of the same balances of this food.

    Its amounts are worked out again with the measurements of that food. What none of them tells is `unmeasured`.
    """
    return moved_to(supply, food, component_batches.converter(connection, household),
                    lambda each: catalog.visible(connection, "foods", each, household)["name"],
                    lambda each: stock.setting(connection, household, each)[0])


def moved_to(supply, food, convert, name_of, mode_of):
    """See `supplied_by`. This reads nothing itself."""
    measure = supply["measured_in"]
    found, unmeasured = {"shares": [], "set_aside": []}, Fraction(supply.get("unmeasured", "0"))
    for name, parts in found.items():
        for part in supply[name]:
            physical, size = stock_check.balance_measure(part, {}) or (None, 1)
            if physical != supply["unit"]:
                amount = physical and convert(Fraction(part["covers"]), supply["unit"], measure["convention"], physical,
                                              measure["convention"], food, measure["context"])
                if not amount:
                    unmeasured += Fraction(part["covers"]) if name == "shares" else 0
                    continue
                part = {**part, "amount": str(amount / size)}
            parts.append(part)
    # The food it was planned with was always on hand, and this one may be counted.
    counted = supply["coverage"] == "always" and mode_of(food) != "always"
    return {**supply, **found, **({"coverage": "uncounted"} if counted else {}), "unmeasured": str(unmeasured), "food": {
        "id": food, "name": name_of(food)},
        "reviewed_food_id": supply.get("reviewed_food_id", supply["food"]["id"])}


def as_assigned(connection, household, identity, snapshot):
    """The snapshot of a cook session, where each line that a split assigned names that food. The stored one never changes."""
    return reassigned(snapshot, split_answers.of_lines(connection, household, "cook_session", identity),
                      lambda supply, food: supplied_by(connection, household, supply, food))


def reassigned(snapshot, assigned, supplied):
    """See `as_assigned`. `supplied` gives what a linked use takes of another food."""
    if not assigned:
        return snapshot
    snapshot = json.loads(encode(snapshot))
    rows = {(row["batch_id"] or row["dish_id"], row["requirement_id"]): row for row in snapshot["rows"]}

    def move(place, entry):
        """An entry with the food of one line, or of what a batch makes."""
        if entry.get("food_id"):
            entry["food_id"] = assigned.food(place, entry["food_id"])

    for dish in snapshot["dishes"]:
        users = users_of(dish)
        for use in dish["uses"]:
            place = users.get(tuple(use["path"][:-1])), use_line(use["path"])
            if place in assigned and use["supply"]["food"]:
                use["supply"] = supplied(use["supply"], assigned.last(place).food)
        for scope, part in parts_of(dish).items():
            for line in part.get("requirements", ()):
                place, row = (scope, line["id"]), rows.get((scope, line["id"]))
                if place not in assigned or not row:
                    continue
                asked = [choice for _, requirement in requirements(part["document"]) if requirement["id"] == line["id"]
                         for choice in requirement["choices"] if choice["id"] == row["choice_id"]]
                asked += [line["source_choice"]] if line["source_choice"]["id"] == row["choice_id"] else []
                for choice in (*asked, line["choice"]):
                    move(place, choice)
                # A third food that was planned stays unless the split replaced it.
                if row["food_id"] and assigned.moves(place, row["food_id"]):
                    rename(row, assigned.last(place))
                    line["food"] = assigned.last(place).name
            for output in part["document"].get("outputs") or []:
                move((scope, output["id"]), output)
                for kept in part.get("retained", ()) if output["id"] == part.get("output_id") else ():
                    move((scope, output["id"]), kept)
    return snapshot


def rename(row, answer):
    """Make a planned row about the food that a split assigned to it, also among its options."""
    now = {"food_id": answer.food, "food": answer.name}
    row.update(now, options=[{**option, **now} if option["food_id"] == row["food_id"] else option for option in row["options"]])


def picks(snapshot, recorded):
    """Every food that the parts of a meal still to be recorded will take from stock or add to it.

    A line can take any food that fits its frozen text, not only the one that was planned. Pass the snapshot
    `as_assigned`.
    """
    found = []
    for dish in snapshot["dishes"]:
        parts = {scope: part for scope, part in parts_of(dish).items() if scope not in recorded}
        found += prepared_picks(dish, parts)
        planned = {(scope, row["requirement_id"]): row for row in snapshot["rows"] if (scope := row["batch_id"] or row["dish_id"]) in parts}
        found += [Pick(row["food_id"], parts[scope]["revision_id"], line, row["choice_id"], at=(scope, line))
                  for (scope, line), row in planned.items() if row["food_id"]]
        for scope, part in parts.items():
            document, revision = part["document"], part["revision_id"]
            # The alternatives that were not planned can no longer be taken.
            found += [Pick(choice["food_id"], revision, requirement["id"], choice["id"], at=(scope, requirement["id"]))
                      for _, requirement in requirements(document) for choice in requirement["choices"]
                      if choice.get("food_id") and choice["id"] == planned.get((scope, requirement["id"]), {}).get("choice_id")]
            found += [Pick(output["food_id"], revision, output=output["id"], at=(scope, output["id"]))
                      for output in document.get("outputs") or [] if output.get("food_id")]
    return found


def pinned(snapshot, chosen):
    """The planned lines of these dishes and batches: the scope, its part, and each line beside the same one with its choice
    and food fixed. What a cook takes, and what it still needs, both start here."""
    frozen = {(row["batch_id"] or row["dish_id"], row["requirement_id"]): row for row in snapshot["rows"]}
    for dish in snapshot["dishes"]:
        for scope, part in parts_of(dish).items():
            if scope in chosen:
                # A line without a row still waits for its amount. The warnings say so.
                yield scope, part, [(line, {**line, "selection": {
                    **line["selection"], "choice_id": row["choice_id"], "explicit": True,
                    "stock_food_id": None if line["selection"]["substitute"] else row["food_id"]}})
                    for line in part.get("requirements", ()) if (row := frozen.get((scope, line["id"])))]


def _raw(connection, actor, snapshot, prepared, chosen_scopes):
    """The planned ingredients with their choice and food fixed, and the balances they can use now."""
    frozen = {(row["batch_id"] or row["dish_id"], row["requirement_id"]): row for row in snapshot["rows"]}
    parts, planned = [], {}
    for scope, part, chosen in pinned(snapshot, chosen_scopes):
        planned.update({(scope, line["id"]): line for line, _ in chosen})
        parts.append(stock_check.Part(part["document"], {"requirements": [line for _, line in chosen], "unresolved": []},
                                      {"scope_id": scope}, settled=True))
    redirects = food_redirects.saved(connection, actor["household_id"])
    reserved = defaultdict(Fraction)
    for line in prepared:
        for source in line.row["deduction_resources"] if line.row else ():
            key = draw_down.balance_of(source)
            reserved[key._replace(food_id=food_redirects.resolve(redirects, key.food_id))] += Fraction(line.row["requested"]) / Fraction(source["factor"])
    stocked = stock_check.load(connection, actor)
    _, checked, *_ = stock_check.allocate_parts(stocked, parts, reserved)
    written = {(part.scope["scope_id"], need["id"]): line for part in parts for line, need in every_requirement(part.document)}
    conventions = {part.scope["scope_id"]: part.document.get("convention") or "us_customary" for part in parts}
    found = []
    for row in draw_down.proposed(checked["rows"]):
        key = row["scope_id"], row["requirement_id"]
        line, before = planned[key], frozen[key]
        taken = not row["default_skip"]
        choice = food_redirects.live_choice(redirects, line["choice"])
        # Another food that satisfies the line has measurements and a weight of its own, as in `stock_check`.
        leaving = stocked.foods[row["food_id"]] if row["food_id"] not in (None, choice.get("food_id")) else None
        unit, requested, estimated = row["unit"], row["requested"], row["estimated"]
        if not taken:
            # Still an input of the dish or batch, such as tap water.
            unit, needed, estimated = stock_check.planned_amount(
                choice, conventions[row["scope_id"]], stocked.evidence, line["selection"]["measurement_context"]
            ) if line["included"] else (None, None, False)
            unit, requested = (unit, str(needed[1])) if needed else (None, None)
        found.append(Line(
            row["scope_id"],
            _view(line["id"], "raw", line["original"], row["food"] if taken else line["food"], unit=unit,
                  requested=requested, optional=line["optional"], estimated=bool(estimated),
                  **({"amount_estimated": True} if taken and row.get("amount_estimated") else {})),
            row=row if taken else None,
            asked_in=partial(stock_check.asked_in, typical_weights.asked(written[key], choice), conventions[row["scope_id"]], stocked.evidence,
                             line["selection"]["measurement_context"], leaving) if taken else None,
            explicit=bool(line["explicit"]), suggestion=_default_food(line, before),
            alternatives=stock_check.available(row, "food_id") if stock_check.availability_known(row) else None,
            food_id=(row["food_id"] or before["food_id"]) if line["included"] and not line["selection"]["substitute"] else None,
            reason="" if taken else _why_not(connection, actor, line, before, row)))
    return found


def _default_food(line, row):
    """The food of the author's first alternative, which is what a recipe suggests."""
    first = line["choices"][0]["id"] if line["choices"] else None
    return next((option["food_id"] for option in row["options"]
                 if option["choice_id"] == first and option["food_id"]), row["food_id"])


def _why_not(connection, actor, line, before, row):
    """Why this ingredient cannot be deducted at all."""
    if not line["included"]:
        return "Left out of this meal"
    if line["selection"]["substitute"]:
        return "A substitute has no stock of its own, so nothing is taken"
    if not before["food_id"]:
        return "Not matched to a food, so nothing is taken"
    if not row["food_id"]:
        return "This food no longer fits the ingredient, so nothing is taken"
    mode, _, _ = stock.setting(connection, actor["household_id"], row["food_id"])
    return {"always": "Always on hand, so nothing is taken", "untracked": "Not tracked in stock",
            "presence": "Stock has no amount for this"}.get(
                mode, "Its amount cannot be compared with stock")


def _unread(snapshot):
    """What nobody read or settled before cooking started."""
    for index, warning in enumerate(snapshot["warnings"]):
        reason = {"unresolved_line": "Not read, so nothing is taken",
                  "unread_part": "This part of the line was not read, so nothing is taken for it",
                  "pending_scale": "Its amount was never settled, so nothing is taken"}.get(warning["code"])
        if reason:
            scope = warning["batch_id"] or warning["dish_id"]
            yield Line(scope, _view(_identity("unread", index), "raw", warning["text"], warning["text"],
                                    optional=bool(warning.get("optional"))), reason=reason)


def propose(connection, actor, found):
    """What recording the meal now would take, by line. Stock stays as it is.

    `actual` leaves out the estimates that need approval, and `taken` has them. Recording approves every one that
    this lists, so `taken` is what it takes when the cook changes no line.
    """
    with _undone(connection):
        shown = _take(connection, actor, found, {}, "review", "Cook review")
    with _undone(connection):
        approved = deduct(connection, actor, found, shown, {}, operation_id="review", reason="Cook review")
    for key, line in shown.items():
        line["taken"] = approved[key]["actual"]
        for change in line["changes"]:
            del change["id"]  # Nothing was changed, so it names nothing.
    return shown


def deduct(connection, actor, found, reviewed, edits, *, operation_id, reason):
    """Take every line from stock as the cook edited it, and return the effect of each by line.

    `reviewed` is what `propose` showed, and stock has not changed since. Every estimate is approved, also one that a line
    before it left, unless an edit declines it. That holds for a household that trusts estimates too.
    """
    return _take(connection, actor, found, edits, operation_id, reason, reviewed)


@contextmanager
def _undone(connection):
    """Let the work inside see its own changes, then take them all back."""
    trial = connection.begin_nested()
    try:
        yield
    finally:
        trial.rollback()


def _take(connection, actor, found, edits, operation_id, reason, reviewed=None):
    """Each line in turn against what the lines before it left, listed as the meal is shown."""
    taken = {line.key: _taken(connection, actor, line, edits.get(line.key), operation_id, reason,
                              reviewed and reviewed[line.key]) for line in found}
    return {line.key: taken[line.key] for line in sorted(found, key=lambda line: line.position)}


def _taken(connection, actor, line, edit, operation_id, reason, reviewed=None):
    """The effect of one line. Without `reviewed`, the line as it was shown, no estimate that needs approval is taken."""
    view = line.view
    if not line.row:
        return {**view, "available": None, "on_hand": [], "unused": [], "needs_approval": False, "actual": "0", "changes": [],
                "reason": line.reason}
    held = _on_hand(connection, actor, line.row)
    estimated = view["estimated"] or any(balance["estimated"] for balance, _ in held)
    if reviewed:
        needs_approval = reviewed["needs_approval"]
    else:
        needs_approval = estimated and not trusted_estimates(connection, actor["household_id"])["enabled"]
    declined = bool(reviewed and edit) and not edit.accept_estimate and estimated
    # A trusted estimate needs no approval, so declining one leaves the line out.
    skip = bool(edit and edit.skip) or declined and not needs_approval
    effect, = draw_down.take(connection, actor, [line.row], [draw_down.Edit(
        requirement_id=line.row["requirement_id"], amount=edit.amount if edit else None, skip=skip,
        accept_estimate=not needs_approval or bool(reviewed) and not declined)], operation_id=operation_id, reason=reason)
    available = sum((Fraction(balance["value"]) * factor for balance, factor in held), Fraction())
    unused = _unused(connection, actor, line.row) if available < Fraction(effect["requested"]) else []
    if unused and effect["reason"] == draw_down.LIMITED:
        effect["reason"] = "Not enough stock that this line can use. It could not use other stock of this food"
    if edit and edit.amount is not None:
        view = {name: value for name, value in view.items() if name != "amount_estimated"}  # The cook said how much.
    return {**view, "requested": effect["requested"], "estimated": estimated,
            "available": str(available),
            "on_hand": [balance for balance, _ in held], "unused": unused, "needs_approval": needs_approval,
            "actual": effect["actual"], "changes": [_change(connection, actor, line.row, change) for change in effect["changes"]],
            "reason": "Skipped by the cook" if edit and edit.skip else draw_down.NOT_APPROVED if skip else effect["reason"]}


def _on_hand(connection, actor, row):
    """The counted balances this line can use, each with how much of the line one unit covers."""
    held = []
    for source in row["deduction_resources"]:
        key = draw_down.balance_of(source)
        balance = stock.balance(connection, actor["household_id"], *key)
        if balance and not balance["stale"] and Fraction(balance["value"]):
            held.append(({**_shown(balance, "unit", "state", "basis", "value", "estimated"), **_measured(source)}, Fraction(source["factor"])))
    return held


def _measured(source):
    """Whether what a balance gives the line is an estimate, as 200 ml of flour are for a line in grams."""
    return {"measure_estimated": True} if source.get("measure_estimated") else {}


def _unused(connection, actor, row):
    """Counted stock of the same food that this line cannot use: another form or unit, or waiting for a new count."""
    usable = {draw_down.balance_of(source)[1:] for source in row["deduction_resources"]}
    return [_shown(balance, "unit", "state", "basis", "value", "estimated", "stale")
            for balance in stock.balances(connection, actor["household_id"], row["food_id"])
            if balance["unit"] != "presence" and Fraction(balance["value"])
            and (balance["stale"] or (balance["unit"], balance["state"], balance["basis"]) not in usable)]


def _shown(balance, *names):
    return {name: bool(balance[name]) if name in ("estimated", "stale") else balance[name] for name in names}


def _change(connection, actor, row, change):
    """One balance before and after, with the food it belongs to and the form and package that tell it apart.

    The food is the one in use, so a review made before two foods became one no longer matches.
    """
    kept = one(connection, "SELECT food_id, state, basis, before_estimated FROM stock_changes WHERE id=:id", id=change["id"])
    food_id = food_redirects.resolve(food_redirects.saved(connection, actor["household_id"]), kept["food_id"])
    place = stocked_food.place(change["unit"], kept["state"], kept["basis"])
    source = next((each for each in row["deduction_resources"] if draw_down.balance_of(each)[1:] == tuple(place)), {})
    return {**{name: change[name] for name in ("id", "unit", "before", "after", "amount", "estimated")},
            **({"before_estimated": True} if kept["before_estimated"] else {}), **_measured(source),
            "food_id": food_id, **place._asdict()}
