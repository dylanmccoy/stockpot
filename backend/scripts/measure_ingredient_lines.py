"""Compare how the rules read 75,678 real ingredient lines with the labels that people and programs gave their words.

    uv run python -m scripts.measure_ingredient_lines fetch
    uv run python -m scripts.measure_ingredient_lines run [--show differs]
    uv run python -m scripts.measure_ingredient_lines compare <before.json> <after.json> [--show differs]

Read "Real ingredient lines" in docs/platform/testing.md first: a difference is not an error of the rules.
The lines come from recipe sites. They stay outside the repository, and text from one prints only with --show.
"""

import argparse
from collections import Counter
from collections.abc import Iterator
from contextlib import closing
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
import random
import re
import sqlite3
import sys
import time
from typing import NamedTuple
import unicodedata

from platform_app import ingredient_backup, ingredient_parser
from platform_app.ingredient_models import Amount, Choice, Interpretation
from scripts import measure_imports
from scripts.reference_weights import Download, Refused, refuse_repository

COMMAND = "uv run python -m scripts.measure_ingredient_lines"
# Another commit is a reviewed change with new numbers.
COMMIT = "89468497054b6f31bb836aba70ced71bf187d67f"
DATA = Download(
    what="file of ingredient lines",
    url=f"https://raw.githubusercontent.com/strangetom/ingredient-parser/{COMMIT}/train/data/training.sqlite3",
    size=18_661_376, sha256="6f2b4b80def5b78ce2e99c7f8016582ce7be79bd3d0ba967b580c9933267bc0c",
    file="training.sqlite3", variable="STOCKPOT_LINES", default=f"ingredient-lines/{COMMIT}", command=f"{COMMAND} fetch")
BIAS = ("The ingredient-parser library was trained on these lines, so its own score on them would say nothing. "
        "The labels have mistakes too, so a line that differs is not always one that the rules read wrong.")
UNSEEN = ("Not compared at all: how a food is prepared, its size, “about”, “optional”, and lines where the labels name "
          "several foods or amounts. A change to those shows nowhere here.")
# Raise this with every change to how a line gets its group. `compare` refuses reports that were scored in two ways.
SCORING = 1
SHOWN = 20

GROUPS = {"same": "Same", "unsure": "Unsure", "differs": "Differs", "not-compared": "Not compared"}
# Why a line is unsure, and in what a line differs. The second kind can have several for one line.
REASONS = {"nothing-read": "No requirement", "left-over": "Words left over", "amount-in-name": "An amount left in the name"}
DIFFERENCES = {"number": "Number", "unit": "Unit", "extra-words": "Food, only extra words kept", "food": "Food, otherwise",
               "choice": "Another choice, requirement, measure or package"}
PARTS = {"all": "All lines", "open": "Lines to work with", "apart": "Lines kept apart"}

# The script has its own words for numbers and units. With those of the parser, a fault in them would score as right.
NUMBERS = {word: Fraction(number) for number, word in enumerate(
    "one two three four five six seven eight nine ten eleven twelve".split(), 1)}
NUMBERS |= {"a": Fraction(1), "an": Fraction(1), "half": Fraction(1, 2), "quarter": Fraction(1, 4), "dozen": Fraction(12)}
UNITS = {word: unit for unit, words in {
    "tsp": "tsp teaspoon", "tbsp": "tbsp tbs tb tablespoon", "cup": "cup c", "fl oz": "fl_oz floz fluid_ounce fluid_oz fl_ounce",
    "g": "g gr gram gramme", "kg": "kg kilo kilogram", "mg": "mg milligram", "ml": "ml milliliter millilitre",
    "l": "l liter litre", "oz": "oz ounce", "lb": "lb pound", "pint": "pint pt", "quart": "quart qt",
    "gallon": "gallon gal", "package": "package pkg", "dessertspoon": "dessertspoon dessert_spoon",
}.items() for word in words.split()}
# Words that the labels count to a unit, as in "large clove" or "heaping tbsp".
DESCRIBING = frozenset("small medium large big sm md lg medium-size medium-sized good generous heaping heaped rounded level "
                       "scant thin thick".split())


# The lowest and the highest number, or wording that is no single number, or None without any.
Number = tuple[Fraction, Fraction] | str | None


class Line(NamedTuple):
    """How one line scored. This is all that a report says about it."""
    source: str
    apart: bool
    read: bool  # The rules found a requirement and left nothing unresolved.
    group: str
    details: list[str]


class Labelled(NamedTuple):
    id: int
    source: str
    text: str
    words: list[tuple[str, str]]  # Each word with its label.


# The two sides, in one form

def singular(word: str) -> str:
    """The same letters for one food and for several. It is no real word: "clove" and "cloves" both give "clof"."""
    word = re.sub(r"(?:es|e|(?<!s)s)$", "", word)
    return re.sub("v$", "f", re.sub("i$", "y", word))


def food_words(text: str) -> list[str]:
    return [singular(word) for word in re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).casefold())]


def unit_name(text: str) -> str:
    if text in ("T", "t"):  # The one unit that needs its capital.
        return "tbsp" if text == "T" else "tsp"
    words = [word for word in text.casefold().replace(".", "").split() if word not in DESCRIBING]
    known = [unit for form in ("_".join(words), "_".join(words).removesuffix("s")) if (unit := UNITS.get(form))]
    return known[0] if known else " ".join(map(singular, words))


def number(token: str) -> Number:
    """The lowest and highest number of a token such as `1#1$2` or `2-3`. One that is no number, as in "few", stays text."""
    ends = []
    for end in token.casefold().removesuffix("x").split("-"):
        written = re.fullmatch(r"(\d*)#(\d+)\$(\d*[1-9]\d*)", end)
        if written:
            ends.append(int(written[1] or 0) + Fraction(int(written[2]), int(written[3])))
        elif end in NUMBERS or re.fullmatch(r"\d+(?:\.\d+)?", end):
            ends.append(NUMBERS.get(end) or Fraction(end))
    if len(ends) != token.count("-") + 1 or len(ends) > 2:
        return token
    return ends[0], ends[-1]


def measured(amount: Number, unit: str) -> tuple[Number, str]:
    """An amount as its number and unit. A dozen is twelve, whether it is written as a number or as a unit."""
    if unit == "dozen" and isinstance(amount, tuple):
        return (amount[0] * 12, amount[1] * 12), ""
    return amount, unit


def labelled_amount(words: list[tuple[str, str]]) -> tuple[Number, str]:
    written = [word for word, label in words if label == "QTY"]
    unit = unit_name(" ".join(word for word, label in words if label == "UNIT"))
    # "Pinch of moon salt" is one pinch.
    return measured(number(written[0]) if written else number("one") if unit else None, unit)


def read_amount(amount: Amount) -> tuple[Number, str]:
    if amount.kind != "measured":
        return None, ""
    if amount.sum:
        return "a sum", ""
    return measured((Fraction(amount.value or amount.min or 0), Fraction(amount.value or amount.max or 0)),
                    unit_name(amount.unit or ""))


# The score

def kept_apart(text: str) -> bool:
    """One line in five, whatever its source, that nobody looks at while changing the rules."""
    return int.from_bytes(hashlib.sha256(text.encode()).digest()) % 5 == 0


def comparable(words: list[tuple[str, str]]) -> bool:
    """Whether the labels name one food and at most one amount. With more, they do not say which belongs to which."""
    labels = Counter(label for _, label in words)
    return labels["QTY"] < 2 and labels["B_NAME_TOK"] < 2 and not labels.keys() & {"NAME_SEP", "NAME_VAR", "OTHER"}


def other_measures(choice: Choice) -> list[Amount]:
    """What the rules read beside the amount, such as the size of a package. One labelled number says nothing of it."""
    return [*filter(None, (choice.package, choice.per_item)), *(second.amount for second in choice.equivalents),
            *choice.additional]


def differences(words: list[tuple[str, str]], reading: Interpretation) -> list[str]:
    choices = [choice for requirement in reading.requirements for choice in requirement.choices]
    choice = choices[0]
    found = []
    (their_number, their_unit), (our_number, our_unit) = labelled_amount(words), read_amount(choice.amount)
    if their_number != our_number:
        found.append("number")
    if their_unit != our_unit:
        found.append("unit")
    theirs = food_words(" ".join(word for word, label in words if label in ("B_NAME_TOK", "I_NAME_TOK", "NAME_MOD")))
    ours = food_words(choice.food)
    if theirs != ours:
        rest = iter(ours)
        found.append("extra-words" if all(word in rest for word in theirs) else "food")
    if len(choices) > 1 or other_measures(choice):
        found.append("choice")
    return found


def score(line: Labelled, reading: Interpretation) -> Line:
    read = bool(reading.requirements) and not reading.unresolved
    if not comparable(line.words):
        group, details = "not-compared", []
    elif ingredient_backup.left_unread(reading):
        group = "unsure"
        details = ["nothing-read" if not reading.requirements else "left-over" if reading.unresolved else "amount-in-name"]
    else:
        details = differences(line.words, reading)
        group = "differs" if details else "same"
    return Line(line.source, kept_apart(line.text), read, group, details)


# The file

def checked_folder() -> Path:
    folder = DATA.folder()
    for place in (folder, folder / "reports"):  # Either can be a link into a repository.
        refuse_repository(place, DATA.variable)
    return folder


def labelled_lines() -> Iterator[Labelled]:
    """Each different line once, under its lowest ID."""
    checked_folder()
    with closing(sqlite3.connect(":memory:")) as db:
        # The bytes that were checked are the ones that are read, and SQLite never opens the file.
        db.deserialize(DATA.read())
        # With min(), SQLite takes the other columns from the row that has it.
        for row, source, text, tokens, labels in db.execute(
                "SELECT min(id), source, sentence, tokens, labels FROM en GROUP BY sentence ORDER BY 1"):
            yield Labelled(row, source, text, list(zip(json.loads(tokens), json.loads(labels), strict=True)))


def interpret(line: Labelled) -> Interpretation:
    try:
        return ingredient_parser.interpret(line.text)
    except Exception as error:  # Its message can quote the line.
        raise Refused(f"The rules stopped at line {line.id} with {type(error).__name__}, so nothing was scored.") from None


# The report

def our_code() -> dict:
    try:
        return measure_imports.our_code()
    except measure_imports.Refused:
        here = Path(__file__).resolve().parents[1]
        raise Refused(f"The rules came from another folder, so run `{COMMAND} run` in {here}.") from None


def counted(lines: dict[str, Line]) -> dict:
    """For each part, the lines in each group by source, and why they are there."""
    counts = {}
    for part in PARTS:
        chosen = [line for line in lines.values() if part == "all" or line.apart == (part == "apart")]
        counts[part] = {
            "lines": len(chosen), "read": sum(line.read for line in chosen),
            "groups": {group: sum(line.group == group for line in chosen) for group in GROUPS},
            "details": {detail: sum(detail in line.details for line in chosen) for detail in (*REASONS, *DIFFERENCES)},
            "sources": {source: {group: sum(line.source == source and line.group == group for line in chosen)
                                 for group in GROUPS} for source in sorted({line.source for line in chosen})}}
    return counts


def conditions(report: dict) -> str:
    return (f"{report['rules']} at {measure_imports.importer_name(report['code'])} · lines {report['data']['commit'][:12]} · "
            f"scoring {report['scoring']}")


def table(counts: dict) -> str:
    rows = [("", *GROUPS.values(), "Lines")]
    for part, title in PARTS.items():
        for name, groups in ((title, counts[part]["groups"]), *counts[part]["sources"].items()):
            total = sum(groups.values())
            rows.append((name if name == title else f"  {name}",
                         *(f"{count:,}" + (f" ({count / total:.0%})" if total else "") for count in groups.values()),
                         f"{total:,}"))
    rows.append(("", *PARTS.values(), ""))
    for title, details in (("Unsure", REASONS), ("Differs in (a line can count more than once)", DIFFERENCES)):
        rows.append((title, "", "", "", ""))
        rows += [(f"  {name}", *(f"{counts[part]['details'][detail]:,}" for part in PARTS), "")
                 for detail, name in details.items()]
    rows.append(("A requirement and nothing unresolved", *(f"{counts[part]['read']:,}" for part in PARTS), ""))
    width = max(len(row[0]) for row in rows)
    return "\n".join((f"{row[0]:<{width}}" + "".join(f"  {cell:>18}" for cell in row[1:])).rstrip() for row in rows)


def run() -> Path:
    started = time.monotonic()
    code = our_code()
    lines = {str(line.id): score(line, interpret(line)) for line in labelled_lines()}
    report = {"scoring": SCORING, "about": BIAS, "code": code, "rules": ingredient_parser.VERSION,
              "data": {"commit": COMMIT, "sha256": DATA.sha256}, "counts": counted(lines), "lines": lines}
    # Whatever sets two runs apart is in the name, so the one before is still there to compare with.
    name = "-".join([code["commit"][:12], *([f"changed-{code['digest'][:8]}"] if code["changed"] else []),
                     f"scoring-{SCORING}"])
    path = checked_folder() / "reports" / f"{name}.json"
    path.parent.mkdir(exist_ok=True)
    part = path.with_suffix(f".{os.getpid()}.part")
    part.write_text(json.dumps(report) + "\n", encoding="utf-8")
    part.replace(path)
    print(f"{conditions(report)}\n{BIAS}\n{UNSEEN}\n\n{table(report['counts'])}\n")
    print(f"{len(lines):,} lines in {time.monotonic() - started:.0f} s. Saved as {path}")
    return path


def show(wanted: str, *, among: set[str] | None = None) -> None:
    """Up to 20 lines of one group or difference, read now and saved nowhere. Lines kept apart stay unseen."""
    found = []
    for line in labelled_lines():
        if kept_apart(line.text) or among is not None and str(line.id) not in among:
            continue
        reading = interpret(line)
        scored = score(line, reading)
        if among is not None or wanted in (scored.group, *scored.details):
            found.append((line, reading, scored))
    picked = random.Random(wanted).sample(found, min(SHOWN, len(found)))
    print(f"\n{len(picked)} of {len(found):,} lines, without those kept apart · now read by "
          f"{ingredient_parser.VERSION}. Keep them out of Git, pull requests and messages.")
    for line, reading, scored in picked:
        read = [" or ".join(map(said, need.choices)) for need in reading.requirements]
        print("\n" + printable(" · ".join([str(line.id), line.source, GROUPS[scored.group], *scored.details])))
        print(printable(f"  Line    · {line.text}"))
        print(printable("  Labels  · " + " ".join(f"{word}/{label}" for word, label in line.words)))
        print(printable("  Reading · " + (" and ".join(read) or "nothing")
                        + (f" · left over: {', '.join(reading.unresolved)}" if reading.unresolved else "")))


def said(choice: Choice) -> str:
    amounts = []
    for amount in (choice.amount, *other_measures(choice)):
        terms = [" ".join(filter(None, (term.value or f"{term.min}-{term.max}", term.unit)))
                 for term in amount.sum or [amount] if term.kind == "measured"]
        amounts.append(" + ".join(terms) or amount.kind)
    return f"[{', '.join(amounts)}] {choice.food}"


def printable(text: str) -> str:
    return "".join(char if char.isprintable() else repr(char)[1:-1] for char in text)


def saved(path: Path) -> dict:
    """What a report was made from, and its lines."""
    try:
        report = json.loads(path.read_bytes())
        if report["scoring"] != SCORING:
            raise Refused(f"{path} was scored in another way, so make it again with `{COMMAND} run` of this version.")
        if report["data"]["sha256"] != DATA.sha256:
            raise Refused(f"{path} is about other lines, so make it again with `{COMMAND} run`.")
        lines = {name: Line(*line) for name, line in report["lines"].items()}
        if any(line.group not in GROUPS for line in lines.values()):
            raise ValueError("Another group")
        return {"about": conditions(report), "lines": lines}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        raise Refused(f"{path} is not a saved report, so make one with `{COMMAND} run`.") from None


def compare(first: Path, second: Path, wanted: str | None) -> None:
    before, after = saved(first), saved(second)
    if before["lines"].keys() != after["lines"].keys():
        raise Refused(f"The two reports are about different lines, so make both again with `{COMMAND} run`.")
    print(f"Before · {before['about']}\nAfter  · {after['about']}\n{BIAS}\n{UNSEEN}")
    moved: dict[tuple[bool, str], list[str]] = {}
    reached = set()
    for name, new in after["lines"].items():
        old = before["lines"][name]
        if old.group != new.group:
            title = f"{GROUPS[old.group]} → {GROUPS[new.group]}"
        elif old.details != new.details:
            title = f"Still {GROUPS[new.group]} · {', '.join(old.details)} → {', '.join(new.details)}"
        else:
            continue
        moved.setdefault((new.apart, title), []).append(name)
        if wanted in {new.group, *new.details} - {old.group, *old.details}:
            reached.add(name)
    for (apart, title), names in sorted(moved.items()):
        print(f"\n{title}{' · kept apart' if apart else ''} · {len(names):,}\n  {' '.join(names)}")
    if not moved:
        print("\nNo line changed its group, why it is unsure or what it differs in.")
    if wanted:
        show(wanted, among=reached)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog=COMMAND, description="Compare the ingredient rules with 75,678 labelled lines")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("fetch", help="download the lines, 19 MB, once for all worktrees")
    run_command = commands.add_parser("run", help="score every line offline and save a report")
    compare_command = commands.add_parser("compare", help="name the lines that changed group")
    compare_command.add_argument("before", type=Path)
    compare_command.add_argument("after", type=Path)
    wanted = [*GROUPS, *REASONS, *DIFFERENCES]
    run_command.add_argument("--show", choices=wanted, help="only print up to 20 lines of this group or difference")
    compare_command.add_argument("--show", choices=wanted, help="also print up to 20 lines that changed to this")
    options = parser.parse_args(argv)
    try:
        if options.command == "fetch":
            checked_folder()
            DATA.fetch()
        elif options.command == "compare":
            compare(options.before, options.after, options.show)
        elif options.show:
            show(options.show)
        else:
            run()
    except Refused as refusal:
        print(refusal, file=sys.stderr)
        return 1
    except OSError as error:
        print(f"`{COMMAND} {options.command}` stopped: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
