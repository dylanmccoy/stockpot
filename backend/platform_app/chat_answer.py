"""The form in which a chat such as ChatGPT or Claude is asked to write a recipe, and reading it. Pure functions.

An answer is text from outside. It is only read here, never followed. What it says about a page is compared in
chat_comparison.py.
"""
import re
from typing import Annotated, NamedTuple

from pydantic import AfterValidator

from platform_app import card_lines, recipe_facts
from platform_app.text_repair import seen

LONGEST = 100_000  # Characters of an answer, as many as the text of an image.
MOST_LINES = 500
FORM = """Recipe: <name>
Servings: <number>
Total time: <such as 1 hour 10 minutes>
Ingredients
<one ingredient on each line>
Steps
<one step on each line>
End of recipe"""
_BLANKS = tuple(line for line in FORM.splitlines() if line.startswith("<"))

HEADINGS = {"ingredients": "ingredients", "ingredient": "ingredients", "directions": "steps", "instructions": "steps",
            "method": "steps", "steps": "steps", "preparation": "steps"}
_START = re.compile(r"recipe\s*:\s*(.*)", re.I)
_END = "end of recipe"
_FENCE = re.compile(r"(?:```|~~~).*")
_TITLE_MARK = re.compile(r"#{1,6}\s+")
_BULLET = re.compile(r"^[-*•▪◦–]\s+(?:\[[ xX]?\]\s+)?")
_ITALIC = re.compile(r"(?<![\w*])\*(?=[^\s*])([^*]*[^\s*])\*(?![\w*])")
_BOLD = re.compile(r"(?<!_)__(?=[^\s_])([^_]*[^\s_])__(?!_)")
COUNT = re.compile(r"^\d{1,3}[.)]\s+")
# Cheaper than reading a page of 20 MB as an answer.
_MAY_END = re.compile(r"\bend\W+of\W+recipe\b", re.I)
# Characters that change the order in which others show.
_ORDER = re.compile("[\u202a-\u202e\u2066-\u2069\u200e\u200f]")


def acceptable(text):
    """The checks of an answer before anything reads it."""
    if not text.strip():
        raise ValueError("Paste the answer of the chat first.")
    if len(text) > LONGEST:
        raise ValueError(f"This answer has more than {LONGEST:,} characters. Paste only the recipe.")
    return text


ChatAnswer = Annotated[str, AfterValidator(acceptable)]


class NoRecipe(ValueError):
    """The text holds no ingredient and no step."""


class TooMany(ValueError):
    """More ingredients or steps than a recipe can have."""


class Row(NamedTuple):
    place: int  # The line of the text it stands in.
    text: str
    leads: bool = False  # Whether its colon says that it names the lines below it.
    dressed: bool = False  # Whether its signs, or a colon in a list, may say so. A chat writes foods in bold too.


class Answer(NamedTuple):
    title: str
    facts: dict  # Servings and total time, as in a document.
    fact_places: dict  # By the place of the line: its field and value.
    ingredients: list
    steps: list
    ignored: list  # The places of the lines in the recipe that were read as nothing.


def _unmarked(line):
    """A line without the signs with which a chat dresses it, and whether they make it a title."""
    text = " ".join(_ORDER.sub("", seen("".join(char if ord(char) >= 32 else " " for char in line))).split())
    marked = _TITLE_MARK.match(text)
    text = _BULLET.sub("", text[marked.end():] if marked else text)
    bold = re.fullmatch(r"\*\*[^*]+\*\*:?", text)
    text = _BOLD.sub(r"\1", text.replace("**", ""))
    return _ITALIC.sub(r"\1", text).strip().strip("`").strip(), bool(marked or bold)


def heading(text):
    return HEADINGS.get(text.casefold().strip(" :"))


def is_form(lines):
    """Whether these lines hold a recipe in the whole form."""
    if not any(_MAY_END.search(line) for line in lines):
        return False
    plain = [_unmarked(line)[0] for line in lines]
    first = next((n for n, text in enumerate(plain) if heading(text)), len(plain))
    start = next((n for n in range(first, -1, -1) if n < len(plain) and _START.fullmatch(plain[n])), None)
    if start is None or first == len(plain):
        return False
    return any(_is_end(text) for text in plain[first:])


def _is_end(text):
    return text.casefold().strip(" .:-") == _END


def read(lines):
    """The recipe in the lines of an answer. What stands before and after it, code fences and signs are no lines."""
    plain = [_unmarked(line) for line in lines]
    fences = [bool(_FENCE.fullmatch(line.strip())) for line in lines]
    first = next((n for n, (text, _) in enumerate(plain) if heading(text)), None)
    if first is None:
        raise NoRecipe
    start = next((n for n in range(first, -1, -1) if _START.fullmatch(plain[n][0])), None)
    named = start is not None and _START.fullmatch(plain[start][0])
    title = named[1].strip() if named else ""
    rows: dict[str, list] = {"ingredients": [], "steps": []}
    facts, ignored, field = {}, [], None
    in_block = any(fences[:start if start is not None else first])
    if len(title) > 300:
        ignored.append(start)
        title = ""
    for place in range(first if start is None else start + 1, len(lines)):
        text, marked = plain[place]
        if fences[place]:
            if in_block and rows["steps"]:
                break  # The end of the block that the recipe stands in.
            continue
        if _is_end(text):
            break
        if text in _BLANKS:  # The request itself was pasted.
            continue
        if not re.search(r"\w", text):
            if text:
                ignored.append(place)
            continue
        if found := heading(text):
            field = found
        elif fact := recipe_facts.in_line(text):
            facts[place] = fact
        elif field is None:
            ignored.append(place)
        else:
            text = COUNT.sub("", text) or text
            colon = text.endswith(":")
            leads = colon and not _BULLET.match(lines[place].strip())
            rows[field] += [Row(place, part, leads, marked or colon) for part in card_lines.fitting(text)]
    if not rows["ingredients"] and not rows["steps"]:
        raise NoRecipe
    if any(len(each) > MOST_LINES for each in rows.values()):
        raise TooMany(f"This answer has more than {MOST_LINES} ingredients or steps. Paste only the recipe.")
    agreed, apart = recipe_facts.agreed_lines(facts)
    return Answer(title, agreed, facts, rows["ingredients"], rows["steps"], sorted([*ignored, *apart]))


def in_form(answer, lines):
    """The recipe of an answer in the form that was asked for. Lines that were read as nothing stay, so that a person
    sees what is not in the recipe."""
    facts = answer.facts
    return "\n".join([
        f"Recipe: {answer.title}".strip(),
        *([f"Servings: {facts['servings']}"] if "servings" in facts else []),
        *([f"Total time: {facts['total_minutes']} minutes"] if "total_minutes" in facts else []),
        *(text for place in answer.ignored if re.search(r"\w", text := _unmarked(lines[place])[0])),
        "Ingredients", *(row.text for row in answer.ingredients), "Steps", *(row.text for row in answer.steps), "End of recipe"])
