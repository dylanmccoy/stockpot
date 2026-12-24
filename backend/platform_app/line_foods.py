"""What a recipe line asks for: the names to look its food up by, read from the words around the name.

A name alone is not always enough. "1 pepper" is a vegetable and "1 tsp pepper" a spice, a can of tomatoes is
not fresh ones, and "oregano, dried" is not the fresh herb. Only wording that proves a food names one. Where
the signs disagree there is no name to look up, and a person picks.
"""
import re
from typing import NamedTuple

from platform_app.catalog_values import key
from platform_app.ingredient_parser import INFORMAL, NUMBER, PREPS
from platform_app.units import unit_info


class Name(NamedTuple):
    text: str
    own: bool = False  # Counts only for a food that the household named so itself.


class Asked(NamedTuple):
    """What one choice of a line asks for."""
    wanted: str  # The whole wording of the food, as the reader left it.
    name: str  # The wording without a container or a measure, and with the form written after a comma.
    form: str | None
    names: tuple[Name, ...]  # The first one that a food has counts. None: nothing proves one food.
    may_mean: tuple[str, ...] = ()  # What to offer a person when no name finds a food.
    canned: bool = False


CANS = {"can", "cans", "tin", "tins"}
IN_A_TIN = re.compile(r"tins?\s+(?:of\s+)?(.+)")
# A container after the food, as in "tomatoes, 2 cans".
CONTAINER_AFTER = re.compile(rf"(?:{NUMBER}\s+)?(cans?|tins?|sticks?)")
# A little ground pepper, which the reader leaves beside the name, as in "a few grinds of black pepper".
SHAKEN = re.compile(rf"(?:(?:an?|few|some|several|good|generous)\s+)*(?:{'|'.join(sorted(INFORMAL))}|pinch|grind|twist|turn)(?:es|s)?"
                    r"\s+(?:of\s+)?((?:\S+\s+){0,3}pepper)")
# Words that make another food of it, wherever they stand after a comma.
MADE_INTO = "canned tinned jarred dried ground powdered evaporated condensed smoked pickled".split()
ANOTHER_FOOD = re.compile(rf"(?<!\w)(?:{'|'.join(MADE_INTO)})(?!\w)")
# A part after a comma that says only the form. "Patted dry" and "thawed if frozen" say something else.
FORM = re.compile(rf"(?:(?:freshly|finely|coarsely)\s+)?({'|'.join(MADE_INTO)}|dry|frozen|fresh|whole)")
SPOONS = {"tsp", "tbsp", "pinch", "pinches"}
BUNCHES = {"bunch", "handful", "sprig", "stalk"}
CUT_UP = {"dice", "diced", "chop", "chopped", "slice", "sliced", "seeded", "cored"}
MINCED = CUT_UP | {"mince", "minced"}


def _pepper(name, kind, unit, prepared, cut):
    """The name for "pepper" or "red pepper": a vegetable when counted or cut up, a spice by the spoon."""
    red = name.startswith("red ")
    vegetable = "red bell pepper" if red else "bell pepper"
    measure, size, _ = unit_info(unit, "us_customary") or (unit, None, None)
    by_spoon = measure in SPOONS
    if kind == "measured" and measure in ("", "unit"):
        return vegetable
    if cut and not by_spoon and (kind == "unspecified" or size in ("mass", "volume")):
        return vegetable
    if red or cut or prepared:
        return None
    if name == "peppers":
        return vegetable if kind == "unspecified" else None
    return "black pepper" if by_spoon or kind != "measured" else None


def _prepared(name, preparation):
    """The name with each preparation before it, as in "diced tomatoes"."""
    done = {action: word for word, action in PREPS.items()}
    return [f"{done.get(key(word), key(word))} {name}" for word in preparation]


def _in_a_can(name, preparation):
    """The names of a canned food. The household's name for one counts too, but never one of a fresh starter food."""
    name = re.sub(r"^(?:canned|tinned)\s+", "", name)
    cut = _prepared(name, preparation)
    return (*(Name(each, own=True) for each in cut),
            *(Name(f"{held} {each}") for each in (*cut, name) for held in ("canned", "tinned")), Name(name, own=True))


def asks_for(reading, requirement, position):
    """What this choice of a line's reading asks for. Only for a choice that has no food yet."""
    choices = reading["requirements"][requirement]["choices"]
    choice, first = choices[position], choices[0]["amount"]
    amount, preparation = choice["amount"], choice.get("preparation") or []
    kind, unit = amount["kind"], key((amount["sum"][0] if amount.get("sum") else amount).get("unit") or "")
    name = wanted = key(choice["food"])
    notes = [key(note) for note in reading.get("unresolved") or []]
    # Words that nothing read may be about any choice of the line.
    alone = len(reading["requirements"]) == len(choices) == 1
    ask = Asked(wanted, name, choice.get("form_constraint"), ())

    changed = [word for note in notes if not (alone and FORM.fullmatch(note)) for word in ANOTHER_FOOD.findall(note)]
    if changed:
        return ask._replace(may_mean=(name, *(f"{word} {name}" for word in changed)))
    if kind == "unspecified" and alone:
        if held := next(filter(None, map(CONTAINER_AFTER.fullmatch, notes)), None):
            kind, unit = "measured", held[1]
    elif kind == "unspecified" and position and not CANS.isdisjoint(re.findall(r"\w+", key(first.get("unit") or ""))):
        unit = "can"  # "1 can tuna or salmon"
    if kind == "measured" and not unit and (tin := IN_A_TIN.fullmatch(name)):
        name, unit = tin[1], "tin"
    elif not unit and (shaken := SHAKEN.fullmatch(name)):
        name, kind, unit = shaken[1], "measured", "pinch"
    for form in (form[1] for note in notes if alone and (form := FORM.fullmatch(note))):
        if form in ("canned", "tinned"):
            unit = "can"
        elif form == "fresh":  # A name without a form already means the fresh food.
            ask = ask._replace(names=(Name("fresh " + name),))
        else:
            name = f"{form} {name}"
    ask = ask._replace(name=name, names=(*ask.names, Name(name)))

    if not CANS.isdisjoint(re.findall(r"\w+", unit)):
        return ask._replace(names=_in_a_can(name, preparation), canned=True)
    if name == "cinnamon" and unit in ("stick", "sticks"):
        return ask._replace(names=(Name("cinnamon sticks"),))
    words = re.findall(r"\w+", key(" ".join([*preparation, *(notes if alone else [])])))
    if name.removesuffix("s") in ("pepper", "red pepper"):
        # An amount after the name was not read, as in "pepper, 1 cup".
        unread = kind == "unspecified" and any(re.search(r"\d", note) for note in notes)
        found = None if unread else _pepper(name, kind, unit, preparation, not CUT_UP.isdisjoint(words))
        return ask._replace(names=(Name(name, own=True), *([Name(found)] if found else [])), may_mean=(
            ("red bell pepper", "red pepper flakes", "cayenne pepper") if name.startswith("red ")
            else ("black pepper", "bell pepper")))
    if name == "coriander" and (unit in BUNCHES or not MINCED.isdisjoint(words)):
        return ask._replace(names=(Name("cilantro"),))  # Nobody chops the ground spice.
    if name == "cloves" and not MINCED.isdisjoint(words):
        return ask._replace(names=(), may_mean=("ground cloves", "garlic"))
    if unit == "jar":
        return ask._replace(names=(*(Name("jarred " + each) for each in (*_prepared(name, preparation), name)), *ask.names))
    return ask
