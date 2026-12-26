"""Supply linked uses from prepared stock before any raw ingredient is expanded.

Every use in a plan draws on one pool per balance. Explicit amounts are set aside
first, then component_batches supplies its uses from the outermost level inwards.
Reads only: neither a preview nor a saved plan reserves stock.
"""
from dataclasses import dataclass, field
from fractions import Fraction

from platform_app import stock_check
from platform_app.draw_down import BalanceKey
from platform_app.measurements import unit_info
from platform_app.persistence import encode

# The fields of a linked choice that decide its source. Each is dropped while it holds its default.
CHOICE_FIELDS = ("sourcing", "stock_amount", "extra_amount", "retained_food_id")
# A use with any other flag is unreviewed or broken, so it is neither supplied nor bought.
SUPPLIABLE_FLAGS = {"incompatible", "unknown_yield"}


@dataclass(eq=False)
class Supply:
    """Where one linked use's prepared portion comes from, in the use's own unit."""

    unit: str
    known_unit: bool
    per_parent: Fraction  # What one whole parent batch needs.
    sourcing: str
    stock_amount: Fraction | None
    suppliable: bool
    # What its amounts are measured in, for a measurement.
    convention: str = "us_customary"
    context: str = ""
    food: dict | None = None
    mode: str | None = None
    usable: list = field(default_factory=list)  # (balance, units covered by one of the balance)
    review: list = field(default_factory=list)
    recorded: list = field(default_factory=list)
    held: list = field(default_factory=list)  # [balance, covers per unit, amount still set aside]
    drawn: list = field(default_factory=list)  # (balance, covers per unit, amount)
    needed: Fraction = Fraction()
    stored: Fraction = Fraction()
    bought: Fraction = Fraction()
    made: Fraction = Fraction()  # Set once its batch is known to expand.

    @property
    def fresh(self):
        """What neither stock nor a purchase supplies."""
        return self.needed - self.stored - self.bought

    @property
    def unresolved(self):
        """What neither stock, a purchase nor its batch supplies."""
        return self.fresh - self.made

    def make(self):
        """Its batch supplies all that is fresh."""
        self.made = self.fresh

    def flag(self, reason):
        if reason not in self.review:
            self.review.append(reason)

    @property
    def coverage(self):
        if not self.needed:
            return "not_needed"
        if self.sourcing == "make_all":
            return "skipped"
        if self.mode == "always":
            return "always"
        if self.stored == self.needed:
            return "covered"
        return "unknown" if self.review or not self.suppliable else "short"

    def view(self):
        return {"unit": self.unit, "needed": str(self.needed), "stored": str(self.stored),
                "bought": str(self.bought), "made": str(self.made), "unresolved": str(self.unresolved),
                "held": str(sum((amount * covers for _, covers, amount in self.held), Fraction())),
                "sourcing": self.sourcing,
                "stock_amount": None if self.stock_amount is None else str(self.stock_amount),
                "coverage": self.coverage, "review": self.review, "food": self.food,
                "shares": [{"unit": balance.key.unit, "state": balance.key.state, "basis": balance.key.basis,
                            "version": balance.version, "amount": str(amount), "covers": str(amount * covers)}
                           for balance, covers, amount in self.drawn],
                # What stays held for it, by balance. A split can move it to another food with its use.
                "set_aside": [{"unit": balance.key.unit, "state": balance.key.state, "basis": balance.key.basis,
                               "amount": str(amount), "covers": str(amount * covers)} for balance, covers, amount in self.held if amount],
                "measured_in": {"convention": self.convention, "context": self.context},
                "recorded": self.recorded}

    def purchase(self, path, name):
        """The shopping row for what this use buys. Presence and unnamed units are not counted."""
        assert self.food, "Only a use of a mapped food buys"
        measured = self.known_unit and self.mode != "presence"
        return {"requirement_id": "component:" + encode(list(path)), "food_id": self.food["id"],
                "food": self.food["name"], "unit": self.unit if measured else None, "state": "", "basis": "",
                "shortfall": str(self.bought) if measured else None,
                "original": name if measured else f"{name} · {self.bought} {self.unit}",
                "status": "unknown" if self.coverage == "unknown" else "short", "included": True,
                "optional": False, "estimated": any(balance.estimated for balance, _, _ in self.drawn)}


@dataclass(eq=False)
class Balance:
    """One stock balance while a plan shares it out, in the balance's own unit."""

    key: BalanceKey
    food: str
    version: int
    estimated: bool
    recorded: Fraction
    free: Fraction
    allocated: Fraction = Fraction()

    def view(self):
        return {"food_id": self.key.food_id, "food": self.food, "unit": self.key.unit, "state": self.key.state,
                "basis": self.key.basis, "version": self.version, "estimated": self.estimated,
                "recorded": str(self.recorded), "allocated": str(self.allocated),
                "held": str(self.recorded - self.free - self.allocated),
                "remaining": str(self.recorded - self.allocated)}


class Shelf:
    """The household's balances, shared by every linked use in one plan.

    `stocked` is what `stock_check.load` found. `convert` turns an amount into another unit by exact
    evidence, or returns None.
    `writable` says whether an exact number is still small enough to send back.
    """

    def __init__(self, stocked, convert, writable):
        self._stocked, self.foods = stocked, stocked.foods
        self.convert, self.writable = convert, writable
        self._balances = {}

    def offer(self, entry, convention, output, choice, flags):
        """What one use could draw on. `output` is its reviewed output, or None."""
        amount, unit = Fraction(entry["amount"]), entry["unit"]
        info = unit_info(unit, convention)
        named = stock_check.canonical_unit(unit, convention)
        wanted = choice.get("stock_amount")
        supply = Supply(unit=named or unit, known_unit=bool(named), per_parent=amount * info[2] if info else amount,
                        sourcing=choice.get("sourcing", "make"),
                        stock_amount=None if wanted is None else Fraction(wanted),
                        suppliable=not set(flags) - SUPPLIABLE_FLAGS,
                        convention=convention, context=choice.get("measurement_context") or "")
        food = self.foods.get((output or {}).get("food_id"))
        if not food:
            if supply.suppliable:
                supply.flag("unmapped")
            return supply
        supply.food = {"id": food["id"], "name": food["name"]}
        rows = self._stocked.balances_of(food["id"])
        supply.recorded = stock_check.stock_details(rows)
        if not supply.suppliable:
            return supply
        supply.mode = self._stocked.mode(food["id"])
        if supply.mode == "untracked":
            supply.flag("untracked")
        elif supply.mode == "presence":
            checked = next((row for row in rows if row["unit"] == "presence"), None)
            if not checked or checked["stale"] or checked["value"] != "out":
                supply.flag("presence")
        elif supply.mode == "quantity":
            counted = [row for row in rows if row["unit"] != "presence"]
            for row in sorted(counted, key=lambda r: (r["unit"] != supply.unit, r["unit"], r["state"], r["basis"])):
                covers = None
                if row["stale"]:
                    reason = "stale"
                elif row["state"]:
                    reason = "state"
                else:
                    reason = "measure"
                    covers = self._covers(row, supply, amount, unit, convention, supply.context)
                if covers:
                    supply.usable.append((self._balance(row, food), covers))
                elif row["stale"] or Fraction(row["value"]) > 0:
                    supply.flag(reason)
        return supply

    def _covers(self, row, supply, amount, unit, convention, context):
        """How much of the use's unit one unit of this balance supplies, or None."""
        measure = stock_check.balance_measure(row, {})
        if not measure:
            return None
        physical, size = measure
        if physical == supply.unit:
            return size
        converted = self.convert(amount, unit, convention, physical, convention, row["food_id"], context)
        return size * supply.per_parent / converted if converted else None

    def _balance(self, row, food):
        key = BalanceKey(row["food_id"], row["unit"], row["state"], row["basis"])
        if key not in self._balances:
            value = Fraction(row["value"])
            self._balances[key] = Balance(key, food["name"], row["version"], bool(row["estimated"]), value, value)
        return self._balances[key]

    def _take(self, supply, balance, covers, wanted):
        """Move up to `wanted` of the use's unit out of one balance, and return its balance amount."""
        amount = min(balance.free, wanted / covers)
        if amount <= 0:
            return Fraction()
        if not (self.writable(balance.free - amount) and self.writable(amount * covers)):
            supply.flag("measure")
            return Fraction()
        balance.free -= amount
        return amount

    def hold(self, supply):
        """Set aside an explicit amount before any use is supplied."""
        wanted = supply.stock_amount or Fraction()
        for balance, covers in supply.usable:
            amount = self._take(supply, balance, covers, wanted)
            if amount:
                supply.held.append([balance, covers, amount])
                wanted -= amount * covers

    def release(self, supply):
        """Return what was set aside for a use that no batch turns out to reach."""
        for balance, _, amount in supply.held:
            balance.free += amount
        supply.held = []

    def supply(self, supply, share):
        """Supply one use for `share` of its parent batch."""
        supply.needed = supply.per_parent * share
        if not supply.needed or supply.sourcing == "make_all":
            return
        if supply.mode == "always":
            supply.stored = supply.needed
        elif supply.stock_amount is None:
            for balance, covers in supply.usable:
                self._draw(supply, balance, covers, self._take(supply, balance, covers, supply.needed - supply.stored))
        else:
            for held in supply.held:
                balance, covers, amount = held
                used = min(amount, (supply.needed - supply.stored) / covers)
                held[2] -= used
                self._draw(supply, balance, covers, used)
        if supply.sourcing == "buy" and supply.suppliable and supply.food:
            supply.bought = supply.needed - supply.stored

    def _draw(self, supply, balance, covers, amount):
        if amount > 0:
            balance.allocated += amount
            supply.drawn.append((balance, covers, amount))
            supply.stored += amount * covers

    def balances(self):
        """Every balance a use could draw on, with what the plan takes from it."""
        return [balance.view() for _, balance in sorted(self._balances.items(), key=lambda i: (i[1].food, i[0]))]

    def reserved(self):
        """What no ingredient line may use: what linked uses take and what is held for them."""
        return {key: balance.recorded - balance.free for key, balance in self._balances.items()
                if balance.recorded != balance.free}
