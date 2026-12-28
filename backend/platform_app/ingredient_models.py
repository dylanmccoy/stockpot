"""Ingredient interpretations. Original wording remains on the recipe occurrence."""

from fractions import Fraction
from typing import Annotated, Literal
import re
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator, model_serializer

from platform_app.catalog_values import plurals
from platform_app.units import unit_info


class IngredientModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Amount(IngredientModel):
    kind: Literal["measured", "to_taste", "as_needed", "unspecified"] = "measured"
    value: str | None = None
    min: str | None = None
    max: str | None = None
    unit: str | None = Field(default=None, max_length=80)
    source_unit: str | None = Field(default=None, max_length=80)
    approximate: bool = False
    sum: list["Amount"] | None = Field(default=None, min_length=2, max_length=20)

    @model_serializer(mode="wrap")
    def serialize_amount(self, handler):
        data = handler(self)
        if self.sum is None:
            data.pop("sum", None)
        if self.source_unit is None:
            data.pop("source_unit", None)
        return data

    @field_validator("value", "min", "max", mode="before")
    @classmethod
    def accept_numbers(cls, value):
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            return str(value)
        return value

    @field_validator("value", "min", "max")
    @classmethod
    def positive_fraction(cls, value):
        if value is None:
            return value
        if len(value) > 40 or not re.fullmatch(r"\d+(?:\.\d+|/\d+)?", value):
            raise ValueError("Use a positive number or fraction")
        try:
            n = Fraction(value)
        except (ValueError, ZeroDivisionError) as exc:
            raise ValueError("Invalid fraction") from exc
        if n <= 0:
            raise ValueError("Amount must be positive")
        canonical = str(n)
        if len(canonical) > 40:
            raise ValueError("Amount exceeds supported precision")
        return canonical

    @model_validator(mode="after")
    def validate_shape(self):
        if self.sum is not None:
            if self.kind != "measured" or any(x is not None for x in (self.value, self.min, self.max, self.unit, self.source_unit)):
                raise ValueError("Use a sum or a value/range")
            if any(t.kind != "measured" or t.sum is not None for t in self.sum):
                raise ValueError("Sum terms must be measured values or ranges")
            units = [unit_info(t.unit, "us_customary") for t in self.sum]
            if not all(units) or len({u[1] for u in units}) != 1:
                raise ValueError("Sum terms require compatible units")
            return self
        if self.source_unit is not None:
            raw, canonical = self.source_unit.strip().casefold().rstrip("."), (self.unit or "").casefold()
            matches = all(unit_info(raw, region) == unit_info(canonical, region)
                          for region in ("us_customary", "metric", "uk"))
            known = unit_info(raw, "us_customary") or unit_info(canonical, "us_customary")
            if not canonical or (not matches if known else raw not in {canonical, *plurals(canonical)}):
                raise ValueError("Source unit must match the normalized unit in every convention")
        if self.kind != "measured":
            if self.unit is not None or self.source_unit is not None or self.approximate:
                raise ValueError("Unquantified amounts cannot have units or approximation")
            if any(x is not None for x in (self.value, self.min, self.max)):
                raise ValueError("Unquantified amounts cannot have numbers")
        elif self.value is not None:
            if self.min is not None or self.max is not None:
                raise ValueError("Use a value or a range")
        elif self.min is None or self.max is None or Fraction(self.min) > Fraction(self.max):
            raise ValueError("Provide a value or ordered range")
        return self


class AdditionalAmount(Amount):
    purpose: str = Field(min_length=1, max_length=300)


class Package(Amount):
    package: "Package | None" = None

    @model_serializer(mode="wrap")
    def serialize_package(self, handler):
        data = handler(self)
        if self.package is None:
            data.pop("package", None)
        if self.sum is None:
            data.pop("sum", None)
        if self.source_unit is None:
            data.pop("source_unit", None)
        return data

    @model_validator(mode="after")
    def validate_contents(self):
        if self.kind != "measured" or self.sum or not self.unit:
            raise ValueError("Package contents require a measured amount and unit")
        depth, part = 1, self.package
        while part:
            depth, part = depth + 1, part.package
        if depth > 8:
            raise ValueError("Package nesting exceeds eight levels")
        return self


class Evidence(IngredientModel):
    amount: Amount
    basis: Literal["purchase", "consumption", "usable"] = "consumption"
    state: str = Field(default="", max_length=100)
    convention: Literal["us_customary", "metric", "uk"] | None = None
    context: str = Field(default="", max_length=300)
    source: str = Field(default="author", min_length=1, max_length=300)
    certainty: Literal["exact", "estimated"] = "exact"
    source_family: str | None = Field(default=None, max_length=300)

    @model_validator(mode="before")
    @classmethod
    def accept_flat_amount(cls, value):
        if isinstance(value, dict) and "amount" not in value:
            fields = set(Amount.model_fields)
            amount = {k: v for k, v in value.items() if k in fields}
            return {**{k: v for k, v in value.items() if k not in fields}, "amount": amount}
        return value

    @model_validator(mode="after")
    def measured(self):
        if self.amount.kind != "measured" or self.amount.sum or not self.amount.unit:
            raise ValueError("Evidence needs a measured amount and unit")
        return self


class YieldEvidence(Evidence):
    state: str = Field(min_length=1, max_length=100)
    basis: Literal["usable"] = "usable"


class Substitution(IngredientModel):
    relation_id: str | None = Field(default=None, min_length=1, max_length=128)
    requested_food: str = Field(min_length=1, max_length=300)
    requested_form: str | None = Field(default=None, max_length=100)
    requested_amount: Amount
    quantity_factor: str = Field(min_length=1, max_length=40)


class Satisfaction(IngredientModel):
    relation_id: str | None = Field(default=None, min_length=1, max_length=128)
    requested_food: str = Field(min_length=1, max_length=300)
    requested_form: str | None = Field(default=None, max_length=100)


class SelectionEvidence(IngredientModel):
    suggestion: str | None = Field(default=None, min_length=1, max_length=128)
    alternatives: list[Annotated[str, Field(min_length=1, max_length=128)]] | None = Field(default=None, max_length=20)


class Choice(IngredientModel):
    id: str | None = Field(default=None, min_length=1, max_length=128)
    food: str = Field(min_length=1, max_length=300)
    food_id: str | None = Field(default=None, min_length=1, max_length=128)
    substitution: Substitution | None = None
    satisfaction: Satisfaction | None = None
    selection_evidence: SelectionEvidence | None = None

    @model_serializer(mode="wrap")
    def serialize_choice(self, handler):
        data = handler(self)
        data.pop("yield_evidence", None)
        for field, default in (("per_item", None), ("unit_kind", None), ("equivalents", []), ("additional", []), ("state", ""), ("basis", "consumption")):
            if data.get(field) == default:
                data.pop(field, None)
        if self.yield_evidence:
            data["yield"] = self.yield_evidence.model_dump()
        return data

    @field_validator("package", mode="before")
    @classmethod
    def accept_amount_package(cls, value):
        # The parser also constructs plain Amount objects for one-level packages.
        return value.model_dump() if type(value) is Amount else value

    @model_validator(mode="after")
    def validate_factors(self):
        if self.per_item and (self.per_item.kind != "measured" or self.per_item.sum or not self.per_item.unit):
            raise ValueError("Per-item contents require a measured amount and unit")
        if self.package and self.per_item:
            raise ValueError("Use a nested package or a per-item factor, not both")
        return self

    @field_validator("food")
    @classmethod
    def nonblank_food(cls, value):
        if not value.strip():
            raise ValueError("Food cannot be blank")
        return value
    amount: Amount = Field(default_factory=lambda: Amount(kind="unspecified"))
    package: Package | None = None
    basis: Literal["purchase", "consumption", "usable"] = "consumption"
    unit_kind: Literal["item", "package"] | None = None
    per_item: Amount | None = None
    additional: list[AdditionalAmount] = Field(default_factory=list, max_length=20)
    equivalents: list[Evidence] = Field(default_factory=list, max_length=20)
    yield_evidence: YieldEvidence | None = Field(default=None, alias="yield")
    state: str = Field(default="", max_length=100)
    size: str | None = Field(default=None, max_length=80)
    preparation: list[str] = Field(default_factory=list, max_length=20)
    form_constraint: str | None = Field(default=None, max_length=80)
    purpose: str | None = Field(default=None, max_length=300)
    notes: str | None = Field(default=None, max_length=1000)


class Requirement(IngredientModel):
    id: str | None = Field(default=None, min_length=1, max_length=128)
    choices: list[Choice] = Field(min_length=1, max_length=30)
    optional: bool = False
    divided: bool = False


class Interpretation(IngredientModel):
    parser_version: str | None = Field(default=None, max_length=100)
    needs_review: bool = False
    source_text: str | None = Field(default=None, max_length=4000)
    requirements: list[Requirement] = Field(default_factory=list, max_length=30)
    unresolved: list[str] = Field(default_factory=list, max_length=30)
    # Its foods come from the wording and nobody chose them. `automatic_foods` alone decides whether the mark holds.
    automatic: bool | None = Field(default=None, strict=True)

    @model_serializer(mode="wrap")
    def serialize_interpretation(self, handler):
        data = handler(self)
        if not self.automatic:
            data.pop("automatic", None)
        return data


def identify_interpretation(value, previous=None, *, external=False, text=None):
    """Assign identities within one occurrence and reject foreign or duplicate links."""
    result = Interpretation.model_validate(value).model_dump()
    old = previous or {}
    old_requirements = {r["id"]: r for r in needs_in(old) if r.get("id")}
    seen = set()

    def identity(item, allowed):
        supplied = item.get("id")
        if supplied is not None:
            if supplied in seen or (not external and supplied not in allowed):
                raise ValueError("Duplicate or foreign interpretation identity")
            seen.add(supplied)
        return str(uuid4()) if external or supplied is None else supplied

    for requirement in needs_in(result):
        old_requirement = old_requirements.get(requirement.get("id"), {})
        requirement["id"] = identity(requirement, old_requirements)
        old_choices = {c["id"] for c in old_requirement.get("choices", []) if c.get("id")}
        for choice in requirement["choices"]:
            choice["id"] = identity(choice, old_choices)
            if choice.get("food_id") is None:
                choice.pop("food_id", None)
            for field in ("substitution", "satisfaction", "selection_evidence"):
                if choice.get(field) is None:
                    choice.pop(field, None)
    if text is not None:
        result["source_text"] = result["source_text"] or old.get("source_text") or text
        result["needs_review"] = result["source_text"] != text
    return result


# --- Reading a recipe's ingredients ------------------------------------------
#
# No other code loops from the needs in a document to their choices, and `test_platform_boundaries` refuses it. These give
# the parts of the document, not copies, so a caller can change them in place.

def needs_in(reading):
    """The needs of one reading, or none without a reading."""
    return (reading or {}).get("requirements") or []


def choices_in(reading):
    """Each choice of one reading by its place, as `(need, choice)` numbers, in the order of the line."""
    return {(r, c): choice for r, need in enumerate(needs_in(reading)) for c, choice in enumerate(need["choices"])}


def needs_no_review(line):
    """Whether the reading of an ingredient counts: nobody marked it as open, and its words have not changed since."""
    reading = line.get("interpretation") or {}
    return not (line.get("unresolved") or reading.get("needs_review")
                or reading.get("source_text") and reading["source_text"] != line.get("text"))


def requirements(document):
    """Each ingredient with one of its needs, leaving out readings that still need review. For amounts, stock and cooking."""
    for line in document.get("ingredients") or []:
        if needs_no_review(line):
            for need in needs_in(line.get("interpretation")):
                yield line, need


def every_requirement(document):
    """Each ingredient with one of its needs, also of a reading that still needs review, whose foods are saved all the same."""
    for line in document.get("ingredients") or []:
        for need in needs_in(line.get("interpretation")):
            yield line, need


def foods_named(document):
    """The ID of each food that the ingredients name, as saved. What a file has in `revision_foods` comes from this, so
    another answer for the same document needs a new schema version that fills the table again.
    """
    return {choice["food_id"] for _, need in every_requirement(document) for choice in need["choices"] if choice.get("food_id")}
