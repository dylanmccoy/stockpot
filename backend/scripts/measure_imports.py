"""Measure the importer on the 1,155 saved pages that recipe-scrapers tests itself with.

    uv run python -m scripts.measure_imports fetch
    uv run python -m scripts.measure_imports run [--ignore-credential-check]
    uv run python -m scripts.measure_imports compare <before.json> <after.json>

Read docs/platform/evaluation.md first: the scores show where we differ from the library, not who is right.
The pages belong to their sites. They stay outside the repository, and text from one prints only with --show.
"""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from functools import partial
import hashlib
import importlib.metadata
import inspect
import json
import multiprocessing
import os
import pathlib
import signal
import stat
import subprocess
import sys
import tempfile
import time

from recipe_scrapers import scrape_html

from platform_app import capture, cards, evaluation
from platform_app.evaluation import normalize_text

SOURCE = "https://github.com/hhursev/recipe-scrapers"
# Changing the commit is a reviewed change with new numbers. The second value is what Git says of the folder:
# `git rev-parse <commit>:tests/test_data`.
COMMIT = "b710f283c374cb60768b6e680145c300f54f724b"
TREE = "387bbe2bb622642ef1184b3b69cd8dc53a876070"
SUBFOLDER = "tests/test_data"
COMMAND = "uv run python -m scripts.measure_imports"
BIAS = ("The expected answers are recipe-scrapers' own output, and our importer asks that library first since #389. "
        "A high score shows that we agree with the library, not that an import is right.")
LIBRARY_NOTE = "The library alone refuses a page if it raises an error for any part of it."
FORMAT = 1
PAGE_SECONDS = 60  # The slowest page takes a few.

READERS = {"importer": "Importer", "library": "Library alone"}
# Each row, whether True is good, and whether only the importer has it.
ROWS = {
    "ingredients": ("Ingredients the same", True, False),
    "letters": ("Ingredients the same, letters and digits only", True, False),
    "another": ("Ingredients the same in a candidate not selected", True, True),
    "any": ("Ingredients the same in any candidate", True, True),
    "steps": ("Steps the same", True, False),
    "groups": ("Ingredients and groups the same, of pages with named groups", True, False),
    "wrong_number": ("Pages with a wrong number, of pages read", False, False),
}
# What no page may cause. The library's errors are swallowed on the way, so each attempt is also written down.
FORBIDDEN = {"socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyaddr",
             "socket.getnameinfo", "socket.sendto", "socket.sendmsg", "subprocess.Popen", "os.system", "os.exec",
             "os.posix_spawn", "webbrowser.open"}


class Refused(Exception):
    """One sentence for the person at the terminal."""


class TooSlow(BaseException):
    """A page is over its time. No Exception, since the importer catches those and would go on."""


# The page folder

def folder() -> pathlib.Path:
    """Where the pages and reports are, never in a repository."""
    named = os.environ.get("STOCKPOT_PAGES")
    root = pathlib.Path(named).expanduser() if named else (
        pathlib.Path.home() / ".cache/stockpot/recipe-scrapers" / COMMIT)
    for path in (root, root / "pages", root / "reports"):
        place = path.resolve()
        if any((parent / ".git").exists() for parent in (place, *place.parents)):
            raise Refused(f"{path} is inside a Git repository, so set STOCKPOT_PAGES to a folder outside it "
                          f"and run `{COMMAND} fetch`.")
    return root.resolve()


def tree_id(path: pathlib.Path) -> bytes:
    """The ID that Git gives a folder with these files. A link or a special file has none."""
    entries = []
    for entry in os.scandir(path):
        mode = entry.stat(follow_symlinks=False).st_mode
        name = os.fsencode(entry.name)
        if stat.S_ISDIR(mode):
            entries.append((name + b"/", b"40000 " + name + b"\0" + tree_id(pathlib.Path(entry.path))))
        elif stat.S_ISREG(mode):
            content = pathlib.Path(entry.path).read_bytes()
            entries.append((name, b"100644 " + name + b"\0" + hashlib.sha1(b"blob %d\0" % len(content) + content).digest()))
        else:
            raise ValueError("Neither a file nor a folder")
    body = b"".join(line for _, line in sorted(entries))
    return hashlib.sha1(b"tree %d\0" % len(body) + body).digest()


def is_pinned(pages: pathlib.Path) -> bool:
    try:
        return not pages.is_symlink() and tree_id(pages).hex() == TREE
    except (OSError, ValueError):
        return False


def fetch() -> None:
    root = folder()
    pages = root / "pages"
    if is_pinned(pages):
        print(f"The pages are already in {pages}")
        return
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".fetch-", dir=root) as work:
        def git(*arguments):
            # No hook or template of this machine runs, and no variable of a calling Git points it elsewhere.
            environment = {name: value for name, value in os.environ.items() if not name.startswith("GIT_")}
            result = subprocess.run(
                ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", "-c", "gc.auto=0", *arguments],
                cwd=work, env={**environment, "GIT_TERMINAL_PROMPT": "0"}, capture_output=True, text=True)
            if result.returncode:
                raise Refused(f"The download failed ({(result.stderr.strip().splitlines() or ['no reason given'])[-1]}), "
                              f"so run `{COMMAND} fetch` again.")

        print(f"Downloading 57 MB from {SOURCE} at {COMMIT[:12]}")
        git("init", "--quiet", "--template=")
        git("remote", "add", "origin", SOURCE)
        git("fetch", "--quiet", "--depth=1", "--filter=blob:none", "origin", COMMIT)
        # Only a sparse checkout asks for all the files in one request.
        git("sparse-checkout", "set", "--no-cone", f"/{SUBFOLDER}/")
        git("checkout", "--quiet", "--detach", COMMIT)
        new = pathlib.Path(work, SUBFOLDER)
        if not is_pinned(new):
            raise Refused(f"The download is not the pinned page folder, so run `{COMMAND} fetch` again.")
        if is_pinned(pages):
            print(f"Another fetch has put the pages in {pages}")
            return
        if pages.exists() or pages.is_symlink():
            old = root / f"pages-replaced-{time.time_ns()}"
            pages.rename(old)
            print(f"The old folder was not the pinned one. It is now {old}, and you can delete it.")
        new.rename(pages)
    print(f"The pages are in {pages}")


def checked_folder() -> pathlib.Path:
    root = folder()
    if not is_pinned(root / "pages"):
        raise Refused(f"{root / 'pages'} is missing, incomplete or not the pinned commit, so run `{COMMAND} fetch`.")
    return root


# One page, in a worker

# Why the page in hand has to stop the run. The importer swallows the errors of the library, so raising is not enough.
troubles: list[str] = []


def start_worker(ignore_credential_check: bool) -> None:
    # Libraries can quote a page in a warning or a log.
    silent = os.open(os.devnull, os.O_WRONLY)
    os.dup2(silent, 1)
    os.dup2(silent, 2)

    # `evaluation._block_network` misses some calls and does not say that a page tried.
    def refuse(event, _arguments):
        if event in FORBIDDEN:
            troubles.append(f"it called {event}")
            raise RuntimeError("A saved page may not do this")
    sys.addaudithook(refuse)

    def too_slow(*_):
        troubles.append(f"it took more than {PAGE_SECONDS} s")
        raise TooSlow
    signal.signal(signal.SIGALRM, too_slow)
    if ignore_credential_check:
        setattr(capture, "check_secrets", lambda *_: None)


def lines(value) -> list[dict]:
    if isinstance(value, str):
        value = value.splitlines()
    return [{"text": text, "group": None} for text in value or [] if text.strip()]


def expected(answer: dict) -> dict:
    groups = [{"text": text, "group": group.get("purpose")} for group in answer.get("ingredient_groups") or []
              for text in group["ingredients"]]
    return {"ingredients": lines(answer["ingredients"]),
            "steps": lines(answer.get("instructions_list") or answer.get("instructions")),
            "groups": groups if any(line["group"] for line in groups) else None}


def importer(raw: bytes, origin: str) -> tuple[dict, list[dict], dict | None]:
    document, evidence = cards.extract_cards(raw, "text/html", origin)
    others = [candidate["document"] for index, candidate in enumerate(evidence["candidates"])
              if index != evidence["selected"]]
    return document, others, document


def library(raw: bytes, origin: str) -> tuple[dict, list[dict], dict | None]:
    document = evaluation.BASELINES["library_recipe_scrapers"][1](raw, "text/html", origin)
    # The baseline leaves the groups out.
    scraper = scrape_html(raw.decode("utf-8-sig"), origin, online=False, supported_only=False, best_image=False)
    try:
        groups = [{"text": text, "group": group.purpose} for group in scraper.ingredient_groups()
                  for text in group.ingredients]
    except Exception:
        return document, [], None
    return document, [], {"ingredients": groups}


def reason(error: Exception) -> str:
    """The importer's own fixed sentence. Another message can quote the page, so it gives only its type."""
    text = str(error)
    if text and isinstance(error, ValueError) and f'"{text}"' in inspect.getsource(capture):
        return text
    return type(error).__name__


def texts(document: dict, field: str = "ingredients") -> list[str]:
    return [normalize_text(line["text"]) for line in document[field]]


def letters(document: dict) -> list[str]:
    return ["".join(filter(str.isalnum, text)) for text in texts(document)]


def grouped(document: dict) -> list[tuple[str, str]]:
    return [(normalize_text(line["text"]), normalize_text(line.get("group") or "")) for line in document["ingredients"]]


def score(answer: dict, read, raw: bytes, origin: str) -> dict:
    named = answer["groups"] is not None
    try:
        document, others, with_groups = read(raw, origin)
    except Exception as error:
        return {"refused": reason(error), "groups": False if named else None, "wrong_number": None,
                **{row: False for row in ("ingredients", "letters", "another", "any", "steps")}}
    same = texts(document) == texts(answer)
    another = any(texts(other) == texts(answer) for other in others)
    return {
        "refused": None,
        "ingredients": same,
        "letters": letters(document) == letters(answer),
        "another": another,
        "any": same or another,
        "steps": texts(document, "steps") == texts(answer, "steps"),
        "groups": bool(with_groups) and grouped(with_groups) == grouped({"ingredients": answer["groups"]})
        if named else None,
        "wrong_number": evaluation.score_case(answer, document)["wrong_numbers"]["count"] > 0,
    }


def load(pages: pathlib.Path, name: str) -> tuple[bytes, dict, str]:
    answer = json.loads((pages / f"{name}.json").read_bytes())
    # With another address the library skips its rules for the site.
    return (pages / f"{name}.testhtml").read_bytes(), expected(answer), answer["canonical_url"]


def on_one_page(task, pages: pathlib.Path, name: str) -> tuple[str, dict, list[str]]:
    """Do the task, and say why the page has to stop the run, if it does."""
    troubles.clear()
    result = {}
    try:
        # Again after each period, in case a library catches everything.
        signal.setitimer(signal.ITIMER_REAL, PAGE_SECONDS, PAGE_SECONDS)
        result = task(pages, name)
    except TooSlow:
        pass  # Already in `troubles`.
    except Exception as error:
        troubles.append(f"it raised {type(error).__name__}")
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)  # Or it goes off while this worker waits for another page.
    return name, result, list(troubles)


def measure(pages: pathlib.Path, name: str) -> dict:
    raw, answer, origin = load(pages, name)
    result = {"importer": score(answer, importer, raw, origin), "library": score(answer, library, raw, origin)}
    for row, (_, _, ours_only) in ROWS.items():
        if ours_only:
            del result["library"][row]
    return result


def page_text(pages: pathlib.Path, name: str) -> dict:
    raw, answer, origin = load(pages, name)
    shown = {"Expected": {**answer, "ingredients": answer["groups"] or answer["ingredients"]}}
    try:
        shown["Imported"] = importer(raw, origin)[0]
    except Exception as error:
        shown["Imported"] = {"refused": reason(error)}
    return shown


def in_workers(task, pages: pathlib.Path, names: list[str], *, processes: int, ignore: bool) -> dict:
    """One page per task. A forked worker keeps the changes of `start_worker` to itself."""
    with ProcessPoolExecutor(processes, multiprocessing.get_context("fork"), start_worker, (ignore,)) as pool:
        try:
            done = {}
            for name, result, why in pool.map(partial(on_one_page, task, pages), names):
                if why:
                    raise Refused(f"The page {name} stopped the run ({', '.join(sorted(set(why)))}), "
                                  "so nothing was scored.")
                done[name] = result
            return done
        except BrokenProcessPool:
            raise Refused("A worker process died, perhaps for lack of memory, so nothing was scored.") from None
        finally:
            pool.shutdown(cancel_futures=True)


# The report

def our_code() -> dict:
    here = pathlib.Path(__file__).resolve().parents[1]
    if pathlib.Path(cards.__file__).resolve().parents[1] != here:
        raise Refused(f"The importer came from another folder, so run `{COMMAND} run` in {here}.")

    def git(*arguments):
        return subprocess.run(["git", *arguments], cwd=here, capture_output=True, text=True, check=True).stdout.strip()
    files = b"".join(path.read_bytes() for path in sorted((here / "platform_app").rglob("*.py")))
    return {"commit": git("rev-parse", "HEAD"), "changed": bool(git("status", "--porcelain", "--", "platform_app")),
            "digest": hashlib.sha256(files).hexdigest()}


def page_names(pages: pathlib.Path) -> tuple[list[str], list[str]]:
    """The pages with an expected answer, and those without."""
    def stems(suffix):
        return {path.relative_to(pages).as_posix().removesuffix(suffix) for path in pages.rglob("*" + suffix)}
    saved, answered = stems(".testhtml"), stems(".json")
    return sorted(saved & answered), sorted(saved - answered)


def totals(results: dict) -> dict:
    """For each reader and row, how many pages it holds for and of how many."""
    counts = {}
    for reader in READERS:
        pages = [page[reader] for page in results.values()]
        reasons = Counter(page["refused"] for page in pages if page["refused"])
        counts[reader] = {"refused": [reasons.total(), len(pages)], "reasons": dict(reasons.most_common())}
        for row in ROWS:
            if row in pages[0]:
                values = [page[row] for page in pages if page[row] is not None]
                counts[reader][row] = [sum(values), len(values)]
    return counts


def importer_name(code: dict) -> str:
    return code["commit"][:12] + (" with uncommitted changes" if code["changed"] else "")


def conditions(report: dict) -> str:
    check = ("off, as for a page fetched by its address since #388" if report["ignore_credential_check"]
             else "on, as for a pasted or saved page, and for every page before #388")
    return (f"Importer {importer_name(report['code'])} · pages {report['pages_commit'][:12]} · "
            f"recipe-scrapers {report['library_version']} · credential check {check}")


def table(report: dict) -> str:
    counts = report["counts"]

    def cell(reader, row):
        if row not in counts[reader]:
            return "–"
        count, of = counts[reader][row]
        return f"{count:,} of {of:,}" + (f" ({count / of:.1%})" if of else "")
    head = [("", *READERS.values()), ("Refused", *(cell(reader, "refused") for reader in READERS))]
    names = [name for reader in READERS for name in counts[reader]["reasons"]]
    head += [("  " + name, *(f"{counts[reader]['reasons'].get(name, 0):,}" for reader in READERS))
             for name in dict.fromkeys(names)]
    head += [(label, *(cell(reader, row) for reader in READERS)) for row, (label, _, _) in ROWS.items()]
    width = max(len(line[0]) for line in head)
    return "\n".join(f"{label:<{width}}  {ours:>22}  {theirs:>22}" for label, ours, theirs in head)


def run(*, ignore: bool, processes: int) -> pathlib.Path:
    root = checked_folder()
    code = our_code()
    started = time.monotonic()
    names, unanswered = page_names(root / "pages")
    results = in_workers(measure, root / "pages", names, processes=processes, ignore=ignore)
    report = {"format": FORMAT, "bias": f"{BIAS} {LIBRARY_NOTE}", "code": code, "pages_commit": COMMIT,
              "library_version": importlib.metadata.version("recipe-scrapers"), "ignore_credential_check": ignore,
              "counts": totals(results), "without_expected_answer": unanswered, "pages": results}
    # Whatever sets two runs apart is in the name, so the one before is still there to compare with.
    name = [code["commit"][:12], *([f"changed-{code['digest'][:8]}"] if code["changed"] else []),
            f"library-{report['library_version']}", *(["no-credential-check"] if ignore else [])]
    path = root / "reports" / f"{'-'.join(name)}.json"
    path.parent.mkdir(exist_ok=True)
    part = path.with_suffix(f".{os.getpid()}.part")
    part.write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    part.replace(path)
    print(conditions(report))
    print(BIAS + "\n")
    print(table(report))
    print(f"\n{LIBRARY_NOTE}")
    if unanswered:
        print(f"Left out, without an expected answer: {', '.join(unanswered)}")
    print(f"\n{len(names):,} pages in {time.monotonic() - started:.0f} s with {processes} processes. Saved as {path}")
    return path


def show(name: str, *, ignore: bool) -> None:
    """The expected and imported lines of one page, read now and saved nowhere."""
    pages = checked_folder() / "pages"
    code = our_code()
    if name not in page_names(pages)[0]:
        raise Refused(f"There is no page {name!r} with an expected answer, so take a name from a saved report.")

    def printable(text):
        return "".join(char if char.isprintable() else repr(char)[1:-1] for char in text)
    for title, document in in_workers(page_text, pages, [name], processes=1, ignore=ignore)[name].items():
        by = f" now by {importer_name(code)}" if title == "Imported" else ""
        print(f"\n{title}{by} · {name}")
        if "refused" in document:
            print(f"  Refused · {document['refused']}")
            continue
        for field in ("ingredients", "steps"):
            print(f"  {field}")
            for line in document[field]:
                print("    " + printable((f"[{line['group']}] " if line.get("group") else "") + line["text"]))


def saved(path: pathlib.Path) -> dict:
    try:
        report = json.loads(path.read_bytes())
        if report["format"] == FORMAT:
            return report
    except (OSError, ValueError, KeyError, TypeError):
        pass
    raise Refused(f"{path} is not a saved report, so make one with `{COMMAND} run`.")


def changes(before: dict, after: dict) -> list[tuple[str, dict[str, list[str]]]]:
    """For each reader and row, the pages that got better or worse. A refusal for another reason is neither."""
    found = []
    for reader, title in READERS.items():
        pairs = [(name, before["pages"][name][reader], after["pages"][name][reader]) for name in sorted(before["pages"])]
        found.append((f"{title} · Refused", {
            "better": [name for name, old, new in pairs if old["refused"] and not new["refused"]],
            "worse": [name for name, old, new in pairs if new["refused"] and not old["refused"]],
            "other reason": [name for name, old, new in pairs
                             if old["refused"] and new["refused"] and old["refused"] != new["refused"]]}))
        for row, (label, good, _) in ROWS.items():
            # A page that is now refused shows no wrong number, which is not better.
            moved = [(name, bool(new[row])) for name, old, new in pairs
                     if row in new and new[row] is not None and bool(old[row]) != new[row]]
            found.append((f"{title} · {label}", {
                "better": [name for name, value in moved if value == good],
                "worse": [name for name, value in moved if value != good]}))
    return found


def compare(first: pathlib.Path, second: pathlib.Path) -> None:
    before, after = saved(first), saved(second)
    if before["pages_commit"] != after["pages_commit"] or before["pages"].keys() != after["pages"].keys():
        raise Refused(f"The two reports are about different pages, so make both again with `{COMMAND} run`.")
    print(f"Before · {conditions(before)}\nAfter  · {conditions(after)}")
    if before["library_version"] != after["library_version"]:
        print("The recipe-scrapers version differs, so a change may come from the library.")
    if before["ignore_credential_check"] != after["ignore_credential_check"]:
        print("Only one of them has the credential check on, so a change may come from that.")
    print(BIAS)
    changed = False
    for title, directions in changes(before, after):
        for direction, names in directions.items():
            if names:
                changed = True
                print(f"\n{title} · {direction} · {len(names):,}")
                print("\n".join(f"  {name}" for name in names))
    if not changed:
        print("\nNo page changed.")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog=COMMAND, description="Measure the importer on 1,155 saved pages")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("fetch", help="download the pages, 57 MB, once for all worktrees")
    run_command = commands.add_parser("run", help="score every page offline and save a report")
    run_command.add_argument("--processes", type=int, default=8, choices=range(1, 65), metavar="1-64")
    run_command.add_argument("--ignore-credential-check", action="store_true",
                             help="read pages that look like they hold a credential, in this script only")
    compare_command = commands.add_parser("compare", help="name the pages that got better or worse")
    compare_command.add_argument("before", type=pathlib.Path)
    compare_command.add_argument("after", type=pathlib.Path)
    run_command.add_argument("--show", metavar="PAGE", help="only print this page's expected and imported lines")
    compare_command.add_argument("--show", metavar="PAGE", help="also print this page's lines, read by today's code")
    options = parser.parse_args(argv)
    try:
        if options.command == "fetch":
            fetch()
        elif options.command == "compare":
            compare(options.before, options.after)
            if options.show:
                show(options.show, ignore=saved(options.after)["ignore_credential_check"])
        elif options.show:
            show(options.show, ignore=options.ignore_credential_check)
        else:
            run(ignore=options.ignore_credential_check, processes=options.processes)
    except Refused as refusal:
        print(refusal, file=sys.stderr)
        return 1
    except OSError as error:
        print(f"`{COMMAND} {options.command}` stopped: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
