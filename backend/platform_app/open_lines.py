"""Which ingredient lines still need a person, and the foods to choose for them. It saves nothing."""
from functools import lru_cache

from platform_app.ingredient_backup import read_line


def of_recipes(documents):
    """Each recipe, given as its ID and document, with its lines that need attention. Those without any are left out."""
    found = ({"id": identity, "title": document["title"], "lines": [
        {"id": line["id"], "text": line["text"], "foods": foods}
        for line in document.get("ingredients", []) if (foods := _open(line)) is not None]} for identity, document in documents)
    return [recipe for recipe in found if recipe["lines"]]


def _open(line):
    """The choices of a line without a food, or None if it needs nothing. Without any, a person has to look at the line."""
    reading = line.get("interpretation")
    if line.get("unresolved") or reading and (
            reading.get("needs_review") or reading.get("source_text") not in (None, line["text"])):
        return []
    if not reading:
        return [_named(*each) for each in _read(line["text"])]
    choices = [(choice, *at) for at, choice in _choices(reading["requirements"])]
    foods = [_named(choice["food"], *at) for choice, *at in choices if not choice.get("food_id")]
    return foods if foods or not choices or reading.get("unresolved") else None


def _named(food, requirement, choice):
    return {"food": food, "requirement": requirement, "choice": choice}


def _choices(requirements):
    return [((r, c), choice) for r, requirement in enumerate(requirements) for c, choice in enumerate(requirement["choices"])]


@lru_cache(maxsize=10_000)
def _read(text):
    """What the line names, as `/ingredients/interpret` reads it. Kept, because the list is read on every visit."""
    return tuple((choice["food"], *at) for at, choice in _choices(read_line(text).model_dump()["requirements"]))
