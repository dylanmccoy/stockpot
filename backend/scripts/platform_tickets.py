"""Check the platform roadmap, its derived views and each ticket's evidence.

Run from ``backend/``. See docs/platform/testing.md "Check the roadmap and evidence".

    uv run python -m scripts.platform_tickets                  # same as --check
    uv run python -m scripts.platform_tickets --update         # rewrite derived views
    uv run python -m scripts.platform_tickets --evidence F04   # one ticket's report
    uv run python -m scripts.platform_tickets --sync-merged --pr-snapshot prs.json

``--update`` writes only the two derived views. ``--sync-merged`` first records merged
PRs in the rows and headers. .github/workflows/ticket-sync.yml runs it on main. No mode
uses the network. PR state comes from a saved snapshot, which only the sync requires:

    gh pr list --state all --limit 1000 \\
      --json number,title,state,isDraft,mergeCommit,baseRefName,mergedAt
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import unquote

REPOSITORY = Path(__file__).resolve().parents[2]
TICKETS = Path("docs/platform/tickets")
ROADMAP = "README.md"
GRAPH = "dependency-graph.html"
REGISTER = "followups.md"

PLANNED, IN_PROGRESS, MERGED, DEFERRED = "Planned", "In progress", "Merged", "Deferred"
STATUSES = (PLANNED, IN_PROGRESS, MERGED, DEFERRED)

ID = r"[A-Z]\d{2}(?:[A-Z](?:\d+[a-z]?)?)?"
SHA = r"[0-9a-f]{7,40}"
ROW_HEADING = "| Ticket | Direct prerequisites | Status |"
PR = r"\[?#(?P<pr>\d+)(?:\]\([^)\s]+\))?"
STATUS = re.compile(
    rf"(?P<label>{'|'.join(STATUSES)})(?:(?<=Deferred) within this backlog)?"
    rf"(?: · {PR})?(?: · `(?P<sha>{SHA})`)?"
)
OLD_STATUS = re.compile(rf"(?P<label>Merged) \(PR #(?P<pr>\d+), `(?P<sha>{SHA})`\)")
# A header may then say where its evidence is and which ticket or section it belongs to.
HEADER_TAIL = re.compile(
    r"(?: \((?:see|combined) (?:[^()]|\([^()]*\))*\))?"
    r"(?: · (?:Part of )?\[[^#\]]+\]\([^)\s]+\))*$"
)
ROW = re.compile(rf"\| \[({ID}) — (.+?)\]\(([^)]+)\) \| ([^|]+) \| ([^|]+) \|\s*$")


@dataclass
class Status:
    """One status cell or header line, as a person typed it."""

    label: str
    pr: int | None
    sha: str | None

    def __str__(self) -> str:
        if self.label not in STATUSES:
            return self.label
        parts = [self.label, f"#{self.pr}" if self.pr else None, self.sha]
        return " · ".join(part for part in parts if part)

    @classmethod
    def read(cls, text: str) -> Status:
        """Read `Merged · #1 · `sha`` or the older `Merged (PR #1, `sha`)`.

        A status with any other wording keeps its full text, so it matches nothing.
        """
        text = text.strip()
        match = STATUS.fullmatch(text) or OLD_STATUS.fullmatch(text)
        if match:
            label, pr, sha = match["label"], match["pr"], match["sha"]
            if label == MERGED or not sha and (label == IN_PROGRESS or not pr):
                return cls(label, int(pr) if pr else None, sha)
        return cls(text, None, None)


@dataclass
class PullRequest:
    state: str
    draft: bool
    sha: str | None
    title: str | None = None
    base: str | None = None
    merged_at: str | None = None

    def __str__(self) -> str:
        if self.state == "MERGED":
            return f"merged as {self.sha[:7]}" if self.sha else "merged"
        if self.state == "CLOSED":
            return "closed without merging"
        return "draft" if self.draft else "open"


class UnusableInput(Exception):
    """Arguments or files the tool cannot work with. Exits 2."""


def read_snapshot(path: Path) -> dict[int, PullRequest]:
    prs = {}
    try:
        for item in json.loads(path.read_text(encoding="utf-8")):
            sha = item["mergeCommit"]["oid"] if item["mergeCommit"] else None
            if item["state"] not in ("OPEN", "CLOSED", "MERGED"):
                raise ValueError(f"unknown state {item['state']}")
            if sha is not None and not re.fullmatch(SHA, str(sha)):
                raise ValueError(f"unreadable merge SHA {sha}")
            prs[int(item["number"])] = PullRequest(
                item["state"],
                bool(item["isDraft"]),
                sha,
                item.get("title"),
                item.get("baseRefName"),
                item.get("mergedAt"),
            )
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise UnusableInput(f"Cannot read the PR snapshot {path}: {error!r}") from error
    return prs


@dataclass
class Row:
    id: str
    title: str
    target: str
    needs: list[str]
    status: Status


@dataclass
class Ticket:
    """One ticket file. A file without a row is a split parent or an orphan."""

    id: str
    name: str
    text: str
    heading_id: str | None = None
    status: Status | None = None
    needs: list[str] = field(default_factory=list)

    @classmethod
    def read(cls, path: Path) -> Ticket:
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, ValueError) as error:
            raise UnusableInput(f"Cannot read {path.name}. {error}") from error
        ticket = cls(path.stem, path.name, text)
        if heading := re.search(rf"^# ({ID})\b", text, re.M):
            ticket.heading_id = heading[1]
        if status := re.search(r"^\*\*Status\*\* · (.+)$", text, re.M):
            ticket.status = Status.read(HEADER_TAIL.sub("", status[1].strip()))
        if needs := re.search(r"^\*\*Depends on\*\* · (.+)$", text, re.M):
            ticket.needs = list(dict.fromkeys(re.findall(rf"\b{ID}\b", needs[1])))
        return ticket


class Roadmap:
    """The rows, the ticket files and what they say about each other."""

    def __init__(self, root: Path, prs: dict[int, PullRequest] | None = None):
        self.folder = root / TICKETS
        try:
            self.text = (self.folder / ROADMAP).read_text(encoding="utf-8")
        except (OSError, ValueError) as error:
            raise UnusableInput(f"Cannot read the roadmap. {error}") from error
        self.prs = prs or {}
        self.invalid: list[str] = []
        self.unverified: list[str] = []
        self.unproven: set[str] = set()
        self.rows: dict[str, Row] = {}
        self._read_rows()
        self.files = {
            path.stem: Ticket.read(path)
            for path in sorted(self.folder.glob("*.md"))
            if re.fullmatch(ID, path.stem)
        }
        self._check_files()
        self._check_prerequisites()
        self._check_links()
        self._check_register()
        self._check_statuses()

    # Reading

    def _read_rows(self) -> None:
        in_table = False
        for number, line in enumerate(self.text.splitlines(), 1):
            if line.strip() == ROW_HEADING:
                in_table = True
                continue
            if not line.startswith("|"):
                in_table = False
            if not in_table or re.fullmatch(r"[|\s:-]+", line):
                continue
            match = ROW.match(line)
            if not match:
                self.invalid.append(
                    f"{ROADMAP}:{number} cannot be read as a ticket row: {line}"
                )
                continue
            ticket, title, target, needs, status = match.groups()
            listed_needs = (
                [] if needs.strip() == "None" else [n.strip() for n in needs.split(",")]
            )
            row = Row(ticket, title, target, listed_needs, Status.read(status))
            if ticket in self.rows:
                self.invalid.append(f"{ticket} has two rows in {ROADMAP}")
                continue
            self.rows[ticket] = row
            if row.status.label not in STATUSES:
                self.invalid.append(f"{ticket} has unknown status “{row.status.label}”")

    def slices(self, parent: str) -> list[str]:
        """Rows whose ID extends this one, such as P21A under P21."""
        return [
            row
            for row in self.rows
            if parent
            and row != parent
            and row.startswith(parent)
            and (parent[-1].isalpha() or row[len(parent)].isalpha())
        ]

    # Checks

    def _check_files(self) -> None:
        for row in self.rows.values():
            stem = Path(row.target).stem
            if stem != row.id:
                self.invalid.append(
                    f"{row.id} links to a file with another name, {row.target}"
                )
            file = self.files.get(row.id)
            if file and file.heading_id != row.id:
                self.invalid.append(
                    f"{row.id} opens a file with {file.heading_id} in its title"
                )
        for ticket in self.files:
            if ticket not in self.rows and not self.slices(ticket):
                self.invalid.append(f"{ticket}.md has no roadmap row and no slice")

    def _check_prerequisites(self) -> None:
        for row in self.rows.values():
            for need in row.needs:
                if need in self.rows:
                    continue
                if need in self.files and self.slices(need):
                    self.invalid.append(
                        f"{row.id} needs {need} but that is a split parent. "
                        f"Name its slices, {names(self.slices(need))}"
                    )
                else:
                    self.invalid.append(
                        f"{row.id} needs {need}, which has no roadmap row"
                    )
            file = self.files.get(row.id)
            if file and set(file.needs) != set(row.needs):
                self.invalid.append(
                    f"{row.id} prerequisites differ. Row: {names(row.needs)}. "
                    f"Header: {names(file.needs)}"
                )
        for cycle in self._cycles():
            self.invalid.append(f"Dependency cycle among {names(cycle)}")

    def _cycles(self) -> list[list[str]]:
        def reach(start: str) -> set[str]:
            found: set[str] = set()
            waiting = list(self.rows[start].needs)
            while waiting:
                ticket = waiting.pop()
                if ticket in self.rows and ticket not in found:
                    found.add(ticket)
                    waiting.extend(self.rows[ticket].needs)
            return found

        reached = {ticket: reach(ticket) for ticket in self.rows}
        cycles: list[list[str]] = []
        for ticket in self.rows:
            if ticket in reached[ticket] and not any(
                ticket in cycle for cycle in cycles
            ):
                cycles.append(
                    [
                        t
                        for t in self.rows
                        if t in reached[ticket] and ticket in reached[t]
                    ]
                )
        return cycles

    def _check_links(self) -> None:
        for path in sorted(self.folder.glob("*.md")):
            text = re.sub(
                r"`[^`\n]*`", "", blank_fences(path.read_text(encoding="utf-8"))
            )
            for target in dict.fromkeys(re.findall(r"\]\(([^)\s]+)", text)):
                if re.match(r"[a-z][a-z0-9+.-]*:|#", target, re.I):
                    continue
                if not (path.parent / unquote(target.split("#")[0])).exists():
                    self.invalid.append(
                        f"{path.name} links to a missing file, {target}"
                    )

    def _check_register(self) -> None:
        """Each decision and gap ID has one row or is retired, and so is every ID a ticket cites."""
        register = self.folder.parent / REGISTER
        text = register.read_text(encoding="utf-8") if register.exists() else ""
        entries = Counter(re.findall(rf"^\| ({ID}-[DG]\d+) \|", text, re.M))
        listed = re.search(r"^## Retired\n(.*?)(?=^## |\Z)", text, re.M | re.S)
        retired = set(re.findall(rf"\b{ID}-[DG]\d+\b", listed[1])) if listed else set()
        for entry, count in entries.items():
            if count > 1:
                self.invalid.append(f"{REGISTER} has {count} rows for {entry}")
            if entry in retired:
                self.invalid.append(f"{REGISTER} has a row for {entry}, which is retired")
        for file in self.files.values():
            for entry in dict.fromkeys(re.findall(rf"\b{ID}-[DG]\d+\b", file.text)):
                if entry not in entries and entry not in retired:
                    self.invalid.append(
                        f"{file.name} cites {entry}, which is not in {REGISTER}"
                    )

    def _check_statuses(self) -> None:
        """Compare each row with its header and PR. A disputed merge is not evidence."""
        for row in self.rows.values():
            file, status = self.files.get(row.id), row.status
            problems = []
            if file and not same_status(status, file.status):
                problems.append(
                    f"{row.id} status differs. Row: {status}. Header: {file.status or 'missing'}"
                )
            pr = self.prs.get(status.pr) if status.pr else None
            if status.pr and not pr:
                self.unverified.append(f"{row.id} #{status.pr}")
            if pr:
                merged, says_merged = pr.state == "MERGED", status.label == MERGED
                other_sha = pr.sha and status.sha and not same_sha(pr.sha, status.sha)
                if merged != says_merged or other_sha:
                    problems.append(
                        f"{row.id} row says {status}. PR #{status.pr} is {pr}"
                    )
            if (
                status.label == MERGED
                and not status.sha
                and not (pr and pr.state == "MERGED")
            ):
                problems.append(
                    f"{row.id} says Merged with no merge evidence. Add the merge SHA"
                )
            if problems:
                self.unproven.add(row.id)
                self.invalid.extend(problems)

    # Readiness

    def merged(self, ticket: str) -> bool:
        row = self.rows.get(ticket)
        return (
            row is not None
            and row.status.label == MERGED
            and ticket not in self.unproven
        )

    def blockers(self, row: Row) -> list[str]:
        return [need for need in row.needs if not self.merged(need)]

    @property
    def ready(self) -> list[str]:
        return [
            row.id
            for row in self.rows.values()
            if row.status.label == PLANNED and not self.blockers(row)
        ]

    def describe(self, ticket: str) -> str:
        """A blocker with the reason it does not count as merged."""
        if ticket not in self.rows:
            return f"{ticket} (no row)"
        status = self.rows[ticket].status
        parts = [status.label]
        if status.pr:
            parts.append(f"#{status.pr} {self.prs.get(status.pr, 'unverified')}")
        if ticket in self.unproven:
            parts.append("disputed")
        return f"{ticket} ({', '.join(parts)})"


def same_sha(one: str, other: str) -> bool:
    return one.startswith(other) or other.startswith(one)


def same_status(row: Status, header: Status | None) -> bool:
    if header is None or (row.label, row.pr) != (header.label, header.pr):
        return False
    if row.sha is None or header.sha is None:
        return row.sha == header.sha
    return same_sha(row.sha, header.sha)


def replace_files(writes: dict[Path, tuple[bytes, bytes]]) -> None:
    """Replace every file, or leave them all as they were."""
    prepared: dict[Path, Path] = {}
    replaced: list[Path] = []
    try:
        for path, (_, after) in writes.items():
            prepared[path] = path.with_name(f".{path.name}.{os.getpid()}.new")
            prepared[path].write_bytes(after)
            shutil.copymode(path, prepared[path])
        for path, new in prepared.items():
            os.replace(new, path)
            replaced.append(path)
    except OSError:
        for path in replaced:
            path.write_bytes(writes[path][0])
        raise
    finally:
        for new in prepared.values():
            new.unlink(missing_ok=True)


# Derived views

SUMMARY = re.compile(
    r"(\*\*\d+ of \d+ tickets merged\*\*\. [^\n]*?) (\*\*[^*\n]*\bready\.\*\*)"
)
GRAPH_DATA = re.compile(r"^const tickets=(.*);$", re.M)
GRAPH_STATUS = {DEFERRED: "Deferred within this backlog"}
WORDS = "none one two three four five six seven eight nine".split()


class Views:
    """The roadmap summary and graph data, as recorded and as the rows give them.

    Everything else in both files is typed by a person and copied through.
    """

    def __init__(self, roadmap: Roadmap):
        self.roadmap = roadmap
        self.stale: list[str] = []
        self.missing: list[str] = []
        self.notes: list[str] = []
        self.writes: dict[Path, tuple[bytes, bytes]] = {}
        for name, build in ((ROADMAP, self._summary), (GRAPH, self._graph)):
            path = roadmap.folder / name
            try:
                before = path.read_bytes()
                after = build(before.decode("utf-8")).encode("utf-8")
            except (OSError, ValueError, KeyError, TypeError) as error:
                self.missing.append(f"{name} has no readable derived view. {error!r}")
                continue
            if after != before:
                self.writes[path] = (before, after)

    def _summary(self, text: str) -> str:
        matches = list(SUMMARY.finditer(text))
        if len(matches) != 1:
            raise ValueError(
                f"Found {len(matches)} “N of N tickets merged … ready.” summaries"
            )
        [match] = matches
        rows = self.roadmap.rows.values()
        by_status = {
            s: [row.id for row in rows if row.status.label == s] for s in STATUSES
        }
        active, planned = by_status[IN_PROGRESS], len(by_status[PLANNED])
        deferred = len(by_status[DEFERRED])
        counts = (
            f"**{len(by_status[MERGED])} of {len(rows)} tickets merged**. "
            f"{listed(active) or 'None'} {'are' if len(active) > 1 else 'is'} in progress, "
            f"{number(planned)} {'ticket is' if planned == 1 else 'tickets are'} planned "
            f"and {number(deferred)} {'is' if deferred == 1 else 'are'} deferred."
        )
        ready = self.roadmap.ready
        links = listed([f"[{ticket}]({ticket}.md)" for ticket in ready]) or "No ticket"
        available = f"**{links} {'are' if len(ready) > 1 else 'is'} ready.**"
        if match[1] != counts:
            self.stale.append(
                f"{ROADMAP} counts are stale. Shows: {match[1]} Rows give: {counts}"
            )
        if match[2] != available:
            shown = names(re.findall(rf"\[({ID})\]", match[2]))
            self.stale.append(
                f"{ROADMAP} ready list is stale. Shows: {shown}. Rows give: {names(ready)}"
            )
        return f"{text[: match.start()]}{counts} {available}{text[match.end() :]}"

    def _graph(self, text: str) -> str:
        matches = list(GRAPH_DATA.finditer(text))
        if len(matches) != 1:
            raise ValueError(f"Found {len(matches)} “const tickets=” lines")
        [match] = matches
        entries: dict[str, dict] = {}
        earlier = len(self.stale)
        for entry in json.loads(match[1]):
            if entry["id"] not in self.roadmap.rows or entry["id"] in entries:
                self.stale.append(f"{GRAPH} is stale. {entry['id']} is extra")
            else:
                entries[entry["id"]] = entry
        for row in self.roadmap.rows.values():
            if row.id not in entries:
                self.stale.append(f"{GRAPH} is stale. {row.id} is missing")
            self._refresh(entries.setdefault(row.id, {}), row)
        if len(self.stale) == earlier:
            return text
        data = json.dumps(
            list(entries.values()), ensure_ascii=False, separators=(",", ":")
        )
        data = data.replace("</", "<\\/")  # A title cannot close the script element.
        return f"{text[: match.start(1)]}{data}{text[match.end(1) :]}"

    def _refresh(self, entry: dict, row: Row) -> None:
        """Change only the fields that differ, keeping key order and `note`."""
        added = not entry
        status = row.status
        expected = {
            "id": row.id,
            "title": row.title,
            "deps": row.needs,
            "status": GRAPH_STATUS.get(status.label, status.label),
            "sha": status.sha,
            "pr": str(status.pr) if status.pr else None,
        }
        for key, value in expected.items():
            shown = entry.get(key)
            if shown == value or (
                isinstance(shown, list) and sorted(shown) == sorted(value)
            ):
                continue  # Prerequisite order carries no meaning.
            if not added:
                self.stale.append(
                    f"{GRAPH} is stale. {row.id} {key} shows {plain(shown)}. Row gives {plain(value)}"
                )
            if value is None:
                del entry[key]
            else:
                entry[key] = value
        if status.label == MERGED and "note" in entry:
            self.notes.append(
                f"{GRAPH} {row.id} note hides its merge evidence. Remove it by hand: {entry['note']}"
            )

    def write(self) -> None:
        replace_files(self.writes)

    def typed_labels(self) -> list[str]:
        """Snapshot labels a person keeps. The tool never changes them."""
        found = []
        for name, pattern in (
            (ROADMAP, rf"At `origin/main` `{SHA}`"),
            (GRAPH, r"(?<=<p>)\d+ tickets · [^<]*"),
        ):
            path = self.roadmap.folder / name
            found += [
                f"{name} · {text}"
                for text in re.findall(pattern, path.read_text("utf-8"))
            ]
        return found


# Ticket evidence

PERSISTENCE = {
    "S18": "fresh creation",
    "S19": "populated restart",
    "S20": "staged restore",
}
PASSED, FAILED, PARTIAL, UNVERIFIED = (
    "Passed with evidence",
    "Failed",
    "Partial",
    "Unverified",
)
GROUPS = (PASSED, FAILED, PARTIAL, UNVERIFIED)
UNCLEAR = "Unclear"

# A criterion ID after its ticket ID. The lookahead keeps `S18-S20` a range.
PREFIX = rf"(?:(?![AS]\d)({ID})-)?"
BULLET = r"(?:[-*+]|\d+[.)])"
BOX = re.compile(rf"([\s>]*){BULLET}\s+\[([ xX])\]\s+(.*)")
CRITERION = re.compile(rf"({ID}-[AS]\d+)\b")
ONE_ID = rf"{PREFIX}([AS])(\d+)(?:\s*(?:–|-|to)\s*{PREFIX}[AS]?(\d+))?"
# The same pattern without capture groups, so it can repeat inside another one.
UNGROUPED_ID = re.sub(r"(?<!\\)\((?!\?)", "(?:", ONE_ID)
ID_LIST = rf"{UNGROUPED_ID}(?:(?:,\s*(?:and\s+)?|\s+and\s+){UNGROUPED_ID})*"
LED_BY_IDS = re.compile(rf"\s*{BULLET} ({ID_LIST})\s*(?:[·—:]\s*(.*)|$)")
EVIDENCE = re.compile(rf"[\s>]*(?:{BULLET} )?(?:Evidence|Proof)\s*[:·—]\s*(.*)")

# Words that state a result other than a pass. Evidence passes only when a pass leads
# it or it is nothing but named tests, and none of these words is in or around it.
NOT_PASSED = re.compile(
    r"(?<!\w)(?:(?P<failed>(?:still )?fail\w*|errored|[1-9][\d,]* errors?|timed out|[❌✗✘])"
    r"|(?P<partial>partial\w*|incomplete)"
    r"|(?P<unverified>(?:not|never|cannot|\w+n[’']t)(?: \w+){0,2}"
    r" (?:run|tested|verified|met|recorded|pass\w*|done|checked)"
    r"|un(?:verified|run|tested|met)|no evidence|none yet|skipped|block(?:ed|ing)|pending"
    r"|planned|todo|tbd|awaiting))(?!\w)",
    re.I,
)
STATED = {"failed": FAILED, "partial": PARTIAL, "unverified": UNVERIFIED}
NO_FAILURES = re.compile(
    r"(?<!\bnot )(?<!\bor )\b(?:0|no|none|without) (?:tests? )?(?:fail\w*|skipped)",
    re.I,
)
SHORT_COUNT = re.compile(r"\b(\d+)(?: of |/)(\d+)\b")
# A result leads its part: a sentence, a cell or text after a separator. It may follow
# the tests it names, which `without_names` turns into §.
NAMES_FIRST = r"\s*(?:§[\s,]*(?:and\s+)?)*(?:(?:all|both|was|were)\s+)?"
PASS_LEADS = re.compile(
    rf"(?:^|[·—→;|]|(?<=\.)\s){NAMES_FIRST}"
    r"(?:(?:[1-9][\d,]*\s+(?:(?:tests?|cases?)\s+)?)?pass(?:ed)?\b|[✅✓✔])",
    re.I,
)
# A bare “fails” or “blocked” after a test may describe what it checks.
NOT_PASSED_LEADS = re.compile(
    rf"(?:^|[·—→;|:,(“]|(?<=\.)\s){NAMES_FIRST}(?:[1-9][\d,]*\s+)?"
    rf"(?!fails\b|(?<=§ )blocked\b){NOT_PASSED.pattern}",
    re.I,
)
# A later run replaces an earlier result only where it states its own pass.
RETRY_PASSED = re.compile(
    r"(?<=\.)\s+(?=Passed\b)|,?\s+then\s+(?=(?:[1-9][\d,]*\s+)?passed\b)"
)
# Any other line that ties such a word to criteria, as `Blocking — A3` or `A3 failed`.
# The word appears twice in the pattern, which named groups do not allow.
UNNAMED = re.sub(r"\?P<\w+>", "?:", NOT_PASSED.pattern)
NOT_PASSED_IDS = re.compile(
    rf"(?P<first>{ID_LIST})\b(?=[^·—:]*?{UNNAMED})"
    rf"|.*?{UNNAMED}[^·—:]*?(?:[·—:]|(?<=[❌✗✘]))\s*(?P<last>{ID_LIST})\b",
    re.I,
)
PLAN = re.compile(r"\b(?:plan|planned|steps)\b", re.I)
PLAN_LABEL = re.compile(
    r"(?:(?:test|proof) )?(?:plan|planned|steps)\s*(?:[:·—]|$)", re.I
)
TEST = r"`[\w./:-]*(?:test_\w+|\.test|\.spec)(?:\.(?:py|[jt]sx?))?(?:::\w+)*(?:\[[^`\]]*\])?`"
PLACEHOLDER = re.compile(r"(?:none|no|n/?a|tbd|todo|pending|unknown|[—–-])\W*", re.I)
RERUN = r"\bretr(?:y|ied)|\bre-?r[au]n"
COMMAND = re.compile(
    r"`((?:[A-Z_]+=\S+ )*(?:uv|npm|npx|python3?|pytest|vite|playwright|uvicorn|node|gh|git) [^`]+)`"
)
RESULT = re.compile(
    r"pass|fail|succe|error|exit|identical|expected|clean|match|no finding|\bok\b|\d+ of \d+",
    re.I,
)
NO_OUTCOME = "outcome not recorded"
RETRY = re.compile(RERUN + r"|\bfail|\bfirst run|\bflak|timed out", re.I)


@dataclass
class Criterion:
    """One acceptance box with every result recorded for it, in order."""

    label: str
    ticked: bool
    evidence: list[tuple[str | None, str]] = field(default_factory=list)
    labels: list[str] = field(default_factory=list)

    def add(self, text: str, *, continues: bool = False) -> None:
        """Record evidence. Text that continues a line counts as part of it."""
        for run in filter(None, RETRY_PASSED.split(text.strip())):
            outcome = self._outcome(run)
            if continues and self.evidence and outcome in (None, UNCLEAR):
                run = f"{self.evidence.pop()[1]} · {run}"
                outcome = self._outcome(run)
            self.evidence.append((outcome, run))

    def _outcome(self, text: str) -> str | None:
        """What one run of evidence states, or None when it only names tests."""
        wording = without_names(text)
        if PLACEHOLDER.fullmatch(text) or PLAN_LABEL.match(text):
            return UNVERIFIED
        stated = {match.lastgroup for match in NOT_PASSED_LEADS.finditer(wording)}
        for name, outcome in STATED.items():
            if name in stated:
                return outcome
        short = any(int(a) < int(b) for a, b in SHORT_COUNT.findall(wording))
        if short or "?" in wording or NOT_PASSED.search(wording):
            return UNCLEAR
        if PASS_LEADS.search(wording):
            return PASSED
        names = rf"{TEST}|{self.label_names}(?: `[^`]*`)?"
        rest = re.sub(rf"{names}|\band\b|[\s.,;·()]", "", text)
        return None if re.search(names, text) and not rest else UNCLEAR

    @property
    def label_names(self) -> str:
        """Matches a test file label the ticket defines, such as **TB**."""
        return rf"`?\b(?:{'|'.join(self.labels) or '(?!)'})\b`?"

    @property
    def result(self) -> str | None:
        """The last stated outcome, unless something recorded with it is unclear."""
        outcomes = [outcome for outcome, _ in self.evidence]
        if not outcomes:
            return None
        stated = [i for i, o in enumerate(outcomes) if o not in (None, UNCLEAR)]
        latest = outcomes[stated[-1] :] if stated else outcomes
        if latest[0] in (FAILED, PARTIAL, UNVERIFIED):
            return latest[0]
        return UNCLEAR if UNCLEAR in latest else PASSED

    @property
    def group(self) -> str:
        if self.result in (FAILED, PARTIAL):
            return self.result
        return PASSED if self.ticked and self.result == PASSED else UNVERIFIED

    @property
    def problem(self) -> str | None:
        """Why this box is not passed."""
        if self.group == PASSED:
            return None
        ticked = "ticked but " if self.ticked else ""
        return {
            None: "ticked without evidence" if self.ticked else "no evidence yet",
            PASSED: "has evidence but is not ticked",
            UNCLEAR: f"{ticked}its evidence leaves the outcome unclear",
        }.get(self.result, f"{ticked}recorded as {str(self.result).lower()}")


@dataclass
class Line:
    """One Verification line with the headings, introduction and titles over it."""

    text: str
    above: list[str]
    titles: list[str]

    def titled_cells(self, cells: list[str]) -> tuple[str, list[str]]:
        """The row's evidence without planned cells, and the title over its IDs."""
        titles = [*self.titles, *[""] * len(cells)]
        said = [
            f"{title}: {cell}" if NOT_PASSED.search(without_names(title)) else cell
            for title, cell in zip(titles[1:], cells[1:])
            if cell and not PLAN.search(title)
        ]
        return " · ".join(said), titles[:1]


class Record:
    """What one ticket file records about its criteria and test runs."""

    def __init__(self, ticket: Ticket):
        self.id = ticket.id
        self.ready_check = re.search(r"^\*\*Ready check\*\* · (.+)$", ticket.text, re.M)
        text = strip_emphasis(blank_fences(ticket.text)).expandtabs()
        self._lines = re.sub(rf"`({ID_LIST})`", r"\1", text).split("\n")
        self._labels = re.findall(
            r"(?:\*\*|`)([A-Z]{1,3})(?:\*\*|`) (?:= )?`[^`]+\.(?:py|tsx?)`", ticket.text
        )
        self.criteria = self._read_boxes()
        self.verification = self._read_verification()
        self.exclusions = self._read_exclusions()
        self._match_verification()

    def _read_boxes(self) -> list[Criterion]:
        criteria = []
        for start, line in enumerate(self._lines):
            if not (box := BOX.match(line)):
                continue
            indent, mark, first = box.groups()
            body = []
            for below in self._lines[start + 1 :]:
                if BOX.match(below) or (
                    below.strip() and not below.startswith(f"{indent} ")
                ):
                    break
                body.append(below)
            text, *items = join_wrapped([first, *body])
            named = CRITERION.match(text)
            label = named[1] if named else f"line {start + 1}"
            criterion = Criterion(label, mark != " ", labels=self._labels)
            criterion.add(self._proof_on_line(text, criterion))
            under = planned = None
            for item in items:
                depth = len(item) - len(item.lstrip())
                said = re.sub(rf"^[\s>]*(?:{BULLET} )?", "", item)
                said = re.sub(r"^(?:Result|Status|Outcome)\s*[:·—]\s*", "", said)
                if match := EVIDENCE.match(item):
                    under = depth
                    criterion.add(match[1])
                    continue
                if planned is not None and depth > planned:
                    continue
                planned = depth if PLAN_LABEL.match(said) else None
                if under is not None and depth > under:
                    criterion.add(said, continues=True)
                    continue
                under = None
                if planned is None and NOT_PASSED_LEADS.match(without_names(said)):
                    criterion.add(said)
            criteria.append(criterion)
        return criteria

    def _proof_on_line(self, text: str, criterion: Criterion) -> str:
        """The proof ending `criterion. — fixture → result — proof`, or a result.

        Without a full stop or a second dash, a proof could be the criterion's own text.
        """
        *before, last = text.split(" — ")
        wording = without_names(last)
        ended = any(part.rstrip().endswith((".", "?", "!")) for part in before)
        path_only = re.fullmatch(r"`[^`:]+\.(?:py|tsx?)`\.?", last.strip())
        named = re.search(rf"{TEST}|{criterion.label_names}", last) and not path_only
        if before and (
            PASS_LEADS.match(wording)
            or NOT_PASSED_LEADS.match(wording)
            or (named and (ended or len(before) > 1))
            or (ended and "](" in last)
        ):
            results = [
                part
                for part in before[1:]
                if NOT_PASSED_LEADS.match(without_names(part)) and "→" not in part
            ]
            return " · ".join([*results, last])
        return ""

    def _read_verification(self) -> list[Line]:
        """Lines under a Verification or Evidence heading, without any plan.

        Other names, such as “Verification steps”, hold work still to do.
        """
        kept: list[Line] = []
        headings: dict[int, str] = {}
        parents: dict[int, str] = {}
        intro, titles = "", []
        lines = join_wrapped(self._lines)
        for text, following in zip(lines, [*lines[1:], ""]):
            if heading := re.match(r"(#+) (.*)", text):
                level = len(heading[1])
                headings = {n: title for n, title in headings.items() if n < level}
                headings[level] = heading[2].strip()
                parents, intro = {}, ""
                continue
            inside = headings.get(2) in ("Verification", "Evidence")
            if not inside or not text.strip():
                continue
            depth, said = len(text) - len(text.lstrip()), text.strip()
            parents = {n: parent for n, parent in parents.items() if n < depth}
            cells = table_cells(text)
            if is_ruler(following):
                titles = cells
            elif not cells and not is_ruler(text):
                titles = []
            topics = [title for level, title in headings.items() if level > 2]
            leads = [intro, *parents.values()]
            planned = any(PLAN.search(title) for title in topics) or any(
                PLAN_LABEL.match(lead) or (lead.endswith(":") and PLAN.search(lead))
                for lead in leads
            )
            if not planned:
                kept.append(Line(text, [*topics, *leads], titles))
            bullet = re.match(rf"{BULLET} ", said)
            if bullet and not said.endswith(":"):
                if not LED_BY_IDS.match(text):
                    parents[depth] = said[bullet.end() :]
            elif not depth and not said.startswith("|"):
                intro = said[bullet.end() :] if bullet else said
        return kept

    def _match_verification(self) -> None:
        by_label: dict[str, list[Criterion]] = {}
        for criterion in self.criteria:
            by_label.setdefault(criterion.label, []).append(criterion)
        self.runs = []
        row: tuple[int, str] | None = None
        for line in self.verification:
            text, above = line.text, line.above
            cells, led = table_cells(text), LED_BY_IDS.match(text)
            depth, said = len(text) - len(text.lstrip()), text.strip()
            said = re.sub(rf"^{BULLET} ", "", " · ".join(cells) or said)
            continues = bool(row and depth > row[0] and not cells and not led)
            if led:
                ids, said = led[1], led[2] or ""
                row = (depth, ids)
            elif cells and re.fullmatch(ID_LIST, cells[0]):
                ids, (said, titles) = cells[0], line.titled_cells(cells)
                above, row = [*above, *titles], None
                if any(PLAN.search(title) for title in titles) or not said:
                    continue
            elif continues:
                ids, above = row[1], []
            elif named := NOT_PASSED_IDS.match(said):
                ids, above, row = named["first"] or named["last"], [], None
                said = said[named.end("first") :] if named["first"] else said
            else:
                self.runs.append(text)
                row = None
                continue
            doubts = [t for t in above if NOT_PASSED.search(without_names(t))]
            for name in expand(ids, self.id):
                for criterion in by_label.get(name, []):
                    evidence = " · ".join(filter(None, [*doubts, said.strip()]))
                    criterion.add(evidence, continues=continues)

    def _read_exclusions(self) -> dict[str, str]:
        """This ticket's criteria listed as not applicable, with the recorded reason."""
        parts, listing = [], False
        for line in join_wrapped(self._lines):
            if line.startswith("#"):
                listing = bool(re.match(r"#+ (?:Not applicable|Inapplicable)", line))
            elif match := re.match(
                r"(?:Not applicable|Inapplicable)\s*[:·—]\s*(.+)", line
            ):
                parts.append(match[1])
            elif listing and line.strip():
                parts.append(line.strip().removeprefix("- "))
        found = {}
        for part in parts:
            groups = list(re.finditer(rf"(?:^|[·.;]\s+)({ID_LIST})", part))
            for group, following in zip(groups, [*groups[1:], None]):
                reason = part[group.end() : following.start() if following else None]
                reason = reason.lstrip(" ,:—·-").rstrip(" ·.;")
                if reason.startswith("(") and reason.endswith(")"):
                    reason = reason[1:-1]
                stated = re.search(r"[^\W\d]{2}", reason) and not PLACEHOLDER.fullmatch(
                    reason
                )
                for name in expand(group[1], self.id):
                    found[name] = reason if stated else ""
        return found

    def persistence_problems(self) -> list[str]:
        """S18–S20 rules with neither a box nor a reasoned exclusion."""
        problems, boxes = [], {criterion.label for criterion in self.criteria}
        for rule, meaning in PERSISTENCE.items():
            label = f"{self.id}-{rule}"
            if label in boxes:
                continue
            if label not in self.exclusions:
                problems.append(
                    f"{label} ({meaning}) has neither a box nor an exclusion"
                )
            elif not self.exclusions[label]:
                problems.append(f"{label} ({meaning}) is excluded without a reason")
        return problems

    def reasoned_exclusions(self) -> list[str]:
        return [
            f"{self.id}-{rule} ({meaning}) excluded · {reason}"
            for rule, meaning in PERSISTENCE.items()
            if (reason := self.exclusions.get(f"{self.id}-{rule}"))
        ]

    @property
    def recorded(self) -> str:
        """Every line of evidence and runs, without plans or the criteria themselves."""
        evidence = [text for c in self.criteria for _, text in c.evidence]
        return "\n".join([*evidence, *self.runs])

    @property
    def tested(self) -> list[str]:
        """SHAs a “tested” line names, leaving out the base they were built on."""
        return list(
            dict.fromkeys(
                sha
                for line in self.runs
                if re.search(r"(?<!not )\btested\b", line, re.I)
                for before, sha in re.findall(rf"(\S*)\s+`({SHA})`", line)
                if before.strip("(`,.;").lower()
                not in ("base", "main", "origin/main", "since", "against")
            )
        )

    @property
    def commands(self) -> list[str]:
        found, in_table = [], False
        for line, following in zip(self.runs, [*self.runs[1:], ""]):
            if cells := table_cells(line):
                if is_ruler(following):
                    in_table = cells[0].lower().startswith("command")
                elif in_table:
                    outcome = " · ".join(filter(None, cells[1:]))
                    found.append(f"{cells[0]} → {outcome or NO_OUTCOME}")
                continue
            if command := COMMAND.search(line):
                rest = line[command.end() :].lstrip(" ·—:,")
                if not RESULT.search(re.sub(r"`[^`]*`", "", rest)):
                    form = f" in a known form. Ticket says: {rest}" if rest else ""
                    rest = f"{NO_OUTCOME}{form}"
                found.append(f"`{command[1]}` → {rest}")
        return found

    @property
    def retries(self) -> list[str]:
        return [
            line.strip().removeprefix("- ")
            for line in self.runs
            if RETRY.search(re.sub(r"`[^`]*`", "", line))
        ]

    @property
    def links(self) -> list[str]:
        texts = [text for criterion in self.criteria for _, text in criterion.evidence]
        found = re.findall(
            r"\[([^\]]+)\]\(([^)\s]+)\)", "\n".join([*texts, *self.runs])
        )
        return list(dict.fromkeys(f"{text} → {target}" for text, target in found))


def without_names(text: str) -> str:
    """Evidence with § for each named test, and no link target or “0 failed”.

    Every other word stays, in code and quotes too, so no result goes unread.
    """
    text = re.sub(r"(\[[^\]]+\])\([^)\s]+\)", r"\1", re.sub(TEST, "§", text))
    return NO_FAILURES.sub("", text).replace("`", "")


def strip_emphasis(text: str) -> str:
    """Drop bold and italic marks outside code, so **Failed** reads as Failed."""
    marks = r"`[^`\n]*`|(?<![\w*_])[*_]{1,3}(?=[^\s*_])|(?<=[^\s*_])[*_]{1,3}(?![\w*_])"
    return re.sub(marks, lambda m: m[0] if m[0].startswith("`") else "", text)


def blank_fences(text: str) -> str:
    """Empty fenced blocks, keeping line numbers."""
    fence = r"^[ \t]*(```|~~~).*?^[ \t]*\1"
    return re.sub(fence, lambda m: "\n" * m[0].count("\n"), text, flags=re.M | re.S)


def join_wrapped(lines: list[str]) -> list[str]:
    """Join a wrapped line to the bullet or paragraph it continues."""
    joined: list[str] = []
    for line in lines:
        starts = (
            not line.strip()
            or re.match(rf"[\s>]*(?:[|#]|{BULLET}\s)", line)
            or EVIDENCE.match(line)
        )
        if (
            starts
            or not joined
            or not joined[-1].strip()
            or joined[-1].lstrip().startswith(("|", "#"))
        ):
            joined.append(line)
        else:
            joined[-1] = f"{joined[-1].rstrip()} {line.strip()}"
    return joined


def is_ruler(line: str) -> bool:
    return line.startswith("|") and bool(re.fullmatch(r"[|\s:-]+", line))


def table_cells(line: str) -> list[str]:
    """Cells of a table row, or nothing for other lines and rulers."""
    if not line.startswith("|") or is_ruler(line):
        return []
    return [cell.strip() for cell in re.split(r"(?<!\\)\|", line.strip().strip("|"))]


def expand(ids: str, ticket: str) -> list[str]:
    """`A6, A14–A16` as full IDs. An ID without a ticket belongs to the one before it."""
    found = []
    for named, kind, first, end_named, last in re.findall(ONE_ID, ids):
        ticket = named or ticket
        if end_named and end_named != ticket:
            last = ""
        found += [
            f"{ticket}-{kind}{n}" for n in range(int(first), int(last or first) + 1)
        ]
    return found


def number(count: int) -> str:
    return WORDS[count] if count < len(WORDS) else str(count)


def listed(items: list[str]) -> str:
    return " and ".join(filter(None, [", ".join(items[:-1]), *items[-1:]]))


def plain(value: object) -> str:
    return names(value) if isinstance(value, list) else str(value or "nothing")


def names(tickets: list[str]) -> str:
    return ", ".join(tickets) or "None"


def section(title: str, lines: list[str]) -> None:
    if lines:
        print(f"\n{title} ({len(lines)})")
        for line in lines:
            print(f"  - {line}")


def check_evidence(roadmap: Roadmap) -> tuple[list[str], list[str]]:
    """Findings and reviewer notes for tickets that follow the Ready check rule."""
    findings, notes = [], []
    for row in roadmap.rows.values():
        if row.id not in roadmap.files:
            continue
        record = Record(roadmap.files[row.id])
        if not record.ready_check:
            if row.status.label == IN_PROGRESS:
                findings.append(f"{row.id} is In progress with no Ready check")
            continue
        findings += record.persistence_problems()
        notes += record.reasoned_exclusions()
        unclear = []
        for criterion in record.criteria:
            name = criterion.label.replace("line ", f"{row.id} line ")
            if criterion.ticked and criterion.result == UNCLEAR:
                unclear.append(name)
                continue
            stored = criterion.label.rpartition("-")[2] in PERSISTENCE
            if criterion.problem and (criterion.ticked or stored):
                closed = criterion.ticked or row.status.label == MERGED
                (findings if closed else notes).append(f"{name} {criterion.problem}")
        if unclear:
            notes.append(f"{listed(unclear)} evidence leaves the outcome unclear")
    return findings, notes


def report(roadmap: Roadmap, ticket: str) -> int:
    """Print what one ticket records. Whether it is true stays with the reviewers."""
    if ticket not in roadmap.rows or ticket not in roadmap.files:
        if slices := roadmap.slices(ticket):
            raise UnusableInput(f"{ticket} is a split parent. Use {listed(slices)}")
        raise UnusableInput(f"{ticket} has no roadmap row and ticket file")
    record = Record(roadmap.files[ticket])
    print(f"{ticket} — {roadmap.rows[ticket].title}")
    print(f"Status · {roadmap.describe(ticket)}")
    print(
        f"Ready check · {record.ready_check[1] if record.ready_check else 'not recorded'}"
    )
    print(f"Tested · {', '.join(record.tested) or 'not recorded'}")
    for title, lines in (
        ("Commands", record.commands),
        ("Failures and retries", record.retries),
    ):
        section(title, lines)
        if not lines:
            print(f"\n{title} · not recorded")
    for title in GROUPS:
        criteria = [
            criterion for criterion in record.criteria if criterion.group == title
        ]
        print(f"\n{title} ({len(criteria)})")
        for criterion in criteria:
            print(
                f"  {criterion.label}"
                + (f" · {criterion.problem}" if criterion.problem else "")
            )
            for _, text in criterion.evidence:
                print(f"      {text}")
    problems = record.persistence_problems() if record.ready_check else []
    section("Persistence rules to resolve", problems)
    section("For the reviewer to judge", record.reasoned_exclusions())
    section("Evidence links", record.links)
    print("\nThis lists what the ticket records. Reviews stay with the reviewers.")
    passed = bool(record.criteria) and all(c.group == PASSED for c in record.criteria)
    return 0 if passed and not problems else 1


def check(roadmap: Roadmap) -> int:
    counts = Counter(row.status.label for row in roadmap.rows.values())
    print(
        f"{len(roadmap.rows)} tickets · "
        + " · ".join(f"{counts[s]} {s}" for s in STATUSES)
    )
    print(f"Ready · {', '.join(roadmap.ready) or 'none'}")
    waiting = []
    for row in roadmap.rows.values():
        if row.status.label == DEFERRED:
            waiting.append(f"{row.id} is Deferred until a person confirms its trigger")
        elif row.status.label == PLANNED and (blockers := roadmap.blockers(row)):
            described = ", ".join(roadmap.describe(ticket) for ticket in blockers)
            waiting.append(f"{row.id} waits for {described}")
    section("Not ready", waiting)
    if roadmap.unverified:
        print(f"\nNo PR data, so unverified · {', '.join(roadmap.unverified)}")
    evidence_findings, for_reviewer = check_evidence(roadmap)
    section("For the reviewer to judge", for_reviewer)
    findings = list(roadmap.invalid)
    if findings:
        print("\nDerived views were not compared. Resolve these findings first.")
    else:
        views = Views(roadmap)
        findings += views.missing + views.stale + views.notes
    findings += evidence_findings
    section("Findings", findings)
    if not findings:
        print("\nNo findings")
    return 1 if findings else 0


def update(root: Path, prs: dict[int, PullRequest] | None) -> int:
    roadmap = Roadmap(root, prs)
    views = None if roadmap.invalid else Views(roadmap)
    if problems := roadmap.invalid or (views and views.missing):
        section("Findings", problems)
        print("\nNothing was written. Resolve these by hand, then update again.")
        return 1
    try:
        views.write()
    except OSError as error:
        print(f"Nothing was written. {error}")
        return 1
    section("Updated", [path.name for path in views.writes])
    section("Typed by a person, check by hand", views.typed_labels())
    print()
    return check(Roadmap(root, prs))


# Merged pull requests

MAIN = "main"
OWNER = re.compile(rf"^({ID})\b|\(({ID})\)$")
HEADER_LINE = re.compile(r"^(\*\*Status\*\* · )(.+)$", re.M)
ROADMAP_LABEL = re.compile(rf"(?<=At `origin/main` `){SHA}(?=`)")
GRAPH_LABEL = re.compile(r"(?<=<p>)\d+ tickets · [^<]*")


class MergeSync:
    """Status edits for tickets whose PR merged into main.

    A PR belongs to the ticket whose row names it, or whose ID starts its title or
    ends it in brackets. Anything less certain is listed in `unclear` for a person.
    """

    def __init__(self, roadmap: Roadmap):
        self.roadmap = roadmap
        self.recorded: dict[str, Status] = {}
        self.unclear: list[str] = []
        reverted = {
            title[1]
            for pr in roadmap.prs.values()
            if self._landed(pr) and (title := re.fullmatch(r'Revert "(.+)"', pr.title))
        }
        self.landed = {
            number: pr
            for number, pr in roadmap.prs.items()
            if self._landed(pr) and pr.title not in reverted
        }
        for row in roadmap.rows.values():
            self._sync(row)

    @staticmethod
    def _landed(pr: PullRequest) -> bool:
        return pr.state == "MERGED" and pr.base == MAIN

    def _titled(self, ticket: str) -> list[int]:
        """Landed PRs whose title gives this ticket as the one they finish."""
        return [
            number
            for number, pr in self.landed.items()
            if (owner := OWNER.search(pr.title.strip()))
            and ticket in (owner[1], owner[2])
        ]

    def _sync(self, row: Row) -> None:
        file, named = self.roadmap.files.get(row.id), row.status.pr
        header = file.status if file else None
        if header is None or (
            row.status.label == MERGED and same_status(row.status, header)
        ):
            return
        if named in self.landed:
            found = [named]
        elif named in self.roadmap.prs and self.roadmap.prs[named].state == "OPEN":
            return
        else:
            found = self._titled(row.id)
        if not found:
            return
        if problem := self._problem(row, header, found):
            self.unclear.append(f"{row.id} was not marked Merged. {problem}")
            return
        self.recorded[row.id] = Status(MERGED, found[0], self.landed[found[0]].sha[:7])

    def _problem(self, row: Row, header: Status, found: list[int]) -> str | None:
        """Why a person has to decide this one."""
        if len(found) > 1:
            return f"{listed([f'#{number}' for number in found])} both name it"
        [number] = found
        pr = self.landed[number]
        if not pr.sha:
            return f"#{number} has no merge SHA yet"
        others = [
            ticket
            for ticket in dict.fromkeys(re.findall(rf"\b{ID}\b", pr.title))
            if ticket != row.id and ticket in self.roadmap.rows
        ]
        if others and row.status.pr != number:
            return f"#{number} also names {listed(others)}"
        for place, status in (("row", row.status), ("header", header)):
            if status.label in (PLANNED, IN_PROGRESS):
                continue
            agrees = status.label == MERGED and status.pr in (None, number)
            if not agrees or (status.sha and not same_sha(status.sha, pr.sha)):
                return f"#{number} is {pr} but its {place} says {status}"
        boxes = Record(self.roadmap.files[row.id]).criteria
        if not boxes:
            return f"#{number} is {pr} but it has no acceptance boxes"
        if left := sum(not box.ticked for box in boxes):
            are = "box is" if left == 1 else "boxes are"
            return f"#{number} is {pr} but {left} acceptance {are} not ticked"
        return None

    def writes(self) -> dict[Path, tuple[bytes, bytes]]:
        """The changed rows, headers and snapshot labels, by file."""
        if not self.recorded:
            return {}
        folder = self.roadmap.folder
        edited = {}
        for ticket, status in self.recorded.items():
            path = folder / self.roadmap.files[ticket].name
            edited[path] = HEADER_LINE.sub(
                lambda line, status=status: (
                    f"{line[1]}{typed(status)}{HEADER_TAIL.search(line[2].strip())[0]}"
                ),
                self._text(path),
                count=1,
            )
        newest = max(
            (pr for pr in self.landed.values() if pr.sha),
            key=lambda pr: pr.merged_at or "",
        )
        sha, date = newest.sha[:7], (newest.merged_at or "")[:10]
        rows = [self._row(line) for line in self._text(folder / ROADMAP).split("\n")]
        edited[folder / ROADMAP] = ROADMAP_LABEL.sub(sha, "\n".join(rows))
        if (folder / GRAPH).exists():

            def label(match: re.Match) -> str:
                text = re.sub(rf"(?<=merges at ){SHA}\b", sha, match[0])
                return re.sub(r"\b\d{4}-\d{2}-\d{2}\b", date, text) if date else text

            edited[folder / GRAPH] = GRAPH_LABEL.sub(label, self._text(folder / GRAPH))
        return {
            path: (path.read_bytes(), text.encode("utf-8"))
            for path, text in edited.items()
        }

    def _row(self, line: str) -> str:
        match = ROW.match(line)
        if not match or match[1] not in self.recorded:
            return line
        status = typed(self.recorded[match[1]])
        return f"{line[: match.start(5)]}{status}{line[match.end(5) :]}"

    @staticmethod
    def _text(path: Path) -> str:
        return path.read_bytes().decode("utf-8")  # Keeps line endings.


def typed(status: Status) -> str:
    """A merged status as a person would type it."""
    return f"{status.label} · #{status.pr} · `{status.sha}`"


def sync_merged(root: Path, prs: dict[int, PullRequest] | None) -> int:
    """Record merged PRs, then refresh the derived views. Exits 1 if any is unclear."""
    if prs is None or any(pr.title is None or pr.base is None for pr in prs.values()):
        raise UnusableInput(
            "--sync-merged needs --pr-snapshot with title, baseRefName and mergedAt"
        )
    sync = MergeSync(Roadmap(root, prs))
    try:
        writes = sync.writes()
    except (OSError, ValueError) as error:
        raise UnusableInput(f"Cannot read the records. {error}") from error
    problems: list[str] = []
    try:
        replace_files(writes)
        try:
            roadmap = Roadmap(root, prs)
            views = None if roadmap.invalid else Views(roadmap)
            problems = roadmap.invalid or views.missing
            if not problems:
                views.write()
        except (OSError, UnusableInput) as error:
            problems = [str(error)]
        if problems:
            for path, (before, _) in writes.items():
                path.write_bytes(before)
    except OSError as error:
        problems = [str(error)]
    if problems:
        section("Findings", problems + sync.unclear)
        print("\nNothing was written. Resolve these by hand, then sync again.")
        return 1
    section("Marked Merged", [f"{t} · {s}" for t, s in sync.recorded.items()])
    section("Left to a person", sync.unclear)
    print()
    code = check(Roadmap(root, prs))
    return 1 if sync.unclear else code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="platform_tickets", description=__doc__.split("\n")[0]
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Default. Reads only.")
    mode.add_argument(
        "--update", action="store_true", help="Rewrite the derived views."
    )
    mode.add_argument(
        "--sync-merged",
        action="store_true",
        help="Record merged PRs, then rewrite the derived views.",
    )
    mode.add_argument("--evidence", metavar="ID", help="Print one ticket's report.")
    parser.add_argument(
        "--pr-snapshot", type=Path, help="PR data saved from gh pr list."
    )
    parser.add_argument(
        "--root", type=Path, default=REPOSITORY, help="Repository copy to read."
    )
    args = parser.parse_args(argv)
    try:
        prs = read_snapshot(args.pr_snapshot) if args.pr_snapshot else None
        if args.update:
            return update(args.root, prs)
        if args.sync_merged:
            return sync_merged(args.root, prs)
        if args.evidence is not None:
            return report(Roadmap(args.root, prs), args.evidence)
        return check(Roadmap(args.root, prs))
    except UnusableInput as error:
        print(error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
