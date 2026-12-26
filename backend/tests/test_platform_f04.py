"""F04: roadmap and evidence checks, run through the command's `main`.

Each test starts from a copy of the tracker in `fixtures/platform_tickets` and
changes the one record it is about. Expected values are written out by hand.
"""

import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
from pathlib import Path

import pytest

from scripts.platform_tickets import main

FIXTURE = Path(__file__).parent / "fixtures" / "platform_tickets"


class Tracker:
    """A temporary tracker with the edits a person would make to it."""

    def __init__(self, root, capsys):
        self.root = root
        self.tickets = root / "docs" / "platform" / "tickets"
        self.roadmap = self.tickets / "README.md"
        self.graph = self.tickets / "dependency-graph.html"
        self._capsys = capsys

    def run(self, *args):
        self._capsys.readouterr()
        code = main([*args, "--root", str(self.root)])
        return code, self._capsys.readouterr().out

    def digests(self):
        return {
            str(path.relative_to(self.root)): hashlib.sha256(
                path.read_bytes()
            ).hexdigest()
            for path in sorted(self.root.rglob("*"))
            if path.is_file()
        }

    def path(self, ticket):
        return self.tickets / f"{ticket}.md"

    def replace(self, path, old, new):
        text = path.read_text(encoding="utf-8")
        assert text.count(old) == 1, (path.name, old, text.count(old))
        path.write_text(text.replace(old, new), encoding="utf-8")

    def row(self, ticket, *, status=None, needs=None):
        lines = self.roadmap.read_text(encoding="utf-8").split("\n")
        [at] = [i for i, line in enumerate(lines) if line.startswith(f"| [{ticket} — ")]
        cells = lines[at].split(" | ")
        cells[1] = needs if needs is not None else cells[1]
        cells[2] = f"{status} |" if status is not None else cells[2]
        lines[at] = " | ".join(cells)
        self.roadmap.write_text("\n".join(lines), encoding="utf-8")

    def header(self, ticket, *, status=None, needs=None):
        lines = self.path(ticket).read_text(encoding="utf-8").split("\n")
        for i, line in enumerate(lines):
            if status is not None and line.startswith("**Status**"):
                lines[i] = f"**Status** · {status}"
            if needs is not None and line.startswith("**Depends on**"):
                lines[i] = f"**Depends on** · {needs}"
        self.path(ticket).write_text("\n".join(lines), encoding="utf-8")

    def record(self, ticket, status):
        """Change a status in both places a person keeps it."""
        self.row(ticket, status=status)
        self.header(ticket, status=status)


@pytest.fixture
def tracker(tmp_path, capsys):
    root = tmp_path / "repository"
    shutil.copytree(FIXTURE, root)
    return Tracker(root, capsys)


def lines_with(output, *parts):
    return [line for line in output.splitlines() if all(part in line for part in parts)]


# Roadmap input


def test_consistent_tracker_passes_unchanged(tracker):
    before = tracker.digests()
    code, output = tracker.run("--check")
    assert code == 0, output
    assert "No findings" in output
    assert tracker.digests() == before


def test_missing_prerequisite_names_both_tickets(tracker):
    tracker.row("E02A2", needs="P21A, P99, F05")
    tracker.header("E02A2", needs="[P21A](P21A.md), P99, [F05](F05.md)")
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "E02A2", "P99", "no roadmap row")


def test_cycle_names_its_tickets(tracker):
    tracker.row("F03", needs="F05")
    tracker.header("F03", needs="[F05](F05.md)")
    tracker.row("F05", needs="F04")
    tracker.header("F05", needs="[F04](F04.md)")
    code, output = tracker.run("--check")
    assert code == 1
    [line] = lines_with(output, "cycle")
    assert [
        name
        for name in ("P01", "P21A", "F03", "F04", "F05", "E02A2", "R01D", "P27A", "P30")
        if name in line
    ] == ["F03", "F04", "F05"]


@pytest.mark.parametrize("place", ["name", "title"])
def test_row_must_match_its_file(tracker, place):
    if place == "name":
        tracker.replace(
            tracker.roadmap,
            "[F05 — Standardize writes](F05.md)",
            "[F05 — Standardize writes](F04.md)",
        )
        other = "F04"
    else:
        tracker.replace(tracker.path("F05"), "# F05 —", "# F06 —")
        other = "F06"
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "F05", other, place)


def test_duplicate_row_is_reported(tracker):
    row = "| [F05 — Standardize writes](F05.md) | F03 | Planned |"
    tracker.replace(tracker.roadmap, row, f"{row}\n{row}")
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "F05", "two rows")


@pytest.mark.parametrize("source", ["roadmap", "ticket"])
def test_missing_link_target_is_reported(tracker, source):
    path = tracker.roadmap if source == "roadmap" else tracker.path("F05")
    path.write_text(
        path.read_text(encoding="utf-8") + "\n[Gone](../gone.md#part)\n",
        encoding="utf-8",
    )
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, path.name, "../gone.md")


def test_links_outside_the_check_are_ignored(tracker):
    path = tracker.path("F05")
    path.write_text(
        path.read_text(encoding="utf-8")
        + """
[Site](https://example.com/gone.md) [Here](#nowhere) [Heading](F04.md#nowhere)
`[Example](gone.md)`

```md
[Example](gone.md)
```
""",
        encoding="utf-8",
    )
    assert tracker.run("--check")[0] == 0


@pytest.mark.parametrize(
    "header",
    [
        "[P21A](P21A.md), [F04](F04.md)",
        "[P21A](P21A.md), [F04](F04.md), [F05](F05.md), [P01](P01.md)",
    ],
    ids=["missing", "extra"],
)
def test_header_prerequisites_must_match_row(tracker, header):
    tracker.header("E02A2", needs=header)
    code, output = tracker.run("--check")
    assert code == 1
    listed = "P21A, F04" if "P01" not in header else "P21A, F04, F05, P01"
    assert lines_with(output, "E02A2", "P21A, F04, F05", listed)


@pytest.mark.parametrize(
    "status",
    [
        "Done · #3 · `3333333`",
        "Merged partially · #3 · `3333333`",
        "Merged pending review · `3333333`",
        "Merged · `3333333` reverted",
        "Merged · `3333333` (reverted)",
        "Merged · #3 reverted · `3333333`",
        "Merged · #3 · `3333333` · reverted in #9",
        "Merged · not to main · `3333333`",
        "Merged · `3333333` · `4444444`",
        "Merged · #3 · 3333333",
        "Merged? · #3 · `3333333`",
        "Merged (PR #3, `3333333`) reverted",
        "Planned · blocked",
        "Planned · `3333333`",
        "Mergedish",
    ],
)
def test_unknown_status_blocks_dependents(tracker, status):
    tracker.record("F03", status)
    before = tracker.digests()
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "F03", "unknown status", status.split(" · ")[0])
    assert lines_with(output, "F05", "waits for", "F03")
    assert tracker.run("--update")[0] == 1
    assert tracker.digests() == before


@pytest.mark.parametrize(
    "status",
    [
        "Merged · `3333333`",
        "Merged · #3",
        "Merged · #3 · `3333333`",
        "Merged · [#3](https://example.test/pull/3) · `3333333`",
        "Merged (PR #3, `3333333`)",
    ],
)
def test_each_merged_form_unlocks_dependents(tracker, status):
    tracker.record("F03", status)
    code, output = tracker.run("--update", *snapshot(tracker, *MERGED_PRS))
    assert code == 0, output
    assert "F05" in ready(output)


@pytest.mark.parametrize(
    "tail",
    [
        " · [Foundation](README.md#foundation)",
        " · Part of [P21](P21.md)",
        " (see [P21](P21.md)) · Part of [P21](P21.md)",
        " (combined with [P21A](P21A.md))",
    ],
)
def test_header_may_say_where_it_belongs(tracker, tail):
    tracker.header("F03", status=f"Merged · #3 · `3333333`{tail}")
    code, output = tracker.run("--check")
    assert code == 0, output


@pytest.mark.parametrize(
    "tail", [" reverted", " · reverted in #9", " (see [P21](P21.md)) (reverted)"]
)
def test_reverted_header_conflicts_with_its_row(tracker, tail):
    tracker.header("F03", status=f"Merged · #3 · `3333333`{tail}")
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "F03", "status differs", "reverted")


def test_split_parent_is_only_an_index(tracker):
    tracker.header("P21", status="Merged · `2222222`")
    code, output = tracker.run("--check")
    assert code == 0, output
    assert "9 tickets" in output
    assert not lines_with(output.replace("P21A", ""), "P21")


def test_split_parent_cannot_be_a_prerequisite(tracker):
    tracker.row("E02A2", needs="P21, F04, F05")
    tracker.header("E02A2", needs="[P21](P21.md), [F04](F04.md), [F05](F05.md)")
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "E02A2", "P21 ", "split parent")


def test_orphan_ticket_is_reported(tracker):
    tracker.path("P40").write_text(
        "# P40 — Forgotten\n\n**Status** · Planned\n", encoding="utf-8"
    )
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "P40", "no roadmap row")


def test_cited_register_entry_must_exist(tracker):
    path = tracker.path("F05")
    path.write_text(
        path.read_text(encoding="utf-8")
        + "\nSee [F04-D1](../followups.md) and [F05-G7](../followups.md).\n",
        encoding="utf-8",
    )
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "F05.md", "F05-G7", "followups.md")
    assert not lines_with(output, "F04-D1")


def test_register_id_appears_once(tracker):
    """Git keeps both sides of the register, so two edits to one row leave two rows."""
    register = tracker.path("F05").parent.parent / "followups.md"
    text = register.read_text(encoding="utf-8")
    row = next(line for line in text.splitlines() if line.startswith("| F04-D1 |"))
    register.write_text(text.replace(row, f"{row}\n{row} edited"), encoding="utf-8")
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "followups.md", "F04-D1", "2 rows")


def test_retired_register_id_can_be_cited_but_has_no_row(tracker):
    """A merge can bring back a row that main has retired."""
    path = tracker.path("F05")
    path.write_text(
        path.read_text(encoding="utf-8") + "\nSee F05-D8 and F05-D9.\n",
        encoding="utf-8",
    )
    register = path.parent.parent / "followups.md"
    text = register.read_text(encoding="utf-8").replace("\n## Retired\n", "\n## Old\n")
    register.write_text(f"{text}\n## Retired\n\nF05-D8 · F05-D9\n", encoding="utf-8")
    assert not lines_with(tracker.run("--check")[1], "F05-D")
    register.write_text(
        f"{text}\n| F05-D8 | Back |\n\n## Retired\n\nF05-D8 · F05-D9\n",
        encoding="utf-8",
    )
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "followups.md", "F05-D8", "retired")
    assert not lines_with(output, "F05-D9")


def test_unreadable_row_is_reported(tracker):
    tracker.replace(
        tracker.roadmap,
        "| [F05 — Standardize writes](F05.md) | F03 |",
        "| F05 Standardize writes | F03 |",
    )
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "README.md", "F05 Standardize writes")


def test_no_migration_or_pr_order_check(tracker):
    tracker.record("P01", "Merged · #900 · `1111111`")
    tracker.replace(tracker.graph, '"pr":"1"', '"pr":"900"')
    text = tracker.roadmap.read_text(encoding="utf-8")
    start, end = text.index("## Schema versions"), text.index("## Features")
    tracker.roadmap.write_text(text[:start] + text[end:], encoding="utf-8")
    assert tracker.run("--check")[0] == 0


# Merge evidence

MERGED_PRS = [
    {
        "number": 1,
        "state": "MERGED",
        "isDraft": False,
        "mergeCommit": {"oid": "1" * 40},
    },
    {
        "number": 3,
        "state": "MERGED",
        "isDraft": False,
        "mergeCommit": {"oid": "3" * 40},
    },
]


def pr(number, state, *, draft=False, sha=None):
    return {
        "number": number,
        "state": state,
        "isDraft": draft,
        "mergeCommit": {"oid": sha} if sha else None,
    }


def snapshot(tracker, *prs):
    """Save PR data beside the tracker, as `gh pr list` would write it."""
    path = tracker.root.parent / "prs.json"
    path.write_text(json.dumps([*MERGED_PRS, *prs]), encoding="utf-8")
    return ("--pr-snapshot", str(path))


def ready(output):
    [line] = lines_with(output, "Ready · ")
    return line.removeprefix("Ready · ").split(", ")


def waits_for(output, ticket):
    lines = lines_with(output, f"{ticket} waits for ")
    return lines[0].split(" waits for ")[1] if lines else None


@pytest.mark.parametrize(
    "case",
    [
        "header status",
        "header sha",
        "header pr",
        "snapshot state",
        "snapshot sha",
        "merged since",
    ],
)
def test_conflicting_records_are_reported(tracker, case):
    args = ()
    if case == "header status":
        tracker.header("F03", status="In progress · #3 · `3333333`")
        ticket, values = "F03", ("Merged", "In progress")
    elif case == "header sha":
        tracker.header("F03", status="Merged · #3 · `4444444`")
        ticket, values = "F03", ("3333333", "4444444")
    elif case == "header pr":
        tracker.header("F03", status="Merged · #8 · `3333333`")
        ticket, values = "F03", ("#3", "#8")
    elif case == "snapshot state":
        args = snapshot(tracker, pr(4, "OPEN"), pr(3, "CLOSED"))
        ticket, values = "F03", ("Merged", "#3", "closed without merging")
    elif case == "snapshot sha":
        args = snapshot(tracker, pr(4, "OPEN"), pr(3, "MERGED", sha="5" * 40))
        ticket, values = "F03", ("3333333", "5555555")
    else:
        args = snapshot(tracker, pr(4, "MERGED", sha="b05e044" + "0" * 33))
        ticket, values = "F04", ("In progress", "#4", "merged as b05e044")
    before = tracker.digests()
    code, output = tracker.run("--check", *args)
    assert code == 1
    assert lines_with(output, ticket, *values)
    assert "F05" not in ready(output) or ticket == "F04"
    assert waits_for(output, "E02A2")
    assert tracker.digests() == before


@pytest.mark.parametrize("state", ["draft", "closed"])
def test_unmerged_pr_blocks_dependents(tracker, state):
    tracker.record("F05", "Merged · #5 · `5555555`")
    current = pr(4, "OPEN", draft=True) if state == "draft" else pr(4, "CLOSED")
    _, output = tracker.run(
        "--check", *snapshot(tracker, current, pr(5, "MERGED", sha="5" * 40))
    )
    assert "E02A2" not in ready(output)
    assert waits_for(output, "E02A2").startswith("F04 (In progress, #4 ")
    assert state in waits_for(output, "E02A2")


@pytest.mark.parametrize("merged", [(), ("F04",), ("F05",), ("F04", "F05")])
def test_foundation_gate_needs_both(tracker, merged):
    for ticket in merged:
        tracker.record(ticket, f"Merged · `{ticket[-1] * 7}`")
    _, output = tracker.run("--check")
    missing = [ticket for ticket in ("F04", "F05") if ticket not in merged]
    if not missing:
        assert "E02A2" in ready(output)
        assert waits_for(output, "E02A2") is None
        return
    assert "E02A2" not in ready(output)
    assert [
        t for t in ("P21A", "F04", "F05") if t in waits_for(output, "E02A2")
    ] == missing


def test_deferred_waits_for_its_own_trigger(tracker):
    for ticket in ("F04", "F05", "E02A2", "R01D"):
        tracker.record(ticket, "Merged · `7777777`")
    _, output = tracker.run("--check")
    assert ready(output) == ["none"]
    tracker.record("P27A", "Planned")
    _, output = tracker.run("--check")
    assert ready(output) == ["P27A"]
    assert lines_with(output, "P30", "Deferred", "trigger")


@pytest.mark.parametrize("case", ["no snapshot", "absent"])
def test_missing_pr_data_is_unverified(tracker, case):
    args = () if case == "no snapshot" else snapshot(tracker)
    code, output = tracker.run("--check", *args)
    assert code == 0, output
    assert lines_with(output, "F04", "#4", "unverified")
    assert "F04" in waits_for(output, "E02A2")


def test_merged_label_alone_is_not_evidence(tracker):
    tracker.record("F03", "Merged · #3")
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "F03", "no merge evidence")
    assert "F03" in waits_for(output, "F05")
    # The same row with the PR's merge in the snapshot has evidence.
    _, output = tracker.run("--check", *snapshot(tracker, pr(4, "OPEN")))
    assert not lines_with(output, "F03", "no merge evidence")
    assert "F05" in ready(output)


def test_runs_offline(tracker, monkeypatch):
    def refuse(*_args, **_kwargs):
        raise AssertionError("contacted something outside the tracker")

    args = snapshot(tracker, pr(4, "OPEN"))
    monkeypatch.setattr(socket, "socket", refuse)
    monkeypatch.setattr(subprocess, "Popen", refuse)
    monkeypatch.setattr("os.system", refuse)
    for mode, code in ((["--check"], 0), (["--update"], 0), (["--evidence", "F04"], 1)):
        assert tracker.run(*mode)[0] == code
        assert tracker.run(*mode, *args)[0] == code


# Derived views


def advance_f04(tracker):
    """F04 merges. A person updates its row and header and clears its graph note."""
    tracker.record("F04", "Merged · #4 · `4444444`")
    tracker.replace(tracker.graph, ',"note":"PR #4 · branch f04"', "")


def graph_tickets(tracker):
    [line] = [
        line
        for line in tracker.graph.read_text(encoding="utf-8").split("\n")
        if line.startswith("const tickets=")
    ]
    return {
        t["id"]: t
        for t in json.loads(line.removeprefix("const tickets=").removesuffix(";"))
    }


@pytest.mark.parametrize(
    "statuses,text,expected",
    [
        (
            {"F05": "In progress · #5"},
            "**3 of 9 tickets merged**. F04 and F05 are in progress, two tickets are planned"
            " and two are deferred. **No ticket is ready.**",
            [],
        ),
        (
            {"F04": "Merged · #4 · `4444444`"},
            "**4 of 9 tickets merged**. None is in progress, three tickets are planned"
            " and two are deferred. **[F05](F05.md) is ready.**",
            ["F05"],
        ),
        (
            {
                "F04": "Merged · #4 · `4444444`",
                "F05": "Merged · #5 · `5555555`",
                "R01D": "Deferred",
                "P27A": "Planned",
                "P30": "Merged · `6666666`",
            },
            "**6 of 9 tickets merged**. None is in progress, two tickets are planned"
            " and one is deferred. **[E02A2](E02A2.md) is ready.**",
            ["E02A2"],
        ),
        (
            {
                "F04": "Merged · #4 · `4444444`",
                "F05": "Planned",
                "E02A2": "Merged · `6666666`",
            },
            "**5 of 9 tickets merged**. None is in progress, two tickets are planned"
            " and two are deferred. **[F05](F05.md) and [R01D](R01D.md) are ready.**",
            ["F05", "R01D"],
        ),
    ],
    ids=["none", "one", "one after both", "several"],
)
def test_ready_list(tracker, statuses, text, expected):
    for ticket, status in statuses.items():
        tracker.record(ticket, status)
    tracker.run("--update")
    _, output = tracker.run("--check")
    assert ready(output) == (expected or ["none"])
    assert f"At `origin/main` `3333333`, {text}\n" in tracker.roadmap.read_text(
        encoding="utf-8"
    )


STALE_VIEWS = {
    "count": ("roadmap", "**3 of 9", "**4 of 9", ("README.md", "4 of 9", "3 of 9")),
    "ready": (
        "roadmap",
        "**[F05](F05.md) is ready.**",
        "**[E02A2](E02A2.md) is ready.**",
        ("README.md", "ready", "E02A2", "F05"),
    ),
    "title": (
        "graph",
        '"title":"Standardize writes"',
        '"title":"Old title"',
        ("F05", "title", "Old title", "Standardize writes"),
    ),
    "prerequisites": (
        "graph",
        '"deps":["P21A","F04","F05"]',
        '"deps":["P21A","F04"]',
        ("E02A2", "deps", "F05"),
    ),
    "status": (
        "graph",
        '"status":"In progress"',
        '"status":"Planned"',
        ("F04", "status", "Planned", "In progress"),
    ),
    "sha": (
        "graph",
        '"sha":"2222222"',
        '"sha":"9999999"',
        ("P21A", "sha", "9999999", "2222222"),
    ),
    "pr": ("graph", '"pr":"3"', '"pr":"8"', ("F03", "pr", "8", "3")),
    "missing entry": (
        "graph",
        '{"id":"P30","title":"Invoke an approved CLI","deps":["R01D"],'
        '"status":"Deferred within this backlog"}',
        '{"id":"P30","title":"Copy","deps":[]}',
        ("P30",),
    ),
    "extra entry": (
        "graph",
        "const tickets=[",
        'const tickets=[{"id":"P99","title":"Gone","deps":[],"status":"Planned"},',
        ("P99",),
    ),
}


@pytest.mark.parametrize("case", STALE_VIEWS)
def test_stale_view_is_reported(tracker, case):
    view, old, new, expected = STALE_VIEWS[case]
    path = tracker.roadmap if view == "roadmap" else tracker.graph
    if case == "missing entry":
        old, new = "," + old, ""
    tracker.replace(path, old, new)
    before = tracker.digests()
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "stale", *expected)
    assert len([line for line in output.splitlines() if "stale" in line]) == 1
    assert tracker.digests() == before
    assert tracker.run("--update")[0] == 0
    assert tracker.run("--check")[0] == 0


def test_second_update_is_byte_identical(tracker):
    advance_f04(tracker)
    stale = tracker.digests()
    assert tracker.run("--update")[0] == 0
    first = tracker.digests()
    assert tracker.run("--update")[0] == 0
    assert first != stale
    assert tracker.digests() == first


def test_update_of_current_views_writes_nothing(tracker):
    before = tracker.digests()
    code, output = tracker.run("--update")
    assert code == 0, output
    assert tracker.digests() == before


def test_update_keeps_a_current_graph_as_formatted(tracker):
    tracker.replace(tracker.graph, '"deps":["E02A2"]', '"deps": ["E02A2"]')
    before = tracker.digests()
    assert tracker.run("--update")[0] == 0
    assert tracker.digests() == before


def test_update_preserves_everything_else(tracker):
    advance_f04(tracker)
    before = {
        path: path.read_text(encoding="utf-8").split("\n")
        for path in tracker.root.rglob("*")
        if path.is_file()
    }
    notes = {
        ticket: entry.get("note") for ticket, entry in graph_tickets(tracker).items()
    }
    assert tracker.run("--update")[0] == 0
    changed = []
    for path, old in before.items():
        new = path.read_text(encoding="utf-8").split("\n")
        assert len(new) == len(old)
        changed += [(path.name, a[:15], b[:15]) for a, b in zip(old, new) if a != b]
    assert sorted(changed) == [
        ("README.md", "At `origin/main", "At `origin/main"),
        ("dependency-graph.html", "const tickets=[", "const tickets=["),
    ]
    assert {t: e.get("note") for t, e in graph_tickets(tracker).items()} == notes
    assert notes["F05"] == "kept “as typed”"
    text = tracker.roadmap.read_text(encoding="utf-8")
    assert "At `origin/main` `3333333`, **4 of 9 tickets merged**." in text


def test_update_reaches_every_graph_field(tracker):
    advance_f04(tracker)
    tracker.replace(
        tracker.roadmap, "E02A2 — Trace ingredients", "E02A2 — Trace </script> uses"
    )
    tracker.row("E02A2", needs="P21A, F05")
    tracker.header("E02A2", needs="[P21A](P21A.md), [F05](F05.md)")
    assert tracker.run("--update")[0] == 0
    entries = graph_tickets(tracker)
    assert entries["F04"] == {
        "id": "F04",
        "title": "Automate checks",
        "deps": ["F03"],
        "status": "Merged",
        "pr": "4",
        "sha": "4444444",
    }
    assert entries["E02A2"] == {
        "id": "E02A2",
        "title": "Trace </script> uses",
        "deps": ["P21A", "F05"],
        "status": "Planned",
    }
    assert tracker.graph.read_text(encoding="utf-8").count("</script>") == 1


CONFLICTS = {
    "missing prerequisite": lambda t: (
        t.row("E02A2", needs="P99"),
        t.header("E02A2", needs="P99"),
    ),
    "cycle": lambda t: (
        t.row("F03", needs="F05"),
        t.header("F03", needs="[F05](F05.md)"),
    ),
    "header status": lambda t: t.header("F03", status="In progress · #3"),
    "duplicate row": lambda t: t.replace(
        t.roadmap,
        "| [F05 — Standardize writes](F05.md) | F03 | Planned |",
        "| [F05 — Standardize writes](F05.md) | F03 | Planned |\n"
        "| [F05 — Standardize writes](F05.md) | F03 | Planned |",
    ),
}


@pytest.mark.parametrize("case", CONFLICTS)
def test_update_refuses_unresolved_findings(tracker, case):
    tracker.replace(tracker.roadmap, "**3 of 9", "**2 of 9")
    CONFLICTS[case](tracker)
    before = tracker.digests()
    code, output = tracker.run("--update")
    assert code == 1
    named = {"missing prerequisite": "P99", "duplicate row": "F05"}.get(case, "F03")
    assert lines_with(output, "  - ", named)
    assert "Nothing was written" in output
    assert tracker.digests() == before


def test_update_refuses_a_snapshot_conflict(tracker):
    tracker.replace(tracker.roadmap, "**3 of 9", "**2 of 9")
    args = snapshot(tracker, pr(4, "MERGED", sha="4" * 40))
    before = tracker.digests()
    code, output = tracker.run("--update", *args)
    assert code == 1
    assert lines_with(output, "F04", "merged as 4444444")
    assert tracker.digests() == before


@pytest.mark.parametrize(
    "case",
    [
        "roadmap text missing",
        "graph data missing",
        "graph data unreadable",
        "graph entry without an ID",
        "second write fails",
    ],
)
def test_update_is_all_or_nothing(tracker, case, monkeypatch):
    advance_f04(tracker)
    if case == "roadmap text missing":
        tracker.replace(tracker.roadmap, "tickets merged**", "tickets landed**")
    elif case == "graph data missing":
        tracker.replace(tracker.graph, "const tickets=", "const items=")
    elif case == "graph data unreadable":
        tracker.replace(tracker.graph, "const tickets=[", "const tickets=[,")
    elif case == "graph entry without an ID":
        tracker.replace(
            tracker.graph, "const tickets=[", 'const tickets=[{"title":"Lost"},'
        )
    else:
        replace, calls = os.replace, []

        def fail_second(source, target):
            calls.append(target)
            if len(calls) == 2:
                raise OSError("disk full")
            replace(source, target)

        monkeypatch.setattr(os, "replace", fail_second)
    before = tracker.digests()
    code, output = tracker.run("--update")
    assert code == 1
    assert "Nothing was written" in output
    assert tracker.digests() == before
    if case != "second write fails":
        assert tracker.run("--check")[0] == 1


def test_update_leaves_snapshot_labels(tracker):
    advance_f04(tracker)
    _, output = tracker.run("--update")
    assert lines_with(output, "README.md", "3333333")
    assert lines_with(
        output, "dependency-graph.html", "merges at 3333333", "2026-12-21"
    )
    assert (
        "merges at 3333333 · in progress as of 2026-12-21"
        in tracker.graph.read_text("utf-8")
    )


def test_note_on_merged_ticket_is_reported(tracker):
    tracker.record("F04", "Merged · #4 · `4444444`")
    code, output = tracker.run("--update")
    assert code == 1
    assert lines_with(output, "F04", "note", "PR #4 · branch f04")
    assert graph_tickets(tracker)["F04"]["note"] == "PR #4 · branch f04"
    assert not lines_with(output, "F05", "note")


# Persistence checks

READY_CHECK = "\n**Ready check** · 2026-12-21 · against `3333333`\n"
NO_STORAGE = (
    "\nInapplicable · S1–S17 no route · S18–S20 stores nothing · S21–S34 no screen.\n"
)


def write_ticket(tracker, ticket, body, *, ready_check=True):
    """Give a ticket an acceptance section, keeping its generated header."""
    head = "\n".join(tracker.path(ticket).read_text(encoding="utf-8").split("\n")[:6])
    check = READY_CHECK if ready_check else ""
    tracker.path(ticket).write_text(
        f"{head}{check}\n## Acceptance\n\n{body}\n", encoding="utf-8"
    )


STORAGE_CHANGE = """\
- [x] F04-A1 Saves a meal.
  - Evidence: `test_meal_saves`.
- [x] F04-S18 A fresh installation can create and reopen meals.
  - Evidence: `test_fresh_meals`.
- [ ] F04-S19 Restarting on a populated file preserves meals.
- [x] F04-S20 A staged restore recovers meals.
  - Evidence: `test_meals_restore`.
"""


def test_missing_restart_evidence_is_named(tracker):
    write_ticket(tracker, "F04", STORAGE_CHANGE)
    code, output = tracker.run("--check")
    assert code == 0, output
    assert len(lines_with(output, "F04-S19", "no evidence")) == 1
    assert not lines_with(output, "F04-S18") and not lines_with(output, "F04-S20")
    code, output = tracker.run("--evidence", "F04")
    assert code == 1
    assert "F04-S19" in group(output, "Unverified")
    advance_f04(tracker)
    tracker.run("--update")
    code, output = tracker.run("--check")
    assert code == 1
    findings = output.split("Findings (")[1]
    assert lines_with(findings, "F04-S19", "no evidence")
    assert "S18" not in findings and "S20" not in findings


@pytest.mark.parametrize("rule", ["S18", "S19", "S20"])
def test_persistence_rule_must_be_accounted_for(tracker, rule):
    kept = [r for r in ("S18", "S19", "S20") if r != rule]
    write_ticket(
        tracker,
        "F04",
        "- [ ] F04-A1 Saves a meal.\n\n"
        f"Inapplicable · {' · '.join(f'{r} stores nothing' for r in kept)}.\n",
    )
    code, output = tracker.run("--check")
    assert code == 1
    [line] = lines_with(output, "neither a box nor an exclusion")
    assert f"F04-{rule}" in line and not any(f"F04-{r}" in line for r in kept)
    code, output = tracker.run("--evidence", "F04")
    assert lines_with(output, f"F04-{rule}", "neither a box nor an exclusion")


@pytest.mark.parametrize(
    "line,named",
    [
        (
            "Inapplicable · S1–S17 no route · S18–S20 · S21–S34 no screen.",
            ["S18", "S19", "S20"],
        ),
        ("Not applicable: S18 (no new record) · S19 · S20 (no new record).", ["S19"]),
        ("Not applicable: S18, S19 (). S20, no new record.", ["S18", "S19"]),
        (
            "### Not applicable\n\n- F04-S18 — No new record.\n- F04-S19 —\n- F04-S20 — No new record.",
            ["S19"],
        ),
        ("Inapplicable · S18 none · S19 TBD · S20 no new record.", ["S18", "S19"]),
    ],
    ids=["range", "bracketed", "sentences", "bullets", "placeholders"],
)
def test_exclusion_needs_a_reason(tracker, line, named):
    write_ticket(tracker, "F04", f"- [ ] F04-A1 Saves a meal.\n\n{line}\n")
    code, output = tracker.run("--check")
    assert code == 1
    reported = lines_with(output, "excluded without a reason")
    assert [
        r for r in ("S18", "S19", "S20") if any(f"F04-{r}" in x for x in reported)
    ] == named


@pytest.mark.parametrize(
    "line,reasons",
    [
        (
            "Inapplicable · S1, S3–S10 no routes · S18–S20 no new persistence · S22–S30, S32 no UI.",
            {
                "S18": "no new persistence",
                "S19": "no new persistence",
                "S20": "no new persistence",
            },
        ),
        (
            "Inapplicable · S1-S17 no routes · S18-S20 no table · S21-S34 no screen.",
            {"S18": "no table", "S19": "no table", "S20": "no table"},
        ),
        (
            "Not applicable: S13 (no transfer; A2 forbids calls) · S18 (no table) · S19, S20 (no rows).",
            {"S18": "no table", "S19": "no rows", "S20": "no rows"},
        ),
        (
            "### Not applicable\n\n- F04-S18 — Adds no table.\n- F04-S19 — Adds no row.\n"
            "- F04-S20 — Adds no backup data (A50).",
            {
                "S18": "Adds no table",
                "S19": "Adds no row",
                "S20": "Adds no backup data (A50)",
            },
        ),
        (
            "Not applicable: S16, no new AI capability. S18, no table. S19, S20, no\nrow in any table.",
            {
                "S18": "no table",
                "S19": "no row in any table",
                "S20": "no row in any table",
            },
        ),
    ],
    ids=["one line", "hyphens", "bracketed", "bulleted", "sentences"],
)
def test_reasoned_exclusion_is_left_to_the_reviewer(tracker, line, reasons):
    write_ticket(tracker, "F04", f"- [ ] F04-A1 Reads a meal.\n\n{line}\n")
    for mode in (["--check"], ["--evidence", "F04"]):
        code, output = tracker.run(*mode)
        assert code == (0 if mode == ["--check"] else 1), output
        for rule, reason in reasons.items():
            assert lines_with(output, f"F04-{rule}", reason)
    assert "reviewer" in output


def test_in_progress_needs_a_ready_check(tracker):
    write_ticket(tracker, "F04", "- [ ] F04-A1 Reads a meal.\n", ready_check=False)
    code, output = tracker.run("--check")
    assert code == 1
    assert lines_with(output, "F04", "no Ready check")


def test_tickets_before_the_rule_are_not_judged(tracker):
    write_ticket(
        tracker,
        "F03",
        "- [x] C1 Saves a meal.\n- [ ] C42 Retries a stage.\n",
        ready_check=False,
    )
    write_ticket(
        tracker, "P01", "- [x] Save and reopen one revision.\n", ready_check=False
    )
    code, output = tracker.run("--check")
    assert code == 0, output
    assert "S18" not in output.replace("F04-S18", "")


# Evidence report

GROUPS = ("Passed with evidence", "Failed", "Partial", "Unverified")


def group(output, title):
    """The report lines under one group heading."""
    found, inside = [], False
    for line in output.splitlines():
        if line and not line.startswith(" "):
            inside = line.startswith(f"{title} (")
        elif inside:
            found.append(line)
    return "\n".join(found)


def evidence(tracker, body, *, exit_code=None):
    write_ticket(tracker, "F04", body + NO_STORAGE)
    code, output = tracker.run("--evidence", "F04")
    assert exit_code is None or code == exit_code, output
    return output


def grouped(output):
    return {
        title: re.findall(r"^  (F04-\w+|line \d+)", group(output, title), re.M)
        for title in GROUPS
    }


def test_ticked_box_without_evidence_is_not_passed(tracker):
    output = evidence(
        tracker,
        "- [x] F04-A1 Saves a meal.\n- [x] F04-A2 Reads a meal.\n"
        "  - Evidence: none yet\n- [x] F04-A3 Lists meals.\n  - Evidence:\n",
        exit_code=1,
    )
    assert grouped(output) == {
        "Passed with evidence": [],
        "Failed": [],
        "Partial": [],
        "Unverified": ["F04-A1", "F04-A2", "F04-A3"],
    }
    assert lines_with(output, "F04-A1", "ticked without evidence")


def test_retry_keeps_both_outcomes(tracker):
    output = evidence(
        tracker,
        """\
- [x] F04-A1 Saves a meal.
  - Evidence: Failed · `test_meal_saves` at `aaaaaaa`, timed out.
  - Evidence: Passed · `test_meal_saves` at `bbbbbbb`.
- [x] F04-A2 Reads a meal.
  - Evidence: Failed at `aaaaaaa`. Passed at `bbbbbbb`.
- [x] F04-A3 Lists meals.
  - Evidence: Passed · `test_list`.
  - Evidence: Failed · `test_list` on the merged tree.
""",
        exit_code=1,
    )
    assert grouped(output)["Passed with evidence"] == ["F04-A1", "F04-A2"]
    assert grouped(output)["Failed"] == ["F04-A3"]
    passed = group(output, "Passed with evidence")
    assert passed.index("timed out") < passed.index(
        "Passed · `test_meal_saves` at `bbbbbbb`"
    )
    assert passed.index("Failed at `aaaaaaa`") < passed.index("Passed at `bbbbbbb`")


STATED_OUTCOMES = {
    "Failed": [
        "- Evidence: `uv run pytest tests/test_meals.py` — 1 failed.",
        "- Evidence: `test_meal_saves` failed at `aaaaaaa`.",
        "- Evidence: `uv run pytest` · 1 failed, 12 passed.",
        "- Evidence: `uv run pytest` · 3 failures.",
        "- Evidence: `test_x` still fails.",
        "- Evidence: `test_x` ❌",
        "- Evidence: **Failed** · `test_x`",
        "- Evidence: _Failed_ · `test_x`",
        "- **Evidence:** Failed · `test_x`",
        "- Evidence: Failing · `test_x`",
        "- Evidence: Passed · `test_x`. Still fails on a phone.",
        "| A1 | `test_x` | FAIL |",
        "| A1 | `test_x` | **Failed** |",
        "| A1 | **Failed** | `test_x` |",
        # Written as code.
        "- Evidence: `npm run test:run` → `466 passed, 1 timed out`",
        "- Evidence: `uv run pytest` → `3 failed`",
        "- Evidence: `FAILED tests/test_x.py::test_x`",
        "- Evidence: Passed · `test_x` → `1 failed`",
        "| A1 | `test_x` | `FAILED` |",
        # Beside a pass.
        "- Evidence: 3 failed; 12 passed",
        "- Evidence: `test_x` failed. `test_y` passed.",
        "- Evidence: Failed · `test_x`, then desktop passed.",
        "- Evidence: Failed · `test_x`\n  - Evidence: `test_x`",
        "- Evidence: Failed · `test_x`\n  - Evidence: Compared the pages.",
        "- Evidence: Passed · `test_x`. Failed on a phone.",
        "- Evidence: `test_x`\n    - Failed on a phone.",
        "- Evidence: `test_x`\n  - Failed on a phone.",
        "- Evidence: `test_x`\n  - Planned · `test_y`\n    - Evidence: Failed · `test_y`",
        "- Failed\n    - Evidence: `test_x`",
        "- Evidence: `uv run pytest` → 12 passed, 1 error",
        # A bullet that is not evidence cannot clear a failure.
        "- Evidence: Failed · `test_x`\n  - Output:\n    - Passes the meal ID to the list.",
        "- Evidence: Failed · `test_x`\n    - Passes the meal ID to the list.",
    ],
    "Partial": [
        "- Evidence: Partially met · first page only.",
        "- **Evidence:** Partial · `test_x`",
        "| A1 | `test_x` | Partial |",
        "- Evidence: `test_x` · `Partial`",
        "- Evidence: Partial · first page only.\n  - Contract\n    - ✅ `id` is kept",
    ],
    "Unverified": [
        "- Evidence: `e2e.spec` — not run, needs a phone.",
        "- Evidence: not yet run",
        "- Evidence: Not yet verified.",
        "- Evidence: No evidence yet",
        "- Evidence: Not passed",
        "- Evidence: `test_x` was skipped",
        "- Evidence: `test_x` (planned)",
        "- Evidence: `test_x` pending",
        "- Evidence: `test_x` wasn’t run",
        "- **Evidence:** none yet",
        "- Evidence: see later",
        "- Evidence: `test_x` awaiting CI",
        "- Evidence: `test_x` (to be written)",
        "- Evidence: `test_x` should pass",
        "- Evidence: `test_x` is still blocked",
        "- Evidence: `test_x`, 3 of 4 cases pass",
        "- Evidence: `test_x` hangs",
        "- Evidence: `test_x`?",
        "| A1 | `test_x` | Unverified |",
        "| A1 | `test_x` | Skipped |",
        "| A1 | `test_x` | Pending |",
        "| A1 | `test_x` | Planned |",
        "| A1 | `test_x` | Not verified |",
        "- Evidence: `test_x` · `Not run`",
        "- Evidence: “Not run” · `test_x`",
        "- Evidence: ~~`test_x`~~ not run",
        "- Evidence: `test_x`\n  - Result: Not run",
        "- Evidence: Not run · needs a device.\n  - Rule: see below.\n    - Passed meals stay listed.",
        # Files that are not tests.
        "- Evidence: `docs/test_plan.md`",
        "- Evidence: `test_data.json`",
        "- Evidence: `test_results.txt`",
        "- Evidence: `design.spec.md`",
        "- Evidence: `openapi.spec.json`",
        "- Evidence: `test_x`\n  - Evidence: TBD",
        "- Evidence: Plan: `test_x`",
        "- Evidence: Passed · `test_x`; `test_y` was skipped",
        "- Evidence: Passed · `test_x`, but `test_y` could not be run",
        # A pass is stated beside a failure or a gap.
        "- Evidence: Passed · `test_x`, but the phone journey failed.",
        "- Evidence: Passed · `test_x`. The phone journey failed.",
        "- Evidence: `test_x` passed; phone failed",
        "- Evidence: The phone journey failed. `test_x` passed.",
        "- Evidence: Phone failed, then desktop passed.",
        "- Evidence: Passed · `test_x`, 11/12",
        "- Evidence: Passed? · `test_x`",
        "- Evidence: Passed · [not run](../followups.md)",
        "- Evidence: Passed · `test_x` fails after the first write and leaves nothing.",
        "| A1 | Passed | phone journey failed |",
        # Nothing states a pass, and more than named tests is recorded.
        "- Evidence: `test_failed_save_rolls_back` for an unsaved meal.",
        "- Evidence: `test_x` shows “Not yet verified” beside the meal.",
        "- Evidence: `test_x` blocked purge names the parents, 4 of 4 cases.",
        "- Evidence: `test_x` returns 500",
        "- Evidence: Not started · `test_x`",
        "- Evidence: ⚠️ `test_x`",
        "- Evidence: 0 passed · `test_x`",
        "- Evidence: Passed · not without failures",
        "- Evidence: Passed · one or none failed",
        "- Evidence: and",
        "- Evidence: `test_x`, no tests ran",
        "- Evidence: Expected: passed · `test_x`",
        "- Evidence: `test_x` should have passed",
        "- Evidence: Nothing passed · `test_x`",
        "- Evidence: Inspected the [meal guide](../followups.md).",
        "- Evidence: [saving test](../followups.md)",
        "- Evidence: `uv run pytest`",
        "- Evidence: `tests/test_x.py -k failed`",
        "- Evidence: `test_x` `[FAILED]`",
        "| A1 | `test_x` | — |",
        "| A1 | `test_x` | No |",
        # The proof is named but the wording could describe a failure or a gap.
        "- Evidence: `test_x` fails after the first write and leaves nothing.",
        "- Evidence: `test_x`. Foreign links fail the named checks.",
        "- Evidence: Passed · `test_x`, but the phone journey was not run.",
    ],
    "Passed with evidence": [
        "- Evidence: `test_x`.",
        "- Evidence: `test_failed_save_rolls_back`",
        "- Evidence: `test_not_run_is_partial` and `test_y[a, b]`, `test_z`",
        "- Evidence: `TestMeals::test_x`",
        "- Evidence: `tests/test_x.py::test_x`; `Panel.test.tsx` · `e02a1.spec.ts`",
        "- Evidence: Passed · `test_failed_save_rolls_back` for an unsaved meal.",
        "- Evidence: `test_x` passed",
        "- Evidence: `test_x`, `test_y` passed",
        "- Evidence: ✅ `test_x`",
        "- Evidence: `uv run pytest` → `12 passed`",
        "- Evidence: `uv run pytest` → 12 passed, 0 errors",
        "- Evidence: `uv run pytest` · 1 failed, then 12 passed on retry.",
        "- Evidence: `uv run pytest` · 12 passed, 0 failed, none skipped.",
        "- Evidence: Passed · Inspected the [meal guide](../followups.md).",
        "- Evidence: Passed · `test_x`\n    - Covers both pages.",
        "- Evidence: Failed · `test_x`\n    - Passed · `test_x` on retry.",
        "- Evidence: `test_x`\n  - Planned · `test_y` on a phone.",
        "| A1 | `test_x` | Pass |",
        "| A1 | `test_x` | `PASSED` |",
        "| A1 | **12 passed** | `test_x` |",
    ],
}


@pytest.mark.parametrize(
    "title,record",
    [
        (title, record)
        for title, records in STATED_OUTCOMES.items()
        for record in records
    ],
)
def test_stated_outcome_decides_the_group(tracker, title, record):
    box = "- [x] F04-A1 Saves a meal.\n"
    body = (
        f"{box}\n## Verification\n\n| IDs | Test | Result |\n| --- | --- | --- |\n{record}\n"
        if record.startswith("|")
        else f"{box}  {record}\n"
    )
    output = evidence(tracker, body, exit_code=0 if title.startswith("Passed") else 1)
    assert grouped(output)[title] == ["F04-A1"]


RESULTS_AROUND_A_ROW = {
    "Failed": [
        "### Failed\n\n- A1 · `test_x`",
        "### `Failed`\n\n- A1 · `test_x`",
        "### Still failing\n\n- A1 · Passed · `test_x`",
        "### Failed\n\n#### Backend\n\n- A1 · `test_x`",
        "### Failed\n\n- A1 · `test_x`\n\n### Passed\n\n- A1 · `test_x`",
        "Failed:\n\n- A1 · `test_x`",
        "- Failed\n  - A1 · `test_x`",
        "- A1 · `test_x`\n  - Failed on a phone.",
        "- A1 · `test_x`\n\n  Failed on a phone.",
        "- A1 · `test_x`\n- Failed: A1 on a phone",
        "- A1 · `test_x`\n- `Failed` · A1",
        "- A1 · `test_x`\n- A1 ❌",
        "- A1 · `test_x`\n- A1\n  - Failed on a phone.",
        "- A1 · `test_x`\n- `A1` · Failed",
        "- Failed:\n- A1 · `test_x`",
        "| IDs | Failed |\n| --- | --- |\n| A1 | `test_x` |",
        "| Failed | Test |\n| --- | --- |\n| A1 | `test_x` |",
    ],
    "Partial": ["### Partial\n\n- A1 · `test_x`"],
    "Unverified": [
        "### Not run\n\n- A1 · `test_x`",
        "### Unverified\n\n- A1 · `test_x`",
        "### Planned checks\n\n- A1 · `test_x`",
        "**Not run**\n\n- A1 · `test_x`",
        "These did not pass.\n\n| A1 | `test_x` |",
        "Test plan:\n\n- A1 · `test_x`",
        "- Test plan\n  - A1 · `test_x`",
        "- A1 · Plan · `test_x`",
        "- A1 · Planned: `test_x`",
        "- A1 · `test_x`\n- Blocking — A1 needs a phone",
        "- A1 · `test_x`\n- Not run · F04-A1 on a phone",
        "- A1 · `test_x`\n- A phone run failed · A1",
        "- A1 · `test_x`\n- A1 was not run on a phone",
        "| IDs | Planned test |\n| --- | --- |\n| A1 | `test_x` |",
        "| IDs | Plan |\n| --- | --- |\n| A1 | `test_x` |",
        "| IDs | Not run |\n| --- | --- |\n| A1 | `test_x` |",
        "| IDs | Test |\n| --- | --- |\n| A1 | `test_x` |\n\n"
        "| Result | IDs |\n| --- | --- |\n| Not run | A1 |",
    ],
    "Passed with evidence": [
        "### Results\n\n- A1 · `test_x`",
        "### Failed\n\n- A1 · `test_x`\n\n### Retry\n\n- A1 · Passed · `test_x`",
        "| IDs | Planned test | Result |\n| --- | --- | --- |\n| A1 | `test_x` | Passed |",
        "- `uv run pytest` · 1 failed, then 12 passed\n- A1 · `test_x`",
        "- A1 · `test_x`\n- Blocking — none",
        "- A1 · `test_x`\n- Failed: A2 on a phone",
    ],
}


@pytest.mark.parametrize(
    "title,record",
    [
        (title, record)
        for title, records in RESULTS_AROUND_A_ROW.items()
        for record in records
    ],
)
def test_wording_around_a_row_counts(tracker, title, record):
    output = evidence(
        tracker,
        f"- [x] F04-A1 Saves a meal.\n{NO_STORAGE}\n## Verification\n\n{record}\n",
        exit_code=0 if title.startswith("Passed") else 1,
    )
    assert grouped(output)[title] == ["F04-A1"]


@pytest.mark.parametrize(
    "text,problem",
    [
        ("matches the saved recipe — see `spec.md#cards`", "without evidence"),
        ("matches the saved recipe — from `latest.json`", "without evidence"),
        ("matches the saved recipe — and inspect it", "without evidence"),
        ("matches the saved recipe — uses `test_x`", "without evidence"),
        ("Meals — shown — see `spec.md#cards`", "without evidence"),
        ("Meals — shown — see [spec](../followups.md)", "without evidence"),
        ("Matches the recipe. — see `spec.md#cards`", "without evidence"),
        ("Matches the recipe. — one line → one row", "without evidence"),
        ("Matches the recipe. — `design.spec.md`", "without evidence"),
        ("Matches the recipe. — [spec](../followups.md)", "unclear"),
        ("Meals — shown — `test_x` · not run", "recorded as unverified"),
        ("Matches the recipe. — not run", "recorded as unverified"),
        ("Matches the recipe. — Failed — `test_x`", "recorded as failed"),
        ("Matches the recipe. — Failed (phone) — `test_x`", "recorded as failed"),
    ],
)
def test_criterion_wording_is_not_its_evidence(tracker, text, problem):
    output = evidence(tracker, f"- [x] F04-A1 {text}\n", exit_code=1)
    assert lines_with(output, "F04-A1", problem)


@pytest.mark.parametrize(
    "text",
    [
        "Matches the recipe. — `test_x`.",
        "Matches the recipe. — `test_x` and `test_y`.",
        "Matches the recipe. — Passed · [spec](../followups.md)",
        "Meals — one line → one row — `test_x`",
        "Meals — Passed · looked at the page",
    ],
)
def test_evidence_may_end_the_box_line(tracker, text):
    evidence(tracker, f"- [x] F04-A1 {text}\n", exit_code=0)


def test_a_pass_does_not_cover_a_later_doubtful_line(tracker):
    output = evidence(
        tracker,
        "- [x] F04-A1 Saves a meal.\n  - Evidence: Passed · `test_x`.\n"
        "  - Evidence: `test_y` fails on a phone.\n",
        exit_code=1,
    )
    assert grouped(output)["Unverified"] == ["F04-A1"]


def test_check_names_the_ticket_of_an_unnumbered_box(tracker):
    write_ticket(
        tracker,
        "F04",
        "- [x] Saves a meal.\n- [x] Reads a meal.\n"
        "  - Evidence: `test_x` fails after a write.\n" + NO_STORAGE,
    )
    _, output = tracker.run("--check")
    assert lines_with(output, "F04 line 11", "without evidence")
    assert lines_with(output, "F04 line 12", "unclear")


@pytest.mark.parametrize(
    "record,code",
    [
        ("| A1 | `test_x` | Partial |", 1),
        ("- A1 · none", 1),
        ("- A1 · see later", 0),
        ("- A1 · `test_x` fails after the first write.", 0),
    ],
    ids=["partial column", "nothing recorded", "unlisted wording", "unclear"],
)
def test_check_reports_evidence_that_is_not_a_pass(tracker, record, code):
    """Wording that only might mean a failure is left to the reviewer, not failed."""
    write_ticket(
        tracker,
        "F04",
        "- [x] F04-A1 Saves a meal.\n"
        + NO_STORAGE
        + f"\n## Verification\n\n{record}\n",
    )
    result, output = tracker.run("--check")
    assert result == code
    [line] = lines_with(output, "F04-A1")
    assert (output.index(line) > output.find("Findings (") > 0) == bool(code)


def test_every_box_is_grouped_once(tracker):
    output = evidence(
        tracker,
        """\
- [x] F04-A1 Saves a meal.
  - Evidence: `test_meal_saves`.
- [ ] F04-A2 Reads a meal.
  - Evidence: Failed · `test_read` returns 500.
- [ ] F04-A3 Lists meals.
  - Evidence: Partial · first page only.
- [ ] F04-A4 Deletes a meal.
- [ ] F04-A5 Copies a meal.
  - Evidence: Passed · `test_copy`.
- [x] F04-A6 Renames a meal.
  - Evidence: Not run, needs a phone.
""",
        exit_code=1,
    )
    assert grouped(output) == {
        "Passed with evidence": ["F04-A1"],
        "Failed": ["F04-A2"],
        "Partial": ["F04-A3"],
        "Unverified": ["F04-A4", "F04-A5", "F04-A6"],
    }
    assert lines_with(output, "F04-A5", "not ticked")


BOX_LINE = """\
- [x] F04-A1 See one row per occurrence. — two lines → two rows — TB `shows one row`; DG `keeps order`
- [x] F04-A2 The table follows the saved order. — J: Move up, save → rows swap — J
- [x] F04-A3 Tints stay distinguishable. — solid tints — Passed · desktop and phone screenshots, inspected

## Evidence

Test files: **J** `e02a1.spec.ts` · **TB** `EngineeringTable.test.tsx` · **DG** `diagram.test.ts`.
"""
STOP_THEN_DASH = """\
- [x] F04-A1 Two devices use separate sessions. — `test_devices`.
- [x] F04-A2 Fixtures close. — `test_cleanup` and `test_queue`.
- [x] F04-A3 The guide covers cleanup. — Passed · [fixture guide](../followups.md).
"""
LINES_BELOW = """\
- [x] F04-A1 Restoring returns 404.
  - Evidence: `H` `test_restoring_is_refused`.
- [x] F04-A2 A split stays blocked.
  - Proof: `test_false_evidence_stays_blocked`.
  - Rule: [F04-D1](../followups.md#decisions).
- [x] F04-A3 A retry is refused.  
  Evidence: `test_refused[cancel]`

Evidence uses **H** `backend/tests/test_history.py`.
"""
TABLE = """\
- [x] F04-A1 Creates every table.
- [x] F04-A2 Detects a column change.
- [x] F04-A3 Rejects a leftover trigger.

## Verification

Tested `852d859` on WSL.

### Evidence by criterion

| IDs | Evidence |
| --- | --- |
| A1 | Passed · Comparison above. `test_fresh_file` |
| A2–A3, S8 | Passed · `test_every_entry_point`, 19 cases |
"""
LIST = """\
- [x] F04-A1 The inventory accounts for every table.
- [x] F04-A2 Each relationship has an owner.
- [x] F04-A3 Two uses resolve to one batch.

## Verification

- A1, A3 · Passed · [Inventory](../followups.md#shipped) matched 51 tables.
- F04-A2 — Passed · Inspected the producer map.
"""


@pytest.mark.parametrize(
    "body,shown",
    [
        (BOX_LINE, ["TB `shows one row`", "      J\n", "screenshots, inspected"]),
        (STOP_THEN_DASH, ["`test_devices`", "`test_queue`", "fixture guide"]),
        (
            LINES_BELOW,
            [
                "`test_restoring_is_refused`",
                "`test_false_evidence_stays_blocked`",
                "`test_refused[cancel]`",
            ],
        ),
        (
            TABLE,
            [
                "Comparison above. `test_fresh_file`",
                "`test_every_entry_point`, 19 cases",
            ],
        ),
        (LIST, ["matched 51 tables", "Inspected the producer map"]),
    ],
    ids=["box line", "stop then dash", "lines below", "table", "list"],
)
def test_recorded_evidence_forms(tracker, body, shown):
    output = evidence(tracker, body, exit_code=0)
    assert grouped(output)["Passed with evidence"] == ["F04-A1", "F04-A2", "F04-A3"]
    for text in shown:
        assert text in group(output, "Passed with evidence")


@pytest.mark.parametrize(
    "ids",
    [
        "A14–A17",
        "A14-A17",
        "A14 to A17",
        "F04-A14–A17",
        "F04-A14 to F04-A17",
        "A14, A15 and A16–17",
    ],
)
def test_id_range_covers_each_criterion(tracker, ids):
    boxes = "".join(f"- [x] F04-A{n} Rule {n}.\n" for n in range(13, 19))
    output = evidence(
        tracker,
        boxes + "\n## Evidence\n\n| IDs | Evidence |\n| --- | --- |\n"
        f"| {ids} | `test_rules` |\n",
        exit_code=1,
    )
    assert grouped(output)["Passed with evidence"] == [
        "F04-A14",
        "F04-A15",
        "F04-A16",
        "F04-A17",
    ]
    assert grouped(output)["Unverified"] == ["F04-A13", "F04-A18"]


def test_plan_is_not_evidence(tracker):
    output = evidence(
        tracker,
        """\
- [x] F04-A1 Saves a meal.
  - Planned · `test_meal_saves`. Save, reopen → same ID.
- [x] F04-A2 Reads a meal.
- [x] F04-A3 Lists meals — newest first — without paging.

## Ready evidence and proof plan

| IDs | Named check |
| --- | --- |
| A1, A2 | `test_meal_reads` |

## Verification

### Proof plan

- A2 · `test_meal_reads`

#### Backend

- A2 · `test_meal_reads`

## Verification plan

### Backend

| A1 | `test_meal_saves` |

## Verification steps

- A1 · `test_meal_saves`
""",
        exit_code=1,
    )
    assert grouped(output)["Unverified"] == ["F04-A1", "F04-A2", "F04-A3"]


def test_section_after_a_plan_is_read_again(tracker):
    output = evidence(
        tracker,
        "- [x] F04-A1 Saves a meal.\n\n## Verification\n\n### Proof plan\n\n"
        "- A1 · `test_old`\n\n### Results\n\n- A1 · `test_saves`\n",
        exit_code=0,
    )
    assert "`test_saves`" in output and "`test_old`" not in output


def test_a_ticket_about_plans_keeps_its_evidence(tracker):
    write_ticket(
        tracker,
        "F04",
        "- [x] F04-A1 Saves a meal.\n"
        + NO_STORAGE
        + "\n## Verification\n\n- A1 · `test_x`\n",
    )
    tracker.replace(tracker.path("F04"), "Automate checks", "Save a weekly plan")
    _, output = tracker.run("--evidence", "F04")
    assert grouped(output)["Passed with evidence"] == ["F04-A1"]


def test_another_tickets_evidence_is_not_credited(tracker):
    output = evidence(
        tracker,
        """\
- [x] F04-A1 Saves a meal.
- [x] F04-A2 Reads a meal.
- [x] F04-A3 Lists meals.

## Verification

- F03-A1 · `test_other` covers creation.
- E02A1-A1–A2 · `test_reader`
- F03-A2, A3 · `test_other`
- F04-A3 · `test_list`
""",
        exit_code=1,
    )
    assert grouped(output)["Passed with evidence"] == ["F04-A3"]
    assert "test_other" not in group(output, "Passed with evidence")


@pytest.mark.parametrize(
    "box", ["* [ ] ", "+ [ ] ", "1. [ ] ", "2) [ ] ", "-  [ ] ", "> - [ ] "]
)
def test_every_checkbox_style_is_kept(tracker, box):
    output = evidence(
        tracker,
        f"- [x] F04-A1 Saves a meal.\n  - Evidence: `test_x`.\n"
        f"{box}F04-A2 Reads a meal.\n",
        exit_code=1,
    )
    assert grouped(output)["Unverified"] == ["F04-A2"]


def test_unnumbered_box_is_kept(tracker):
    output = evidence(
        tracker,
        """\
- [x] Link lasagna to sauce twice.
  - Evidence: `test_nested_links`.
- [ ] Save a 400 g sauce yield.
- [x] F04-A3 Restoring returns 404.
  - Evidence: `test_restore`.
""",
        exit_code=1,
    )
    lines = tracker.path("F04").read_text(encoding="utf-8").split("\n")
    first = lines.index("- [x] Link lasagna to sauce twice.") + 1
    assert grouped(output)["Passed with evidence"] == [f"line {first}", "F04-A3"]
    assert grouped(output)["Unverified"] == [f"line {first + 2}"]


RUN = """\
- [x] F04-A1 Saves a meal.
  - Evidence: Passed · [saving test](../followups.md#meals).

## Verification

Tested `852d859` on base `3333333` with synthetic fixtures.

| Command | Result |
| --- | --- |
| `uv run pytest` | 2,040 passed |
| `npm run lint` | |

| Browser | Version |
| --- | --- |
| Chromium | 140 |

Not tested at `7777777`.

- `npm run build` · passed.
- `uv run pytest tests/test_meals.py` — 1 failed, then 12 passed on retry.
- `uv run python -m meals.replay`
"""


def test_report_shows_recorded_run(tracker):
    output = evidence(tracker, RUN, exit_code=0)
    [tested] = lines_with(output, "Tested · ")
    assert "852d859" in tested and "3333333" not in tested and "7777777" not in tested
    runs = group(output, "Commands")
    assert lines_with(runs, "`uv run pytest`", "2,040 passed")
    assert lines_with(runs, "`npm run build`", "passed")
    assert "Chromium" not in runs
    assert lines_with(
        group(output, "Failures and retries"), "1 failed, then 12 passed on retry"
    )
    assert "../followups.md#meals" in group(output, "Evidence links")


def test_report_names_missing_run_details(tracker):
    output = evidence(tracker, RUN)
    runs = group(output, "Commands")
    assert lines_with(runs, "`npm run lint`", "outcome not recorded")
    assert lines_with(runs, "`uv run python -m meals.replay`", "outcome not recorded")
    unclear = evidence(tracker, RUN + "- `uvicorn meals:app` served a saved meal\n")
    assert lines_with(
        unclear,
        "`uvicorn meals:app`",
        "not recorded in a known form",
        "served a saved meal",
    )
    output = evidence(
        tracker,
        "- [x] F04-A1 Saves a meal.\n  - Evidence: `test_meal`.\n\n"
        "## Focused checks\n\n- From `backend/` run `uv run pytest tests/x.py`.\n",
    )
    assert lines_with(output, "Tested · not recorded")
    assert lines_with(output, "Commands · not recorded")


@pytest.mark.parametrize(
    "second,code",
    [
        ("- [x] F04-A2 Reads a meal.\n  - Evidence: `test_read`.\n", 0),
        ("- [x] F04-A2 Reads a meal.\n  - Evidence: Failed · `test_read`.\n", 1),
        ("- [ ] F04-A2 Reads a meal.\n  - Evidence: Partial · one of two pages.\n", 1),
        ("- [ ] F04-A2 Reads a meal.\n", 1),
    ],
    ids=["all passed", "one failed", "one partial", "one unverified"],
)
def test_evidence_exit_code(tracker, second, code):
    evidence(
        tracker,
        "- [x] F04-A1 Saves a meal.\n  - Evidence: `test_save`.\n" + second,
        exit_code=code,
    )


def test_no_boxes_is_not_a_pass(tracker):
    evidence(tracker, "Nothing agreed yet.\n", exit_code=1)


@pytest.mark.parametrize("status", ["In progress · #4", "Merged · #4 · `4444444`"])
def test_check_reports_ticked_box_without_evidence(tracker, status):
    write_ticket(
        tracker,
        "F04",
        "- [x] F04-A1 Saves a meal.\n- [ ] F04-A2 Reads a meal.\n"
        "- [x] F04-A3 Lists meals.\n  - Evidence: Failed · `test_list`.\n" + NO_STORAGE,
    )
    tracker.replace(tracker.graph, ',"note":"PR #4 · branch f04"', "")
    tracker.record("F04", status)
    tracker.run("--update")
    code, output = tracker.run("--check")
    assert code == 1
    findings = output.split("Findings (")[1]
    assert lines_with(findings, "F04-A1", "ticked without evidence")
    assert lines_with(findings, "F04-A3", "ticked", "failed")
    assert "F04-A2" not in findings


# Use


def test_no_mode_makes_a_human_decision(tracker):
    write_ticket(
        tracker,
        "F04",
        "- [ ] F04-A1 Saves a meal.\n  - Evidence: Passed · `test_save`.\n"
        + NO_STORAGE
        + "\n## Independent review\n\nNot reviewed yet.\n",
    )
    args = snapshot(tracker, pr(4, "MERGED", sha="4" * 40))
    before = tracker.digests()
    for mode in ([], ["--check"], ["--update"], ["--evidence", "F04"]):
        code, output = tracker.run(*mode, *args)
        assert code == 1
        assert tracker.digests() == before
    assert "Reviews stay with the reviewers" in output


def test_default_is_check(tracker):
    assert tracker.run() == tracker.run("--check")
    tracker.replace(tracker.roadmap, "**3 of 9", "**2 of 9")
    assert tracker.run() == tracker.run("--check")
    assert tracker.run()[0] == 1


@pytest.mark.parametrize(
    "case",
    [
        "unknown ticket",
        "empty ticket",
        "split parent",
        "missing snapshot",
        "text snapshot",
        "wrong shape",
        "wrong SHA",
        "no tracker",
        "damaged ticket",
    ],
)
def test_unusable_input_exits_two(tracker, case):
    path = tracker.root.parent / "prs.json"
    args, reason = {
        "unknown ticket": (["--evidence", "P99"], "P99"),
        "empty ticket": (["--evidence", ""], "no roadmap row"),
        "split parent": (["--evidence", "P21"], "P21A"),
        "missing snapshot": (["--check", "--pr-snapshot", str(path)], "prs.json"),
        "text snapshot": (["--update", "--pr-snapshot", str(path)], "prs.json"),
        "wrong shape": (["--check", "--pr-snapshot", str(path)], "prs.json"),
        "wrong SHA": (["--check", "--pr-snapshot", str(path)], "prs.json"),
        "no tracker": (["--check"], "README.md"),
        "damaged ticket": (["--check"], "F05.md"),
    }[case]
    if case == "text snapshot":
        path.write_text("not json", encoding="utf-8")
    elif case == "wrong shape":
        path.write_text('[{"number": 4}]', encoding="utf-8")
    elif case == "wrong SHA":
        path.write_text(
            json.dumps([{**MERGED_PRS[0], "mergeCommit": {"oid": 5}}]), encoding="utf-8"
        )
    elif case == "no tracker":
        tracker.roadmap.unlink()
    elif case == "damaged ticket":
        tracker.path("F05").write_bytes(b"\xff\xfe")
    before = tracker.digests()
    code, output = tracker.run(*args)
    assert code == 2
    assert reason in output
    assert tracker.digests() == before


@pytest.mark.docs
def test_documented_result_forms_are_grouped(tracker):
    guide = (Path(__file__).parents[2] / "docs/platform/testing.md").read_text(
        encoding="utf-8"
    )
    example = guide.split("### Record a result")[1].split("```md\n")[1].split("```")[0]
    output = evidence(tracker, example.replace("E05A-", "F04-"), exit_code=1)
    assert grouped(output) == {
        "Passed with evidence": ["F04-A1", "F04-A2", "F04-A3"],
        "Failed": ["F04-A4"],
        "Partial": ["F04-A5"],
        "Unverified": ["F04-A6"],
    }
    assert "by touch" in group(output, "Passed with evidence")
