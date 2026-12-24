"""Measuring the importer, on made-up pages only. Nothing is downloaded."""

import contextlib
import io
import json
import os
import pathlib
import socket
import sqlite3
import subprocess
import time

import pytest

from platform_app import capture, cards
from scripts import measure_imports as tool

BACKEND = pathlib.Path(tool.__file__).resolve().parents[1]
ADDRESS = "https://stockpot.invalid/"


def page(name, ingredients, *, head="", steps=("Boil the water.", "Add the rice.")):
    data = {"@context": "https://schema.org", "@type": "Recipe", "name": name, "recipeIngredient": ingredients,
            "recipeInstructions": [{"@type": "HowToStep", "text": step} for step in steps]}
    return (f"<html><head><title>{name}</title>{head}<script type='application/ld+json'>{json.dumps(data)}</script>"
            f"</head><body><p>Hello</p></body></html>")


def answer(name, ingredients, *, groups=None, steps=("Boil the water.", "Add the rice.")):
    return json.dumps({"canonical_url": ADDRESS + name, "title": name, "ingredients": ingredients,
                       "instructions_list": list(steps), **({"ingredient_groups": groups} if groups else {})})


TOKEN = '<meta name="csrf-token" content="x">'
FILES = {
    "one.invalid/same.testhtml": page("Plain rice", ["200 g rice", "1/2 tsp salt"]),
    "one.invalid/same.json": answer("same", ["200 g rice", "½ tsp salt"]),
    "two.invalid/different.testhtml": page("Butter rice", ["300 g rice", "20 g butter"]),
    "two.invalid/different.json": answer("different", ["200 g rice", "20 g butter"], groups=[
        {"purpose": "For the pan", "ingredients": ["200 g rice", "20 g butter"]}]),
    "two.invalid/refused.testhtml": page("Secret rice", ["200 g rice"], head=TOKEN),
    "two.invalid/refused.json": answer("refused", ["200 g rice"]),
    "two.invalid/unanswered.testhtml": page("Lonely rice", ["200 g rice"]),
}
SAME, DIFFERENT, SECRET = "one.invalid/same", "two.invalid/different", "two.invalid/refused"
WORDS = ("Plain rice", "Butter rice", "Secret rice", "200 g", "300 g", "butter", "Boil")


def write(folder, files):
    for name, text in files.items():
        (folder / name).parent.mkdir(parents=True, exist_ok=True)
        (folder / name).write_text(text)


@pytest.fixture
def pages(tmp_path, monkeypatch):
    """A page folder that counts as the pinned one."""
    root = tmp_path / "cache"
    write(root / "pages", FILES)
    monkeypatch.setenv("STOCKPOT_PAGES", str(root))
    monkeypatch.setattr(tool, "TREE", tool.tree_id(root / "pages").hex())
    return root


@pytest.fixture
def upstream(tmp_path, monkeypatch):
    """A repository to fetch from, with more in it than the pages."""
    source = tmp_path / "upstream"
    write(source / "tests/test_data", FILES)
    write(source, {"setup.py": "raise SystemExit", "tests/conftest.py": "raise SystemExit"})

    def git(*arguments):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *arguments],
                              cwd=source, check=True, capture_output=True, text=True).stdout.strip()
    git("init", "--quiet")
    git("add", ".")
    git("commit", "--quiet", "-m", "pages")
    monkeypatch.setattr(tool, "SOURCE", source.as_uri())
    monkeypatch.setattr(tool, "COMMIT", git("rev-parse", "HEAD"))
    monkeypatch.setattr(tool, "TREE", git("rev-parse", "HEAD:tests/test_data"))
    monkeypatch.setenv("STOCKPOT_PAGES", str(tmp_path / "cache"))
    return tmp_path / "cache"


def run(*arguments):
    assert tool.main(["run", "--processes", "1", *arguments]) == 0
    return newest()


@pytest.fixture(scope="module")
def first(tmp_path_factory):
    """The report of one ordinary run, with what it printed. Most checks read it, since each run starts processes."""
    root = tmp_path_factory.mktemp("first")
    write(root / "pages", FILES)
    with pytest.MonkeyPatch.context() as patch, contextlib.redirect_stdout(io.StringIO()) as printed:
        patch.setenv("STOCKPOT_PAGES", str(root))
        patch.setattr(tool, "TREE", tool.tree_id(root / "pages").hex())
        return run("--processes", "2"), printed.getvalue()


def newest():
    root = pathlib.Path(os.environ["STOCKPOT_PAGES"])
    return json.loads(max((root / "reports").glob("*.json"), key=lambda path: path.stat().st_mtime_ns).read_text())


def test_fetch_keeps_only_the_pinned_test_data(upstream, capsys):
    assert tool.main(["fetch"]) == 0
    assert [path.name for path in upstream.iterdir()] == ["pages"]
    assert {path.relative_to(upstream / "pages").as_posix() for path in upstream.rglob("*.*") if path.is_file()} == set(FILES)
    assert run()["pages_commit"] == tool.COMMIT
    capsys.readouterr()
    assert tool.main(["fetch"]) == 0
    assert "already" in capsys.readouterr().out
    with pytest.raises(SystemExit):
        tool.main(["fetch", "--commit", "main"])


def test_a_stopped_or_wrong_fetch_is_not_scored(upstream, monkeypatch, capsys):
    pinned = tool.TREE
    monkeypatch.setattr(tool, "TREE", "0" * 40)
    assert tool.main(["fetch"]) == 1
    assert list(upstream.iterdir()) == []
    monkeypatch.setattr(tool, "TREE", pinned)
    monkeypatch.setattr(tool, "SOURCE", (upstream / "nowhere").as_uri())
    assert tool.main(["fetch"]) == 1
    assert "fetch` again" in capsys.readouterr().err
    assert list(upstream.iterdir()) == []
    assert tool.main(["run"]) == 1


def test_two_fetches_at_once_keep_one_folder(upstream, monkeypatch, capsys):
    real = subprocess.run

    def meanwhile(command, **options):
        result = real(command, **options)
        if "checkout" in command:
            write(upstream / "pages", FILES)
        return result
    monkeypatch.setattr(tool.subprocess, "run", meanwhile)
    assert tool.main(["fetch"]) == 0
    assert [path.name for path in upstream.iterdir()] == ["pages"]
    assert "Another fetch" in capsys.readouterr().out


def test_fetch_keeps_a_folder_that_is_not_the_pinned_one(upstream):
    write(upstream / "pages", {"mine.txt": "keep me"})
    assert tool.main(["fetch"]) == 0
    assert tool.is_pinned(upstream / "pages")
    [old] = upstream.glob("pages-replaced-*")
    assert (old / "mine.txt").read_text() == "keep me"


def test_the_default_folder_names_the_commit(monkeypatch, tmp_path):
    monkeypatch.delenv("STOCKPOT_PAGES", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert tool.folder() == (tmp_path / ".cache/stockpot/recipe-scrapers" / tool.COMMIT).resolve()


@pytest.mark.parametrize("command", ["fetch", "run"])
def test_a_folder_inside_the_repository_is_refused(command, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(tool, "SOURCE", (tmp_path / "nowhere").as_uri())  # Nothing to download if the check breaks.
    (tmp_path / "link").symlink_to(BACKEND)
    (tmp_path / "half").mkdir()
    (tmp_path / "half/reports").symlink_to(BACKEND)
    main_checkout = pathlib.Path(subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                                                cwd=BACKEND, check=True, capture_output=True, text=True).stdout.strip())
    for place in (BACKEND / "t04-pages", main_checkout / "t04-pages", main_checkout.parent / "t04-pages",
                  tmp_path / "link/t04-pages", tmp_path / "half"):
        monkeypatch.setenv("STOCKPOT_PAGES", str(place))
        assert tool.main([command]) == 1
        assert "inside a Git repository" in capsys.readouterr().err
        assert not (place / "pages").exists()
    assert not (BACKEND / "t04-pages").exists()


def test_a_bad_folder_gives_the_command_to_run(pages, capsys):
    def refused():
        assert tool.main(["run"]) == 1
        written = capsys.readouterr()
        assert written.out == "" and written.err.count("\n") == 1
        assert "scripts.measure_imports fetch`" in written.err
        assert not (pages / "reports").exists()

    file = pages / "pages" / f"{SAME}.json"
    text = file.read_text()
    file.write_text(text + " ")
    refused()
    file.unlink()
    refused()
    outside = pages / "outside.json"
    outside.write_text(text)
    file.symlink_to(outside)
    refused()
    file.unlink()
    file.write_text(text)
    assert tool.is_pinned(pages / "pages")
    (pages / "pages/extra.py").write_text("raise SystemExit")
    refused()
    (pages / "pages/extra.py").unlink()
    (pages / "pages").rename(pages / "elsewhere")
    refused()
    (pages / "pages").symlink_to(pages / "elsewhere")
    refused()


def test_the_report_has_every_row(first):
    report, printed = first
    ours, library = report["counts"]["importer"], report["counts"]["library"]
    reason = "Source contains credential metadata. Remove it before capture."
    assert ours == {"refused": [1, 3], "reasons": {reason: 1}, "ingredients": [1, 3], "letters": [1, 3],
                    "another": [0, 3], "any": [1, 3], "steps": [2, 3], "groups": [0, 1], "wrong_number": [1, 2]}
    assert library == {"refused": [0, 3], "reasons": {}, "ingredients": [2, 3], "letters": [2, 3], "steps": [3, 3],
                       "groups": [0, 1], "wrong_number": [1, 3]}
    for label, _, _ in tool.ROWS.values():
        assert label in printed
    assert reason in printed and "1 of 3" in printed


def test_every_page_is_counted_once(pages, monkeypatch, capsys):
    class Quoting(Exception):
        pass

    read = cards.extract_cards

    def fails(raw, *arguments, **options):
        if b"Butter" in raw:
            raise Quoting("300 g rice")
        return read(raw, *arguments, **options)
    monkeypatch.setattr(cards, "extract_cards", fails)
    report = run()
    assert report["counts"]["importer"]["refused"] == [2, 3]
    assert report["pages"][DIFFERENT]["importer"]["refused"] == "Quoting"
    assert report["pages"][DIFFERENT]["importer"]["wrong_number"] is None
    assert not any(report["pages"][DIFFERENT]["importer"][row] for row in ("ingredients", "steps", "any", "groups"))
    assert set(report["pages"]) == {SAME, DIFFERENT, SECRET}
    assert report["without_expected_answer"] == ["two.invalid/unanswered"]
    assert "two.invalid/unanswered" in capsys.readouterr().out
    monkeypatch.setattr(Quoting, "__new__", lambda *_: ValueError())
    report = run()
    assert report["counts"]["importer"]["refused"] == [2, 3]
    assert report["pages"][DIFFERENT]["importer"]["refused"] == "ValueError"


def test_letters_groups_and_other_candidates_are_told_apart(monkeypatch):
    expected = tool.expected(json.loads(answer("x", ["1 cup rice (white)", "salt"], groups=[
        {"purpose": None, "ingredients": ["1 cup rice (white)"]}, {"purpose": "To serve", "ingredients": ["salt"]}])))
    right = {"ingredients": [{"text": "1 Cup rice (white)"}, {"text": "Salt", "group": "to serve"}],
             "steps": [{"text": "Boil the water."}, {"text": "Add the rice."}]}
    brackets = {**right, "ingredients": [{"text": "1 cup rice ((white))"}, {"text": "salt"}]}

    def rows(document, *others):
        result = tool.score(expected, lambda *_: (document, list(others), document), b"", "")
        return {row for row, value in result.items() if value}
    assert rows(right) == {"ingredients", "letters", "any", "steps", "groups"}
    assert rows(brackets, right) == {"letters", "another", "any", "steps"}
    assert rows({**right, "ingredients": right["ingredients"][::-1]}) == {"steps"}
    assert rows({**right, "ingredients": [{"text": "2 cup rice (white)"}, {"text": "salt"}]}) == {"steps", "wrong_number"}


def test_the_selected_candidate_is_the_import(monkeypatch):
    first, second = ({"ingredients": [{"text": text}], "steps": []} for text in ("salt", "rice"))
    evidence = {"candidates": [{"document": first}, {"document": second}], "selected": 1}
    monkeypatch.setattr(cards, "extract_cards", lambda *_: (second, evidence))
    assert tool.importer(b"", "") == (second, [first], second)


def test_each_page_is_read_at_its_own_address(pages, monkeypatch):
    def refuses(raw, media_type, origin):
        raise type(origin.removeprefix(ADDRESS), (Exception,), {})
    monkeypatch.setattr(cards, "extract_cards", refuses)
    monkeypatch.setitem(tool.evaluation.BASELINES, "library_recipe_scrapers", ("x", refuses))
    for name, result in run()["pages"].items():
        assert {result[reader]["refused"] for reader in tool.READERS} == {name.split("/")[1]}


def test_the_flag_lifts_only_the_credential_check(pages, monkeypatch, capsys):
    write(pages / "pages", {"two.invalid/bell.testhtml": page("Bell", ["200 g rice"]) + "\x07",
                            "two.invalid/bell.json": answer("bell", ["200 g rice"])})
    monkeypatch.setattr(tool, "TREE", tool.tree_id(pages / "pages").hex())
    report = run("--ignore-credential-check")
    assert report["ignore_credential_check"] is True
    assert "credential check off" in capsys.readouterr().out
    assert report["pages"][SECRET]["importer"]["ingredients"] is True
    assert report["counts"]["importer"]["reasons"] == {"Source contains invalid control characters": 1}
    # The product's own check is as it was.
    with pytest.raises(ValueError, match="credential metadata"):
        capture.extract(FILES[f"{SECRET}.testhtml"].encode(), "text/html")


def test_an_importer_without_check_is_measured(pages, monkeypatch):
    read = cards.extract_cards
    monkeypatch.setattr(cards, "extract_cards", lambda raw, media_type, origin=None: read(raw, media_type, origin))
    assert run()["counts"]["importer"]["refused"] == [1, 3]
    assert run("--ignore-credential-check")["counts"]["importer"]["refused"] == [0, 3]


@pytest.mark.parametrize("reach", [
    lambda: socket.create_connection(("127.0.0.1", 9)),
    lambda: socket.gethostbyname("stockpot.invalid"),
    lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b"x", ("127.0.0.1", 9)),
    lambda: subprocess.run(["true"]),
])
def test_a_page_that_reaches_out_stops_the_run(pages, monkeypatch, capsys, reach):
    # `library_recipe` swallows the error, as it does for every fault of the library.
    monkeypatch.setattr(cards, "scrape_html", lambda *_, **__: reach())
    assert tool.main(["run", "--processes", "1"]) == 1
    assert "stopped the run (it called " in capsys.readouterr().err
    assert not (pages / "reports").exists()


def test_a_page_that_hangs_is_named(pages, monkeypatch, capsys):
    # The last page hangs in both readers, and the importer catches every Exception of the library. The other worker
    # started its own last page earlier, so a time limit that is still set there would go off first.
    monkeypatch.setattr(tool, "PAGE_SECONDS", 0.7)

    def hangs(html, *_, **__):
        while "Secret" in html:
            pass
        time.sleep(0.1)  # So the last page starts well after the one before it.
        raise ValueError
    for module in (cards, tool.evaluation, tool):
        monkeypatch.setattr(module, "scrape_html", hangs)
    assert tool.main(["run", "--processes", "2", "--ignore-credential-check"]) == 1
    assert f"{SECRET} stopped the run (it took more than" in capsys.readouterr().err


def test_a_slow_page_is_named_even_if_a_library_catches_everything(pages, monkeypatch, capsys):
    monkeypatch.setattr(tool, "PAGE_SECONDS", 0.1)

    def stubborn(*_):
        try:
            while True:
                pass
        except BaseException:
            raise ValueError from None
    monkeypatch.setattr(tool, "importer", stubborn)
    assert tool.main(["run", "--processes", "1"]) == 1
    assert f"{SAME} stopped the run (it took more than" in capsys.readouterr().err


def test_a_fault_in_the_scoring_names_the_page(pages, monkeypatch, capsys):
    def breaks(*_):
        raise TimeoutError("200 g rice")
    monkeypatch.setattr(tool.evaluation, "score_case", breaks)
    assert tool.main(["run", "--processes", "1"]) == 1
    assert capsys.readouterr().err == f"The page {SAME} stopped the run (it raised TimeoutError), so nothing was scored.\n"


def test_page_text_needs_show(pages, monkeypatch, capfd):
    read = cards.extract_cards

    def talks(raw, *arguments):
        os.write(1, raw)
        os.write(2, raw)
        return read(raw, *arguments)
    monkeypatch.setattr(cards, "extract_cards", talks)
    counts = run()["counts"]
    path = next((pages / "reports").glob("*.json"))
    assert tool.main(["compare", str(path), str(path)]) == 0
    text = "".join(capfd.readouterr()) + path.read_text()
    assert not [word for word in WORDS if word in text]

    before = path.read_bytes()
    assert tool.main(["run", "--show", DIFFERENT]) == 0
    shown = capfd.readouterr().out
    assert "[For the pan] 200 g rice" in shown and "300 g rice" in shown and "Plain rice" not in shown
    assert tool.main(["compare", str(path), str(path), "--show", DIFFERENT]) == 0
    assert "300 g rice" in capfd.readouterr().out
    monkeypatch.setattr(tool, "our_code", lambda: {"commit": "a" * 40, "changed": True})
    assert tool.main(["run", "--show", DIFFERENT]) == 0
    assert f"Imported now by {'a' * 12} with uncommitted changes" in capfd.readouterr().out
    assert [path.read_bytes() for path in (pages / "reports").iterdir()] == [before]
    assert tool.main(["run", "--show", "two.invalid/nothing"]) == 1
    assert counts["importer"]["refused"] == [1, 3]


def test_shown_text_cannot_steer_the_terminal(pages, monkeypatch, capsys):
    write(pages / "pages", {f"{SAME}.testhtml": page("Plain rice", ["200 g \u009b2J rice"])})
    monkeypatch.setattr(tool, "TREE", tool.tree_id(pages / "pages").hex())
    assert tool.main(["run", "--show", SAME]) == 0
    assert "200 g \\x9b2J rice" in capsys.readouterr().out


def test_a_second_run_gives_the_same_counts(pages, first):
    assert run() == first[0]


def saved(path, report, **changed):
    path.write_text(json.dumps({**report, **changed}))
    return str(path)


def test_compare_names_pages_in_both_directions(pages, first, tmp_path, monkeypatch, capsys):
    first = saved(tmp_path / "first.json", first[0])
    read = cards.extract_cards

    def swapped(raw, media_type, origin):
        # The wrong page is now right, and the right one is refused.
        if b"Plain rice" in raw:
            raise TimeoutError
        return read(raw.replace(b"300 g", b"200 g").replace(TOKEN.encode(), b""), media_type, origin)
    monkeypatch.setattr(cards, "extract_cards", swapped)
    second = saved(tmp_path / "second.json", run())
    capsys.readouterr()

    def blocks(*paths):
        assert tool.main(["compare", *paths]) == 0
        printed = capsys.readouterr().out
        assert tool.BIAS in printed
        return {block.splitlines()[0]: [line.strip() for line in block.splitlines()[1:]]
                for block in printed.split("\n\n")[1:]}
    found = blocks(first, second)
    assert found["Importer · Refused · better · 1"] == [SECRET]
    assert found["Importer · Refused · worse · 1"] == [SAME]
    assert found["Importer · Ingredients the same · better · 2"] == [DIFFERENT, SECRET]
    assert found["Importer · Ingredients the same · worse · 1"] == [SAME]
    assert found["Importer · Pages with a wrong number, of pages read · better · 1"] == [DIFFERENT]
    assert not [title for title in found if title.startswith("Library")]
    back = blocks(second, first)
    assert back["Importer · Ingredients the same · better · 1"] == [SAME]
    assert back["Importer · Pages with a wrong number, of pages read · worse · 1"] == [DIFFERENT]
    assert blocks(first, first) == {"No page changed.": []}

    def refuses(*_):
        raise TimeoutError
    monkeypatch.setattr(cards, "extract_cards", refuses)
    refused = blocks(first, saved(tmp_path / "third.json", run()))
    assert refused["Importer · Refused · worse · 2"] == [SAME, DIFFERENT]
    assert not [title for title in refused if "wrong number" in title]


def test_compare_refuses_other_pages(first, tmp_path, capsys):
    report, _ = first
    first = saved(tmp_path / "first.json", report)
    for path in (saved(tmp_path / "other.json", report, pages_commit="0" * 40), str(tmp_path / "missing.json"),
                 saved(tmp_path / "newer.json", report, format=2)):
        assert tool.main(["compare", first, path]) == 1
        written = capsys.readouterr()
        assert written.out == "" and "scripts.measure_imports run`" in written.err
    assert tool.main(["compare", first, saved(tmp_path / "library.json", report, library_version="0",
                                              ignore_credential_check=True)]) == 0
    printed = capsys.readouterr().out
    assert "recipe-scrapers version differs" in printed and "Only one of them has the credential check on" in printed


def test_each_report_states_the_bias_and_the_library_score(first):
    report, printed = first
    assert tool.BIAS in printed and tool.BIAS in report["bias"]
    assert "Library alone" in printed and report["counts"]["library"]["ingredients"] == [2, 3]
    assert "verified" not in (printed + json.dumps(report)).lower()


def test_a_report_names_what_it_measured(pages, first, monkeypatch):
    report, _ = first
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=BACKEND, capture_output=True, text=True).stdout.strip()
    assert report["code"]["commit"] == head and report["pages_commit"] == tool.COMMIT
    assert report["library_version"] == tool.importlib.metadata.version("recipe-scrapers")
    # The names of the files are the point here, so the pages are scored once.
    monkeypatch.setattr(tool, "in_workers", lambda *_, **__: report["pages"])
    clean, edited = ({"commit": "a" * 40, "changed": changed, "digest": "d" * 64} for changed in (False, True))
    monkeypatch.setattr(tool, "our_code", lambda: clean)
    run()
    run("--ignore-credential-check")
    monkeypatch.setattr(tool.importlib.metadata, "version", lambda _: "99")
    run()
    monkeypatch.setattr(tool, "our_code", lambda: edited)
    assert run()["code"]["changed"] is True
    monkeypatch.setattr(tool, "our_code", lambda: {**edited, "digest": "e" * 64})
    run()
    assert len(list((pages / "reports").iterdir())) == 5


def test_a_run_writes_only_its_report_and_opens_no_database(pages, tmp_path, monkeypatch):
    def no_database(*_, **__):
        raise AssertionError("A database was opened")
    monkeypatch.setattr(sqlite3, "connect", no_database)
    before = set(tmp_path.rglob("*"))
    report = run()
    assert report["counts"]["importer"]["refused"] == [1, 3]
    [folder, file] = sorted(set(tmp_path.rglob("*")) - before)
    assert folder == pages / "reports" and file.parent == folder
