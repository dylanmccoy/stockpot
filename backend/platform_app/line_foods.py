"""What a recipe line asks for: the names to look its food up by, read from the words around the name.

A name alone is not always enough. "1 pepper" is a vegetable and "1 tsp pepper" a spice, a can of tomatoes is
not fresh ones, and "oregano, dried" is not the fresh herb. Only wording that proves a food names one. Where it
proves none, as "apple" in "apple or orange juice", there is no name to look up, and a person picks.
"""
import re
from typing import NamedTuple

from platform_app.catalog_values import key
from platform_app.ingredient_parser import INFORMAL, NUMBER, PREPS, names_food
from platform_app.units import unit_info


class Name(NamedTuple):
    text: str
    own: bool = False  # Counts only for a food that the household named so itself.
    kept: bool = False  # Counts only for a food that is sold in jars, not for a fresh one.


class Asked(NamedTuple):
    """What one choice of a line asks for."""
    wanted: str  # The whole wording of the food, as the reader left it.
    name: str  # The wording without a container or a measure, and with what a comma says about it.
    form: str | None
    names: tuple[Name, ...]  # The first one that a food has counts.
    may_mean: tuple[str, ...] = ()  # Without a name: what it could be. It is proven only when all are one food.
    canned: bool = False


CANNED = ("canned", "tinned")
CANS = {"can", "cans", "tin", "tins"}
IN_A_TIN = re.compile(r"tins?\s+(?:of\s+)?(.+)")
# A container after the food, as in "tomatoes, 2 cans".
CONTAINER_AFTER = re.compile(rf"(?:{NUMBER}\s+)?(cans?|tins?|sticks?)")
# A little ground pepper, which the reader leaves beside the name, as in "a few grinds of black pepper".
SHAKEN = re.compile(rf"(?:(?:an?|few|some|several|good|generous)\s+)*(?:{'|'.join(sorted(INFORMAL))}|pinch|grind|twist|turn)(?:es|s)?"
                    r"\s+(?:of\s+)?((?:\S+\s+){0,3}pepper)")
# Words that make another food of it.
MADE_INTO = (*CANNED, "jarred", "dried", "ground", "powdered", "evaporated", "condensed", "smoked", "pickled")
ANOTHER_FOOD = re.compile(rf"(?<!\w)(?:{'|'.join(MADE_INTO)})(?!\w)")
# A part after a comma that says only the form. "Patted dry" and "thawed if frozen" say something else.
FORM = re.compile(rf"(?:(?:freshly|finely|coarsely)\s+)?({'|'.join(MADE_INTO)}|dry|frozen|fresh|whole)")
# Short parts after a comma that leave the food as it is, beside the ones `names_food` knows.
SAYS_NOTHING_NEW = set("room temperature plus more extra skin bone on in off only well very and leaves stems divided optional".split())
SPOONS = {"tsp", "tbsp", "pinch", "pinches"}
BUNCHES = {"bunch", "handful", "sprig", "stalk"}
CUT_UP = {"dice", "diced", "chop", "chopped", "slice", "sliced", "seeded", "cored"}
MINCED = CUT_UP | {"mince", "minced"}
# Names that never begin the name of another food, as "apple" begins "apple juice".
COMPLETE = re.compile(r"salt|water|buttermilk|.+ (?:broth|stock|oil|sauce|vinegar|juice|flour|sugar|milk|cream|yogurt|cheese|powder)")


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
    name = re.sub(rf"^(?:{'|'.join(CANNED)})\s+", "", name)
    cut = _prepared(name, preparation)
    return (*(Name(each, own=True) for each in cut),
            *(Name(f"{held} {each}") for each in (*cut, name) for held in CANNED), Name(name, own=True))


def _related(reading, requirement, position):
    """The choices that may share words or an amount with this one, and its place among them.

    They are the ones beside it at "or", and every food of a line like "1 tsp each dried oregano and basil".
    """
    requirements = reading["requirements"]
    text = reading.get("source_text")
    if len(requirements) > 1 and (text is None or re.search(r"\beach\b", text, re.I)):
        return ([choice for need in requirements for choice in need["choices"]],
                sum(len(need["choices"]) for need in requirements[:requirement]) + position)
    return requirements[requirement]["choices"], position


def _shared_words(choices, place):
    """What else this name could be when it shares a word with another choice, or () when it stands by itself.

    "Cherry or grape tomatoes" shares the last word, and "dried basil or oregano" the first. A choice with an
    amount of its own shares nothing.
    """
    amount, name = choices[place]["amount"], key(choices[place]["food"])

    def shares(other):
        return other["amount"] == amount or "unspecified" in (other["amount"]["kind"], amount["kind"])

    before = [key(other["food"]) for other in choices[:place] if shares(other)]
    after = [key(other["food"]).split() for other in choices[place + 1:] if shares(other)]
    forms = [] if ANOTHER_FOOD.search(name) else [found[0] for other in before if (found := ANOTHER_FOOD.match(other))]
    # Nobody offers the same food twice, as "garlic or garlic powder" would. "Half and half" shares no last word.
    longer = [each for words in after if "and" not in words for start in range(1, len(words))
              if (each := f"{name} {' '.join(words[start:])}") not in [" ".join(other) for other in after]]
    # "Almonds or walnut halves": a plural is a whole name.
    whole = COMPLETE.fullmatch(name) or name.endswith("s") and not name.endswith("ss")
    return (*(f"{form} {name}" for form in forms), *([] if whole else longer))


def _kinds(notes):
    """The parts after a comma that may say which kind it is, as "white" in "pepper, white", and whether one must."""
    short = [note for note in notes if re.fullmatch(r"[^\W\d]\S*(?: \S+){0,2}", note) and not FORM.fullmatch(note)]
    return short, any(len(note.split()) < 3 and names_food(note) and not SAYS_NOTHING_NEW.issuperset(note.split())
                      for note in short)


def _names(name, kind, unit, preparation, words, unread):
    """The names to look up for one wording of the food, or only what it may mean."""
    if not CANS.isdisjoint(re.findall(r"\w+", unit)):
        return _in_a_can(name, preparation), ()
    if name == "cinnamon" and unit in ("stick", "sticks"):
        return (Name("cinnamon sticks"),), ()
    if name.removesuffix("s") in ("pepper", "red pepper"):
        found = None if unread else _pepper(name, kind, unit, preparation, not CUT_UP.isdisjoint(words))
        return (Name(name, own=True), *([Name(found)] if found else [])), (
            ("red bell pepper", "red pepper flakes", "cayenne pepper") if name.startswith("red ")
            else ("black pepper", "bell pepper"))
    if name == "coriander" and (unit in BUNCHES or not MINCED.isdisjoint(words)):
        return (Name("cilantro"),), ()  # Nobody chops the ground spice.
    if name == "cloves" and not MINCED.isdisjoint(words):
        return (), ("ground cloves", "garlic")
    if unit == "jar":
        return (*(Name("jarred " + each) for each in (*_prepared(name, preparation), name)),
                Name(name, own=True), Name(name, kept=True)), ()
    return (Name(name),), ()


def asks_for(reading, requirement, position):
    """What this choice of a line's reading asks for. Only for a choice that has no food yet."""
    choice = reading["requirements"][requirement]["choices"][position]
    choices, place = _related(reading, requirement, position)
    amount, preparation = choice["amount"], choice.get("preparation") or []
    kind, unit = amount["kind"], key((amount["sum"][0] if amount.get("sum") else amount).get("unit") or "")
    name = wanted = key(choice["food"])
    notes = [key(note) for note in reading.get("unresolved") or []]
    # Words that nothing read may be about any choice of the line.
    alone = len(reading["requirements"]) == len(reading["requirements"][0]["choices"]) == 1
    ask = Asked(wanted, name, choice.get("form_constraint"), ())

    changed = [word for note in notes if not (alone and FORM.fullmatch(note)) for word in ANOTHER_FOOD.findall(note)]
    if shared := (*(f"{word} {name}" for word in changed), *_shared_words(choices, place)):
        return ask._replace(may_mean=(name, *shared))
    unread = kind == "unspecified" and any(re.search(r"\d", note) for note in notes)  # "pepper, 1 cup"
    first = choices[0]["amount"]
    if kind == "unspecified" and alone:
        if held := next(filter(None, map(CONTAINER_AFTER.fullmatch, notes)), None):
            kind, unit = "measured", held[1]
    elif kind == "unspecified" and place and first["kind"] == "measured":
        if not CANS.isdisjoint(re.findall(r"\w+", key(first.get("unit") or ""))):
            unit = "can"  # "1 can tuna or salmon"
        elif first.get("unit") or first.get("sum"):
            unread = True
        else:
            kind = "measured"  # "1 onion or pepper"
    if kind == "measured" and not unit and (tin := IN_A_TIN.fullmatch(name)):
        name, unit = tin[1], "tin"
    elif not unit and (shaken := SHAKEN.fullmatch(name)):
        name, kind, unit = shaken[1], "measured", "pinch"

    kinds, must = _kinds(notes) if alone else ([], False)
    forms = [form[1] for note in notes if alone and (form := FORM.fullmatch(note))]
    if not set(forms).isdisjoint(CANNED):
        unit = "can"
    made = " ".join(form for form in forms if form not in CANNED and form != "fresh")
    bases = [f"{made} {each}".strip() for each in (*(f"{each} {name}" for each in kinds), *([] if must else [name]))]
    if "fresh" in forms:  # A name without a form already means the fresh food.
        bases = [each for base in bases for each in (f"fresh {base}", base)]
    words = re.findall(r"\w+", key(" ".join([*preparation, *(notes if alone else [])])))
    # The household's name for what the line says in full, as "diced tomatoes" in "2 cups diced tomatoes".
    state = choice.get("state") or ""
    names = [Name(each, own=True) for each in _prepared(name, preparation[:1]) if "before measuring" in state]
    may_mean = ()
    for base in bases:
        found, doubt = _names(base, kind, unit, preparation, words, unread)
        names, may_mean = [*names, *found], may_mean or doubt
    canned = not CANS.isdisjoint(re.findall(r"\w+", unit))
    return ask._replace(name=bases[-1] if bases else name, names=tuple(names), may_mean=may_mean, canned=canned)
