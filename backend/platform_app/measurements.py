"""Conventional measurements for presentation. Food-dependent factors belong to P14."""
from datetime import datetime, timezone
from decimal import Decimal, localcontext
from fractions import Fraction as F
import re
from typing import Any, Literal, NotRequired, TypedDict

from pydantic import BaseModel, ConfigDict, Field

from platform_app import operations, stock
from platform_app.catalog_values import key
from platform_app.database import one
from platform_app.ingredient_models import Amount, needs_in, needs_no_review
from platform_app.measurement_evidence import TYPICAL, available_units, choice_conversion, food_scope
from platform_app.observations import Observation, record
from platform_app.persistence import execute
from platform_app.preference_subjects import PERSONAL_UNITS, UNIT_MODES, DisplayMode, display_subjects
from platform_app.units import COUNT, MASS, METRIC, UK, US, VOLUME, Convention, unit_info

Mode = Literal[DisplayMode, "personal"]
VERSION = "conventional-1"

def number_text(value, fractions=True):
    """Preserve simple fractions and identify rounded decimal output."""
    if value.denominator == 1:
        return str(value.numerator), False
    if fractions and value.denominator <= 16:
        return str(value), False
    with localcontext() as ctx:
        ctx.prec = max(50, len(str(abs(value.numerator))) + 10)
        decimal = Decimal(value.numerator) / Decimal(value.denominator)
        rounded = format(decimal, ".4f").rstrip("0").rstrip(".")
        if rounded in ("", "0") and value:
            return str(value), False
        return rounded, F(Decimal(rounded)) != value


def compatible_units(bucket):
    if bucket == "mass":
        return list(MASS)
    if bucket == "count":
        return list(COUNT)
    return [*VOLUME, *("us " + u for u in US), *("metric " + u for u in METRIC),
            *("uk " + u for u in UK)]


def convert_amount(amount, convention, mode, scale=F(1), target=None, presentation_precision=False):
    if amount.get("kind", "measured") != "measured":
        return {"text": amount.get("kind", "unspecified").replace("_", " "), "units": [], "estimated": False}
    if amount.get("sum"):
        terms = amount["sum"]
        if mode == "original" and not target:
            parts = [convert_amount(t, convention, "original", scale) for t in terms]
            infos = [unit_info(t.get("unit"), convention) for t in terms]
            choices = compatible_units(infos[0][1]) if all(infos) and len({i[1] for i in infos}) == 1 else []
            return {"text": " + ".join(p["text"] for p in parts), "units": choices, "estimated": bool(amount.get("approximate")) or any(p["estimated"] for p in parts)}
        infos = [unit_info(t.get("unit"), convention) for t in terms]
        if not all(infos) or len({i[1] for i in infos}) != 1:
            if target:
                raise ValueError("Sum requires compatible units")
            parts = [convert_amount(t, convention, "original", scale) for t in terms]
            return {"text": " + ".join(p["text"] for p in parts), "units": [],
                    "estimated": bool(amount.get("approximate")) or any(p["estimated"] for p in parts)}
        # Use the original token for the base so explicit regional units retain their meaning.
        base = terms[0]["unit"]
        totals = []
        for field, default in (("min", "value"), ("max", "value")):
            totals.append(sum((F(str(t.get(default) or t[field])) * i[2] / infos[0][2] for t, i in zip(terms, infos)), F(0)))
        combined = {"kind": "measured", "unit": base, "approximate": bool(amount.get("approximate")) or any(t.get("approximate") for t in terms)}
        if totals[0] == totals[1]:
            combined["value"] = str(totals[0])
        else:
            combined.update(min=str(totals[0]), max=str(totals[1]))
        return convert_amount(combined, convention, mode, scale, target)
    source = unit_info(amount.get("unit"), convention)
    values = [amount.get("value")] if amount.get("value") is not None else [amount.get("min"), amount.get("max")]
    values = [F(str(v)) * scale for v in values if v is not None]
    if not values:
        return {"text": "unspecified", "units": [], "estimated": False}
    raw = amount.get("source_unit") or amount.get("unit") or ""
    choices = []
    if source:
        _, bucket, factor = source
        choices = compatible_units(bucket)
        if target:
            if target not in choices:
                raise ValueError("Target unit is incompatible with the source")
            dest = unit_info(target, convention)
        elif mode == "original":
            dest = source
        elif bucket == "mass":
            base = factor * values[0]
            unit = ("lb" if base >= MASS["lb"] else "oz") if mode == "us" else ("kg" if base >= 1000 else "g")
            dest = unit_info(unit, convention)
        elif bucket == "count":
            dest = source
        else:
            dest = unit_info("cup" if mode == "us" and factor * values[0] >= US["cup"] / 4 else
                             "tbsp" if mode == "us" and factor * values[0] >= US["tbsp"] else
                             "tsp" if mode == "us" else "l" if factor * values[0] >= 1000 else "ml", "us_customary" if mode == "us" else "metric")
        values = [v * factor / dest[2] for v in values]
        if target or mode != "original":
            raw = target or dest[0]
    elif target:
        raise ValueError("Unknown source unit cannot be converted")
    formatted = [(str(v), False) for v in values] if mode == "original" and not target and not presentation_precision else [number_text(v) for v in values]
    approximate = bool(amount.get("approximate")) or any(a for _, a in formatted)
    label = "–".join(s for s, _ in formatted) + ((" " + raw) if raw else "")
    return {"text": label, "units": choices, "estimated": approximate}


def temperature(value, source, target):
    if source == target:
        return value
    return (value - 32) * F(5, 9) if source == "F" else value * F(9, 5) + 32


class Presentation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Mode = "original"
    personal: DisplayMode | None = None
    activity: Literal["cooking", "shopping", "inventory"] = "cooking"
    fallback: Convention = "us_customary"
    override: Convention | None = None
    scale: str = Field(default="1", min_length=1, max_length=20)
    units: dict[str, str] = Field(default_factory=dict, max_length=500)
    base_revision: str | None = Field(default=None, max_length=128)
    basis: Literal["purchase", "consumption", "usable"] = "consumption"
    context: str = Field(default="", max_length=300)
    accounting: bool = False


# What `present` replies. It only documents, as in measurement_evidence.py.
class ConversionFact(TypedDict):
    """What one step of a conversion rests on."""
    id: str
    source: str
    certainty: Literal["exact", "estimated"]
    context: NotRequired[str]
    from_amount: NotRequired[dict[str, Any]]
    to_amount: NotRequired[dict[str, Any]]


class AmountResolution(TypedDict):
    """How an amount came to its unit, or why it did not."""
    status: Literal["exact", "estimated", "conflict", "unavailable"]
    reason: NotRequired[str]
    amount: NotRequired[dict[str, Any]]
    path: NotRequired[list[str]]
    paths: NotRequired[list[list[str]]]
    evidence: NotRequired[list[ConversionFact]]
    version: NotRequired[str]
    basis: NotRequired[Literal["purchase", "consumption", "usable"]]
    state: NotRequired[str]


class FurtherAmount(TypedDict):
    purpose: str
    text: str
    units: list[str]
    estimated: bool


class AmountSubjects(TypedDict):
    """What a person can save a unit for here."""
    food: str
    category: NotRequired[str]


class ShownAmount(TypedDict):
    id: str
    food: str
    requirement_id: str | None
    optional: bool
    additional: list[FurtherAmount]
    display_subjects: AmountSubjects
    text: str
    units: list[str]
    estimated: bool
    resolution: NotRequired[AmountResolution]
    # What a cup of the food typically weighs, where the app knows its grams only from that.
    typical_weight: NotRequired[ConversionFact]


class ShownMeasurements(TypedDict):
    version: str
    convention: Convention
    basis: Literal["override", "source", "fallback"]
    lines: dict[str, list[ShownAmount]]


def scale_factor(raw):
    try:
        if not re.fullmatch(r"[0-9]+(?:\.[0-9]+|/[0-9]+)?", raw):
            raise ValueError()
        scale = F(raw)
        if not 0 < scale <= 1000:
            raise ValueError()
        return scale
    except (ValueError, ZeroDivisionError) as exc:
        raise ValueError("Scale must be a positive fraction or number up to 1000") from exc


def _as_measured(line, choice, target, convention, records, basis, context):
    return choice_conversion(choice, target, convention, records, basis, context)


def present(document, options, records=(), accounting=(), display=None, convert=_as_measured):
    """Show a recipe's amounts. `display` holds the reader's own units for the personal view.

    `convert` works out a choice of a line in another unit, such as `stock_check.shown_conversion`.
    """
    scale = scale_factor(options.scale)
    explicit = document.get("convention")
    convention = options.override or explicit or options.fallback
    mode = "original" if options.mode == "personal" else options.mode
    lines = {}

    def offered(line, choice, shown):
        """An amount with the units that it can be shown in, also grams for a cup of a food with a weight."""
        units = [*shown["units"], *available_units(choice, records)]
        info, weight = unit_info(choice["amount"].get("unit"), convention), {}
        if info and info[1] == "volume" and "g" not in units:
            weighed = convert(line, choice, "g", convention, records, options.basis, options.context)
            if weighed["status"] in ("exact", "estimated"):
                units.append("g")
            typical = next((each for each in weighed.get("evidence", ()) if each["id"] == TYPICAL), None)
            weight = {"typical_weight": typical} if typical else {}
        return {**shown, "units": list(dict.fromkeys(units)), **weight}

    for line in document.get("ingredients", []):
        if not needs_no_review(line):
            continue
        results = []
        for req in needs_in(line.get("interpretation")):
            for choice in req["choices"]:
                identity = choice.get("id")
                if not identity:
                    continue
                amount = choice["amount"]
                state = choice.get("state") or ""
                saved = [p for p in accounting if p["food_key"] == food_scope(choice)
                         and key(p["state"]) == key(state) and p["basis"] == options.basis]
                # One with the same spelling comes first, if units were saved under several.
                preferred = min(saved, key=lambda p: p["state"] != state)["unit"] if saved else None
                subjects = (display.subjects(options.activity, choice) if display
                            else display_subjects(options.activity, choice))
                choice_mode, scoped_unit = mode, None
                if options.mode == "personal" and display:
                    wanted = display.choose(subjects["food"])["value"]
                    # A food or category can have a unit of its own instead of a system of units.
                    choice_mode, scoped_unit = (wanted, None) if wanted in UNIT_MODES else (mode, wanted)
                target = options.units.get(identity) or scoped_unit or preferred
                if choice_mode == "weight_first" and not target:
                    unit = amount.get("unit") or ((amount.get("sum") or [{}])[0].get("unit"))
                    info = unit_info(unit, convention)
                    if info and info[1] == "volume":
                        check = convert(line, choice, "g", convention, records, options.basis, options.context)
                        if check["status"] in ("exact", "estimated", "conflict"):
                            target = "g"
                    choice_mode = "original" if not info or info[1] == "count" else "metric"
                source_basis = choice.get("basis") or "consumption"
                requested = target
                if not requested and options.basis != source_basis:
                    requested = (((choice.get("yield") or {}).get("amount") or {}).get("unit")
                                 if options.basis == "usable" else amount.get("unit"))
                details = {}
                if requested:
                    resolution = convert(line, choice, requested, convention, records, options.basis, options.context)
                    details = {"resolution": resolution}
                    if resolution["status"] in ("exact", "estimated"):
                        amount = resolution["amount"]
                    else:
                        # Display the original source when a requested conversion cannot be established.
                        converted = offered(line, choice, convert_amount(amount, convention, "original", scale))
                        additional = [{"purpose": a["purpose"], **convert_amount(a, convention, "original", scale)}
                                      for a in choice.get("additional") or []]
                        results.append({"id": identity, "food": choice["food"], "requirement_id": req.get("id"),
                            "optional": req.get("optional", False), "additional": additional, "display_subjects": subjects, **converted, **details})
                        continue
                elif options.basis != source_basis:
                    details = {"resolution": {"status": "unavailable", "reason": "No applicable yield evidence"}}
                elif amount.get("kind", "measured") == "measured" and amount.get("unit"):
                    # Also surface contradictions within the source unit itself.
                    check = choice_conversion(choice, amount["unit"], convention, records, options.basis, options.context)
                    if check["status"] == "conflict":
                        details = {"resolution": check}
                converted = convert_amount(amount, convention, "original" if requested or details.get("resolution", {}).get("status") == "unavailable" else choice_mode,
                                           scale, presentation_precision=bool(requested and details.get("resolution", {}).get("status") in ("exact", "estimated")))
                converted = offered(line, choice, converted)
                if details.get("resolution", {}).get("status") == "estimated":
                    converted["estimated"] = True
                if choice.get("size") and not unit_info(choice["amount"].get("unit"), convention):
                    size = choice["size"]
                    if choice["amount"].get("unit"):
                        shown_unit = choice["amount"].get("source_unit") or choice["amount"]["unit"]
                        converted["text"] = converted["text"].replace(shown_unit, size + " " + shown_unit, 1)
                    else:
                        converted["text"] += " " + size
                additional = [{"purpose": a["purpose"], **convert_amount(a, convention, "original", scale)}
                              for a in choice.get("additional") or []]
                results.append({"id": identity, "food": choice["food"], "requirement_id": req.get("id"),
                    "optional": req.get("optional", False), "additional": additional, "display_subjects": subjects, **converted, **details})
        lines[line["id"]] = results
    return {"version": VERSION, "convention": convention,
            "basis": "override" if options.override else "source" if explicit else "fallback",
            "lines": lines}


class Temperature(BaseModel):
    model_config = ConfigDict(extra="forbid")
    value: str = Field(min_length=1, max_length=20)
    from_unit: Literal["F", "C"] = Field(alias="from")
    to: Literal["F", "C"]


class SumRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    amounts: list[Amount] = Field(min_length=1, max_length=30)
    convention: Convention
    target: str = Field(min_length=1, max_length=80)


# What a converted temperature replies. It only documents, as in measurement_evidence.py.
class ShownTemperature(TypedDict):
    text: str
    estimated: bool


def present_temperature(payload):
    if not re.fullmatch(r"-?[0-9]+(?:\.[0-9]+|/[0-9]+)?", payload.value):
        raise ValueError("Provide a number or fraction")
    try:
        value = F(payload.value)
    except ZeroDivisionError as exc:
        raise ValueError("Invalid temperature") from exc
    if abs(value) > 100000:
        raise ValueError("Temperature is outside the supported range")
    label, estimated = number_text(temperature(value, payload.from_unit, payload.to), fractions=False)
    return {"text": label + " °" + payload.to, "estimated": estimated}

class PersonalUnits(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    mode: DisplayMode


def remember_personal_units(engine, actor, payload):
    def change(connection):
        execute(connection, """INSERT INTO personal_display_preferences (user_id, mode)
            VALUES (:actor, :mode) ON CONFLICT(user_id) DO UPDATE SET mode = excluded.mode""",
            actor=actor["id"], mode=payload.mode)
        result = {"mode": payload.mode}
        record(connection, payload.operation_id, "display.personal_units", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="display.personal_units", source=PERSONAL_UNITS, revision=None,
            alternatives=list(UNIT_MODES), result=payload.mode, choice="deliberate"))
        return result

    return operations.run(engine, actor, payload.operation_id, "display.personal_units", operations.sent(payload), change,
                          about=[])


class TrustedEstimates(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    enabled: bool


# What both routes of the policy reply. It only documents, as in measurement_evidence.py.
class EstimateTrust(TypedDict):
    enabled: bool


def trusted_estimates(connection, household):
    row = one(connection, "SELECT trusted_estimates FROM household_measurement_settings WHERE household_id=:h", h=household)
    return {"enabled": bool(row and row["trusted_estimates"])}


def save_trusted_estimates(engine, actor, payload):
    def save(connection):
        execute(connection, """INSERT INTO household_measurement_settings VALUES (:h,:enabled)
            ON CONFLICT(household_id) DO UPDATE SET trusted_estimates=excluded.trusted_estimates""",
            h=actor["household_id"], enabled=int(payload.enabled))
        return {"enabled": payload.enabled}
    return stock.mutate(engine, actor, payload, "measurement.trust", save)
