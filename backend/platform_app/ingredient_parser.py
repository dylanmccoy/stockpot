"""Conservative ingredient interpretation with an independently benchmarkable adapter."""

from fractions import Fraction
import re

from app.services.ingredient_parse import parse_ingredient as specialist_parse
from platform_app.ingredient_models import Amount, Choice, Interpretation, Requirement
from platform_app.measurements import unit_info

VERSION = "ingredient-rules-3"
SPECIALIST_VERSION = "stockpot-ingredient-parser-1"
GLYPHS = {"½": "1/2", "¼": "1/4", "¾": "3/4", "⅓": "1/3", "⅔": "2/3", "⅛": "1/8"}
NUMBER = r"(?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
PREFIX = re.compile(rf"^(?P<low>{NUMBER})(?:\s*[–—-]\s*(?P<high>{NUMBER}))?\s*")
UNITS = {
    "tsp": "tsp", "teaspoon": "tsp", "teaspoons": "tsp",
    "tbsp": "tbsp", "tablespoon": "tbsp", "tablespoons": "tbsp",
    "cup": "cup", "cups": "cup", "g": "g", "kg": "kg", "ml": "ml",
    "oz": "oz", "lb": "lb", "clove": "clove", "cloves": "clove",
    "can": "can", "cans": "can", "box": "box", "boxes": "box",
    "slice": "slice", "slices": "slice", "pinch": "pinch", "handful": "handful",
    "wineglass": "wineglass", "wineglasses": "wineglass", "block": "block", "blocks": "block",
    "l": "l", "mg": "mg", "pint": "pint", "pints": "pint",
    "quart": "quart", "quarts": "quart", "gallon": "gallon", "gallons": "gallon",
    "unit": "unit", "units": "unit", "dozen": "dozen", "dozens": "dozen",
    "gram": "g", "grams": "g", "kilogram": "kg", "kilograms": "kg",
    "milligram": "mg", "milligrams": "mg", "milliliter": "ml", "milliliters": "ml",
    "millilitre": "ml", "millilitres": "ml", "liter": "l", "liters": "l", "litre": "l", "litres": "l",
    "ounce": "oz", "ounces": "oz", "pound": "lb", "pounds": "lb", "lbs": "lb", "tbs": "tbsp",
}
PREPS = {"minced": "mince", "chopped": "chop", "diced": "dice", "drained": "drain",
         "sliced": "slice", "grated": "grate", "beaten": "beat"}

# Words that describe a counted food. Any other word beside its name may be a unit, as in "head garlic".
DESCRIPTIONS = frozenset(
    "small medium large big baby medium-sized fresh frozen dried ripe unripe raw cooked whole organic peeled unpeeled "
    "boneless skinless sweet white brown red yellow green black purple".split())


def fraction(s):
    return str(sum((Fraction(x) for x in s.split()), Fraction()))


def _choice(text):
    text = text.strip(" ,")
    approximate = bool(re.match(r"^(?:about|approximately)\s+", text, re.I))
    text = re.sub(r"^(?:about|approximately)\s+", "", text, flags=re.I)
    if re.search(r"\s*\+\s*|\s+plus\s+", text, re.I):
        pieces = re.split(r"\s*\+\s*|\s+plus\s+", text, flags=re.I)
        if not 2 <= len(pieces) <= 20:
            return None
        terms = [_choice(piece + " ingredient") for piece in pieces[:-1]]
        last = _choice(pieces[-1])
        if not last or any(not t or t.food != "ingredient" for t in terms):
            return None
        amounts = [t.amount for t in terms] + [last.amount]
        infos = [unit_info(a.unit, "us_customary") for a in amounts]
        if any(a.kind != "measured" or a.sum is not None for a in amounts) or not all(infos) or len({i[1] for i in infos}) != 1:
            return None
        last.amount = Amount(sum=amounts, approximate=approximate)
        return last
    package = None
    text = re.sub(rf"^({NUMBER})\s*\(\s*({NUMBER})\s*(g|kg|ml|oz)\s*\)\s*(can|box|block)s?\s+", r"\1 × \2 \3 \4 ", text, flags=re.I)
    packed = re.match(rf"^({NUMBER})\s*[×x]\s*({NUMBER})\s*(g|kg|ml|oz)\s+(can|box|block)s?\s+(.*)$", text, re.I)
    if packed:
        try:
            package = Amount(value=fraction(packed[2]), unit=packed[3].lower())
            text = f"{packed[1]} {packed[4]} {packed[5]}"
        except (ValueError, ZeroDivisionError):
            return None
    amount = None
    match = PREFIX.match(text)
    if match:
        low, high = match.group("low", "high")
        try:
            amount = Amount(min=fraction(low), max=fraction(high), approximate=approximate) if high else Amount(value=fraction(low), approximate=approximate)
        except (ValueError, ZeroDivisionError):
            return None
        text = text[match.end():].strip()
    parts = [p.strip() for p in text.split(",")]
    text = parts[0]
    preparation = [PREPS[p.casefold()] for p in parts[1:] if p.casefold() in PREPS]
    if len(preparation) != len(parts[1:]):
        return None
    for pattern, kind in ((r"\s+to\s+taste$", "to_taste"), (r"\s+as\s+needed$", "as_needed")):
        if re.search(pattern, text, re.I):
            if amount is not None:
                return None
            text = re.sub(pattern, "", text, flags=re.I)
            amount = Amount(kind=kind)
    size = None
    tokens = text.split()
    if not amount and len(tokens) >= 4 and tokens[0].casefold() in ("small", "medium", "large") and tokens[1].casefold() in ("wineglass", "handful", "pinch") and tokens[2].casefold() == "of":
        amount = Amount(value="1")
    if amount and tokens and tokens[0].casefold() in ("small", "medium", "large"):
        size = tokens.pop(0).casefold()
    if amount and amount.kind != "measured" and tokens and tokens[0].casefold().rstrip(".") in UNITS:
        return None
    if amount and amount.kind == "measured":
        for count in (3, 2):
            if len(tokens) < count:
                continue
            candidate = " ".join(tokens[:count]).casefold().rstrip(".")
            regional = candidate.startswith(("us ", "metric ", "uk ", "imperial "))
            if candidate in ("fl oz", "fluid ounce", "fluid ounces") or (regional and unit_info(candidate, "us_customary")):
                amount.unit = candidate
                original_unit = " ".join(tokens[:count]).rstrip(".")
                if original_unit != candidate:
                    amount.source_unit = original_unit
                tokens = tokens[count:]
                if tokens and tokens[0].casefold() == "of":
                    tokens.pop(0)
                break
    if amount and amount.kind == "measured" and not amount.unit and tokens and tokens[0].casefold().rstrip(".") in UNITS:
        original_unit = tokens.pop(0).rstrip(".")
        unit = UNITS[original_unit.casefold()]
        amount.unit = unit
        if original_unit != unit:
            amount.source_unit = original_unit
        if tokens and tokens[0].casefold() == "of":
            tokens.pop(0)
    if (amount and amount.kind == "measured" and not amount.unit and len(tokens) > 1
            and [t.casefold() for t in tokens[-2:]] in (["garlic", "clove"], ["garlic", "cloves"])
            and all(t.casefold() in DESCRIPTIONS for t in tokens[:-2])):
        # The unit may follow the food. Without it, "4 garlic cloves" counts four whole garlics.
        # Any other word may be the real unit, as in "1 jar garlic cloves".
        amount.unit, amount.source_unit = "clove", tokens.pop()
    before = bool(tokens and tokens[0].casefold() in PREPS)
    after_preparation = list(preparation)
    if before:
        preparation.insert(0, PREPS[tokens.pop(0).casefold()])
    stages = ([preparation[0] + " before measuring"] if before else []) + [
        p + " after measuring" for p in after_preparation]
    food = " ".join(tokens).strip()
    if not food or len(food) > 300 or re.search(r"[()×=]|\b(?:or|each|divided)\b", food, re.I):
        return None
    return Choice(food=food, amount=amount or Amount(kind="unspecified"), package=package, size=size, preparation=preparation,
                  state="; ".join(stages))


def _interpret(text: str) -> Interpretation:
    """Return suggestions for review. Unrecognized wording stays on the occurrence."""
    if len(text) > 4000:
        raise ValueError("Ingredient exceeds 4000 characters")
    working = text.strip()
    for glyph, replacement in GLYPHS.items():
        working = working.replace(glyph, " " + replacement + " ")
    working = working.strip()
    optional = bool(re.search(r"\boptional\b", working, re.I))
    divided = bool(re.search(r"\bdivided\b", working, re.I))
    working = re.sub(r"\s*\((?:optional|divided)\)", "", working, flags=re.I)
    working = re.sub(r",\s*(?:optional|divided)\b", "", working, flags=re.I)
    each = re.fullmatch(rf"({NUMBER})\s+(\w+)\s+each\s+(.+)", working, re.I)
    requirements = []
    if each:
        chunks = [f"{each[1]} {each[2]} {food.strip()}" for food in re.split(r"\s+and\s+", each[3], flags=re.I)]
        alternatives = [[chunk] for chunk in chunks]
    elif re.search(r"\b(?:salt|pepper)\s+and\s+(?:salt|pepper)\b", working, re.I):
        match = re.fullmatch(r"(salt|pepper)\s+and\s+(salt|pepper)(\s+to\s+taste|\s+as\s+needed)?", working, re.I)
        if not match:
            return Interpretation(unresolved=[text])
        alternatives = [[match[1] + (match[3] or "")], [match[2] + (match[3] or "")]]
    else:
        alternatives = [re.split(r"\s+or\s+", working, flags=re.I)]
    if len(alternatives) > 30 or any(len(parts) > 30 for parts in alternatives):
        return Interpretation(unresolved=[text])
    unresolved = []
    for parts in alternatives:
        cleaned_parts = []
        for part in parts:
            segments = part.strip(" ,").split(",")
            known = [segments[0]]
            for segment in segments[1:]:
                if segment.strip().casefold() in PREPS:
                    known.append(segment)
                elif segment.strip():
                    unresolved.append(segment.strip())
            cleaned_parts.append(",".join(known))
        choices = [_choice(part) for part in cleaned_parts]
        if any(choice is None for choice in choices):
            # The specialist is useful for simple lines, but never infer complex
            # structures or convert opaque units from its scalar output.
            if len(alternatives) == 1 and len(parts) == 1 and not re.search(r"[()×+,;–—]|\b(?:each|divided|optional|plus)\b", working, re.I):
                candidate = specialist_parse(working)
                if candidate["quantity"] is not None and candidate["unit"] and candidate["item"] != working:
                    choice = Choice(food=candidate["item"], amount=Amount(value=str(candidate["quantity"]), unit=candidate["unit"]))
                    choices = [choice]
            if any(choice is None for choice in choices):
                return Interpretation(unresolved=[text])
        requirements.append(Requirement(choices=choices, optional=optional, divided=divided))
    return Interpretation(requirements=requirements, unresolved=unresolved[:30])


def interpret(text: str) -> Interpretation:
    """Attach provenance and safely abstain on bounded-model errors."""
    try:
        result = _interpret(text)
    except (ValueError, ZeroDivisionError, OverflowError):
        result = Interpretation(unresolved=[text[:4000]])
    return result.model_copy(update={"source_text": text[:4000], "parser_version": VERSION})
