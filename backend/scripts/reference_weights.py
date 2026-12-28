"""What a cup, a spoon or a piece of a food weighs, from USDA. The app reads the table in `platform_app/typical_weights.py`.

`fetch` downloads the USDA file. `suggest` lists the USDA foods with a similar name, for a person to choose from.
`check` compares the reviewed table with the file. Only `fetch` uses the network.
"""

import argparse
from collections.abc import Iterator
import csv
from fractions import Fraction
from functools import cache
import hashlib
from http.client import HTTPException
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from typing import NamedTuple
from urllib.request import urlopen
import zipfile

from platform_app.catalog_values import key, same_but_for_number
from platform_app import typical_weights
from platform_app.database import FEATURES

REPOSITORY = Path(__file__).resolve().parents[2]
TABLE = typical_weights.TABLE
# The last release of SR Legacy. Another file is a reviewed change, with every row checked again.
SOURCE = {
    "name": "USDA FoodData Central, SR Legacy",
    "file": "FoodData_Central_sr_legacy_food_csv_2018-04.zip",
    "date": "2018-04",
    "sha256": "b80817294b8850530aaedf2e515c02593b1824f763a0ff356e5c2081643e6fd0",
}
URL = "https://fdc.nal.usda.gov/fdc-datasets/" + SOURCE["file"]
SIZE = 6_074_592
FETCH = "uv run python -m scripts.reference_weights fetch"
# Words of a USDA name that say in what state the food was weighed.
STATES = ("raw", "fresh", "dry", "dried", "uncooked", "unprepared", "cooked", "boiled", "baked", "roasted", "toasted",
          "sauteed", "canned", "drained", "frozen", "refrigerated", "dehydrated", "prepared", "whipped")
SHOWN = 12


class Refused(Exception):
    """One sentence that says why a command stopped."""


class Portion(NamedTuple):
    amount: Fraction
    measure: str
    grams: Fraction


class UsdaFood(NamedTuple):
    name: str
    category: str
    portions: list[Portion]


class Download(NamedTuple):
    """One file from the web, pinned by its SHA-256. It stays outside the repository, once for all worktrees."""
    what: str
    url: str
    size: int
    sha256: str
    file: str
    variable: str  # Names another folder than this one, below ~/.cache/stockpot.
    default: str
    command: str

    def folder(self) -> Path:
        named = os.environ.get(self.variable)
        try:
            return Path(named).expanduser() if named else Path.home() / ".cache/stockpot" / self.default
        except RuntimeError as error:
            raise Refused(f"The folder {named} in {self.variable} names no home folder.") from error

    def fetch(self) -> None:
        folder = self.folder()
        refuse_repository(folder, self.variable)
        target = folder / self.file
        if target.is_file() and digest(target.read_bytes()) == self.sha256:
            print(f"{target} is already there.")
            return
        try:
            with urlopen(self.url, timeout=60) as response:
                data = response.read(self.size + 1)  # A longer file is another one, so the rest of it is not needed.
        except (OSError, HTTPException) as error:
            raise Refused(f"The {self.what} could not be downloaded ({error}).") from error
        if len(data) < self.size:
            raise Refused("The download was cut off, so nothing was saved.")
        if digest(data) != self.sha256:
            raise Refused(f"The file at {self.url} has another SHA-256 than the reviewed one, so nothing was saved.")
        try:
            folder.mkdir(parents=True, exist_ok=True)
            # Written under another name first, so a crash leaves no half file under the real one.
            with tempfile.NamedTemporaryFile(dir=folder, delete=False) as part:
                part.write(data)
            os.replace(part.name, target)
        except OSError as error:
            raise Refused(f"The {self.what} could not be saved ({error}).") from error
        print(f"Saved {target}.")

    def read(self) -> bytes:
        """The checked bytes, so nothing else can be read by mistake."""
        path = self.folder() / self.file
        data = path.read_bytes() if path.is_file() else b""
        if digest(data) != self.sha256:
            raise Refused(f"There is no complete {self.what} in {path.parent}, so run `{self.command}` first.")
        return data


def usda_download() -> Download:
    return Download("USDA file", URL, SIZE, SOURCE["sha256"], SOURCE["file"], "STOCKPOT_USDA", "usda/sr-legacy-2018-04",
                    FETCH)


def git_folder(checkout: Path) -> Path | None:
    """The Git folder that a checkout and all its worktrees share, or None outside one."""
    entry = checkout / ".git"
    if entry.is_dir():
        return entry.resolve()
    if not entry.is_file():
        return None
    own = checkout / entry.read_text(encoding="utf-8").removeprefix("gitdir:").strip()
    shared = own / "commondir"
    return (own / shared.read_text(encoding="utf-8").strip() if shared.is_file() else own).resolve()


def refuse_repository(folder: Path, variable: str) -> None:
    ours = git_folder(REPOSITORY)
    for parent in (folder.resolve(), *folder.resolve().parents):
        if parent == REPOSITORY or (ours and (parent == ours or git_folder(parent) == ours)):
            raise Refused(f"{folder} is inside the repository, so name a folder outside it in {variable}.")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_usda() -> dict[str, UsdaFood]:
    """The USDA foods by number, read from the checked file without unpacking it on disk."""
    with zipfile.ZipFile(io.BytesIO(usda_download().read())) as archive:
        def rows(table: str) -> Iterator[dict[str, str]]:
            name = next(name for name in archive.namelist() if name.endswith(f"/{table}.csv"))
            with archive.open(name) as raw:
                yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))

        categories = {row["id"]: row["description"] for row in rows("food_category")}
        foods = {row["fdc_id"]: UsdaFood(row["description"], categories.get(row["food_category_id"], ""), [])
                 for row in rows("food")}
        for row in rows("food_portion"):
            amount = Fraction(row["amount"])
            if amount:  # USDA has a few weights for 0 of something.
                foods[row["fdc_id"]].portions.append(Portion(amount, row["modifier"], Fraction(row["gram_weight"])))
    return foods


def starter_foods() -> dict[str, list[str]]:
    """Each food that every installation starts with, by ID, with its own name first. Reads no database."""
    seeds = [seed for feature in FEATURES for seed in feature.seeds]
    foods = {str(values[0]): [str(values[1])] for sql, values in seeds if "INSERT INTO foods(" in sql}
    for sql, values in seeds:
        if "INSERT INTO food_aliases(" in sql:
            foods[str(values[1])].append(str(values[2]))
    return foods


def words(name: str) -> list[str]:
    return re.findall(r"[^\W\d_]+", key(name).replace("'", "").replace("’", ""))


def text(value: Fraction) -> str:
    return f"{float(value):g}"


def described(foods: dict[str, UsdaFood], number: str) -> str:
    food = foods[number]
    named = words(food.name)
    states = ", ".join(state for state in STATES if state in named) or "state not given"
    weights = [f"{text(each.amount)} {each.measure} {text(each.grams)} g" for each in food.portions]
    return " · ".join([number, food.name, states, *(weights or ["no weights"])])


def suggest(asked: str | None) -> int:
    usda = read_usda()
    starters = starter_foods()
    if asked:
        starters = {food: names for food, names in starters.items()
                    if food.removeprefix("food:") == asked.removeprefix("food:") or key(asked) in map(key, names)}
        if not starters:
            raise Refused(f"No starter food is called {asked}.")
    print_source()
    index: dict[str, set[str]] = {}
    for number, food in usda.items():
        for word in words(food.name):
            index.setdefault(word, set()).add(number)

    @cache
    def having(word: str) -> set[str]:
        return set().union(*(numbers for other, numbers in index.items() if same_but_for_number(word, other)))

    for food, names in starters.items():
        print(f"\n{food} · {names[0]}")
        similar = set().union(*(set.intersection(*map(having, words(name))) for name in names))
        # USDA names start with the food itself. A long name is mostly a dish or a brand.
        own = [word for name in names for word in words(name)]

        def rank(number: str) -> tuple[bool, int, str, str]:
            named = words(usda[number].name.removeprefix("Spices, "))
            return not any(same_but_for_number(named[0], word) for word in own), len(named), usda[number].name, number

        ranked = sorted(similar, key=rank)
        for number in ranked if asked else ranked[:SHOWN]:
            print("  " + described(usda, number))
        if not ranked:
            print("  Nothing similar")
        elif len(ranked) > SHOWN and not asked:
            print(f"  {len(ranked) - SHOWN} more with `suggest {food.removeprefix('food:')}`")
    return 0


def difference(row: dict[str, str], usda: dict[str, UsdaFood]) -> str | None:
    food = usda.get(row["fdc_id"])
    if not food:
        return f"USDA has no food {row['fdc_id']}"
    if food.name != row["usda_food"]:
        return f"USDA calls {row['fdc_id']} “{food.name}”, the table “{row['usda_food']}”"
    measure = f"{row['usda_amount']} {row['usda_measure']}"
    weights = {each.grams / each.amount for each in food.portions
               if (each.amount, each.measure) == (Fraction(row["usda_amount"]), row["usda_measure"])}
    if not weights:
        return f"USDA gives no weight for {measure}"
    ours = Fraction(row["grams"]) / Fraction(row["amount"])
    if weights != {ours}:
        theirs = " or ".join(sorted(map(text, weights)))
        return f"for 1 {row['unit']} USDA gives {theirs} g, the table {text(ours)} g"
    return None


def check() -> int:
    usda = read_usda()
    print_source()
    table = json.loads(TABLE.read_text(encoding="utf-8"))
    problems = [] if table["source"] == SOURCE else ["The top of the table names another file"]
    for row in table["weights"]:
        problem = difference(row, usda)
        if problem:
            measured = " ".join(filter(None, (row["state"], row["preparation"], row["unit"])))
            problems.append(f"{row['food_id']} · {measured} · {problem}")
    print("\n".join(problems) or f"All {len(table['weights'])} rows agree with the file.")
    return 1 if problems else 0


def print_source() -> None:
    print(" · ".join([SOURCE["name"], SOURCE["file"], SOURCE["date"], "SHA-256 " + SOURCE["sha256"]]))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="reference_weights", description=(__doc__ or "").split("\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("fetch", help="Download the USDA file once.")
    listing = commands.add_parser("suggest", help="List the USDA foods with a similar name.")
    listing.add_argument("food", nargs="?", help="One starter food, by ID or name, with every similar USDA food.")
    commands.add_parser("check", help="Compare the reviewed table with the USDA file.")
    args = parser.parse_args(argv)
    try:
        if args.command == "fetch":
            usda_download().fetch()
            return 0
        return suggest(args.food) if args.command == "suggest" else check()
    except Refused as refusal:
        print(refusal)
        return 1


if __name__ == "__main__":
    sys.exit(main())
