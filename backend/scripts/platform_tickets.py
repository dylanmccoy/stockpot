"""Check the platform roadmap, its derived views and each ticket's evidence.

Run from ``backend/``. See docs/platform/testing.md "Check the roadmap and evidence".

    uv run python -m scripts.platform_tickets                  # same as --check
    uv run python -m scripts.platform_tickets --update         # rewrite derived views
    uv run python -m scripts.platform_tickets --evidence F04   # one ticket's report

It reads files only. PR state comes from an optional snapshot saved by a person:

    gh pr list --state all --limit 500 --json number,state,isDraft,mergeCommit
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
ROW = re.compile(rf"\| \[({ID}) — (.+?)\]\(([^)]+)\) \| ([^|]+) \| ([^|]+) \|\s*$")


@dataclass
class Status:
    """One status cell or header line, as a person typed it."""

    label: str
    pr: int | None
    sha: str | None

    def __str__(self) -> str:
        parts = [self.label, f"#{self.pr}" if self.pr else None, self.sha]
        return " · ".join(part for part in parts if part)

    @classmethod
    def read(cls, text: str) -> Status:
        text = text.strip()
        known = next((s for s in STATUSES if re.match(rf"{s}\b", text)), None)
        pr = re.search(r"#(\d+)\b", text)
        sha = re.search(rf"`({SHA})`", text)
        return cls(
            known or re.split(r" · | \(", text)[0],
            int(pr[1]) if pr else None,
            sha[1] if sha else None,
        )


@dataclass
class PullRequest:
    state: str
    draft: bool
    sha: str | None

    def __str__(self) -> str:
        if self.state == "MERGED":
            return f"merged as {self.sha[:7]}" if self.sha else "merged"
        if self.state == "CLOSED":
            return "closed without merging"
        return "draft" if self.draft else "open"


class UnusableInput(Exception):
    """Arguments or files the tool cannot work with. Exits 2."""


def read_snapshot(path: Path) -> dict[int, PullRequest]:
    try:
        return {
            int(item["number"]): PullRequest(
                {"OPEN": "OPEN", "CLOSED": "CLOSED", "MERGED": "MERGED"}[item["state"]],
                bool(item["isDraft"]),
                item["mergeCommit"]["oid"] if item["mergeCommit"] else None,
            )
            for item in json.loads(path.read_text(encoding="utf-8"))
        }
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise UnusableInput(f"Cannot read the PR snapshot {path}: {error!r}") from error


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
            ticket.status = Status.read(status[1])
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
                self.invalid.append(f"{ROADMAP}:{number} cannot be read as a ticket row: {line}")
                continue
            ticket, title, target, needs, status = match.groups()
            listed_needs = [] if needs.strip() == "None" else [n.strip() for n in needs.split(",")]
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
            if row != parent
            and row.startswith(parent)
            and (parent[-1].isalpha() or row[len(parent)].isalpha())
        ]

    # Checks

    def _check_files(self) -> None:
        for row in self.rows.values():
            stem = Path(row.target).stem
            if stem != row.id:
                self.invalid.append(f"{row.id} links to a file with another name, {row.target}")
            file = self.files.get(row.id)
            if file and file.heading_id != row.id:
                self.invalid.append(f"{row.id} opens a file with {file.heading_id} in its title")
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
                    self.invalid.append(f"{row.id} needs {need}, which has no roadmap row")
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
            if ticket in reached[ticket] and not any(ticket in cycle for cycle in cycles):
                cycles.append([t for t in self.rows if t in reached[ticket] and ticket in reached[t]])
        return cycles

    def _check_links(self) -> None:
        for path in sorted(self.folder.glob("*.md")):
            text = re.sub(r"`[^`\n]*`", "", blank_fences(path.read_text(encoding="utf-8")))
            for target in dict.fromkeys(re.findall(r"\]\(([^)\s]+)", text)):
                if re.match(r"[a-z][a-z0-9+.-]*:|#", target, re.I):
                    continue
                if not (path.parent / unquote(target.split("#")[0])).exists():
                    self.invalid.append(f"{path.name} links to a missing file, {target}")

    def _check_register(self) -> None:
        """Decision and gap IDs a ticket cites must have a row in the register."""
        register = self.folder.parent / REGISTER
        text = register.read_text(encoding="utf-8") if register.exists() else ""
        entries = set(re.findall(rf"^\| ({ID}-[DG]\d+) \|", text, re.M))
        for file in self.files.values():
            for entry in dict.fromkeys(re.findall(rf"\b{ID}-[DG]\d+\b", file.text)):
                if entry not in entries:
                    self.invalid.append(f"{file.name} cites {entry}, which is not in {REGISTER}")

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
            if pr and (pr.state == "MERGED") != (status.label == MERGED):
                if pr.state == "MERGED" or status.label == MERGED:
                    problems.append(f"{row.id} row says {status}. PR #{status.pr} is {pr}")
            elif pr and pr.sha and status.sha and not same_sha(pr.sha, status.sha):
                problems.append(f"{row.id} row says {status}. PR #{status.pr} is {pr}")
            if status.label == MERGED and not status.sha and not (pr and pr.state == "MERGED"):
                problems.append(f"{row.id} says Merged with no merge evidence. Add the merge SHA")
            if problems:
                self.unproven.add(row.id)
                self.invalid.extend(problems)

    # Readiness

    def merged(self, ticket: str) -> bool:
        row = self.rows.get(ticket)
        return row is not None and row.status.label == MERGED and ticket not in self.unproven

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
            raise ValueError(f"Found {len(matches)} “N of N tickets merged … ready.” summaries")
        rows, [match] = self.roadmap.rows.values(), matches
        by_status = {s: [row.id for row in rows if row.status.label == s] for s in STATUSES}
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
            self.stale.append(f"{ROADMAP} counts are stale. Shows: {match[1]} Rows give: {counts}")
        if match[2] != available:
            shown = names(re.findall(rf"\[({ID})\]", match[2]))
            self.stale.append(
                f"{ROADMAP} ready list is stale. Shows: {shown}. Rows give: {names(ready)}"
            )
        return f"{text[:match.start()]}{counts} {available}{text[match.end():]}"

    def _graph(self, text: str) -> str:
        matches = list(GRAPH_DATA.finditer(text))
        if len(matches) != 1:
            raise ValueError(f"Found {len(matches)} “const tickets=” lines")
        [match] = matches
        entries: dict[str, dict] = {}
        for entry in json.loads(match[1]):
            if entry["id"] not in self.roadmap.rows or entry["id"] in entries:
                self.stale.append(f"{GRAPH} is stale. {entry['id']} is extra")
            else:
                entries[entry["id"]] = entry
        for row in self.roadmap.rows.values():
            if row.id not in entries:
                self.stale.append(f"{GRAPH} is stale. {row.id} is missing")
            self._refresh(entries.setdefault(row.id, {}), row)
        data = json.dumps(list(entries.values()), ensure_ascii=False, separators=(",", ":"))
        data = data.replace("</", "<\\/")  # A title cannot close the script element.
        return f"{text[:match.start(1)]}{data}{text[match.end(1):]}"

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
            if shown == value or (isinstance(shown, list) and sorted(shown) == sorted(value)):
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
        """Replace both files, or leave both as they were."""
        prepared: dict[Path, Path] = {}
        replaced: list[Path] = []
        try:
            for path, (_, after) in self.writes.items():
                prepared[path] = path.with_name(f".{path.name}.{os.getpid()}.new")
                prepared[path].write_bytes(after)
                shutil.copymode(path, prepared[path])
            for path, new in prepared.items():
                os.replace(new, path)
                replaced.append(path)
        except OSError:
            for path in replaced:
                path.write_bytes(self.writes[path][0])
            raise
        finally:
            for new in prepared.values():
                new.unlink(missing_ok=True)

    def typed_labels(self) -> list[str]:
        """Snapshot labels a person keeps. The tool never changes them."""
        found = []
        for name, pattern in (
            (ROADMAP, rf"At `origin/main` `{SHA}`"),
            (GRAPH, r"(?<=<p>)\d+ tickets · [^<]*"),
        ):
            path = self.roadmap.folder / name
            found += [f"{name} · {text}" for text in re.findall(pattern, path.read_text("utf-8"))]
        return found


# Ticket evidence

PERSISTENCE = {"S18": "fresh creation", "S19": "populated restart", "S20": "staged restore"}
PASSED, FAILED, PARTIAL, UNVERIFIED = "Passed with evidence", "Failed", "Partial", "Unverified"
GROUPS = (PASSED, FAILED, PARTIAL, UNVERIFIED)

BOX = re.compile(r"(\s*)- \[([ xX])\] (.*)")
CRITERION = re.compile(rf"(?:\*\*)?({ID}-[AS]\d+)\b")
ONE_ID = rf"(?:{ID}-)?[AS]\d+(?:\s*(?:–|-|to)\s*(?:{ID}-)?[AS]?\d+)?"
ID_LIST = rf"{ONE_ID}(?:(?:,\s*(?:and\s+)?|\s+and\s+){ONE_ID})*"
LED_BY_IDS = re.compile(rf"\s*- (?:\*\*)?({ID_LIST})(?:\*\*)?\s*[·—:]\s*(.+)")
EVIDENCE = re.compile(r"\s*(?:- )?(?:\*\*)?(?:Evidence|Proof)(?:\*\*)?\s*[:·—]\s*(.*)")
NOT_EVIDENCE = re.compile(
    r"(?:(?:none|nothing|n/?a|tbd|todo)(?: yet| recorded)?\W*$|\W*$|(?:pending|planned|to do)\b)", re.I
)
OUTCOME = re.compile(
    r"(?:(?:re)?(?:try|run) )?(?:(pass)(?:ed|es)?|(fail)(?:ed|s|ure)?|(partial)(?:ly)?"
    r"|(unverified|unrun|skipped|blocked|not (?:run|tested|verified|met|recorded)))\b", re.I
)
# Past tense only, since “`test_x` fails after the first write” describes a passing test.
LATER_OUTCOME = re.compile(
    r"(?:^\s*|[·—→:,]\s*|\bthen\s+)(?!0 )(?:\d[\d,]* )?(?:(passed)|(failed)|(partially)|(not run))\b", re.I
)
RERUN = r"\bretr(?:y|ied)|\bre-?r[au]n"
COMMAND = re.compile(
    r"`((?:[A-Z_]+=\S+ )*(?:uv|npm|npx|python3?|pytest|vite|playwright|uvicorn|node|gh|git) [^`]+)`"
)
RESULT = re.compile(
    r"pass|fail|succe|error|exit|identical|expected|clean|match|no finding|\bok\b|\d+ of \d+", re.I
)
RETRY = re.compile(RERUN + r"|\bfail|\bfirst run|\bflak|timed out", re.I)


@dataclass
class Criterion:
    """One acceptance box with every outcome recorded for it, in order."""

    label: str
    ticked: bool
    evidence: list[tuple[str | None, str]] = field(default_factory=list)

    def add(self, text: str) -> None:
        """Record evidence. A sentence led by an outcome word starts a new entry."""
        text = text.strip()
        if NOT_EVIDENCE.match(text):
            return
        for position, sentence in enumerate(re.split(r"(?<=[.;])\s+", text)):
            if outcome := stated_outcome(sentence):
                self.evidence.append((outcome, sentence))
            elif position == 0:
                self.evidence.append((None, sentence))
            else:
                outcome, earlier = self.evidence[-1]
                self.evidence[-1] = (outcome, f"{earlier} {sentence}")

    @property
    def recorded(self) -> str | None:
        """The last stated outcome. Evidence that states none is read as a pass."""
        stated = [outcome for outcome, _ in self.evidence if outcome]
        return stated[-1] if stated else PASSED if self.evidence else None

    @property
    def group(self) -> str:
        if self.recorded in (FAILED, PARTIAL):
            return self.recorded
        return PASSED if self.ticked and self.recorded == PASSED else UNVERIFIED

    @property
    def problem(self) -> str | None:
        """Why this box is not passed."""
        if self.group == PASSED:
            return None
        if self.recorded is None:
            return "ticked without evidence" if self.ticked else "no evidence yet"
        if self.recorded == PASSED:
            return "has evidence but is not ticked"
        return f"{'ticked but ' if self.ticked else ''}recorded as {self.recorded.lower()}"


class Record:
    """What one ticket file records about its criteria and test runs."""

    def __init__(self, ticket: Ticket):
        self.id = ticket.id
        self.ready_check = re.search(r"^\*\*Ready check\*\* · (.+)$", ticket.text, re.M)
        self._lines = blank_fences(ticket.text).split("\n")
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
                if BOX.match(below) or (below.strip() and not below.startswith(f"{indent} ")):
                    break
                body.append(below)
            text, *items = join_wrapped([first, *body])
            named = CRITERION.match(text)
            criterion = Criterion(named[1] if named else f"line {start + 1}", mark != " ")
            criterion.add(self._proof_on_line(text))
            under = None
            for item in items:
                depth = len(item) - len(item.lstrip())
                if match := EVIDENCE.match(item):
                    under = depth
                    criterion.add(match[1])
                elif under is not None and depth > under:
                    criterion.add(item.strip().removeprefix("- "))
                else:
                    under = None
            criteria.append(criterion)
        return criteria

    def _proof_on_line(self, text: str) -> str:
        """The last part of `criterion — fixture → result — proof`, if it is a proof."""
        *before, last = text.split(" — ")
        if not before or re.fullmatch(r"`[^`:]+\.(?:py|tsx?)`\.?", last.strip()):
            return ""
        named = re.match(r"[A-Z]{1,3}\b", last)
        is_proof = (
            (named and named[0] in self._labels)
            or OUTCOME.match(last)
            or re.search(r"`[^`]*(?:test|spec)[^`]*`|\bscreenshot|\binspect", last, re.I)
            or (len(before) > 1 and "](" in last)
        )
        return last if is_proof else ""

    def _read_verification(self) -> list[str]:
        """Lines under a Verification or Evidence section, without any plan in it."""
        kept, inside, plan = [], False, False
        for line in self._lines:
            if heading := re.match(r"(#+) (.*)", line):
                if len(heading[1]) <= 2:
                    inside = bool(re.match(r"(?:Verification|Evidence)\b", heading[2]))
                plan = "plan" in heading[2].lower()
                kept.append("")
            elif inside and not plan:
                kept.append(line)
        return [line for line in join_wrapped(kept) if line.strip()]

    def _match_verification(self) -> None:
        by_label = {}
        for criterion in self.criteria:
            by_label.setdefault(criterion.label, []).append(criterion)
        self.runs = []
        for line in self.verification:
            if cells := table_cells(line):
                ids, text = cells[0].strip("* "), " · ".join(filter(None, cells[1:]))
                led = re.fullmatch(ID_LIST, ids)
            elif led := LED_BY_IDS.match(line):
                ids, text = led.groups()
            if not led:
                self.runs.append(line)
                continue
            for name in expand(ids):
                for criterion in by_label.get(f"{self.id}-{name}", []):
                    criterion.add(text)

    def _read_exclusions(self) -> dict[str, str]:
        """Shared criteria listed as not applicable, with the recorded reason."""
        parts, listing = [], False
        for line in join_wrapped(self._lines):
            if line.startswith("#"):
                listing = bool(re.match(r"#+ (?:Not applicable|Inapplicable)", line))
            elif match := re.match(r"(?:\*\*)?(?:Not applicable|Inapplicable)[*\s]*[:·—]\s*(.+)", line):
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
                for name in expand(group[1]):
                    found[name] = reason if re.search(r"[^\W\d]{2}", reason) else ""
        return found

    def persistence_problems(self) -> list[str]:
        """S18–S20 rules with neither a box nor a reasoned exclusion."""
        problems, boxes = [], {criterion.label for criterion in self.criteria}
        for rule, meaning in PERSISTENCE.items():
            label = f"{self.id}-{rule}"
            if label in boxes:
                continue
            if rule not in self.exclusions:
                problems.append(f"{label} ({meaning}) has neither a box nor an exclusion")
            elif not self.exclusions[rule]:
                problems.append(f"{label} ({meaning}) is excluded without a reason")
        return problems

    def reasoned_exclusions(self) -> list[str]:
        return [
            f"{self.id}-{rule} ({meaning}) excluded · {self.exclusions[rule]}"
            for rule, meaning in PERSISTENCE.items()
            if self.exclusions.get(rule)
        ]

    @property
    def tested(self) -> list[str]:
        """SHAs a “tested” line names, leaving out the base they were built on."""
        return list(dict.fromkeys(
            sha
            for line in self.runs
            if re.search(r"\btested\b", line, re.I)
            for before, sha in re.findall(rf"(\S*)\s+`({SHA})`", line)
            if before.strip("(`,.;").lower() not in ("base", "main", "origin/main", "since", "against")
        ))

    @property
    def commands(self) -> list[str]:
        found, in_table = [], False
        for line in self.runs:
            if cells := table_cells(line):
                in_table = in_table or cells[0].lower().startswith("command")
                if in_table and not cells[0].lower().startswith("command"):
                    outcome = " · ".join(filter(None, cells[1:]))
                    found.append(f"{cells[0]} → {outcome or 'outcome not recorded'}")
                continue
            in_table = in_table and line.startswith("|")
            if command := COMMAND.search(line):
                rest = line[command.end() :].lstrip(" ·—:,")
                if not RESULT.search(re.sub(r"`[^`]*`", "", rest)):
                    form = f" in a known form. Ticket says: {rest}" if rest else ""
                    rest = f"outcome not recorded{form}"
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
        found = re.findall(r"\[([^\]]+)\]\(([^)\s]+)\)", "\n".join([*texts, *self.runs]))
        return list(dict.fromkeys(f"{text} → {target}" for text, target in found))


def stated_outcome(sentence: str) -> str | None:
    """The outcome a sentence states, or nothing when it only names the proof."""
    if match := OUTCOME.match(sentence):
        return GROUPS[match.lastindex - 1]
    prose = re.sub(r"`[^`]*`", "", sentence)
    stated = [GROUPS[match.lastindex - 1] for match in LATER_OUTCOME.finditer(prose)]
    if FAILED in stated and not re.search(rf"\bthen\b|{RERUN}", prose, re.I):
        return FAILED  # “1 failed, 12 passed” is one run.
    return stated[-1] if stated else None


def blank_fences(text: str) -> str:
    """Empty fenced blocks, keeping line numbers."""
    return re.sub(r"^```.*?^```", lambda m: "\n" * m[0].count("\n"), text, flags=re.M | re.S)


def join_wrapped(lines: list[str]) -> list[str]:
    """Join a wrapped line to the bullet or paragraph it continues."""
    joined: list[str] = []
    for line in lines:
        starts = not line.strip() or re.match(r"\s*(?:[-*|#]|\d+\. )", line) or EVIDENCE.match(line)
        if starts or not joined or not joined[-1].strip() or joined[-1].lstrip().startswith(("|", "#")):
            joined.append(line)
        else:
            joined[-1] = f"{joined[-1].rstrip()} {line.strip()}"
    return joined


def table_cells(line: str) -> list[str]:
    """Cells of a table row, or nothing for other lines and rulers."""
    if not line.startswith("|") or re.fullmatch(r"[|\s:-]+", line):
        return []
    return [cell.strip() for cell in re.split(r"(?<!\\)\|", line.strip().strip("|"))]


def expand(ids: str) -> list[str]:
    """`A6, A14–A16` as A6, A14, A15 and A16."""
    found = []
    for kind, first, last in re.findall(
        rf"(?:{ID}-)?([AS])(\d+)(?:\s*(?:–|-|to)\s*(?:{ID}-)?[AS]?(\d+))?", ids
    ):
        found += [f"{kind}{n}" for n in range(int(first), int(last or first) + 1)]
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
        for criterion in record.criteria:
            stored = criterion.label.rpartition("-")[2] in PERSISTENCE
            if criterion.problem and (criterion.ticked or stored):
                closed = criterion.ticked or row.status.label == MERGED
                (findings if closed else notes).append(f"{criterion.label} {criterion.problem}")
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
    print(f"Ready check · {record.ready_check[1] if record.ready_check else 'not recorded'}")
    print(f"Tested · {', '.join(record.tested) or 'not recorded'}")
    for title, lines in (
        ("Commands", record.commands),
        ("Failures and retries", record.retries),
    ):
        section(title, lines)
        if not lines:
            print(f"\n{title} · not recorded")
    for title in GROUPS:
        criteria = [criterion for criterion in record.criteria if criterion.group == title]
        print(f"\n{title} ({len(criteria)})")
        for criterion in criteria:
            print(f"  {criterion.label}" + (f" · {criterion.problem}" if criterion.problem else ""))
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
    print(f"{len(roadmap.rows)} tickets · " + " · ".join(f"{counts[s]} {s}" for s in STATUSES))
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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="platform_tickets", description=__doc__.split("\n")[0]
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="Default. Reads only.")
    mode.add_argument("--update", action="store_true", help="Rewrite the derived views.")
    mode.add_argument("--evidence", metavar="ID", help="Print one ticket's report.")
    parser.add_argument("--pr-snapshot", type=Path, help="PR data saved from gh pr list.")
    parser.add_argument("--root", type=Path, default=REPOSITORY, help="Repository copy to read.")
    args = parser.parse_args(argv)
    try:
        prs = read_snapshot(args.pr_snapshot) if args.pr_snapshot else None
        if args.update:
            return update(args.root, prs)
        if args.evidence:
            return report(Roadmap(args.root, prs), args.evidence)
        return check(Roadmap(args.root, prs))
    except UnusableInput as error:
        print(error)
        return 2


if __name__ == "__main__":
    sys.exit(main())
