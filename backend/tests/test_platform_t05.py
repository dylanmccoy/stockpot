"""Scoring the ingredient rules on labelled lines, on made-up lines only. Nothing is downloaded."""

import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess

import pytest

from platform_app import ingredient_models, ingredient_parser
from platform_app.ingredient_backup import left_unread
from platform_app.units import unit_info
from scripts import measure_ingredient_lines as tool

BACKEND = Path(tool.__file__).resolve().parents[1]
SHORT = {"Q": "QTY", "U": "UNIT", "S": "SIZE", "B": "B_NAME_TOK", "I": "I_NAME_TOK", "V": "NAME_VAR", "M": "NAME_MOD",
         "SEP": "NAME_SEP", "P": "PREP", "C": "COMMENT", "F": "PURPOSE", "X": "PUNC", "OTHER": "OTHER"}
SAME = ("2 cups moonberries", "2/Q cup/U moonberries/B")
UNSURE = ("3 moonroots, peeled under starlight", "3/Q moonroots/B ,/X peeled/P under/P starlight/P")
DIFFERS = ("2 cups chilled moonberries", "2/Q cup/U chilled/P moonberries/B")
SEVERAL = ("2 cups moonberries or starfruit jam", "2/Q cup/U moonberries/B or/SEP starfruit/B jam/I")
LINES = [("one", *SAME), ("one", *UNSURE), ("two", *DIFFERS), ("two", *SEVERAL)]


def words(short):
    return [(word, SHORT[label]) for word, label in (each.rsplit("/", 1) for each in short.split())]


def line(text, short, *, source="one", number=1):
    return tool.Labelled(number, source, text, words(short))


def scored(text, short):
    result = tool.score(line(text, short), ingredient_parser.interpret(text))
    return result.group, result.details


def write(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE en (id INTEGER PRIMARY KEY, source TEXT, sentence TEXT, tokens JSON, labels JSON)")
        for number, (source, text, short) in enumerate(rows, 1):
            tokens, labels = zip(*words(short))
            db.execute("INSERT INTO en VALUES (?, ?, ?, ?, ?)",
                       (number, source, text, json.dumps(tokens), json.dumps(labels)))
    db.close()
    return path.read_bytes()


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    def refuse(*_, **__):
        raise AssertionError("A test tried to reach the network")
    monkeypatch.setattr(socket, "getaddrinfo", refuse)
    monkeypatch.setattr(socket.socket, "connect", refuse)


@pytest.fixture
def pin(tmp_path, monkeypatch):
    """Make these lines the pinned file, to download from one folder into another."""
    def lines(rows=LINES):
        source = tmp_path / "upstream" / f"{len(list(tmp_path.glob('upstream/*')))}.sqlite3"
        data = write(source, rows)
        monkeypatch.setattr(tool, "DATA", tool.DATA._replace(
            url=source.as_uri(), size=len(data), sha256=tool.hashlib.sha256(data).hexdigest()))
        return data
    monkeypatch.setenv("STOCKPOT_LINES", str(tmp_path / "cache"))
    lines()
    return lines


@pytest.fixture
def cache(pin, tmp_path):
    assert tool.main(["fetch"]) == 0
    return tmp_path / "cache"


def newest(cache):
    return max((cache / "reports").glob("*.json"), key=lambda path: path.stat().st_mtime_ns)


def run(cache):
    assert tool.main(["run"]) == 0
    return json.loads(newest(cache).read_text())


def edited(cache, name, **groups):
    """A copy of the last report with other groups or differences for some lines."""
    report = json.loads(newest(cache).read_text())
    for number, (group, *details) in groups.items():
        old = tool.Line(*report["lines"][number.removeprefix("n")])
        report["lines"][number.removeprefix("n")] = old._replace(group=group, details=details)
    (cache / name).write_text(json.dumps(report))
    return cache / name


def one_sentence(text):
    return text.count("\n") == 1 and text.endswith(".\n")


# Fetch

def test_a_second_run_gives_the_same_counts(cache, capsys):
    assert "is already there" not in capsys.readouterr().out
    first = run(cache)
    assert tool.main(["fetch"]) == 0
    assert "is already there" in capsys.readouterr().out
    assert run(cache) == first


def test_a_missing_or_other_file_names_the_command(pin, tmp_path, capsys):
    def refused():
        for command in (["run"], ["run", "--show", "differs"]):
            assert tool.main(command) == 1
            written = capsys.readouterr()
            assert written.out == "" and one_sentence(written.err)
            assert "scripts.measure_ingredient_lines fetch`" in written.err
        assert not (tmp_path / "cache/reports").exists()
    refused()
    assert tool.main(["fetch"]) == 0
    capsys.readouterr()
    write(tmp_path / "other.sqlite3", LINES[:1])
    (tmp_path / "cache" / tool.DATA.file).write_bytes((tmp_path / "other.sqlite3").read_bytes())
    refused()


def test_a_failed_or_other_download_saves_nothing(pin, tmp_path, monkeypatch, capsys):
    good = tool.DATA
    for bad in (good._replace(url=(tmp_path / "nowhere").as_uri()), good._replace(size=good.size + 1),
                good._replace(sha256="0" * 64)):
        monkeypatch.setattr(tool, "DATA", bad)
        assert tool.main(["fetch"]) == 1
        assert one_sentence(capsys.readouterr().err)
        assert not (tmp_path / "cache").exists()
        assert tool.main(["run"]) == 1
        capsys.readouterr()


@pytest.mark.parametrize("command", ["fetch", "run"])
def test_a_folder_inside_the_repository_is_refused(command, cache, tmp_path, monkeypatch, capsys):
    (tmp_path / "link").symlink_to(BACKEND)
    main_checkout = Path(subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=BACKEND,
                                        check=True, capture_output=True, text=True).stdout.strip()).parent
    inside = [BACKEND / "t05-lines", main_checkout / "t05-lines", tmp_path / "link/t05-lines"]
    reports = tmp_path / "half"  # The reports go elsewhere than the lines.
    reports.mkdir()
    (reports / tool.DATA.file).write_bytes((cache / tool.DATA.file).read_bytes())
    (reports / "reports").symlink_to(BACKEND)
    for folder in (*inside, reports):
        monkeypatch.setenv("STOCKPOT_LINES", str(folder))
        assert tool.main([command]) == 1
        written = capsys.readouterr()
        assert written.out == "" and "inside the repository" in written.err and "STOCKPOT_LINES" in written.err
    assert not any(folder.exists() for folder in inside)
    assert not list(BACKEND.glob("*scoring-*"))


def test_run_works_offline_and_leaves_the_file_alone(cache):
    file = cache / tool.DATA.file
    file.chmod(0o400)
    before = file.read_bytes(), file.stat().st_mtime_ns
    run(cache)
    assert (file.read_bytes(), file.stat().st_mtime_ns) == before
    assert {path.name for path in cache.iterdir()} == {tool.DATA.file, "reports"}


def test_the_commands_open_no_household_database(cache, monkeypatch):
    real = sqlite3.connect

    def only_memory(database, *arguments, **options):
        assert database == ":memory:"
        return real(database, *arguments, **options)
    monkeypatch.setattr(sqlite3, "connect", only_memory)
    monkeypatch.setattr(sqlite3.dbapi2, "connect", only_memory)  # The name that SQLAlchemy uses.
    run(cache)
    path = str(newest(cache))
    assert tool.main(["fetch"]) == 0
    assert tool.main(["compare", path, path]) == 0


# Groups

@pytest.mark.parametrize("line, group", [
    (SAME, ("same", [])), (UNSURE, ("unsure", ["left-over"])), (DIFFERS, ("differs", ["extra-words"])),
    (SEVERAL, ("not-compared", []))])
def test_each_group_has_its_line(line, group):
    assert scored(*line) == group


@pytest.mark.parametrize("short", [
    "2/Q cup/U moonberries/B or/SEP starfruit/B", "2/Q cup/U moonberries/B starfruit/B", "2/Q cup/U red/V moonberries/B",
    "2/Q cup/U moonberries/B 3/Q", "2/Q cup/U moonberries/B ?/OTHER"])
def test_the_labels_alone_decide_what_is_not_compared(short):
    for text in ("2 cups moonberries", "3 moonroots, peeled under starlight", ""):  # Read, unsure and not read at all.
        assert scored(text, short) == ("not-compared", [])
    assert scored("", "2/Q cup/U moonberries/B") == ("unsure", ["nothing-read"])


@pytest.mark.parametrize("text, reason", [
    ("2 to taste moonberries to taste", "nothing-read"), (UNSURE[0], "left-over"),
    ("1 heaping tbsp moonberry sugar", "amount-in-name")])
def test_unsure_is_what_the_product_calls_unread(text, reason):
    reading = ingredient_parser.interpret(text)
    assert left_unread(reading)
    result = tool.score(line(text, "1/Q moonberries/B"), reading)
    assert (result.group, result.details) == ("unsure", [reason])
    assert result.read == (reason == "amount-in-name")  # The narrower count of the ticket's Handoff.


@pytest.mark.parametrize("text, short", [
    ("1 1/2 cups moonberries", "1#1$2/Q cup/U moonberries/B"),
    ("1.5 cups moonberries", "1#1$2/Q cup/U moonberries/B"),
    ("2-3 cups moonberries", "2-3/Q cup/U moonberries/B"),
    ("1/2 to 3/4 cup moonberries", "#1$2-#3$4/Q cup/U moonberries/B"),
    ("2 cups moonberries", "2/Q c/U moonberry/B"),
    ("2 cups moonberries", "2x/Q cup/U moonberries/B"),
    ("3 fluid ounces moon syrup", "3/Q fluid/U ounce/U moon/B syrup/I"),
    ("3 fl oz moon syrup", "3/Q floz/U moon/B syrup/I"),
    ("two moonroots", "two/Q moonroots/B"),
    ("1 dozen moon eggs", "dozen/Q moon/B eggs/I"),
    ("moon salt", "moon/B salt/I"),
    ("moon salt to taste", "moon/B salt/I to/C taste/C"),
    ("pinch of moon salt", "pinch/U of/C moon/B salt/I"),
    ("2 large cloves moon garlic", "2/Q large/U clove/U moon/B garlic/I"),
    ("2 cups moonroot leaves", "2/Q cup/U moonroot/B leaf/I"),
    ("4 cups star-shaped moon cookies", "4/Q cup/U star-shaped/B moon/I cookie/I")])
def test_two_spellings_of_one_value_are_the_same(text, short):
    assert scored(text, short) == ("same", [])


@pytest.mark.parametrize("one, several", [
    ("clove", "cloves"), ("leaf", "leaves"), ("knife", "knives"), ("berry", "berries"), ("cookie", "cookies"),
    ("mango", "mangoes"), ("cheese", "cheeses"), ("glass", "glasses"), ("box", "boxes"), ("bunch", "bunches"),
    ("olive", "olives"), ("slice", "slices")])
def test_one_and_several_are_one_word(one, several):
    assert tool.singular(one) == tool.singular(several)


def test_a_number_that_is_none_stays_text():
    for token in ("few", "1-2-3", "2-", "#1$0", "1#1$4\""):
        assert tool.number(token) == token
    assert scored("2 moonroots", "few/Q moonroots/B") == ("differs", ["number"])


@pytest.mark.parametrize("text, short, details", [
    ("2 cups moonberries", "3/Q cup/U moonberries/B", ["number"]),
    ("2 cups moonberries", "2-3/Q cup/U moonberries/B", ["number"]),
    ("2 cups moonberries", "cup/C moonberries/B", ["number", "unit"]),
    ("2 cups moonberries", "2/Q pint/U moonberries/B", ["unit"]),
    ("2 cups moonberries for the topping", "2/Q cup/U moonberries/B for/F the/F topping/F", ["extra-words"]),
    ("2 cups chopped moonberries", "2/Q cup/U chopped/B moonberries/I", ["food"]),
    ("2 cups red moonberries", "2/Q cup/U moonberries/B red/I", ["food"]),
    ("2 cups moonberries or 1 cup starfruit", "2/Q cup/U moonberries/B or/C 1/C cup/C starfruit/C", ["choice"]),
    ("1 cup moonberries and 2 cups stardust", "1/Q cup/U moonberries/B and/C 2/C cup/C stardust/C", ["choice"]),
    ("2 (15-ounce) cans moonbeans", "2/Q can/U moonbeans/B 15/C ounce/C", ["choice"]),
    ("2 c moonberries", "2/Q c/U moonberries/B", ["unit", "extra-words"]),
    ("1 1/2-inch piece moonroot", "1/Q #1$2/S inch/S piece/U moonroot/B", ["number", "unit", "extra-words"])])
def test_differs_says_what_differs(text, short, details):
    assert scored(text, short) == ("differs", details)


def test_a_second_measure_or_a_sum_is_a_difference():
    reading = ingredient_parser.interpret(SAME[0])
    second = ingredient_models.Amount(value="9", unit="oz")
    for field, value in (("equivalents", [ingredient_models.Evidence(amount=second)]), ("per_item", second),
                         ("additional", [ingredient_models.AdditionalAmount(value="9", unit="oz", purpose="topping")])):
        other = reading.model_copy(deep=True)
        setattr(other.requirements[0].choices[0], field, value)
        assert tool.score(line(*SAME), other).details == ["choice"]
    assert scored("1 cup plus 2 tbsp moonberries", "1/Q cup/U plus/C 2/C tbsp/C moonberries/B") == (
        "differs", ["number", "unit"])


def test_a_wrong_unit_in_the_parser_is_a_difference(monkeypatch):
    """The script does not ask the parser what a unit means, so a fault there cannot score as right."""
    def as_pints(name, region):
        return unit_info("pint" if name == "cups" else name, region)
    assert scored(*SAME) == ("same", [])
    monkeypatch.setitem(ingredient_parser.UNITS, "cups", "pint")
    # Today the shared unit table still knows better, so the parser gives up on the line.
    assert scored(*SAME) == ("unsure", ["nothing-read"])
    monkeypatch.setattr(ingredient_models, "unit_info", as_pints)
    assert scored(*SAME) == ("differs", ["unit"])


def test_a_food_in_the_table_of_units_is_a_difference(monkeypatch):
    line = "2 moonberry pies", "2/Q moonberry/B pies/I"
    assert scored(*line) == ("same", [])
    monkeypatch.setitem(ingredient_parser.UNITS, "moonberry", "moonberry")
    assert scored(*line) == ("differs", ["unit", "food"])


# The report

def test_the_groups_add_up(pin, cache, capsys):
    report = run(cache)
    assert report["counts"]["all"]["groups"] == {"same": 1, "unsure": 1, "differs": 1, "not-compared": 1}
    assert report["counts"]["all"]["read"] == 3
    assert len(report["lines"]) == 4
    assert "4 lines" in capsys.readouterr().out


def many(count=40):
    """Enough different lines that some are kept apart. The first ones stand under two sources."""
    rows = [("one" if n % 2 else "two", f"{n} cups chilled moonberries", f"{n}/Q cup/U chilled/P moonberries/B")
            for n in range(2, count + 2)]
    return rows + [("three", *row[1:]) for row in rows[:5]]


def test_sources_and_lines_kept_apart_add_up(pin, cache):
    assert not tool.kept_apart(SAME[0]) and tool.kept_apart("5 cups moonberries") == (
        int(tool.hashlib.sha256(b"5 cups moonberries").hexdigest(), 16) % 5 == 0)
    pin(many())
    assert tool.main(["fetch"]) == 0
    counts = run(cache)["counts"]
    assert counts["all"]["lines"] == 40 and counts["all"]["sources"].keys() == {"one", "two"}
    assert counts["apart"]["lines"] == sum(tool.kept_apart(text) for text in {row[1] for row in many()}) > 0
    for part in counts.values():
        assert part["lines"] == sum(part["groups"].values()) == sum(
            sum(groups.values()) for groups in part["sources"].values())
    for group in tool.GROUPS:
        assert counts["all"]["groups"][group] == counts["open"]["groups"][group] + counts["apart"]["groups"][group]


def test_the_report_says_what_the_library_learned_from(cache, capsys):
    report = run(cache)
    printed = capsys.readouterr().out
    for text in (report["about"], printed):
        assert "was trained on these lines" in text and "not always one that the rules read wrong" in text
    assert "Lines kept apart" in printed and "error" not in printed


def test_the_report_and_compare_say_what_they_cannot_see(cache, capsys):
    """A rule that loses every preparation moves no line, so nothing may say that nothing changed."""
    run(cache)
    path = str(newest(cache))
    assert "how a food is prepared, its size" in capsys.readouterr().out
    assert tool.main(["compare", path, path]) == 0
    assert "how a food is prepared, its size" in capsys.readouterr().out


def test_a_report_names_what_it_measured(cache, monkeypatch, capsys):
    def code(commit, changed=False, digest="d" * 64):
        monkeypatch.setattr(tool, "our_code", lambda: {"commit": commit * 40, "changed": changed, "digest": digest})
        return run(cache)
    report = code("a")
    assert report["code"]["commit"] == "a" * 40 and report["rules"] == ingredient_parser.VERSION
    assert report["scoring"] == tool.SCORING and report["data"] == {"commit": tool.COMMIT, "sha256": tool.DATA.sha256}
    code("b")
    code("a", True)
    capsys.readouterr()
    code("a", True, "e" * 64)
    assert "with uncommitted changes" in capsys.readouterr().out
    assert len(list((cache / "reports").iterdir())) == 4


def test_our_code_is_this_checkout():
    code = tool.our_code()
    assert code["commit"] == subprocess.run(["git", "rev-parse", "HEAD"], cwd=BACKEND, check=True, capture_output=True,
                                            text=True).stdout.strip()


def test_text_needs_show(cache, capsys):
    run(cache)
    path = newest(cache)
    other = edited(cache, "other.json", n1=("differs", "unit"), n3=("same",))
    assert tool.main(["compare", str(path), str(other)]) == 0
    written = capsys.readouterr()
    for text in (written.out, written.err, path.read_text(), path.name):
        assert not any(word in text for word in ("moon", "chilled", "starlight", "starfruit"))


def test_a_failed_reading_prints_no_text(cache, monkeypatch, capsys):
    def fail(text):
        raise RuntimeError(text)
    monkeypatch.setattr(ingredient_parser, "interpret", fail)
    assert tool.main(["run"]) == 1
    written = capsys.readouterr()
    assert written.out == "" and one_sentence(written.err)
    assert "line 1 with RuntimeError" in written.err and "moon" not in written.err
    assert not (cache / "reports").exists()


# Looking closer

def test_show_repeats_its_pick_and_hides_lines_kept_apart(pin, cache, capsys):
    pin(many(200))
    assert tool.main(["fetch"]) == 0
    capsys.readouterr()

    def shown(wanted):
        assert tool.main(["run", "--show", wanted]) == 0
        return capsys.readouterr().out
    first = shown("differs")
    texts = [text.removeprefix("  Line    · ") for text in first.splitlines() if text.startswith("  Line")]
    assert len(set(texts)) == 20 and not any(map(tool.kept_apart, texts))
    assert shown("differs") == first and "chilled/PREP" in first and "cup] chilled moonberries" in first
    assert texts != sorted(texts, key=lambda text: int(text.split()[0]))  # Not only the first ones.
    assert "0 of 0 lines" in shown("same") and "20 of" in shown("extra-words")
    assert not (cache / "reports").exists()


def test_show_prints_all_that_can_differ(pin, cache, capsys):
    pin([("one", "2 (15-ounce) cans moonbeans", "2/Q can/U moonbeans/B 15/C ounce/C"),
         ("one", "1 cup moonberries and 2 cups stardust", "1/Q cup/U moonberries/B and/C 2/C cup/C stardust/C"),
         ("one", "1 cup moonberries or 2 cups stardust", "1/Q cup/U moonberries/B or/C 2/C cup/C stardust/C")])
    assert tool.main(["fetch"]) == 0
    assert tool.main(["run", "--show", "choice"]) == 0
    printed = capsys.readouterr().out
    for reading in ("[2 can, 15 oz] moonbeans", "[1 cup] moonberries and [2 cup] stardust",
                    "[1 cup] moonberries or [2 cup] stardust"):
        assert f"  Reading · {reading}\n" in printed


def test_shown_text_cannot_steer_the_terminal(pin, cache, capsys):
    pin([("one", "4 cups moon\x1b[2Jberries", "4/Q cup/U moon\x1b[2Jberries/B")])
    assert tool.main(["fetch"]) == 0
    assert tool.main(["run", "--show", "unsure"]) == 0
    written = capsys.readouterr().out
    assert "\x1b" not in written and "\\x1b[2J" in written


def test_compare_names_lines_in_both_directions(pin, cache, capsys):
    pin(many())
    assert tool.main(["fetch"]) == 0
    lines = run(cache)["lines"]
    path = newest(cache)
    apart = [f"n{number}" for number, line in lines.items() if tool.Line(*line).apart][:2]
    seen = [f"n{number}" for number, line in lines.items() if not tool.Line(*line).apart][:3]
    before = edited(cache, "before.json", **{seen[0]: ("same",), apart[0]: ("same",)})
    after = edited(cache, "after.json", **{seen[1]: ("same",), seen[2]: ("unsure", "left-over"), apart[1]: ("same",)})
    capsys.readouterr()

    def names(*wanted):
        return "  " + " ".join(name.removeprefix("n") for name in wanted)
    assert tool.main(["compare", str(before), str(after)]) == 0
    printed = capsys.readouterr().out.splitlines()
    for title, name in (("Same → Differs · 1", seen[0]), ("Differs → Same · 1", seen[1]), ("Differs → Unsure · 1", seen[2]),
                        ("Same → Differs · kept apart · 1", apart[0]), ("Differs → Same · kept apart · 1", apart[1])):
        assert printed[printed.index(title) + 1] == names(name)
    assert sum("→" in text for text in printed) == 5
    assert tool.main(["compare", str(path), str(path)]) == 0
    assert "No line changed its group" in capsys.readouterr().out

    assert tool.main(["compare", str(before), str(after), "--show", "differs"]) == 0
    text = capsys.readouterr().out
    assert "1 of 1 lines" in text and f"\n{seen[0][1:]} · " in text


def test_compare_lists_a_changed_difference(cache, capsys):
    run(cache)
    other = edited(cache, "other.json", n3=("differs", "number", "food"), n2=("unsure", "nothing-read"))
    assert tool.main(["compare", str(newest(cache)), str(other)]) == 0
    printed = capsys.readouterr().out
    assert "Still Differs · extra-words → number, food · 1\n  3" in printed
    assert "Still Unsure · left-over → nothing-read · 1\n  2" in printed
    assert printed.count("→") == 2

    # A difference that was there before is no change to it.
    more = edited(cache, "more.json", n3=("differs", "extra-words", "choice"))
    for wanted, count in (("choice", 1), ("extra-words", 0), ("differs", 0)):
        assert tool.main(["compare", str(newest(cache)), str(more), "--show", wanted]) == 0
        assert f"{count} of {count} lines" in capsys.readouterr().out


def test_compare_refuses_other_data_or_scoring(pin, cache, capsys):
    run(cache)
    path = newest(cache)
    good = json.loads(path.read_text())
    for change in ({"scoring": 0}, {"data": {"commit": "x", "sha256": "0" * 64}}, {"lines": {"1": good["lines"]["1"]}},
                   {"lines": {"1": ["one"]}}, {"code": None}, {"lines": []},
                   {"lines": {**good["lines"], "1": ["one", False, True, "wrong", []]}}):
        (cache / "other.json").write_text(json.dumps({**good, **change}))
        capsys.readouterr()
        assert tool.main(["compare", str(path), str(cache / "other.json")]) == 1, change
        written = capsys.readouterr()
        assert one_sentence(written.err) and written.out == "" and "run`" in written.err
    (cache / "other.json").write_text("[]")
    assert tool.main(["compare", str(cache / "other.json"), str(path)]) == 1
    assert tool.main(["compare", str(cache / "none.json"), str(path)]) == 1


def test_the_default_folder_names_the_commit(monkeypatch, tmp_path):
    monkeypatch.delenv("STOCKPOT_LINES", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert tool.checked_folder() == tmp_path / ".cache/stockpot/ingredient-lines" / tool.COMMIT
    assert os.listdir(tmp_path) == []
