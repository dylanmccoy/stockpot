"""Conventional measurements for presentation. Food-dependent factors belong to P14."""
from decimal import Decimal, localcontext
from fractions import Fraction as F
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from platform_app.ingredient_models import Amount

Convention = Literal["us_customary", "metric", "uk"]
Mode = Literal["original", "metric", "us", "weight_first", "personal"]
DisplayMode = Literal["original", "metric", "us", "weight_first"]
VERSION = "conventional-1"

MASS = {"g": F(1), "kg": F(1000), "mg": F(1, 1000),
        "oz": F("28.349523125"), "lb": F("453.59237")}
VOLUME = {"ml": F(1), "l": F(1000)}
US = {"cup": F("236.5882365"), "tbsp": F("14.78676478125"),
      "tsp": F("4.92892159375"), "fl oz": F("29.5735295625"),
      "pint": F("473.176473"), "quart": F("946.352946"), "gallon": F("3785.411784")}
METRIC = {"cup": F(250), "tbsp": F(15), "tsp": F(5)}
UK = {"cup": F("284.130625"), "tbsp": F("14.20653125"), "tsp": F("28.4130625") / 6,
      "fl oz": F("28.4130625"), "pint": F("568.26125"),
      "quart": F("1136.5225"), "gallon": F("4546.09")}
COUNT = {"unit": F(1), "dozen": F(12)}
ALIASES = {"gram": "g", "grams": "g", "kilogram": "kg", "kilograms": "kg",
           "milligram": "mg", "milligrams": "mg", "milliliter": "ml", "milliliters": "ml",
           "millilitre": "ml", "millilitres": "ml", "liter": "l", "liters": "l",
           "litre": "l", "litres": "l", "ounce": "oz", "ounces": "oz",
           "pound": "lb", "pounds": "lb", "lbs": "lb", "cups": "cup",
           "tablespoon": "tbsp", "tablespoons": "tbsp", "tbs": "tbsp",
           "teaspoon": "tsp", "teaspoons": "tsp", "fluid ounce": "fl oz",
           "fluid ounces": "fl oz", "pints": "pint", "quarts": "quart",
           "gallons": "gallon", "units": "unit", "pint": "pint", "quart": "quart",
           "gallon": "gallon", "dozens": "dozen", "unit": "unit"}


def unit_info(raw, convention):
    if not raw:
        return None
    token = " ".join(raw.lower().strip().rstrip(".").split())
    explicit = convention
    for prefix, region in (("us ", "us_customary"), ("metric ", "metric"), ("uk ", "uk"), ("imperial ", "uk")):
        if token.startswith(prefix):
            token, explicit = token[len(prefix):], region
            break
    token = ALIASES.get(token, token)
    if token in MASS:
        return token, "mass", MASS[token]
    if token in VOLUME:
        return token, "volume", VOLUME[token]
    regional = {"us_customary": US, "metric": METRIC, "uk": UK}[explicit]
    if token in regional:
        return token, "volume", regional[token]
    if token in COUNT:
        return token, "count", COUNT[token]
    return None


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
    revision_id: str | None = Field(default=None, max_length=128)
    basis: Literal["purchase", "consumption", "usable"] = "consumption"
    context: str = Field(default="", max_length=300)
    accounting: bool = False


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


def present(document, options, records=(), accounting=(), display_preferences=None, categories=None):
    from platform_app.measurement_evidence import available_units, choice_conversion, food_scope
    scale = scale_factor(options.scale)
    explicit = document.get("convention")
    convention = options.override or explicit or options.fallback
    mode = (options.personal or "original") if options.mode == "personal" else options.mode
    lines = {}
    for line in document.get("ingredients", []):
        results = []
        interpretation = line.get("interpretation") or {}
        if (interpretation.get("needs_review") or line.get("unresolved")
                or (interpretation.get("source_text") and interpretation["source_text"] != line.get("text"))):
            continue
        for req in interpretation.get("requirements", []):
            for choice in req["choices"]:
                identity = choice.get("id")
                if not identity:
                    continue
                amount = choice["amount"]
                preferred = next((p["unit"] for p in accounting if p["food_key"] == food_scope(choice)
                    and p["state"] == (choice.get("state") or "") and p["basis"] == options.basis), None)
                from platform_app.learning import subject_key
                from platform_app.catalog_values import key
                food_id = choice.get("food_id")
                category = (categories or {}).get(food_id)
                food_kind, food_target = ("food", food_id) if food_id else ("name", key(choice["food"]))
                subjects = {"food": subject_key("display", options.activity, food_kind, food_target)}
                if category:
                    subjects["category"] = subject_key("display", options.activity, "category", category)
                scoped = None
                if options.mode == "personal" and display_preferences:
                    food_id = choice.get("food_id")
                    category = (categories or {}).get(food_id)
                    scoped = (display_preferences.get((options.activity, food_kind, food_target)) or
                              display_preferences.get((options.activity, "category", category)))
                choice_mode = mode
                scoped_unit = None
                if scoped in ("original", "metric", "us", "weight_first"):
                    choice_mode = scoped
                elif scoped:
                    scoped_unit = scoped
                target = options.units.get(identity) or scoped_unit or preferred
                if choice_mode == "weight_first" and not target:
                    unit = amount.get("unit") or ((amount.get("sum") or [{}])[0].get("unit"))
                    info = unit_info(unit, convention)
                    if info and info[1] == "volume":
                        check = choice_conversion(choice, "g", convention, records, options.basis, options.context)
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
                    resolution = choice_conversion(choice, requested, convention, records, options.basis, options.context)
                    details = {"resolution": resolution}
                    if resolution["status"] in ("exact", "estimated"):
                        amount = resolution["amount"]
                    else:
                        # Display the original source when a requested conversion cannot be established.
                        converted = convert_amount(amount, convention, "original", scale)
                        converted["units"] = list(dict.fromkeys([*converted["units"], *available_units(choice, records)]))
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
                converted["units"] = list(dict.fromkeys([*converted["units"], *available_units(choice, records)]))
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


def sum_amounts(amounts, convention, target):
    """Sum compatible measured terms once; never combine mass and volume."""
    estimated = any(a.approximate or any(t.approximate for t in (a.sum or [])) for a in amounts)
    amounts = [term for amount in amounts for term in (amount.sum or [amount])]
    if not amounts or any(a.kind != "measured" for a in amounts):
        raise ValueError("Only measured terms can be summed")
    dest = unit_info(target, convention)
    if not dest:
        raise ValueError("Unknown target unit")
    lows, highs = [], []
    for amount in amounts:
        source = unit_info(amount.unit, convention)
        if not source or source[1] != dest[1]:
            raise ValueError("Sum requires compatible units")
        ratio = source[2] / dest[2]
        lows.append(F(amount.value or amount.min) * ratio)
        highs.append(F(amount.value or amount.max) * ratio)
    low, high = sum(lows, F(0)), sum(highs, F(0))
    return {"min": str(low), "max": str(high), "unit": target,
            "estimated": estimated}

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


def read_personal_units(connection, actor):
    from platform_app.database import one
    row = one(connection, """SELECT mode FROM personal_display_preferences
        WHERE user_id = :actor""", actor=actor["id"])
    result = {"mode": row["mode"] if row else "original"}
    from platform_app.learning import overrides, scope
    household, owner = scope(actor, "display.personal_units")
    if any(s.startswith("display:") for s in overrides(connection, household, owner, "display.personal_units")):
        result["scoped"] = True
    return result


def remember_personal_units(engine, actor, payload):
    import hashlib
    from datetime import datetime, timezone
    from platform_app.database import write_transaction
    from platform_app.observations import Observation, record
    from platform_app.recipes import encode, execute, lookup_operation
    fingerprint = hashlib.sha256(encode({"action": "display.personal_units", "mode": payload.mode}).encode()).hexdigest()
    with write_transaction(engine) as connection:
        prior = lookup_operation(connection, actor, payload.operation_id, fingerprint)
        if prior is not None:
            return prior
        execute(connection, """INSERT INTO personal_display_preferences (user_id, mode)
            VALUES (:actor, :mode) ON CONFLICT(user_id) DO UPDATE SET mode = excluded.mode""",
            actor=actor["id"], mode=payload.mode)
        result = {"mode": payload.mode}
        record(connection, payload.operation_id, "display.personal_units", Observation(
            actor_id=actor["id"], household_id=actor["household_id"], time=datetime.now(timezone.utc),
            action="display.personal_units", source="personal.units", revision=None,
            alternatives=["original", "metric", "us", "weight_first"], result=payload.mode, choice="deliberate"))
        execute(connection, """INSERT INTO operations (actor_id, operation_id, payload_hash, response)
            VALUES (:actor, :operation, :hash, :response)""", actor=actor["id"], operation=payload.operation_id,
            hash=fingerprint, response=encode(result))
        return result


class TrustedEstimates(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=128)
    enabled: bool


def trusted_estimates(connection, household):
    from platform_app.database import one
    row = one(connection, "SELECT trusted_estimates FROM household_measurement_settings WHERE household_id=:h", h=household)
    return {"enabled": bool(row and row["trusted_estimates"])}


def save_trusted_estimates(engine, actor, payload):
    from platform_app import stock
    from platform_app.persistence import execute
    def save(connection):
        execute(connection, """INSERT INTO household_measurement_settings VALUES (:h,:enabled)
            ON CONFLICT(household_id) DO UPDATE SET trusted_estimates=excluded.trusted_estimates""",
            h=actor["household_id"], enabled=int(payload.enabled))
        return {"enabled": payload.enabled}
    return stock.mutate(engine, actor, payload, "measurement.trust", save)


def scoped_display_preferences(connection, actor):
    import json
    from platform_app.learning import overrides, scope
    from platform_app.persistence import execute
    household, owner = scope(actor, "display.personal_units")
    preferences = {}
    for subject, value in overrides(connection, household, owner, "display.personal_units").items():
        if subject.startswith("display:"):
            activity, kind, target = json.loads(subject[len("display:"):])
            preferences[(activity, kind, target)] = value
    categories = dict(execute(connection, """SELECT id,category_id FROM foods
        WHERE household_id IS NULL OR household_id=:h""", h=household).all())
    return preferences, categories
