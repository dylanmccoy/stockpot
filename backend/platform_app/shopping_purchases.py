"""Put items of the shopping list in stock, and take a whole purchase back.

How a food is tracked now decides what a purchase does with it. Items of one balance share one stock change,
because undoing one change of a balance keeps every other one from being undone. An item that stock cannot
take stays on the list and says why, and the others are bought.

An undo takes back all of a purchase or nothing. `stock.protection` knows what happened to a balance since.
A merge can leave no entry there, and an item whose food changed no stock has none, so `_protections` also
looks at the merges themselves.
"""
from datetime import datetime, timezone
from fractions import Fraction
from typing import Annotated, Literal, NamedTuple, TypedDict, get_args

from fastapi import Depends, HTTPException
from pydantic import AfterValidator, Field, model_validator

from platform_app import food_redirects, groceries, operations, shopping, stock
from platform_app.catalog_values import key
from platform_app.observations import Observation, record
from platform_app.persistence import encode, uid
from platform_app.refusals import refuse

# Why an item stays on the list. The client reads the code and shows the words.
Problem = Literal["needs_amount", "needs_count"]
REASONS: dict[Problem, str] = {
    "needs_amount": "Say how much you bought, with a unit such as g or lb.", "needs_count": groceries.NEEDS_COUNT}
# What happened to a food since it was bought. `stock.Protection` has the order.
SINCE: dict[stock.Protection, str] = {
    "merged": "{} was merged or split since", "tracking_changed": "{} was tracked another way since",
    "reversed": "A change of {} was undone since", "counted": "{} was counted or set by hand since",
    "changed": "{} was added or removed again since", "used": "Less {} is left than was bought"}

class Bought(shopping.Which):
    amount: str | None = Field(default=None, max_length=200)
    unit: shopping.Unit | None = None

    @model_validator(mode="after")
    def a_unit_has_an_amount(self):
        if self.unit is not None and self.amount is None:
            raise ValueError("A bought unit needs an amount")
        return self


class Receive(shopping.Operation):
    items: Annotated[list[Bought], Field(min_length=1, max_length=500), AfterValidator(shopping.each_item_once)]


class Place(NamedTuple):
    """One balance. A food that is only marked present has one, with the unit `presence`."""
    food: str
    unit: str
    state: str
    basis: str

    @property
    def balance(self):
        """What tells it from other balances. Two items can spell one state or package differently."""
        return self.food, *stock.place_of(self._asdict())


class Line(NamedTuple):
    """One item with what was bought of it."""
    row: dict
    # What would count if nobody sent an amount.
    suggested: Fraction | None
    amount: Fraction | None
    unit: str | None
    typed: bool
    # The balance it goes to, and how much in its unit. An item that changes no stock has neither.
    place: Place | None = None
    credit: Fraction | None = None
    # Nobody said how much was bought, and the list had an estimate.
    estimated: bool = False

    @property
    def choice(self):
        return "deliberate" if self.typed else "passive"


def receive(engine, actor, payload):
    """Buy the items and credit each balance once. A retry returns the first reply."""
    def change(c):
        sent = {item.id: item for item in payload.items}
        rows = shopping.as_read(c, actor, {item.id: item.version for item in payload.items})
        tracking = stock.tracking_preferences(c, actor["household_id"])
        uncounted = {(row["food_id"], *stock.place_of(row))
                     for row in stock.balances(c, actor["household_id"], redirects=tracking.redirects) if row["stale"]}
        lines, left = [], {}
        for row in rows:
            line, problem = _line(c, actor, row, sent[row["id"]], tracking, uncounted)
            if problem:
                left[row["id"]] = {"id": row["id"], "problem": problem, "reason": REASONS[problem]}
            else:
                lines.append(line)
        purchase = _buy(c, actor, payload.operation_id, lines, tracking) if lines else None
        return {"received_purchase_id": purchase, "bought_items": _shown(c, actor, [line.row for line in lines]),
                "left_items": [left[identity] for identity in sent if identity in left]}

    return operations.run(engine, actor, payload.operation_id, "shopping.receive", operations.sent(payload), change,
                          about=lambda reply: shopping.recipes_of(reply["bought_items"]))


def _line(c, actor, row, sent, tracking, uncounted) -> tuple[Line, Problem | None]:
    """What this item puts in stock, or why it has to stay on the list."""
    packages = Fraction(row["package_size"]) * row["packages"] if row["packages"] else None
    suggested = packages or (Fraction(row["amount"]) if row["amount"] else None)
    # The list shows the wanted amount and a screen works out the packages. Either can come back, however long it is.
    shown = row["amount"] if sent.amount == row["amount"] else suggested and str(suggested)
    amount = suggested if sent.amount is None else groceries.positive(sent.amount, shown)
    line = Line(dict(row), suggested, amount, sent.unit or row["unit"], sent.amount is not None,
                estimated=sent.amount is None and not packages and shopping.is_estimated(row))
    mode = stock.setting(c, actor["household_id"], row["food_id"], tracking)[0] if row["food_id"] else None
    if mode not in ("quantity", "presence"):
        return line, None
    food = food_redirects.resolve(tracking.redirects, row["food_id"])
    if mode == "presence":
        place = Place(food, "presence", "", "")
        return line._replace(place=place), "needs_count" if place.balance in uncounted else None
    # A piece in a recipe can be a part, as in “1 piece of ginger”. One that a cook typed is a whole.
    unclear = shopping.reason_of(row) == "recipe" and not row["amount_edited"] and key(row["unit"] or "") in stock.PIECES
    if unclear or _counted(row["unit"]) is None:
        line = line._replace(suggested=None)  # Nothing would count without an amount and unit sent.
    counted = None if unclear and not sent.unit else _counted(line.unit)
    if counted is None:
        return line, "needs_amount"
    place = Place(food, counted[1], row["state"], row["basis"])
    if place.balance in uncounted:
        return line, "needs_count"
    if amount is None:
        return line, "needs_amount"
    return line._replace(place=place, credit=amount * counted[0]), None


def _counted(unit):
    """What one of this unit is in the unit that stock counts it in, or None for a unit stock does not know."""
    try:
        return stock.canonical("1", unit) if unit else None
    except HTTPException:
        return None


def _buy(c, actor, operation_id, lines, tracking):
    """Save one purchase of these items, with one stock change for each balance. Returns its ID."""
    purchase, now = uid(), datetime.now(timezone.utc)
    credits: dict[tuple, Fraction | None] = {}
    for line in lines:
        if line.place:
            credits[line.place.balance] = None if line.credit is None else (credits.get(line.place.balance) or 0) + line.credit
    changes = {}
    for place in {line.place.balance: line.place for line in lines if line.place}.values():
        total = credits[place.balance]
        counted = {} if total is None else {"unit": place.unit, "state": place.state, "basis": place.basis, "exact": total,
                                             "estimated": any(line.estimated for line in lines if line.place and line.place.balance == place.balance)}
        changes[place.balance] = groceries.credit(c, actor, operation_id, place.food, purchase, **counted, tracking=tracking)["id"]
    for line in lines:
        saved = {"at": now.isoformat(), "amount": None if line.amount is None else str(line.amount),
                 "unit": None if line.amount is None else line.unit, "stock_change_id": changes.get(line.place and line.place.balance)}
        shopping.buy(c, actor, line.row, purchase, operation_id, **saved, choice=line.choice)
        if line.place:
            _observe(c, actor, operation_id, line, purchase, now, saved)
    return purchase


def _observe(c, actor, operation_id, line, purchase, now, saved):
    """The observation that a grocery list records for a received line, without the item's name."""
    by_package = not line.typed and line.row["packages"]
    record(c, operation_id, "purchase.receive." + line.row["id"], Observation(
        actor_id=actor["id"], household_id=actor["household_id"], time=now, action="purchase.receive", source=line.place.food,
        revision=None, suggestion=None if line.suggested is None else str(line.suggested), result=encode({
            "received_purchase_id": purchase, "operation_id": operation_id, "created_at": saved["at"],
            "package_size": line.row["package_size"] if by_package else None, "packages": line.row["packages"] if by_package else None,
            "amount": saved["amount"], "unit": saved["unit"], "stock_change_id": saved["stock_change_id"]}),
        context={"state": line.place.state, "basis": line.place.basis}, choice=line.choice))


def undo(engine, actor, purchase, payload):
    """Reverse every change of a purchase and put its items back, or refuse and leave both."""
    def change(c):
        household = actor["household_id"]
        rows = shopping.purchased(c, household, purchase)
        if not rows:
            raise HTTPException(404, "This purchase was already undone, or never made here.")
        shown = {item["id"]: item["food"] for item in _shown(c, actor, rows)}
        tracking, found = stock.tracking_preferences(c, household), {}
        for row in rows:
            if row["food_id"]:
                found.setdefault(shown[row["id"]]["id"], (shown[row["id"]], set()))[1].update(_protections(c, household, row, tracking))
        for food, problems in found.values():
            if problems:
                problem = min(problems, key=get_args(stock.Protection).index)
                raise refuse(409, "purchase_protected", SINCE[problem].format(food["name"]) + ", so this purchase cannot be undone.",
                             food={"id": food["id"], "name": food["name"]}, problem=problem)
        for identity in dict.fromkeys(row["stock_change_id"] for row in rows if row["stock_change_id"]):
            stock.take_back(c, actor, payload.operation_id, identity, "Undid received purchase " + purchase, tracking)
        shopping.unbuy(c, actor, rows, payload.operation_id)
        return {"items": _shown(c, actor, rows)}

    return operations.run(engine, actor, payload.operation_id, "shopping.undo_receive",
                          operations.sent(payload, received_purchase_id=purchase), change,
                          about=lambda reply: shopping.recipes_of(reply["items"]))


def _protections(c, household, row, tracking) -> set[stock.Protection]:
    """Everything that happened to the food of a bought item since."""
    # The item's own food and each one it is merged into. A merge that ended since names one of them.
    foods = food_redirects.path(tracking.redirects, row["food_id"])
    entry = stock.entry(c, household, row["stock_change_id"]) if row["stock_change_id"] else None
    found = stock.protection(c, household, entry["id"], tracking) if entry else set()
    if entry is None and stock.tracking_changed_since(c, household, foods, row["received_at"]):
        found.add("tracking_changed")
    if stock.merged_since(c, household, foods, entry and entry["sequence"], row["received_at"]):
        found.add("merged")
    return found


def _shown(c, actor, rows):
    """These items as every route shows them, in this order."""
    found = {item["id"]: item for item in shopping.items(c, actor, [row["id"] for row in rows])}
    return [found[row["id"]] for row in rows]


# What the routes reply. These only document, as in measurement_evidence.py.
class LeftItem(TypedDict):
    id: str
    problem: Problem
    reason: str


class PutInStock(TypedDict):
    received_purchase_id: Annotated[str | None, Field(description="Null when every item stayed on the list.")]
    bought_items: list[shopping.ListedItem]
    left_items: list[LeftItem]


def install(app, authenticate, engine):
    @app.post("/api/shopping-list/receive", responses={200: {"model": PutInStock}})
    def receive_items(payload: Receive, actor=Depends(authenticate)):
        return receive(engine, actor, payload)

    @app.post("/api/shopping-list/received-purchases/{received_purchase_id}/undo",
              responses={200: {"model": shopping.ListedItems}})
    def undo_purchase(received_purchase_id: str, payload: shopping.Operation, actor=Depends(authenticate)):
        return undo(engine, actor, received_purchase_id, payload)
