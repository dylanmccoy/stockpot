"""Unit names, exact conventional factors and sums. Imports nothing from the platform."""
from fractions import Fraction as F
from typing import Literal

Convention = Literal["us_customary", "metric", "uk"]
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
           "gallon": "gallon", "dozens": "dozen", "unit": "unit",
           "c": "cup", "tb": "tbsp", "tbsps": "tbsp", "tsps": "tsp", "pt": "pint", "pts": "pint", "qt": "quart",
           "qts": "quart", "gal": "gallon", "gals": "gallon", "doz": "dozen", "gr": "g", "gm": "g", "gms": "g"}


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
