"""Run the fixed steps of the ticket workflow, so an agent only reads the result.

Run from ``backend/`` in the ticket's worktree. ``start`` and ``cleanup`` run anywhere.
See docs/platform/testing.md "Ticket workflow commands".

    uv run python -m scripts.ticket_workflow start F05      # check, then make a worktree
    uv run python -m scripts.ticket_workflow draft F05      # push criteria, open the PR
    uv run python -m scripts.ticket_workflow criteria F05   # compare acceptance wording
    uv run python -m scripts.ticket_workflow preflight F05  # before each review round
    uv run python -m scripts.ticket_workflow ready F05 --reviewed <sha> --mark --wait
    uv run python -m scripts.ticket_workflow merges 404 409 # can these PRs merge in this order?
    uv run python -m scripts.ticket_workflow cleanup        # list merged worktrees

Exits 0 when the step holds, 1 when it does not and 2 for unusable input. It uses Git
and ``gh``. It never merges, force-pushes, deletes a branch or judges a review.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from scripts.platform_tickets import (
    BOX,
    COMMAND,
    CRITERION,
    DEFERRED,
    GROUPS,
    ID,
    MERGED,
    NO_OUTCOME,
    NOT_PASSED_LEADS,
    OWNER,
    PASS_LEADS,
    PASSED,
    TEST,
    TICKETS,
    Record,
    Roadmap,
    Ticket,
    UnusableInput,
    check,
    join_wrapped,
    listed,
    read_snapshot,
    section,
    strip_emphasis,
    sync_merged,
    without_names,
)

MAIN = "origin/main"
WORKTREES = Path(".claude/worktrees")
AGENTS = ("claude", "codex", "pi")
SNAPSHOT = "number,title,state,isDraft,mergeCommit,baseRefName,mergedAt,headRefName,headRefOid,url"
STARTER_BODY = "Draft. The ticket is not finished."
# Folders and files a build or test run makes again.
REBUILT = re.compile(
    r"(?:\.venv|node_modules|__pycache__|\.(?:pytest|ruff|mypy)_cache|\.vite|dist"
    r"|dist-platform|test-results|playwright-report|shots|.*\.tsbuildinfo)"
)
# How often, and for how long, `ready --wait` asks GitHub about checks.
POLL_SECONDS, WAIT_SECONDS = 30, 45 * 60


TEST_FOLDERS = ("backend/tests", "frontend/src", "frontend/platform-e2e", "frontend/e2e")
TEST_FILE = re.compile(r"^test_\w+\.py$|\.(?:test|spec)\.[jt]sx?$")
# Slots a draft leaves for results. The reader takes __SHA__ for bold, so find it unread.
SLOT = re.compile(r"__[A-Z][A-Z_]*__")
UNFILLED = re.compile(r"\b[A-Z]+_PENDING\b|<(?:sha|commit|result|count)>|\bTBD\b")


def run(*command: str, cwd: Path | None = None) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            command, cwd=cwd, capture_output=True, text=True, check=False
        )
    except OSError as error:
        raise UnusableInput(f"Cannot run {command[0]}. {error}") from error


def output(*command: str, cwd: Path | None = None) -> str:
    done = run(*command, cwd=cwd)
    if done.returncode:
        said = (done.stderr or done.stdout).strip()
        raise UnusableInput(f"{' '.join(command[:3])} failed. {said}")
    return done.stdout.rstrip("\n")


def git(folder: Path, *args: str) -> str:
    return output("git", "-C", str(folder), *args)


def git_ok(folder: Path, *args: str) -> bool:
    return run("git", "-C", str(folder), *args).returncode == 0


def pull_requests(root: Path, *filters: str, fields: str = SNAPSHOT) -> list[dict]:
    if "--state" not in filters:
        filters = ("--state", "all", *filters)
    said = output(
        "gh", "pr", "list", *filters, "--limit", "1000", "--json", fields, cwd=root
    )
    return json.loads(said)


def count(number: int, noun: str) -> str:
    return f"{number} {noun}{'' if number == 1 else 's'}"


def short(names: list[str], most: int = 8) -> str:
    more = f" and {len(names) - most} more" if len(names) > most else ""
    return ", ".join(names[:most]) + more


def lines(text: str) -> list[str]:
    return [line for line in text.split("\n") if line]


# Worktrees


@dataclass
class Worktree:
    path: Path
    head: str = ""
    branch: str = ""
    locked: bool = False
    prunable: bool = False


def worktrees(root: Path) -> list[Worktree]:
    """Every worktree of this repository. The first is the main checkout."""
    found: list[Worktree] = []
    for line in git(root, "worktree", "list", "--porcelain").split("\n"):
        key, _, value = line.partition(" ")
        if key == "worktree":
            found.append(Worktree(Path(value)))
        elif key == "HEAD":
            found[-1].head = value
        elif key == "branch":
            found[-1].branch = value.removeprefix("refs/heads/")
        elif key in ("locked", "prunable"):
            setattr(found[-1], key, True)
    return found


# Start


def main_roadmap(root: Path, prs: list[dict]) -> Roadmap:
    """The roadmap on origin/main, with merged PRs it has not recorded yet.

    It needs the whole tree. A sync writes nothing while a link has no file.
    """
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder)
        archive = copy / "main.tar"
        git(root, "archive", "-o", str(archive), MAIN)
        with tarfile.open(archive) as tar:
            tar.extractall(copy, filter="data")
        (copy / "prs.json").write_text(json.dumps(prs), encoding="utf-8")
        snapshot = read_snapshot(copy / "prs.json")
        with contextlib.redirect_stdout(io.StringIO()):
            sync_merged(copy, snapshot)
        return Roadmap(copy, snapshot)


def refusal(roadmap: Roadmap, ticket: str, trigger_met: bool) -> str | None:
    """Why this ticket cannot start."""
    row = roadmap.rows.get(ticket)
    if row is None:
        if slices := roadmap.slices(ticket):
            return f"{ticket} is a split parent. Use {listed(slices)}"
        return f"{ticket} has no roadmap row on {MAIN}"
    if ticket not in roadmap.files:
        return f"{ticket} has no ticket file on {MAIN}"
    if row.status.label == MERGED:
        return f"{ticket} is already merged"
    if row.status.label == DEFERRED and not trigger_met:
        return (
            f"{ticket} is Deferred. Once Dylan confirms its trigger, add --trigger-met"
        )
    if blockers := roadmap.blockers(row):
        described = ", ".join(roadmap.describe(need) for need in blockers)
        return f"{ticket} waits for {described}"
    return None


def start(root: Path, ticket: str, agent: str, trigger_met: bool) -> int:
    trees = worktrees(root)
    home, name = trees[0].path, f"stockpot-{ticket.lower()}"
    git(root, "fetch", "-q", "origin")
    prs = pull_requests(root)
    roadmap = main_roadmap(root, prs)
    if reason := refusal(roadmap, ticket, trigger_met):
        print(reason)
        return 1

    pattern = re.compile(rf"(?:.+/)?{re.escape(name)}")
    refs = git(
        root, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"
    )
    local = [
        r[11:]
        for r in lines(refs)
        if r.startswith("refs/heads/") and pattern.fullmatch(r[11:])
    ]
    remote = [
        r[20:]
        for r in lines(refs)
        if r.startswith("refs/remotes/") and pattern.fullmatch(r[20:])
    ]
    branches = list(dict.fromkeys([*local, *remote]))
    if len(branches) > 1:
        print(
            f"{ticket} has several branches: {', '.join(branches)}. Keep one, then start again"
        )
        return 1
    branch = branches[0] if branches else f"{agent}/{name}"
    for pr in prs:
        owned = pr["state"] == "OPEN" and ticket in owners(pr["title"])
        if owned and pr["headRefName"] != branch:
            print(
                f"{ticket} already has an open PR on {pr['headRefName']}: {pr['url']}"
            )
            return 1

    # Keep the main checkout current when nothing in it could be lost.
    edited = git(home, "status", "--porcelain", "--untracked-files=no")
    if trees[0].branch == "main" and not edited:
        run("git", "-C", str(home), "merge", "-q", "--ff-only", MAIN)

    tree = next((t.path for t in trees if t.branch == branch), None)
    how = "resumed"
    if tree is None:
        tree = home / WORKTREES / name
        if tree.exists():
            print(f"{tree} exists but is not on {branch}. Move it, then start again")
            return 1
        if branch in local:
            git(root, "worktree", "add", "-q", str(tree), branch)
        elif branch in remote:
            git(
                root,
                "worktree",
                "add",
                "-q",
                "--track",
                "-b",
                branch,
                str(tree),
                f"origin/{branch}",
            )
        else:
            git(
                root,
                "worktree",
                "add",
                "-q",
                "--no-track",
                "-b",
                branch,
                str(tree),
                MAIN,
            )
            how = "new"
    ahead = int(git(tree, "rev-list", "--count", f"{MAIN}..HEAD"))
    behind = int(git(tree, "rev-list", "--count", f"HEAD..{MAIN}"))
    if behind and not ahead and not git(tree, "status", "--porcelain"):
        git(tree, "merge", "-q", "--ff-only", MAIN)
        behind = 0

    row = roadmap.rows[ticket]
    has_pr = any(p["state"] == "OPEN" and p["headRefName"] == branch for p in prs)
    progress = review_folder(tree) / "progress.md"
    print(f"{ticket} — {row.title}")
    print(f"Worktree · {tree}")
    print(
        f"Branch · {branch} · {how}, {count(ahead, 'commit')} ahead of {MAIN} {short_sha(tree, MAIN)}"
    )
    print(f"Prerequisites merged · {', '.join(row.needs) or 'none needed'}")
    print(f"Progress · {progress} · {'read it first' if progress.exists() else 'not started'}")
    if behind:
        print(
            f"Behind · {count(behind, 'commit')} behind {MAIN}. Merge it before editing"
        )
    if not ahead:
        print(
            f"Next · Commit the criteria and Ready check alone, then run draft {ticket}"
        )
    elif not has_pr:
        print(f"Next · Run draft {ticket}")
    else:
        print("Next · Continue the ticket")
    return 0


def owners(title: str) -> set[str]:
    return {
        name
        for match in OWNER.finditer(title.strip())
        for name in match.groups()
        if name
    }


def short_sha(folder: Path, ref: str) -> str:
    return git(folder, "rev-parse", "--short", ref)


# Criteria


@dataclass
class Box:
    label: str | None
    wording: str
    details: list[str] = field(default_factory=list)


def wording(text: str) -> str:
    """A criterion without the proof written after its last dash."""
    text = " ".join(text.split())
    *before, last = text.split(" — ")
    named = without_names(last)
    if before and (
        PASS_LEADS.match(named)
        or NOT_PASSED_LEADS.match(named)
        or re.fullmatch(rf"(?:{TEST}[\s.,;·]*)+", last)
    ):
        text = " — ".join(before)
    return text.rstrip(". ")


def split_ticket(text: str) -> tuple[list[Box], dict[str, list[str]]]:
    """The acceptance boxes, and every other line under its `##` heading."""
    boxes: list[Box] = []
    others: dict[str, list[str]] = {}
    heading, indent = "", None
    for line in join_wrapped(strip_emphasis(text).expandtabs().split("\n")):
        if match := BOX.match(line):
            indent, said = len(match[1]), match[3]
            named = CRITERION.match(said)
            label = named[1] if named else None
            boxes.append(Box(label, wording(said[named.end() :] if named else said)))
            continue
        if not line.strip():
            continue
        if indent is not None and len(line) - len(line.lstrip()) > indent:
            boxes[-1].details.append(" ".join(line.split()))
            continue
        indent = None
        if match := re.match(r"## (.+)", line):
            heading = match[1].strip()
        others.setdefault(heading, []).append(" ".join(line.split()))
    return boxes, others


@dataclass
class Guard:
    """What changed in the acceptance record. Only an amendment may change a baseline."""

    failures: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    commit: str | None = None

    def compare(
        self, before: str, now: str, where: str, amended: dict[str, Box]
    ) -> None:
        old, old_other = split_ticket(before)
        new, new_other = split_ticket(now)
        current = {box.label: box for box in new if box.label}
        texts = {box.wording for box in new}
        for box in old:
            if box.label is None:
                if box.wording not in texts:
                    self.fail(
                        f"A criterion in {where} was removed or reworded: {box.wording}"
                    )
                continue
            box = amended.get(box.label, box)
            found = current.get(box.label)
            if found is None:
                self.fail(f"{box.label} was removed since {where}")
            elif not same_wording(box.wording, found.wording):
                self.fail(
                    f"{box.label} was reworded since {where}\n"
                    f"      was: {box.wording}\n      now: {found.wording}"
                )
            else:
                lost = [
                    d
                    for d in box.details
                    if d not in found.details and not is_result(d)
                ]
                if lost:
                    self.fail(
                        f"{box.label} lost detail from {where}: {' / '.join(lost)}"
                    )
        changed = [
            title
            for title, body in old_other.items()
            if title not in ("", "Verification", "Evidence")
            and Counter(body) - Counter(new_other.get(title, []))
        ]
        if changed:
            self.notes.append(f"Text changed since {where} in: {', '.join(changed)}")

    def fail(self, message: str) -> None:
        if message not in self.failures:
            self.failures.append(message)


def same_wording(old: str, new: str) -> bool:
    """Whether a criterion is unchanged, apart from proof added after a dash."""
    if new == old:
        return True
    added = new.removeprefix(old).lstrip(".")
    proof = added.startswith(" — ") and re.search(rf"{TEST}|\]\(", added)
    return new.startswith(old) and bool(proof)


def is_result(detail: str) -> bool:
    """A planned or recorded result under a box, which later work replaces."""
    said = re.sub(r"^[-*+] ", "", detail)
    return bool(
        re.match(r"(?:Evidence|Proof|Planned|Plan|Result|Status|Outcome)\b", said)
        or PASS_LEADS.match(without_names(said))
        or NOT_PASSED_LEADS.match(without_names(said))
        or re.fullmatch(rf"(?:{TEST}[\s.,;·]*)+", said)
    )


def branch_commits(root: Path) -> tuple[str, list[tuple[str, list[str]]]]:
    """The base, then each branch commit with the criteria its `Amends:` lines name."""
    base = git(root, "merge-base", MAIN, "HEAD")
    commits = []
    for sha in lines(
        git(root, "rev-list", "--reverse", "--first-parent", f"{base}..HEAD")
    ):
        trailers = git(
            root, "log", "-1", "--format=%(trailers:key=Amends,valueonly)", sha
        )
        commits.append((sha, re.findall(rf"{ID}-[AS]\d+", trailers)))
    return base, commits


def file_at(root: Path, ref: str, path: str) -> str | None:
    done = run("git", "-C", str(root), "show", f"{ref}:{path}")
    return None if done.returncode else done.stdout


def guard(root: Path, ticket: str) -> Guard:
    found = Guard()
    path = (TICKETS / f"{ticket}.md").as_posix()
    try:
        now = (root / path).read_text(encoding="utf-8")
    except OSError as error:
        raise UnusableInput(f"Cannot read {ticket}. {error}") from error
    _, commits = branch_commits(root)
    found.commit = next((sha for sha, amends in commits if not amends), None)

    amended: dict[str, Box] = {}
    for sha, labels in commits:
        if not labels:
            continue
        name = sha[:7]
        extra = [
            file
            for file in lines(git(root, "show", "--name-only", "--format=", sha))
            if file not in (path, "docs/platform/followups.md")
        ]
        if extra:
            found.fail(
                f"Amendment {name} also changes {short(extra)}. Keep it separate"
            )
        before = {
            b.label: b for b in split_ticket(file_at(root, f"{sha}^", path) or "")[0]
        }
        after = {b.label: b for b in split_ticket(file_at(root, sha, path) or "")[0]}
        for label in labels:
            if label not in after:
                found.fail(f"Amendment {name} names {label}, which has no box")
                continue
            amended[label] = after[label]
            was = before[label].wording if label in before else "not present"
            found.notes.append(
                f"{label} amended in {name}. Confirm Dylan approved it\n"
                f"      was: {was}\n      now: {after[label].wording}"
            )

    labels = Counter(box.label for box in split_ticket(now)[0] if box.label)
    for label, times in labels.items():
        if times > 1:
            found.fail(f"{label} has {'two' if times == 2 else times} boxes")
    if found.commit:
        baseline = file_at(root, found.commit, path)
        if baseline is not None:
            found.compare(baseline, now, f"criteria commit {found.commit[:7]}", amended)
    on_main = file_at(root, MAIN, path)
    if on_main is not None:
        found.compare(on_main, now, MAIN, amended)

    rules = re.findall(
        r"^\| (S\d+) \|",
        read_or_empty(root / "docs/platform/acceptance.md"),
        re.MULTILINE,
    )
    exclusions = Record(Ticket.read(root / path)).exclusions
    unsettled = [
        rule
        for rule in sorted(set(rules), key=lambda rule: int(rule[1:]))
        if f"{ticket}-{rule}" not in labels and not exclusions.get(f"{ticket}-{rule}")
    ]
    if unsettled:
        found.fail(f"Shared rules with neither a box nor a reason: {short(unsettled)}")
    return found


def read_or_empty(path: Path) -> str:
    return path.read_text(encoding="utf-8") if path.exists() else ""


def criteria(root: Path, ticket: str) -> int:
    found = guard(root, ticket)
    against = f"criteria commit {found.commit[:7]} and {MAIN}" if found.commit else MAIN
    print(f"{ticket} criteria against {against}")
    section("Failed", found.failures)
    section("For the reviewer to judge", found.notes)
    if not found.failures:
        print("\nNo criterion was reworded, removed or left out")
    return 1 if found.failures else 0


# Draft


def draft(root: Path, ticket: str) -> int:
    branch = on_branch(root)
    [pr] = pull_requests(root, "--state", "open", "--head", branch) or [None]
    if pr:
        print(f"Already open · {pr['url']}")
        return 0
    git(root, "fetch", "-q", "origin")
    problems = []
    if git(root, "status", "--porcelain"):
        problems.append("Commit or remove the uncommitted changes")
    found = guard(root, ticket)
    text = read_or_empty(root / TICKETS / f"{ticket}.md")
    if not found.commit:
        problems.append("There is no criteria commit yet")
    else:
        files = lines(git(root, "show", "--name-only", "--format=", found.commit))
        if code := [file for file in files if not file.startswith("docs/")]:
            problems.append(
                f"The criteria commit {found.commit[:7]} also changes {short(code)}"
            )
        if not re.search(r"^\*\*Ready check\*\* · ", text, re.MULTILINE):
            problems.append("The ticket has no Ready check line")
    if found.commit:
        problems += found.failures
    if problems:
        section("Not opened", problems)
        return 1
    heading = re.search(rf"^# {ticket} — (.+)$", text, re.MULTILINE)
    title = f"{ticket}: {heading[1].strip() if heading else 'Implement the ticket'}"
    boxes = Record(Ticket.read(root / TICKETS / f"{ticket}.md")).criteria
    body = (
        f"{STARTER_BODY}\n\n"
        f"- Ticket: `{(TICKETS / f'{ticket}.md').as_posix()}`\n"
        f"- Criteria commit: `{found.commit[:7]}`\n"
        f"- Unmet criteria: {sum(not b.ticked for b in boxes)} of {len(boxes)}\n"
    )
    git(root, "push", "-q", "-u", "origin", branch)
    url = output(
        "gh", "pr", "create", "--draft", "--base", "main", "--head", branch,
        "--title", title, "--body", body, cwd=root,
    )  # fmt: skip
    print(f"Opened · {url.splitlines()[-1]}")
    section("For the reviewer to judge", found.notes)
    return 0


def on_branch(root: Path) -> str:
    branch = git(root, "branch", "--show-current")
    if branch in ("", "main"):
        raise UnusableInput("Run this in the ticket's worktree, on its branch")
    return branch


# Preflight


def preflight(root: Path, ticket: str) -> int:
    """Everything a script can settle before two reviewers read the diff."""
    on_branch(root)
    git(root, "fetch", "-q", "origin")
    found = guard(root, ticket)
    base = git(root, "merge-base", MAIN, "HEAD")
    changed = lines(git(root, "diff", "--name-only", "--diff-filter=d", base))
    gates = {
        "Commits": commit_problem(root, None),
        **record_gates(root, ticket, found),
        **code_gates(root, changed),
    }
    show_gates(gates)
    section("For the reviewer to judge", found.notes)
    failed = any(gates.values())
    print("\nNot ready for review" if failed else "\nReady for review")
    return 1 if failed else 0


# Written by `npm run api:types` in frontend/. ESLint ignores it, and warns if it is named.
API_TYPES = "src/platform/apiSchema.d.ts"
# What that file is made from, the packages included, and the file itself.
MAKES_TYPES = (
    "backend/platform_app/", "backend/scripts/platform_openapi.py", "backend/uv.lock", "frontend/package", f"frontend/{API_TYPES}",
)  # fmt: skip


def code_gates(root: Path, changed: list[str]) -> dict[str, str | None]:
    """Static checks for each side the branch changes, and the test files it changes."""
    python = [f[8:] for f in changed if f.startswith("backend/") and f.endswith(".py")]
    # ESLint warns about a file whose name starts with a dot, such as its own settings.
    script = [f[9:] for f in changed if re.match(r"frontend/(?:.+/)?[^./][^/]*\.[cm]?[jt]sx?$", f)]
    pytests = [f for f in python if re.match(r"tests/test_\w+\.py$", f)]
    vitests = [f for f in script if re.match(r"src/.+\.test\.[jt]sx?$", f)]
    steps: dict[str, tuple[str, list[str]]] = {}
    if python:
        steps["Python lint"] = ("backend", [sys.executable, "-m", "ruff", "check", "--quiet", "--output-format", "concise", "."])
    if any(f.startswith(("app/", "platform_app/", "scripts/")) for f in python):
        # Locked, so a fixed error asks for the smaller baseline instead of leaving it uncommitted.
        steps["Python types"] = ("backend", [sys.executable, "-m", "basedpyright", "--baselinemode=lock"])
    if pytests:
        steps["Changed backend tests"] = ("backend", [sys.executable, "-m", "pytest", "-q", "--no-header", *pytests])
    if any(f.startswith(MAKES_TYPES) and not f.endswith(".md") for f in changed):
        steps["API types"] = ("frontend", ["npm", "run", "--silent", "api:check"])
    if script:
        steps["Types"] = ("frontend", ["npm", "run", "--silent", "typecheck"])
    if linted := [f for f in script if f != API_TYPES]:
        steps["Frontend lint"] = ("frontend", ["npx", "--no-install", "eslint", "--max-warnings", "0", *linted])
    if styled := [f[9:] for f in changed if f.startswith("frontend/")]:
        steps["Frontend format"] = ("frontend", ["npx", "--no-install", "prettier", "--check", "--ignore-unknown", *styled])
    if vitests:
        steps["Changed frontend tests"] = ("frontend", ["npx", "--no-install", "vitest", "run", *vitests])
    with ThreadPoolExecutor() as pool:
        results = pool.map(lambda step: run(*step[1], cwd=root / step[0]), steps.values())
        return {name: step_problem(done) for name, done in zip(steps, results)}


def step_problem(done: subprocess.CompletedProcess) -> str | None:
    if not done.returncode:
        return None
    said = lines(f"{done.stdout.rstrip()}\n{done.stderr.rstrip()}")
    return "\n      ".join([f"exit {done.returncode}", *said[-15:]])


# Merge order

LOCKS = ("backend/uv.lock", "frontend/package-lock.json")


def merges(root: Path, numbers: list[int]) -> int:
    """Whether these PRs can merge into main in this order. CI only ever saw each with an older main.

    The merges exist only as loose Git objects and in a temporary folder.
    """
    # A newer Git would also set origin/HEAD.
    git(root, "-c", "remote.origin.followRemoteHEAD=never", "fetch", "-q", "origin")
    main_head = head = git(root, "rev-parse", MAIN)
    # GitHub ignores the merge drivers in .gitattributes, such as `union`. An empty tree names none.
    plain = f"--attr-source={git(root, 'hash-object', '-t', 'tree', '/dev/null')}"
    for number in numbers:
        # Not FETCH_HEAD, which any other fetch in this checkout replaces.
        sha = git(root, "ls-remote", "origin", f"refs/pull/{number}/head").partition("\t")[0]
        if not sha:
            raise UnusableInput(f"There is no PR #{number}")
        git(root, "-c", "remote.origin.followRemoteHEAD=never", "fetch", "-q", "origin", sha)
        merged = run("git", "-C", str(root), plain, "merge-tree", "--write-tree", "--name-only", "--no-messages", head, sha)
        if merged.returncode > 1:
            raise UnusableInput(f"Cannot merge #{number}. {merged.stderr.strip()}")
        tree, *conflicts = lines(merged.stdout)
        if conflicts:
            print(f"FAIL #{number} · conflicts in {short(conflicts)}")
            return 1
        # One parent, because GitHub squashes.
        before, head = head, git(root, "commit-tree", tree, "-p", head, "-m", f"#{number}")
        if problem := client_problem(root, head):
            # Main can be at fault itself.
            broken = client_problem(root, before) if before == main_head else None
            print(f"FAIL {MAIN}, before any PR · {broken}" if broken else f"FAIL #{number} · {problem}")
            return 1
        print(f"ok   #{number}", flush=True)
    print("\nThese can merge in this order")
    return 0


def client_problem(root: Path, commit: str) -> str | None:
    """Whether the client's API types are current in this commit, and its code fits them. Uses the packages installed here."""
    packages = root / "frontend/node_modules"
    if not (packages / ".bin/openapi-typescript").exists() or not (root / "backend/.venv").is_dir():
        raise UnusableInput("Run npm ci in frontend/ and uv sync in backend/ first")
    with tempfile.TemporaryDirectory() as folder:
        copy = Path(folder)
        archive = copy / "commit.tar"
        git(root, "archive", "-o", str(archive), commit, "backend", "frontend")
        with tarfile.open(archive) as tar:
            tar.extractall(copy, filter="data")
        (copy / "frontend/node_modules").symlink_to(packages)
        if other := [f for f in LOCKS if read_or_empty(copy / f) != read_or_empty(root / f)]:
            print(f"note · other packages than here, so the answer may be wrong: {short(other)}")
        here = ["env", "UV_NO_SYNC=1", f"UV_PROJECT_ENVIRONMENT={root / 'backend/.venv'}", "npm", "run", "--silent"]
        for step in ("api:check", "typecheck"):
            if problem := step_problem(run(*here, step, cwd=copy / "frontend")):
                return problem
    return None


# Ready


def ready(root: Path, ticket: str, reviewed: str | None, mark: bool, wait: bool = False) -> int:
    branch = on_branch(root)
    git(root, "fetch", "-q", "origin")
    pr = open_pull(root, branch)
    # Only CI is worth waiting for. Report anything else at once.
    if wait and pr and unsettled(pr):
        others = [
            commit_problem(root, pr),
            pr_problem({**pr, "mergeable": "MERGEABLE"}, ticket),
            *record_gates(root, ticket, guard(root, ticket)).values(),
            review_problem(root, reviewed),
        ]
        if not any(others):
            pr = settle(root, branch, pr)
            git(root, "fetch", "-q", "origin")
    found = guard(root, ticket)
    gates = {
        "Commits": commit_problem(root, pr),
        "PR": pr_problem(pr, ticket),
        "CI": ci_problem(pr),
        **record_gates(root, ticket, found),
        "Reviews": review_problem(root, reviewed),
    }
    show_gates(gates)
    base = git(root, "merge-base", MAIN, "HEAD")
    moved = [
        f
        for f in lines(git(root, "diff", "--name-only", base, MAIN))
        if outside_docs(f)
    ]
    if moved:
        found.notes.append(f"{MAIN} has newer changes to {short(moved, 4)}")
    section("For the reviewer to judge", found.notes)
    failed = any(gates.values())
    if failed and pr and not pr["isDraft"]:
        print(
            f"\nThe PR is marked ready. Return it to draft: gh pr ready --undo {pr['number']}"
        )
    elif failed:
        print("\nNot ready")
    elif not pr["isDraft"]:
        print(f"\nEvery gate holds. Already marked ready · {pr['url']}")
    elif mark:
        output("gh", "pr", "ready", str(pr["number"]), cwd=root)
        print(f"\nEvery gate holds. Marked ready · {pr['url']}")
    else:
        print("\nEvery gate holds. Add --mark to mark the PR ready")
    return 1 if failed else 0


def open_pull(root: Path, branch: str) -> dict | None:
    fields = f"{SNAPSHOT},body,mergeable,statusCheckRollup"
    found = pull_requests(root, "--state", "open", "--head", branch, fields=fields)
    return found[0] if found else None


def unsettled(pr: dict) -> bool:
    """Whether GitHub may still change its answer. A conflict or a failed check is final."""
    failed, waiting = check_states(pr)
    if failed or pr["mergeable"] == "CONFLICTING":
        return False
    return bool(waiting) or not pr["statusCheckRollup"] or pr["mergeable"] != "MERGEABLE"


def settle(root: Path, branch: str, pr: dict) -> dict | None:
    """Ask GitHub again until the checks finish, one fails or the time runs out."""
    print(f"Waiting for checks · {pr['url']}", flush=True)
    latest: dict | None = pr
    stop = time.monotonic() + WAIT_SECONDS
    while latest and unsettled(latest) and time.monotonic() < stop:
        time.sleep(POLL_SECONDS)
        # One failed request must not end a long wait.
        with contextlib.suppress(UnusableInput):
            latest = open_pull(root, branch)
    return latest


def record_gates(root: Path, ticket: str, found: Guard) -> dict[str, str | None]:
    """What the ticket's own files must hold, before review and at the end."""
    return {
        "Criteria": "; ".join(found.failures) or None,
        "Evidence": evidence_problem(root, ticket),
        "Register": register_problem(root),
        "Roadmap": roadmap_problem(root),
        "Maps": "; ".join(unmapped(root)) or None,
    }


def show_gates(gates: dict[str, str | None]) -> None:
    for name, problem in gates.items():
        print(f"FAIL {name} · {problem}" if problem else f"ok   {name}")


def outside_docs(path: str) -> bool:
    return not path.startswith("docs/")


def commit_problem(root: Path, pr: dict | None) -> str | None:
    if changed := lines(git(root, "status", "--porcelain")):
        return f"uncommitted: {short([line[3:] for line in changed])}"
    if pr and pr["headRefOid"] != git(root, "rev-parse", "HEAD"):
        return f"push first, the PR is at {pr['headRefOid'][:7]}"
    if generated := lines(git(root, "ls-files", "-ci", "--exclude-standard")):
        return f"committed although .gitignore lists it: {short(generated)}"
    return None


def pr_problem(pr: dict | None, ticket: str) -> str | None:
    if pr is None:
        return f"no open PR. Run draft {ticket}"
    problems = []
    if owners(pr["title"]) != {ticket} or not pr["title"].startswith(ticket):
        problems.append(f"title must start with {ticket} and name no other ticket")
    if pr["baseRefName"] != "main":
        problems.append(f"base is {pr['baseRefName']}, not main")
    if not pr["body"].strip() or STARTER_BODY in pr["body"]:
        problems.append(
            "the body is empty or still the starter text. Write it with the pr skill"
        )
    if pr["mergeable"] == "CONFLICTING":
        problems.append("conflicts with main")
    elif pr["mergeable"] != "MERGEABLE":
        problems.append("GitHub is still working out whether it merges. Run again")
    return "; ".join(problems) or None


def ci_problem(pr: dict | None) -> str | None:
    if pr is None or not pr["statusCheckRollup"]:
        return "no checks reported"
    failed, waiting = check_states(pr)
    said = [f"failed: {short(failed)}"] if failed else []
    said += [f"still running: {short(waiting)}"] if waiting else []
    return "; ".join(said) or None


def check_states(pr: dict) -> tuple[list[str], list[str]]:
    """The failed and the unfinished checks, from the latest run of each."""
    latest = {}
    for item in pr["statusCheckRollup"]:
        state = item.get("state") or item.get("conclusion") or "PENDING"
        name = item.get("name") or item.get("context") or "unnamed"
        started = item.get("startedAt") or ""
        if name not in latest or started >= latest[name][0]:
            latest[name] = (started, state)
    waiting = [n for n, (_, s) in latest.items() if s in ("PENDING", "EXPECTED")]
    failed = [
        n
        for n, (_, s) in latest.items()
        if s not in ("SUCCESS", "NEUTRAL", "SKIPPED") and n not in waiting
    ]
    return failed, waiting


def evidence_problem(root: Path, ticket: str) -> str | None:
    """Unmet criteria, or a record that its own files and history contradict."""
    file = Ticket.read(root / TICKETS / f"{ticket}.md")
    record = Record(file)
    if not record.criteria:
        return "the ticket has no criteria"
    said = []
    for group in GROUPS:
        open_ones = [c.label for c in record.criteria if c.group == group]
        if group != PASSED and open_ones:
            said.append(f"{group}: {short(open_ones)}")
    said += record.persistence_problems()
    said += filter(None, [tested_problem(root, record), command_problem(record)])
    if left := sorted({*SLOT.findall(file.text), *UNFILLED.findall(record.recorded)}):
        said.append(f"still to fill in: {short(left)}")
    if missing := missing_tests(root, record):
        said.append(f"no such test: {short(missing)}")
    return "; ".join(said) or None


def tested_problem(root: Path, record: Record) -> str | None:
    """Whether some recorded run covers the code as it is now."""
    if not record.tested:
        return "no tested commit is recorded. Add Tested `<sha>`"
    changed = {}
    for sha in record.tested:
        if git_ok(root, "merge-base", "--is-ancestor", sha, "HEAD"):
            changed[sha] = [f for f in changed_since(root, sha) if not f.endswith(".md")]
            if not changed[sha]:
                return None
    if not changed:
        return f"tested {short(record.tested)} is not on this branch"
    sha, files = min(changed.items(), key=lambda item: len(item[1]))
    return f"changed since tested {sha[:7]}: {short(files, 4)}"


def command_problem(record: Record) -> str | None:
    if not record.commands and not COMMAND.search(record.recorded):
        return "no command is recorded"
    silent = [c.split(" → ")[0] for c in record.commands if c.endswith(NO_OUTCOME)]
    return f"no outcome for {short(silent, 3)}" if silent else None


def missing_tests(root: Path, record: Record) -> list[str]:
    """Tests the evidence names that exist neither here nor on main.

    A ticket may name a test it replaced, which main still has.
    """
    folders = [root / folder for folder in TEST_FOLDERS]
    files = [f for folder in folders for f in folder.rglob("*") if TEST_FILE.search(f.name)]
    known = {name for f in files for name in (f.name, f.stem)}
    for file in files:
        if file.suffix == ".py":
            known.update(re.findall(r"def (test_\w+)", file.read_text(encoding="utf-8")))
    cited = []
    for name in re.findall(TEST, record.recorded):
        bare = re.sub(r"\[.*", "", name.strip("`"))
        cited += [part.split("/")[-1] for part in bare.split("::") if "test" in part or "spec" in part]
    missing = sorted({name for name in cited if name not in known})
    return [
        name for name in missing
        if not git_ok(root, "grep", "-qw", name, MAIN, "--", *TEST_FOLDERS)
        and not lines(git(root, "ls-tree", "-r", "--name-only", MAIN, "--", *(f"{f}/{name}" for f in TEST_FOLDERS)))
    ]  # fmt: skip


def register_problem(root: Path) -> str | None:
    """Gaps this branch closes while a PR they name has not merged.

    `Fixed by #<PR>` only names the fixing PR, so it may be written in that PR.
    """
    path = "docs/platform/followups.md"
    before = set(lines(file_at(root, MAIN, path) or ""))
    closed = {}
    for line in lines(read_or_empty(root / path)):
        row = re.match(rf"\| ({ID}-G\d+) \|", line)
        status = line.rstrip("| ").split(" | ")[-1]
        if row and line not in before and re.match(r"\W*(?:Closed|Resolved)\b", status):
            closed[row[1]] = {int(number) for number in re.findall(r"#(\d+)", status)}
    if not any(closed.values()):
        return None
    merged = {pr["number"] for pr in pull_requests(root, "--state", "merged", fields="number")}
    early = [f"{gap} (#{n})" for gap, named in closed.items() for n in sorted(named - merged)]
    return f"closed before its PR merged: {short(early)}" if early else None


# Each platform folder, the map beside it and the files that map lists.
MAPPED = {
    "backend/platform_app": re.compile(r"(?!__init__)\w+\.py"),
    "frontend/src/platform": re.compile(r"(?!.*\.(?:test|d)\.)[\w.-]+\.tsx?"),
}


def unmapped(root: Path) -> list[str]:
    """Platform modules that the AGENTS.md beside them does not link."""
    problems = []
    for folder, listed_file in MAPPED.items():
        found = root / folder / "AGENTS.md"
        if not found.exists():
            continue
        targets = set(re.findall(r"\]\(([^)#\s]+)", found.read_text(encoding="utf-8")))
        names = sorted(f.name for f in found.parent.iterdir() if listed_file.fullmatch(f.name))
        if missing := [name for name in names if name not in targets]:
            problems.append(f"{folder}/AGENTS.md does not link {short(missing)}")
    return problems


def roadmap_problem(root: Path) -> str | None:
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        code = check(Roadmap(root))
    if not code:
        return None
    findings = said.getvalue().partition("\nFindings\n")[2] or said.getvalue()
    return short([line.strip() for line in lines(findings)], 5)


def review_folder(tree: Path) -> Path:
    """Progress and review records, in the worktree's own Git folder so none is committed."""
    return Path(git(tree, "rev-parse", "--absolute-git-dir")) / "stockpot"


def review_problem(root: Path, reviewed: str | None) -> str | None:
    """Whether both reviews cover the code. Pi's rounds are read from its records."""
    folder = review_folder(root)
    records = {role: folder / f"{role}.json" for role in ("spec", "standards")}
    shas = {"reviewed commit": reviewed} if reviewed else {}
    if any(path.exists() for path in records.values()):
        shas = {}
        for role, path in records.items():
            state = (
                json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
            )
            if not state.get("sha"):
                return f"no {role} review yet"
            if state["open"]:
                return (
                    f"{role} findings open: {short([f['id'] for f in state['open']])}"
                )
            shas[role] = state["sha"]
    if not shas:
        return "give the commit both reviewers cleared with --reviewed <sha>"
    for role, sha in shas.items():
        if not git_ok(root, "merge-base", "--is-ancestor", sha, "HEAD"):
            return f"{role} {sha[:7]} is not on this branch. Review it again"
        if changed := changed_since(root, sha):
            return f"changed since {role} {sha[:7]}, so review again: {short(changed)}"
    return None


def changed_since(root: Path, sha: str) -> list[str]:
    """Files outside docs/ this branch changed, without what a clean merge brought in."""
    merges = git(root, "rev-list", "--first-parent", "--merges", f"{sha}..HEAD")
    if not merges:
        names = git(root, "diff", "--name-only", sha, "HEAD")
    else:
        # For a merge, this diff holds only what its author changed by hand.
        names = git(
            root, "log", "--first-parent", "--remerge-diff", "--name-only", "--format=", f"{sha}..HEAD"
        )  # fmt: skip
    return sorted({name for name in lines(names) if outside_docs(name)})


# Cleanup


def busy_folders() -> set[Path]:
    """The working folder of every process this user can see."""
    found = set()
    for link in Path("/proc").glob("[0-9]*/cwd"):
        with contextlib.suppress(OSError):
            found.add(Path(os.readlink(link)))
    return found


def merged_heads(prs: list[dict]) -> dict[str, list[dict]]:
    """Merged PRs into main by branch, leaving out branches with an open PR."""
    still_open = {pr["headRefName"] for pr in prs if pr["state"] == "OPEN"}
    found: dict[str, list[dict]] = {}
    for pr in prs:
        merged = pr["state"] == "MERGED" and pr["baseRefName"] == "main"
        if merged and pr["headRefName"] not in still_open:
            found.setdefault(pr["headRefName"], []).append(pr)
    return found


def keep_reason(
    tree: Worktree, prs: list[dict], busy: set[Path], here: Path
) -> str | None:
    """Why a merged worktree stays, or None when removing it loses nothing."""
    if tree.locked:
        return "locked"
    if tree.prunable or not tree.path.is_dir():
        return "Git cannot see its folder from here"
    if tree.path == here:
        return "you are in it"
    if any(folder.is_relative_to(tree.path) for folder in busy):
        return "in use by a running program"
    heads = [pr["headRefOid"] for pr in prs]
    if not any(
        git_ok(tree.path, "merge-base", "--is-ancestor", tree.head, h) for h in heads
    ):
        known = [h for h in heads if git_ok(tree.path, "cat-file", "-e", h)]
        if not known:
            return "the merged commit is not in this clone, so its commits cannot be compared"
        extra = git(tree.path, "rev-list", "--count", "HEAD", *(f"^{h}" for h in known))
        return f"{count(int(extra), 'commit')} not in the merged PR"
    status = git(tree.path, "status", "--porcelain", "--ignored", "-z")
    own = [
        entry[3:]
        for entry in status.split("\0")
        if entry and not (entry.startswith("!! ") and rebuilt(entry[3:]))
    ]
    return f"holds {short(own, 4)}" if own else None


def rebuilt(path: str) -> bool:
    return any(REBUILT.fullmatch(part) for part in Path(path).parts)


def cleanup(root: Path, apply: bool, names: list[str]) -> int:
    trees = worktrees(root)
    home = trees[0].path
    merged = merged_heads(pull_requests(root))
    linked = [tree for tree in trees[1:] if tree.branch in merged]
    if names:
        unknown = [n for n in names if n not in {label(tree) for tree in linked}]
        if unknown:
            raise UnusableInput(f"No merged worktree is named {', '.join(unknown)}")
        linked = [tree for tree in linked if label(tree) in names]
    busy = busy_folders()
    with ThreadPoolExecutor(16) as pool:
        reasons = list(
            pool.map(lambda t: keep_reason(t, merged[t.branch], busy, root), linked)
        )
    free = [tree for tree, reason in zip(linked, reasons) if not reason]
    kept = [
        f"{label(tree)} · {reason}" for tree, reason in zip(linked, reasons) if reason
    ]
    print(
        f"{count(len(trees) - 1, 'worktree')} · {len(linked)} merged · {len(free)} removable"
    )
    section("Kept", kept)
    if not apply:
        print(f"\nRemovable\n  {', '.join(map(label, free)) or 'none'}")
        if free:
            print(
                "\nNothing was removed. Add --apply, or --apply <name> for some of them"
            )
        return 0
    failed = []
    for tree in free:
        try:
            save_reviews(tree, home)
            # Without --force, Git also refuses anything uncommitted.
            git(home, "worktree", "remove", str(tree.path))
            print(f"Removed · {label(tree)} · branch {tree.branch} kept")
        except (UnusableInput, OSError) as error:
            failed.append(f"{label(tree)} · {error}")
    section("Failed", failed)
    return 1 if failed else 0


def label(tree: Worktree) -> str:
    """The folder name. Codex keeps its checkouts in `<name>/recipe`."""
    return tree.path.parent.name if tree.path.name == "recipe" else tree.path.name


def save_reviews(tree: Worktree, home: Path) -> None:
    """Copy Pi's review records, which Git deletes with the worktree."""
    records = review_folder(tree.path)
    if records.is_dir():
        common = git(home, "rev-parse", "--path-format=absolute", "--git-common-dir")
        shutil.copytree(records, Path(common) / "stockpot-reviews" / label(tree))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="ticket_workflow",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    steps = parser.add_subparsers(dest="step", required=True)
    for name in ("start", "draft", "criteria", "preflight", "ready"):
        steps.add_parser(name).add_argument("ticket", metavar="ID")
    steps.choices["start"].add_argument("--agent", choices=AGENTS, default="claude")
    steps.choices["start"].add_argument(
        "--trigger-met", action="store_true", help="Dylan confirmed a Deferred trigger."
    )
    steps.choices["ready"].add_argument(
        "--reviewed", metavar="SHA", help="The commit both reviewers cleared."
    )
    steps.choices["ready"].add_argument(
        "--mark", action="store_true", help="Mark the PR ready if every gate holds."
    )
    steps.choices["ready"].add_argument(
        "--wait", action="store_true", help="Wait for CI if every other gate holds."
    )
    steps.add_parser("merges").add_argument("prs", metavar="PR", nargs="+", type=int, help="In the order to merge them.")
    clean = steps.add_parser("cleanup")
    clean.add_argument("--apply", action="store_true", help="Remove what is listed.")
    clean.add_argument("names", nargs="*", help="Only these worktrees.")
    args = parser.parse_args(argv)
    try:
        root = Path(git(Path.cwd(), "rev-parse", "--show-toplevel"))
        if args.step == "cleanup":
            return cleanup(root, args.apply, args.names)
        if args.step == "merges":
            return merges(root, args.prs)
        if not re.fullmatch(ID, args.ticket):
            raise UnusableInput(f"{args.ticket} is not a ticket ID")
        if args.step == "start":
            return start(root, args.ticket, args.agent, args.trigger_met)
        if args.step == "ready":
            return ready(root, args.ticket, args.reviewed, args.mark, args.wait)
        step = {"draft": draft, "criteria": criteria, "preflight": preflight}[args.step]
        return step(root, args.ticket)
    except UnusableInput as error:
        print(error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
