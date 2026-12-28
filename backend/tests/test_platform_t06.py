"""The reviewed table of what a cup, a spoon or a piece of a food weighs, and the commands around it."""

import csv
from fractions import Fraction as F
import hashlib
import io
from http.client import IncompleteRead
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import zipfile

import pytest

from platform_app.database import FEATURES
from platform_app.ingredient_parser import interpret
from platform_app.measurement_evidence import choice_conversion
from platform_app import typical_weights
from platform_app.units import VOLUME, US, unit_info
from scripts import reference_weights
from tests import platform_fixtures as fixtures

BACKEND = Path(__file__).parents[1]
TABLE = json.loads(reference_weights.TABLE.read_text(encoding="utf-8"))
WEIGHTS = TABLE["weights"]
CONTEXT = "USDA SR Legacy 2018-04"
FOODS = {food: (name, form) for sql, (food, name, _, form, *_) in (
    seed for feature in FEATURES for seed in feature.seeds if "INSERT INTO foods(" in seed[0] and "tap-water" not in seed[1][0])}


# From a row of the table to evidence and to the choice of a recipe

def state(row):
    """The state that the parser writes for a food prepared before it is measured."""
    return "; ".join(filter(None, (row["state"], row["preparation"] and row["preparation"] + " before measuring")))


def unit_kind(row):
    return None if unit_info(row["unit"], "us_customary") else "item"


def evidence(row):
    name, form = FOODS[row["food_id"]]
    return {"food": name, "food_id": row["food_id"], "form": form, "state": state(row),
            "convention": "us_customary", "basis": "consumption", "context": CONTEXT,
            "source": f"USDA FoodData Central {row['fdc_id']}", "unit_kind": unit_kind(row),
            "from_amount": {"value": row["amount"], "unit": row["unit"]},
            "to_amount": {"value": row["grams"], "unit": "g"},
            "certainty": "estimated", "provenance": "reviewed_reference"}


def choice(row, value, unit, **changes):
    name, form = FOODS[row["food_id"]]
    return {"food": name, "food_id": row["food_id"], "form_constraint": form or None, "state": state(row),
            "preparation": [row["preparation"]] if row["preparation"] else [], "unit_kind": unit_kind(row),
            "amount": {"kind": "measured", "value": str(value), "unit": unit}, **changes}


def find(food, unit, preparation="", state=""):
    return next(row for row in WEIGHTS if (row["food_id"], row["unit"], row["preparation"], row["state"])
                == ("food:" + food, unit, preparation, state))


@pytest.fixture(scope="module")
def records(tmp_path_factory):
    """The whole table, saved by a test household and read back."""
    with fixtures.installation(tmp_path_factory.mktemp("t06") / "platform.sqlite") as platform:
        alice = platform.register("alice")
        assert alice.get("/api/measurements/evidence").json() == {"evidence": []}
        for number, row in enumerate(WEIGHTS):
            response = alice.post("/api/measurements/evidence", json={"operation_id": f"row-{number}", **evidence(row)})
            assert response.status_code == 200, (row, response.text)
        saved = alice.get("/api/measurements/evidence").json()["evidence"]
        assert len(saved) == len(WEIGHTS)
        return saved


def convert(choice, records, target="g", context=CONTEXT):
    return choice_conversion(choice, target, "us_customary", records, context=context)


# The table

def test_the_table_names_its_source_once():
    assert list(TABLE) == ["source", "weights"]
    assert TABLE["source"] == reference_weights.SOURCE
    assert TABLE["source"]["date"] == "2018-04"
    assert TABLE["source"]["sha256"] == "b80817294b8850530aaedf2e515c02593b1824f763a0ff356e5c2081643e6fd0"
    for row in WEIGHTS:
        assert list(row) == ["food_id", "state", "preparation", "amount", "unit", "grams", "fdc_id",
                             "usda_food", "usda_amount", "usda_measure"]
        assert all(isinstance(value, str) for value in row.values())
        assert row["state"] in ("", "cooked")
        assert F(row["amount"]) > 0 and F(row["grams"]) > 0


def test_the_table_has_the_common_foods():
    foods = {row["food_id"].removeprefix("food:") for row in WEIGHTS}
    assert len(foods) >= 60
    assert {"all-purpose-flour", "sugar", "long-grain-rice", "butter", "onion", "garlic"} <= foods


def test_every_row_names_a_starter_food():
    assert [row["food_id"] for row in WEIGHTS if row["food_id"] not in FOODS] == []


def test_the_unit_and_the_preparation_are_those_of_usda():
    """`check` compares the numbers. This compares what we call the measure with what USDA calls it."""
    stems = {"chop": "chop", "slice": "slice", "grate": "grated", "dice": "diced", "cube": "cubes", "halve": "halves",
             "mash": "mashed", "shred": "shredded", "crumble": "crumbled", "pack": "packed", "sift": "sifted",
             "whip": "whipped", "drain and rinse": "drained rinsed"}
    for row in WEIGHTS:
        measure = " ".join(re.findall("[a-z]+", row["usda_measure"].lower()))
        unit = re.match(r"(cup|tbsp|tsp|fl oz)\b", measure)
        named = unit.group() if unit else "unit"
        if row["unit"] not in ("cup", "tbsp", "tsp", "fl oz", "unit"):  # A clove, a stalk, a packet.
            assert measure.startswith(row["unit"]), row
        else:
            assert row["unit"] == named, row
        # The words in brackets say what it comes to, and "not packed" that nothing was done.
        done = set(re.findall("[a-z]+", re.sub(r"\(.*?\)|not packed", "", row["usda_measure"].lower())))
        if row["preparation"]:  # USDA can also say it in the name, as in "Cheese, parmesan, grated".
            said = done | set(re.findall("[a-z]+", row["usda_food"].lower()))
            assert all(any(word.startswith(stem) for word in said) for stem in stems[row["preparation"]].split()), row
        elif row["food_id"] != "food:pecans" and row["unit"] != "slice":  # Pecans are sold as halves, bacon in slices.
            found = {word for word in done for stem in " ".join(stems.values()).split() if word.startswith(stem)}
            assert not found, row


def test_a_food_has_one_weight_for_each_kind_of_measure(records):
    kinds = [(row["food_id"], state(row), "volume" if row["unit"] in {**US, **VOLUME} else row["unit"]) for row in WEIGHTS]
    assert sorted(kind for kind in kinds if kinds.count(kind) > 1) == []
    found = [(row, convert(choice(row, row["amount"], row["unit"]), records)) for row in WEIGHTS]
    assert [row for row, result in found if result["status"] == "conflict"] == []


# The conversions

@pytest.mark.parametrize("scale", [F(1), F(1, 2), F(3)])
def test_every_row_converts_both_ways_at_each_scale(records, scale):
    for row in WEIGHTS:
        amount, grams = F(row["amount"]) * scale, F(row["grams"]) * scale
        there = convert(choice(row, amount, row["unit"]), records)
        assert (there["status"], F(there["amount"]["value"])) == ("estimated", grams), row
        back = convert(choice(row, there["amount"]["value"], "g"), records, row["unit"])
        assert (back["status"], F(back["amount"]["value"])) == ("estimated", amount), row


@pytest.mark.parametrize(("food", "preparation", "value", "unit", "grams"), [
    ("all-purpose-flour", "", 1, "cup", 125),
    ("sugar", "", 1, "cup", 200),
    ("long-grain-rice", "", 1, "cup", 185),
    ("onion", "chop", 1, "cup", 160),
    ("onion", "slice", 1, "cup", 115),
    ("garlic", "", 1, "clove", 3),
    ("garlic", "", 3, "clove", 9),
])
def test_the_table_gives_the_usda_figures(records, food, preparation, value, unit, grams):
    result = convert(choice(find(food, unit, preparation), value, unit), records)
    assert (result["status"], result["amount"]["value"], result["amount"]["unit"]) == ("estimated", str(grams), "g")


@pytest.mark.parametrize(("line", "grams"), [
    ("1 cup chopped onion", "160"),
    ("1 cup sliced onion", "115"),
    ("1 cup onion", None),
    ("1 cup onion, chopped", None),
    ("1 cup onion, sliced", None),
])
def test_chopped_sliced_and_whole_onion_differ(records, line, grams):
    read = interpret(line).model_dump()["requirements"][0]["choices"][0]
    result = convert({**read, "food": "Onion", "food_id": "food:onion", "form_constraint": "fresh"}, records)
    if grams:
        assert (result["status"], result["amount"]["value"]) == ("estimated", grams)
    else:
        assert result == {"status": "unavailable", "reason": "No applicable evidence"}


def test_raw_and_cooked_rice_share_no_weight(records):
    for food in ("long-grain-rice", "brown-rice"):
        raw, cooked = find(food, "cup"), find(food, "cup", state="cooked")
        assert raw["fdc_id"] != cooked["fdc_id"]
        for row in (raw, cooked):
            result = convert(choice(row, 1, "cup"), records)
            assert result["amount"]["value"] == row["grams"]
            assert [each["source"] for each in result["evidence"]] == [f"USDA FoodData Central {row['fdc_id']}"]
        only_raw = [record for record in records if record["state"] != "cooked"]
        only_cooked = [record for record in records if record["state"] == "cooked"]
        assert convert(choice(cooked, 1, "cup"), only_raw)["status"] == "unavailable"
        assert convert(choice(raw, 1, "cup"), only_cooked)["status"] == "unavailable"


def test_a_weight_in_the_recipe_wins(records):
    flour = find("all-purpose-flour", "cup")
    stated = choice(flour, 1, "cup", equivalents=[{"amount": {"value": "120", "unit": "g"}, "source": "author"}])
    result = convert(stated, records, context="")  # As the recipe page and the plan ask.
    assert (result["status"], result["amount"]["value"], result["path"]) == ("exact", "120", ["author-0"])
    # Asked with the table's own context, the two disagree. The table's 125 g still never comes out.
    result = convert(stated, records)
    assert result["status"] == "conflict"
    assert "amount" not in result


# What reads the table

def test_the_app_and_the_commands_read_one_table():
    """Its owner reads it, and no other place in the repository holds a copy."""
    root = BACKEND.parent
    assert reference_weights.TABLE == typical_weights.TABLE
    assert [path.name for path in (BACKEND / "platform_app").rglob("*.py")
            if "reference_weights" in path.read_text(encoding="utf-8")] == ["typical_weights.py"]
    tracked = subprocess.run(["git", "ls-files", "-z"], cwd=root, check=True, capture_output=True, text=True).stdout.split("\0")
    kept = [root / path for path in tracked if path.endswith((".json", ".csv", ".py", ".ts", ".tsx")) and (root / path).is_file()]
    assert typical_weights.TABLE in kept
    # A copy has the numbers that USDA gave the foods.
    known = [f'{row["fdc_id"]}' for row in WEIGHTS]
    assert [path for path in kept if sum(number in path.read_text(encoding="utf-8") for number in known) > len(set(known)) / 2] == [typical_weights.TABLE]


def test_the_suite_never_downloads():
    """Only this file runs the commands. `usda` gives it a made-up file and `offline` takes the network away."""
    using = {path.name for path in (BACKEND / "tests").rglob("*.py")
             if "reference_weights" in path.read_text(encoding="utf-8")}
    assert using == {Path(__file__).name}


# The commands, with a small made-up USDA file

FOOD = [("fdc_id", "data_type", "description", "food_category_id", "publication_date"),
        ("1", "sr_legacy_food", "Onions, raw", "11", "2019-04-01"),
        ("2", "sr_legacy_food", "Garlic, raw", "11", "2019-04-01"),
        ("3", "sr_legacy_food", "Rice, white, cooked", "20", "2019-04-01"),
        ("4", "sr_legacy_food", "Water, tap, drinking", "14", "2019-04-01")]
PORTION = [("id", "fdc_id", "seq_num", "amount", "measure_unit_id", "portion_description", "modifier", "gram_weight"),
           ("11", "1", "1", "1", "9999", "", "cup, chopped", "160"),
           ("12", "1", "2", "10", "9999", "", "rings", "60"),
           ("13", "2", "1", "3", "9999", "", "cloves", "9"),
           ("14", "2", "2", "0", "9999", "", "head", "50"),
           ("15", "3", "1", "1", "9999", "", "cup", "158")]
CATEGORY = [("id", "code", "description"), ("11", "1100", "Vegetables and Vegetable Products"),
            ("14", "1400", "Beverages"), ("20", "2000", "Cereal Grains and Pasta")]


def usda_file():
    def text(rows):
        out = io.StringIO()
        csv.writer(out, quoting=csv.QUOTE_ALL).writerows(rows)
        return out.getvalue()
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, "w") as archive:
        for name, rows in (("food", FOOD), ("food_portion", PORTION), ("food_category", CATEGORY)):
            archive.writestr(f"FoodData/{name}.csv", text(rows))
        archive.writestr("FoodData/food_nutrient.csv", "never read")
    return raw.getvalue()


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("A test tried to reach the network")
    monkeypatch.setattr(socket, "getaddrinfo", refuse)


@pytest.fixture
def usda(tmp_path, monkeypatch):
    """A made-up file to download, and an empty folder to put it in."""
    source = tmp_path / "source.zip"
    source.write_bytes(usda_file())
    folder = tmp_path / "download"
    monkeypatch.setenv("STOCKPOT_USDA", str(folder))
    monkeypatch.setattr(reference_weights, "URL", source.as_uri())
    monkeypatch.setitem(reference_weights.SOURCE, "sha256", hashlib.sha256(source.read_bytes()).hexdigest())
    monkeypatch.setattr(reference_weights, "SIZE", source.stat().st_size)
    return folder


def run(capsys, *arguments):
    code = reference_weights.main(list(arguments))
    return code, capsys.readouterr().out


def one_sentence(output):
    return output.count("\n") == 1 and output.endswith(".\n")


def test_fetch_and_suggest_give_the_list(usda, capsys):
    code, output = run(capsys, "fetch")
    assert code == 0 and str(usda) in output
    code, output = run(capsys, "suggest", "onion")
    assert code == 0
    assert "food:onion · Onion" in output
    assert "1 · Onions, raw · raw · 1 cup, chopped 160 g · 10 rings 60 g" in output
    code, again = run(capsys, "fetch")
    assert code == 0 and "already" in again


def test_a_file_with_another_hash_is_refused(usda, capsys, monkeypatch):
    monkeypatch.setitem(reference_weights.SOURCE, "sha256", "0" * 64)
    code, output = run(capsys, "fetch")
    assert code == 1 and one_sentence(output) and "SHA-256" in output
    assert not usda.exists()


@pytest.mark.parametrize("error", [OSError("no route"), IncompleteRead(b"")])
def test_a_failed_download_is_told_in_one_sentence(usda, capsys, monkeypatch, error):
    def fail(*args, **kwargs):
        raise error
    monkeypatch.setattr(reference_weights, "urlopen", fail)
    code, output = run(capsys, "fetch")
    assert code == 1 and one_sentence(output) and not usda.exists()


def test_a_folder_that_cannot_hold_the_file_is_told_in_one_sentence(usda, capsys, monkeypatch, tmp_path):
    taken = tmp_path / "taken"
    taken.write_text("a file", encoding="utf-8")
    for folder in (str(taken), "~nobody-has-this-name/usda"):
        monkeypatch.setenv("STOCKPOT_USDA", folder)
        code, output = run(capsys, "fetch")
        assert code == 1 and one_sentence(output)


def test_a_missing_or_cut_off_download_names_the_command(usda, capsys):
    def refused():
        for command in ("suggest", "check"):
            code, output = run(capsys, command)
            assert code == 1 and one_sentence(output) and "scripts.reference_weights fetch" in output
    refused()
    source = Path(reference_weights.URL.removeprefix("file://"))
    whole = source.read_bytes()
    source.write_bytes(whole[:-10])
    code, output = run(capsys, "fetch")
    assert code == 1 and one_sentence(output) and "cut off" in output
    refused()
    usda.mkdir(exist_ok=True)
    (usda / reference_weights.SOURCE["file"]).write_bytes(whole[:-10])  # Put there by hand, or cut off by a crash.
    refused()
    source.write_bytes(whole)
    assert run(capsys, "fetch")[0] == 0
    assert run(capsys, "suggest", "onion")[0] == 0


def test_a_folder_inside_the_repository_is_refused(usda, capsys, monkeypatch, tmp_path):
    def download(*args, **kwargs):
        raise AssertionError("It downloaded before it looked at the folder")

    def refused(folder):
        monkeypatch.setenv("STOCKPOT_USDA", str(folder))
        with monkeypatch.context() as patch:
            patch.setattr(reference_weights, "urlopen", download)
            code, output = run(capsys, "fetch")
        assert code == 1 and one_sentence(output) and "repository" in output
        assert not Path(folder).exists() or list(Path(folder).iterdir()) == []

    refused(BACKEND / "usda-download")
    link = tmp_path / "link"
    link.symlink_to(BACKEND.parent, target_is_directory=True)
    refused(link / "usda-download")

    # From a worktree, its main checkout and the other worktrees are the same repository.
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    main, worktree, other = tmp_path / "main", tmp_path / "worktree", tmp_path / "other"
    git = ["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-C"]
    subprocess.run(["git", "init", "-q", str(main)], check=True)
    subprocess.run([*git, str(main), "commit", "-q", "--allow-empty", "-m", "Start"], check=True)
    for path in (worktree, other):
        subprocess.run([*git, str(main), "worktree", "add", "-q", "--detach", str(path)], check=True)
    monkeypatch.setattr(reference_weights, "REPOSITORY", worktree)
    for folder in (main, worktree, other):
        refused(folder / "usda-download")
    outside = tmp_path / "elsewhere"
    subprocess.run(["git", "init", "-q", str(outside)], check=True)
    monkeypatch.setenv("STOCKPOT_USDA", str(outside / "usda"))  # A repository of something else, such as a home folder.
    assert run(capsys, "fetch")[0] == 0


def test_suggest_lists_every_starter_food_offline(usda, capsys):
    run(capsys, "fetch")
    before = {path: path.stat().st_mtime_ns for path in [*usda.iterdir(), reference_weights.TABLE]}
    code, output = run(capsys, "suggest")
    assert code == 0
    listed = {line.split(" · ")[0] for line in output.splitlines() if line.startswith("food:")}
    assert listed == {*FOODS, "food:tap-water"}
    assert "food:tap-water · Tap water\n  4 · Water, tap, drinking" in output
    assert "food:honey · Honey\n  Nothing similar" in output
    assert {path: path.stat().st_mtime_ns for path in [*usda.iterdir(), reference_weights.TABLE]} == before


def test_suggest_refuses_a_food_that_no_starter_food_has(usda, capsys):
    run(capsys, "fetch")
    code, output = run(capsys, "suggest", "dragon fruit")
    assert code == 1 and one_sentence(output)


def test_suggest_lists_all_for_one_food(usda, capsys, monkeypatch):
    """By its ID, its name or another name, and also what the long list leaves out."""
    run(capsys, "fetch")
    monkeypatch.setattr(reference_weights, "SHOWN", 0)
    assert "1 more with `suggest onion`" in run(capsys, "suggest")[1]
    for asked in ("rice", "food:rice", "Rice"):
        assert "3 · Rice, white, cooked · cooked" in run(capsys, "suggest", asked)[1]
    assert "food:zucchini · Zucchini" in run(capsys, "suggest", "courgette")[1]


def test_check_names_each_row_that_differs(usda, capsys, monkeypatch, tmp_path):
    run(capsys, "fetch")
    onion = {"food_id": "food:onion", "state": "", "preparation": "chop", "amount": "1", "unit": "cup",
             "grams": "160", "fdc_id": "1", "usda_food": "Onions, raw", "usda_amount": "1",
             "usda_measure": "cup, chopped"}
    clove = {**onion, "food_id": "food:garlic", "preparation": "", "unit": "clove", "grams": "3", "fdc_id": "2",
             "usda_food": "Garlic, raw", "usda_amount": "3", "usda_measure": "cloves"}

    def check(*rows):
        table = tmp_path / "table.json"
        table.write_text(json.dumps({"source": reference_weights.SOURCE, "weights": rows}), encoding="utf-8")
        monkeypatch.setattr(reference_weights, "TABLE", table)
        return run(capsys, "check")

    assert check(onion, clove)[0] == 0
    code, output = check(onion, {**clove, "grams": "9"}, {**onion, "food_id": "food:leek", "fdc_id": "99"},
                         {**onion, "food_id": "food:shallot", "usda_food": "Onions"},
                         {**onion, "food_id": "food:chives", "usda_measure": "cup, sliced"})
    assert code == 1
    assert [line.split(" · ")[0] for line in output.splitlines() if line.startswith("food:")] == [
        "food:garlic", "food:leek", "food:shallot", "food:chives"]
    # The real table names the real file, not the made-up one.
    (tmp_path / "table.json").write_text(json.dumps({"source": TABLE["source"], "weights": []}), encoding="utf-8")
    code, output = run(capsys, "check")
    assert code == 1 and "names another file" in output


def test_the_commands_name_the_file_they_read(usda, capsys):
    run(capsys, "fetch")
    for command in ("suggest", "check"):
        first = run(capsys, command)[1].splitlines()[0]
        assert [value for value in reference_weights.SOURCE.values() if value not in first] == []
    assert hashlib.sha256((usda / reference_weights.SOURCE["file"]).read_bytes()).hexdigest() in first


def test_the_commands_open_no_database(usda, capsys, monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("A command opened a database")
    monkeypatch.setattr(sqlite3, "connect", refuse)
    monkeypatch.setattr(sqlite3.dbapi2, "connect", refuse)  # The name that SQLAlchemy uses.
    assert run(capsys, "fetch")[0] == 0
    assert run(capsys, "suggest")[0] == 0
    run(capsys, "check")
    seeded = " ".join(sql for feature in FEATURES for sql, _ in feature.seeds)
    assert "measurement_evidence" not in seeded
