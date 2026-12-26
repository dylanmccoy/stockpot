"""What a recipe line asks for: the names to look its food up by, read from the words around the name.

A name alone is not always enough. "1 pepper" is a vegetable and "1 tsp pepper" a spice, a can of tomatoes is
not fresh ones, and "oregano, dried" is not the fresh herb. Only wording that proves a food names one. Where it
proves none, as "apple" in "apple or orange juice", there is no name to look up, and a person picks.
"""
import re
from typing import NamedTuple

from platform_app.catalog_values import key
from platform_app.ingredient_models import needs_in
from platform_app.ingredient_parser import A_LENGTH, HOW, INFORMAL, NUMBER, PREPS, SO_MUCH
from platform_app.units import unit_info


class Name(NamedTuple):
    text: str
    own: bool = False  # Counts only for a food that the household named so itself.
    kept: bool = False  # Counts only for a food that is sold in jars, not for a fresh one.
    piece: str = ""  # What it is counted in or cut to, so it does not count for a ground spice, nor "lime leaves" for a lime.
    fresh: bool = False  # Said to be fresh, so it does not count for a food from the cupboard, as Breadcrumbs are.


class Asked(NamedTuple):
    """What one choice of a line asks for."""
    wanted: str  # The whole wording of the food, as the reader left it.
    name: str  # The wording without a container or a measure, and with what a comma says about it.
    form: str | None
    names: tuple[Name, ...]  # The first one that a food has counts.
    may_mean: tuple[str, ...] = ()  # Without a name: what it could be. It is proven only when all are one food.
    canned: bool = False
    unless: tuple[str, ...] = ()  # It may be one of these instead, if there is such a food.
    drained: bool = False  # It may come from a can, so it is no fresh food that is also sold in one.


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
FORM = re.compile(rf"(?:(?:freshly|finely|coarsely)\s+)?({'|'.join(MADE_INTO)}|dry|frozen|fresh|whole)|very\s+(fresh)")
# Beside "drained" these say no more about a food. "Seeded and drained" tomatoes are fresh ones.
DRAINED = frozenset({"drain", "drained", "rinsed", "well", "and", *PREPS, *HOW, *PREPS.values()})
# Words after a comma that leave the food as it is. Any other word may make it another food, as "white" does in
# "pepper, white" and "gluten-free" in "flour, gluten-free".
SAME_FOOD = frozenset(
    "beaten broken brushed butterflied chilled chopped cleaned cooked cooled cored crumbled crushed cubed cut deboned deveined "
    "diced divided drained grated halved hulled husked julienned juiced mashed melted minced packed patted peeled picked pitted "
    "pounded pressed quartered rinsed scrubbed seeded separated scalded shaved shelled shredded shucked sifted sliced smashed snipped "
    "soaked softened split squeezed stemmed strained thawed tied toasted torn trimmed warmed washed whisked zested unpeeled undrained "
    "finely freshly coarsely roughly thinly thickly lightly gently well very firmly loosely diagonally crosswise lengthwise "
    "small medium large big thick thin ripe firm raw organic whole fresh frozen dry cold cool chilled warm lukewarm boiling "
    "room temperature optional more extra removed reserved discarded only any shape size color kind and in half halves "
    "if needed necessary frozen possible desired bone-in skin-on boneless skinless flat-leaf skin skins bone bones stem stems leaf leaves seeds ribs membranes tail tails tops ends "
    "zest juice juices liquid with their its on off left inch inches pieces chunks slices strips cubes".split())
# What follows one of these says what to do with the food, as in "cut into coins" or "plus more for dusting".
AND_SO_ON = {"for", "into", "until", "to", "at", "about", "as", "plus", "then"}
# These need one of the others beside them. "Seeds removed" leaves cumin as it is, but "cumin, seeds" is another food,
# and so is "beef stock, cubes".
PARTS = {"seed", "seeds", "split", "juice", "juices", "zest", "cubes"}
WHAT_BECOMES_OF_THEM = {"removed", "discarded", "reserved", "squeezed", "strained", "with", "in", "half", "lengthwise", "cut", "into"}
SIZE = re.compile(r"(?!0)\d[\d./]*(?:%|-inch)?")
SPOONS = {"tsp", "tbsp", "pinch", "pinches", *INFORMAL}  # "A dash of pepper" is the spice too.
# With one of these it is often another food: "lime leaves" are no limes, and "rice sheets" no rice.
PARTS_OF_A_FOOD = frozenset({"leaf", "pod", "sheet"})
# Only these, a weight or a volume may measure a powder. "A piece of cinnamon" and "1-inch turmeric" are no ground spice.
LOOSE = SPOONS | {"", "unit", "dozen", "bag", "bottle", "box", "can", "carton", "container", "dessertspoon", "envelope", "handful", "jar",
                  "package", "packet", "sachet", "scoop", "tin", "tub", "wineglass"}
BUNCHES = {"bunch", "handful", "sprig", "stalk"}
ITS_PEPPER = re.compile(r"(?:(?:and|freshly|ground|cracked|black)\s+)*pepper(?:\s+to\s+taste)?")  # "Salt, pepper to taste"
CUT_UP = {"dice", "diced", "chop", "chopped", "slice", "sliced", "seeded", "cored"}
MINCED = CUT_UP | {"mince", "minced", "torn"}
# Names that never begin the name of another food, as "apple" begins "apple juice".
COMPLETE = re.compile(r"salt|water|buttermilk|.+ (?:broth|stock|oil|sauce|vinegar|flour|sugar|milk|cream|yogurt|powder)")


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
    requirements = needs_in(reading)
    text = reading.get("source_text")
    if len(requirements) > 1 and (text is None or re.search(r"\beach\b", text, re.I)):
        return ([choice for need in requirements for choice in need["choices"]],
                sum(len(need["choices"]) for need in requirements[:requirement]) + position)
    return requirements[requirement]["choices"], position


def _shares_amount(one, other):
    """Whether two choices have one amount between them. A choice with an amount of its own shares nothing."""
    return one["amount"] == other["amount"] or "unspecified" in (one["amount"]["kind"], other["amount"]["kind"])


def _shared_words(choices, place):
    """What else this name could be when it shares a word with another choice, or () when it stands by itself.

    "Cherry or grape tomatoes" shares the last word, and "dried basil or oregano" the first.
    """
    choice, name = choices[place], key(choices[place]["food"])
    before = [key(other["food"]) for other in choices[:place] if _shares_amount(other, choice)]
    after = [key(other["food"]).split() for other in choices[place + 1:] if _shares_amount(other, choice)]
    forms = [] if ANOTHER_FOOD.search(name) else [found[0] for other in before if (found := ANOTHER_FOOD.match(other))]
    # Nobody offers the same food twice, as "garlic or garlic powder" would. "Half and half" shares no last word.
    longer = [each for words in after if "and" not in words for start in range(1, len(words)) if words[start] != name.split()[-1]
              if (each := f"{name} {' '.join(words[start:])}") not in [" ".join(other) for other in after]]
    # "Almonds or walnut halves": a plural is a whole name.
    whole = COMPLETE.fullmatch(name) or name.endswith("s") and not name.endswith("ss")
    return (*(f"{form} {name}" for form in forms), *([] if whole else longer))


def _shared_first(choices, place):
    """What "cream" could be in "coconut milk or cream": the first words of the choices before it with this name."""
    name = key(choices[place]["food"])
    before = [key(other["food"]).split() for other in choices[:place] if _shares_amount(other, choices[place])]
    return tuple(f"{' '.join(words[:end])} {name}" for words in before for end in range(1, len(words)))


def _same_food(note, counted):
    """Whether words after a comma leave the food as it is. Of a counted one, as in "1 lemon, juice only", a part does."""
    if A_LENGTH.fullmatch(note) or note.startswith("or ") and SO_MUCH.match(note, 3):
        return True
    words = note.split()
    if not counted and not PARTS.isdisjoint(words) and WHAT_BECOMES_OF_THEM.isdisjoint(words):
        return False
    for word in words:
        if word in AND_SO_ON:
            return True
        if word not in SAME_FOOD and not SIZE.fullmatch(word):
            return False
    return True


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
    if name == "coriander" and (unit in BUNCHES or not (MINCED | {"leaf", "leaves", "stems"}).isdisjoint(words)):
        return (Name("cilantro"),), ()  # Nobody chops the ground spice.
    if name == "coriander" and unit not in SPOONS and (unit_info(unit, "us_customary") or ("", ""))[1] == "volume":
        return (), ("coriander", "cilantro")  # Nor does anybody measure it by the cup.
    if name == "cloves" and not MINCED.isdisjoint(words):
        return (), ("ground cloves", "garlic")
    if unit in PARTS_OF_A_FOOD:  # "3 leaves coriander" is cilantro, and "5 pods cardamom" are Cardamom pods.
        return (Name(f"{name} {unit}"), Name(name)), ()
    if unit in ("bottle", "drop"):  # "3 drops mint" is no fresh mint, and "1 bottle orange" no fruit.
        return (Name(name, own=True), Name(name, kept=True)), ()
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
    # The backup reader calls "peeled" a preparation of plum tomatoes. It still names the food here, as when nobody read it.
    done = [re.sub(" or ", " and ", word) for word in preparation if word not in PREPS.values()]  # "Shredded or julienned"
    notes = [key(note) for note in [*(reading.get("unresolved") or []), *done]]
    notes = [note for note in notes if not (name.endswith("salt") and ITS_PEPPER.fullmatch(note))]
    # Words that nothing read may be about any choice of the line.
    alone = len(reading["requirements"]) == len(reading["requirements"][0]["choices"]) == 1
    counted = kind == "measured" and unit in ("", "unit")
    drained = not counted and any(not {"drain", "drained"}.isdisjoint(words := note.split()) and DRAINED.issuperset(words)
                                  for note in [*notes, *map(key, preparation)])
    ask = Asked(wanted, name, choice.get("form_constraint"), (), unless=_shared_first(choices, place), drained=drained)

    said_forms = [form[1] or form[2] for note in notes if (form := FORM.fullmatch(note))]
    # After several foods, "fresh" says it at least of the last one, as in "flour or breadcrumbs, fresh".
    last = (requirement, position) == (len(reading["requirements"]) - 1, len(reading["requirements"][-1]["choices"]) - 1)
    forms = said_forms if alone else ["fresh"] if last and "fresh" in said_forms else []
    said = [note for note in notes if not (alone and FORM.fullmatch(note))
            and not (kind == "unspecified" and CONTAINER_AFTER.fullmatch(note))]
    # What may name another food, as "white" in "pepper, white". Two such words, or two foods they may be about, prove none.
    kinds = [note for note in said if not _same_food(ANOTHER_FOOD.sub("", note), counted)]
    if len(kinds) > 1 or kinds and not alone:
        return ask
    changed = [word for note in said if note not in kinds for word in ANOTHER_FOOD.findall(note)]
    if shared := (*(f"{word} {name}" for word in changed), *_shared_words(choices, place)):
        return ask._replace(may_mean=(name, *shared))
    unread = kind == "unspecified" and any(re.search(r"\d", note) for note in notes)  # "pepper, 1 cup"
    first = choices[0]["amount"]
    first_unit = key(first.get("unit") or "")
    if kind == "unspecified" and alone:
        if held := next(filter(None, map(CONTAINER_AFTER.fullmatch, notes)), None):
            kind, unit = "measured", held[1]
    elif kind == "unspecified" and place and first["kind"] == "measured":
        if first_unit == "jar" or first_unit in BUNCHES or not CANS.isdisjoint(re.findall(r"\w+", first_unit)):
            unit, unread = first_unit, True  # "1 can tuna or salmon"
        elif first.get("unit") or first.get("sum"):
            unread = True
        else:
            kind = "measured"  # "1 onion or pepper"
    if kind == "measured" and not unit and (tin := IN_A_TIN.fullmatch(name)):
        name, unit = tin[1], "tin"
    elif not unit and (shaken := SHAKEN.fullmatch(name)):
        name, kind, unit = shaken[1], "measured", "pinch"

    if not set(forms).isdisjoint(CANNED):
        unit = "can"
    made = " ".join(form for form in forms if form not in CANNED and form != "fresh")
    # "1 cup tomatoes, crushed" is Crushed tomatoes and "1 tsp mustard, seeds" Mustard seeds. "4 tomatoes, crushed" are fresh.
    whole = [each for note in (kinds or ([] if counted else said)) if alone for each in (f"{note} {name}", f"{name} {note}")]
    asked = whole + ([] if kinds else [name])
    bases = [f"{made} {each}".strip() for each in asked]
    plain = ()
    if "fresh" in forms:  # A name without a form already means the fresh food, unless that food is kept in the cupboard.
        plain, bases = bases, [each for base in bases for each in (f"fresh {base}", base)]
    # "Chopped parsley or coriander": what is said of the first may be said of both. "Finely chopped" stays in its name.
    done = [said for other in choices[:place] if _shares_amount(other, choice)
            for said in (other["food"], *(other.get("preparation") or []))]
    words = re.findall(r"\w+", key(" ".join([*preparation, *done, *(notes if alone else [])])))
    # The household's name for what the line says in full, as "diced tomatoes" in "2 cups diced tomatoes".
    state = choice.get("state") or ""
    names = [Name(each, own=True) for each in _prepared(name, preparation[:1]) if "before measuring" in state]
    may_mean = ()
    held = unit or (first_unit if place else "")  # "1 piece ginger or turmeric"
    if not unit and any(map(A_LENGTH.fullmatch, notes)):
        held = "piece"
    piece = "" if held in LOOSE or (unit_info(held, "us_customary") or ("", ""))[1] in ("mass", "volume") else held
    for base in bases:
        found, doubt = _names(base, kind, unit, preparation, words, unread)
        names, may_mean = [*names, *(each._replace(fresh=base in plain, piece="" if each.text.endswith(f" {piece}") else piece) for each in found)], may_mean or doubt
    canned = not CANS.isdisjoint(re.findall(r"\w+", unit))
    return ask._replace(name=bases[-1], names=tuple(names), may_mean=may_mean, canned=canned)
