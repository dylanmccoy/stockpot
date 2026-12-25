"""The fixed ticket steps, run against real Git repositories and a stand-in `gh`.

Uses the tracker files from `test_platform_f04`. In them F05 is ready, E02A2 waits for
F04 and F05, P27A is Deferred, P21 is split and F03 is Merged.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from scripts import ticket_workflow
from scripts.ticket_workflow import STARTER_BODY, main

FIXTURE = Path(__file__).parent / "fixtures" / "platform_tickets"
GH = """#!{python}
import json, os, sys
folder, args = os.environ["FAKE_GH"], sys.argv[1:]
with open(folder + "/calls", "a") as log:
    log.write(json.dumps(args) + "\\n")
if args[:2] == ["pr", "list"]:
    prs = json.load(open(folder + "/prs.json"))
    if "--head" in args:
        prs = [p for p in prs if p["headRefName"] == args[args.index("--head") + 1]]
    state = args[args.index("--state") + 1].upper()
    prs = [p for p in prs if state in ("ALL", p["state"])]
    print(json.dumps(prs))
elif args[:2] == ["pr", "create"]:
    print("https://github.com/example/tracker/pull/5")
"""
CRITERIA = """
**Ready check** · 2026-12-21 · against `{base}`

## Outcome

Writes behave the same everywhere.

## Acceptance

- [ ] F05-A1 A repeated write returns the first result.
- [ ] F05-A2 A changed write under the same key is refused.
  - The message names the key.

Not applicable: S1–S34 no route, record or screen
"""


def git(folder, *args):
    done = subprocess.run(
        ["git", "-C", str(folder), *args], capture_output=True, text=True, check=True
    )
    return done.stdout.strip()


class Repo:
    """A clone of a bare origin, with the ticket files on main."""

    def __init__(self, root, gh, capsys, monkeypatch):
        self.root, self.gh = root, gh
        self._capsys, self._monkeypatch = capsys, monkeypatch
        self.prs()

    def run(self, *args, cwd=None):
        self._monkeypatch.chdir(cwd or self.root)
        self._capsys.readouterr()
        code = main(list(args))
        return code, self._capsys.readouterr().out

    def prs(self, *prs):
        (self.gh / "prs.json").write_text(json.dumps(prs), encoding="utf-8")

    def calls(self, *command):
        path = self.gh / "calls"
        lines = path.read_text("utf-8").splitlines() if path.exists() else []
        calls = [json.loads(line) for line in lines]
        return [call for call in calls if call[: len(command)] == list(command)]

    def commit(self, folder, message, files):
        for name, text in files.items():
            path = Path(folder) / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        git(folder, "add", "-A")
        git(folder, "commit", "-qm", message)
        return git(folder, "rev-parse", "HEAD")

    def on_main(self, message, files):
        sha = self.commit(self.root, message, files)
        git(self.root, "push", "-q", "origin", "main")
        return sha


@pytest.fixture
def repo(tmp_path, capsys, monkeypatch):
    gh = tmp_path / "gh"
    gh.mkdir()
    (gh / "gh").write_text(GH.format(python=sys.executable), encoding="utf-8")
    (gh / "gh").chmod(0o755)
    config = tmp_path / "gitconfig"
    config.write_text(
        "[user]\nname = T\nemail = t@example.com\n[init]\ndefaultBranch = main\n"
    )
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(config))
    monkeypatch.setenv("PATH", f"{gh}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_GH", str(gh))
    subprocess.run(["git", "init", "-q", "--bare", tmp_path / "origin.git"], check=True)
    root = tmp_path / "repo"
    subprocess.run(
        ["git", "clone", "-q", tmp_path / "origin.git", root],
        check=True,
        capture_output=True,
    )
    repo = Repo(root, gh, capsys, monkeypatch)
    rules = "".join(f"| S{n} | Rule | Holds. |\n" for n in range(1, 35))
    files = {
        str(path.relative_to(FIXTURE)): path.read_text("utf-8")
        for path in FIXTURE.rglob("*")
        if path.is_file()
    }
    files[".gitignore"] = ".claude/worktrees/\nnode_modules/\n__pycache__/\n*.db\n"
    files["docs/platform/acceptance.md"] = (
        f"# Acceptance\n\n## Shared criteria\n\n| ID | Applies to | Result |\n| --- | --- | --- |\n{rules}"
    )
    repo.on_main("Start", files)
    return repo


TICKET = "docs/platform/tickets/F05.md"


@pytest.fixture
def ticket(repo):
    """F05's worktree with its criteria commit."""
    code, out = repo.run("start", "F05")
    assert code == 0, out
    tree = repo.root / ".claude" / "worktrees" / "stockpot-f05"
    base = git(repo.root, "rev-parse", "--short", "origin/main")
    text = (tree / TICKET).read_text("utf-8") + CRITERIA.format(base=base)
    repo.commit(tree, "F05: Criteria", {TICKET: text})
    return tree


def edit(tree, old, new, path=TICKET):
    text = (tree / path).read_text("utf-8")
    assert text.count(old) == 1, (old, text.count(old))
    (tree / path).write_text(text.replace(old, new), encoding="utf-8")


def pull(tree, **changes):
    return {
        "number": 5,
        "title": "F05: Standardize writes",
        "state": "OPEN",
        "isDraft": True,
        "mergeCommit": None,
        "baseRefName": "main",
        "mergedAt": None,
        "headRefName": git(tree, "branch", "--show-current"),
        "headRefOid": git(tree, "rev-parse", "HEAD"),
        "url": "https://github.com/example/tracker/pull/5",
        "mergeable": "MERGEABLE",
        "body": "## Summary\n\nWrites repeat safely.",
        "statusCheckRollup": [
            {"name": "backend", "status": "COMPLETED", "conclusion": "SUCCESS"}
        ],
        **changes,
    }


# start


def test_start_creates_a_worktree_from_current_main(repo):
    other = repo.root.parent / "other"
    git(repo.root.parent, "clone", "-q", "origin.git", "other")
    newest = repo.commit(other, "Later", {"later.txt": "x"})
    git(other, "push", "-q", "origin", "main")
    code, out = repo.run("start", "F05", "--agent", "codex")
    tree = repo.root / ".claude/worktrees/stockpot-f05"
    assert code == 0, out
    assert git(tree, "rev-parse", "HEAD") == newest
    assert git(tree, "branch", "--show-current") == "codex/stockpot-f05"
    assert f"Worktree · {tree}" in out.splitlines()
    assert git(repo.root, "rev-parse", "main") == newest


def test_start_leaves_an_edited_main_alone(repo):
    before = git(repo.root, "rev-parse", "HEAD")
    other = repo.root.parent / "other"
    git(repo.root.parent, "clone", "-q", "origin.git", "other")
    repo.commit(other, "Later", {"later.txt": "x"})
    git(other, "push", "-q", "origin", "main")
    (repo.root / ".gitignore").write_text("*.db\n.claude/\n")
    code, _ = repo.run("start", "F05")
    assert code == 0
    assert git(repo.root, "rev-parse", "HEAD") == before
    assert (repo.root / ".gitignore").read_text() == "*.db\n.claude/\n"


@pytest.mark.parametrize(
    ("name", "said"),
    [
        ("E02A2", "F04 (In progress"),
        ("F03", "already merged"),
        ("P27A", "Deferred"),
        ("P21", "P21A"),
        ("Z99", "no roadmap row"),
    ],
)
def test_start_refuses_a_ticket_that_cannot_start(repo, name, said):
    code, out = repo.run("start", name)
    assert code != 0
    assert said in out
    assert not (repo.root / ".claude").exists()
    assert git(repo.root, "branch", "--format=%(refname:short)") == "main"


def test_start_accepts_a_confirmed_trigger_but_not_its_blockers(repo):
    code, out = repo.run("start", "P27A", "--trigger-met")
    assert code == 1
    assert "R01D" in out


def test_start_counts_a_merged_pr_the_roadmap_has_not_recorded(repo):
    files = {}
    for name in ("F04", "F05"):
        path = f"docs/platform/tickets/{name}.md"
        text = (repo.root / path).read_text("utf-8").split("## Acceptance")[0]
        files[path] = (
            text
            + f"\n## Acceptance\n\n- [x] {name}-A1 Saves.\n  - Evidence: `test_save`.\n"
        )
    # Each row links to its code, which is outside docs/platform.
    for row in ("F04", "F05"):
        files[f"docs/platform/tickets/{row}.md"] += "\n[Saving](../../../backend/save.py)\n"
    files["backend/save.py"] = "SAVED = True\n"
    sha = repo.on_main("Record", files)
    repo.prs(
        *(
            {
                **pull(repo.root),
                "number": number,
                "title": f"{name}: Work",
                "state": "MERGED",
                "isDraft": False,
                "mergeCommit": {"oid": sha},
                "mergedAt": "2026-12-22T01:00:00Z",
                "headRefName": f"claude/{name}",
            }
            for number, name in ((4, "F04"), (5, "F05"))
        )
    )
    code, out = repo.run("start", "E02A2")
    assert code == 0, out


def test_start_refuses_a_ticket_with_an_open_pr_elsewhere(repo):
    repo.prs({**pull(repo.root), "headRefName": "codex/other"})
    code, out = repo.run("start", "F05")
    assert code == 1
    assert "codex/other" in out


def test_start_resumes_and_moves_an_untouched_branch_to_main(repo):
    repo.run("start", "F05")
    newest = repo.on_main("Later", {"later.txt": "x"})
    code, out = repo.run("start", "F05", "--agent", "codex")
    tree = repo.root / ".claude/worktrees/stockpot-f05"
    assert code == 0, out
    assert git(tree, "rev-parse", "HEAD") == newest
    assert git(tree, "branch", "--show-current") == "claude/stockpot-f05"


def test_start_points_to_the_progress_kept_outside_commits(repo, ticket):
    progress = Path(git(ticket, "rev-parse", "--absolute-git-dir")) / "stockpot/progress.md"
    assert f"Progress · {progress} · not started" in repo.run("start", "F05")[1]
    progress.parent.mkdir()
    progress.write_text("Next: A2")
    assert f"Progress · {progress} · read it first" in repo.run("start", "F05")[1]
    assert not git(ticket, "status", "--porcelain")


def test_start_keeps_work_when_resuming(repo, ticket):
    head = git(ticket, "rev-parse", "HEAD")
    (ticket / "draft.txt").write_text("unsaved")
    repo.on_main("Later", {"later.txt": "x"})
    code, out = repo.run("start", "F05")
    assert code == 0
    assert git(ticket, "rev-parse", "HEAD") == head
    assert (ticket / "draft.txt").read_text() == "unsaved"
    assert "1 commit behind origin/main" in out


# criteria


def test_unchanged_criteria_pass(repo, ticket):
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 0, out


def test_ticks_evidence_wrapping_and_new_criteria_pass(repo, ticket):
    edit(
        ticket,
        "- [ ] F05-A1 A repeated write returns the first result.",
        "- [x] F05-A1 A repeated write returns\n  the **first** result. — `test_repeat`\n"
        "  - Evidence: `test_repeat`.",
    )
    edit(ticket, "Not applicable:", "- [ ] F05-A3 A new rule.\n\nNot applicable:")
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 0, out


@pytest.mark.parametrize(
    ("old", "new", "said"),
    [
        ("returns the first result", "returns a result", "F05-A1 was reworded"),
        (
            "- [ ] F05-A1 A repeated write returns the first result.\n",
            "",
            "F05-A1 was removed",
        ),
        ("  - The message names the key.\n", "", "F05-A2 lost"),
        (
            "returns the first result.",
            "returns the first result — except offline.",
            "F05-A1 was reworded",
        ),
        ("F05-A2 A changed", "F05-A1 A changed", "F05-A1 has two boxes"),
    ],
)
def test_a_weakened_criterion_fails(repo, ticket, old, new, said):
    edit(ticket, old, new)
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 1
    assert said in out


def test_proof_linked_after_the_criterion_passes(repo, ticket):
    edit(
        ticket,
        "returns the first result.",
        "returns the first result. — [tests](../a.py) compare both replies.",
    )
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 0, out


def test_the_criteria_commit_cannot_reword_main(repo):
    path = repo.root / TICKET
    repo.on_main(
        "Approve", {TICKET: path.read_text("utf-8") + CRITERIA.format(base="0" * 7)}
    )
    repo.run("start", "F05")
    tree = repo.root / ".claude/worktrees/stockpot-f05"
    edit(tree, "returns the first result", "returns a result")
    repo.commit(tree, "F05: Criteria", {})
    code, out = repo.run("criteria", "F05", cwd=tree)
    assert code == 1
    assert "F05-A1" in out and "origin/main" in out


def test_an_amendment_is_listed_for_approval(repo, ticket):
    edit(ticket, "returns the first result", "returns a result")
    repo.commit(ticket, "F05: Amend A1\n\nAmends: F05-A1", {})
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 0, out
    assert "Dylan approved" in out
    assert "returns the first result" in out and "returns a result" in out
    edit(ticket, "returns a result", "returns something")
    assert repo.run("criteria", "F05", cwd=ticket)[0] == 1


def test_an_amendment_covers_only_what_it_names_and_holds_nothing_else(repo, ticket):
    edit(ticket, "returns the first result", "returns a result")
    edit(ticket, "is refused", "is allowed")
    repo.commit(ticket, "F05: Amend A1\n\nAmends: F05-A1", {"code.py": "x"})
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 1
    assert "F05-A2 was reworded" in out
    assert "code.py" in out


def test_a_shared_rule_needs_a_box_or_a_reason(repo, ticket):
    edit(ticket, "S1–S34 no route, record or screen", "S1–S32 no route · S33")
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 1
    assert "S33" in out and "S34" in out and "S32" not in out


def test_other_changed_requirements_are_left_to_the_reviewer(repo, ticket):
    edit(ticket, "Writes behave the same everywhere.", "Writes mostly work.")
    code, out = repo.run("criteria", "F05", cwd=ticket)
    assert code == 0
    assert "Outcome" in out


# draft


def test_draft_pushes_the_criteria_and_opens_a_draft(repo, ticket):
    code, out = repo.run("draft", "F05", cwd=ticket)
    assert code == 0, out
    [call] = repo.calls("pr", "create")
    assert "--draft" in call
    assert call[call.index("--title") + 1] == "F05: Standardize writes"
    assert call[call.index("--body") + 1].startswith(STARTER_BODY)
    assert "pull/5" in out
    head = git(ticket, "rev-parse", "HEAD")
    assert (
        git(repo.root.parent / "origin.git", "rev-parse", "claude/stockpot-f05") == head
    )


def test_draft_does_not_open_a_second_pr(repo, ticket):
    repo.prs(pull(ticket))
    code, out = repo.run("draft", "F05", cwd=ticket)
    assert code == 0
    assert "pull/5" in out
    assert not repo.calls("pr", "create")


def test_draft_refuses_criteria_mixed_with_code(repo):
    repo.run("start", "F05")
    tree = repo.root / ".claude/worktrees/stockpot-f05"
    text = (tree / TICKET).read_text("utf-8") + CRITERIA.format(base="0" * 7)
    repo.commit(tree, "F05: All at once", {TICKET: text, "code.py": "x"})
    code, out = repo.run("draft", "F05", cwd=tree)
    assert code == 1
    assert "code.py" in out
    assert not repo.calls("pr", "create")
    assert "claude/stockpot-f05" not in git(repo.root, "ls-remote", "origin")


# ready


@pytest.fixture
def finished(repo, ticket):
    """F05 with code, a review of it, and evidence recorded afterwards."""
    tests = "def test_repeat(): pass\ndef test_changed(): pass\n"
    code = repo.commit(
        ticket, "F05: Write", {"code.py": "x", "backend/tests/test_writes.py": tests}
    )
    text = (ticket / TICKET).read_text("utf-8").replace("- [ ]", "- [x]")
    text = text.replace("first result.", "first result.\n  - Evidence: `test_repeat`.")
    text = text.replace(
        "names the key.", "names the key.\n  - Evidence: `test_changed`."
    )
    text += f"\n## Verification\n\n- Tested `{code[:7]}`.\n- `uv run pytest` passed 2.\n"
    repo.commit(ticket, "F05: Evidence", {TICKET: text})
    git(ticket, "push", "-qu", "origin", "HEAD")
    repo.prs(pull(ticket))
    return ticket, code


def test_ready_marks_the_pr_once_every_gate_holds(repo, finished):
    tree, reviewed = finished
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, cwd=tree)
    assert code == 0, out
    assert not repo.calls("pr", "ready")
    code, _ = repo.run("ready", "F05", "--reviewed", reviewed, "--mark", cwd=tree)
    assert code == 0
    assert repo.calls("pr", "ready") == [["pr", "ready", "5"]]


def failed(out):
    return [line for line in out.splitlines() if line.startswith("FAIL")]


@pytest.mark.parametrize(
    ("changes", "said"),
    [
        ({"statusCheckRollup": []}, "no checks"),
        (
            {
                "statusCheckRollup": [
                    {"name": "e2e", "status": "COMPLETED", "conclusion": "FAILURE"}
                ]
            },
            "e2e",
        ),
        (
            {
                "statusCheckRollup": [
                    {"name": "e2e", "status": "IN_PROGRESS", "conclusion": ""}
                ]
            },
            "e2e",
        ),
        ({"statusCheckRollup": [{"context": "ext", "state": "PENDING"}]}, "ext"),
        ({"mergeable": "CONFLICTING"}, "conflict"),
        ({"headRefOid": "0" * 40}, "push"),
        ({"title": "Standardize writes"}, "title"),
        ({"title": "F05: Finish what F04 left (F04)"}, "title"),
        ({"baseRefName": "other"}, "other"),
        ({"body": ""}, "body"),
        ({"body": " \r\n"}, "body"),
        ({"body": STARTER_BODY + "\r\n\r\n- Ticket: `F05.md`"}, "body"),
    ],
)
def test_ready_stops_on_a_pr_gate(repo, finished, changes, said):
    tree, reviewed = finished
    repo.prs(pull(tree, **changes))
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, "--mark", cwd=tree)
    assert code == 1
    [line] = failed(out)
    assert said in line
    assert not repo.calls("pr", "ready")


RUNNING = {"statusCheckRollup": [{"name": "e2e", "status": "IN_PROGRESS", "conclusion": ""}]}


@pytest.fixture
def answers(repo, monkeypatch):
    """Give GitHub's later answers, one per poll. Running out of them fails the test."""

    def later(*prs):
        left = list(prs)
        monkeypatch.setattr(
            ticket_workflow.time, "sleep", lambda _: repo.prs(*left.pop(0))
        )
        return left

    return later


def test_ready_waits_for_checks_and_then_marks(repo, finished, answers):
    tree, reviewed = finished
    repo.prs(pull(tree, statusCheckRollup=[]))
    left = answers(
        [pull(tree, **RUNNING)], [pull(tree, mergeable="UNKNOWN")], [pull(tree)]
    )
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, "--mark", "--wait", cwd=tree)
    assert code == 0, out
    assert not left
    assert repo.calls("pr", "ready") == [["pr", "ready", "5"]]


@pytest.mark.parametrize(
    ("changes", "said"),
    [
        ({"statusCheckRollup": [{"name": "e2e", "conclusion": "FAILURE"}, {"name": "unit", "conclusion": ""}]}, "failed: e2e"),
        ({**RUNNING, "mergeable": "CONFLICTING"}, "conflicts with main"),
    ],
)  # fmt: skip
def test_ready_stops_waiting_once_the_answer_is_final(repo, finished, answers, changes, said):
    tree, reviewed = finished
    repo.prs(pull(tree, **RUNNING))
    left = answers([pull(tree, **changes)])
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, "--mark", "--wait", cwd=tree)
    assert code == 1
    assert not left
    assert said in "\n".join(failed(out))
    assert not repo.calls("pr", "ready")


def test_ready_reports_other_gates_without_waiting(repo, finished, answers):
    tree, _ = finished
    repo.prs(pull(tree, **RUNNING))
    answers()
    code, out = repo.run("ready", "F05", "--mark", "--wait", cwd=tree)
    assert code == 1
    assert "--reviewed" in "\n".join(failed(out))


def test_ready_stops_waiting_when_time_runs_out(repo, finished, answers, monkeypatch):
    tree, reviewed = finished
    repo.prs(pull(tree, **RUNNING))
    answers()
    monkeypatch.setattr(ticket_workflow, "WAIT_SECONDS", 0)
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, "--mark", "--wait", cwd=tree)
    assert code == 1
    assert "still running: e2e" in "\n".join(failed(out))


def test_ready_needs_both_reviews(repo, finished):
    tree, _ = finished
    code, out = repo.run("ready", "F05", "--mark", cwd=tree)
    assert code == 1
    assert "--reviewed" in failed(out)[0]


def test_ready_stops_when_code_changed_after_the_review(repo, finished):
    tree, reviewed = finished
    repo.commit(tree, "F05: Late fix", {"late.py": "x"})
    git(tree, "push", "-q")
    repo.prs(pull(tree))
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, cwd=tree)
    assert code == 1
    assert "late.py" in failed(out)[0]


def test_ready_ignores_main_changes_but_not_conflict_resolutions(repo, finished):
    tree, reviewed = finished
    repo.on_main("Other work", {"other.py": "x"})
    git(tree, "fetch", "-q")
    git(tree, "merge", "-q", "--no-edit", "origin/main")
    git(tree, "push", "-q")
    repo.prs(pull(tree))
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, cwd=tree)
    assert code == 0, out
    repo.on_main("Clash", {"code.py": "theirs"})
    git(tree, "fetch", "-q")
    subprocess.run(
        ["git", "-C", tree, "merge", "-q", "origin/main"],
        check=False,
        capture_output=True,
    )
    repo.commit(tree, "Merge main", {"code.py": "both"})
    git(tree, "push", "-q")
    repo.prs(pull(tree))
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, cwd=tree)
    assert code == 1
    assert "code.py" in failed(out)[0]


def test_ready_reads_pi_review_rounds(repo, finished):
    tree, reviewed = finished
    folder = Path(git(tree, "rev-parse", "--absolute-git-dir")) / "stockpot"
    folder.mkdir()
    for role in ("spec", "standards"):
        (folder / f"{role}.json").write_text(json.dumps({"sha": reviewed, "open": []}))
    assert repo.run("ready", "F05", cwd=tree)[0] == 0
    (folder / "spec.json").write_text(
        json.dumps({"sha": reviewed, "open": [{"id": "SPEC-1"}]})
    )
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, cwd=tree)
    assert code == 1
    assert "SPEC-1" in failed(out)[0]


def test_ready_stops_on_missing_evidence_and_local_changes(repo, finished):
    tree, reviewed = finished
    edit(tree, "  - Evidence: `test_changed`.\n", "")
    code, out = repo.run("ready", "F05", "--reviewed", reviewed, cwd=tree)
    assert code == 1
    assert "F05-A2" in out
    assert any("uncommitted" in line for line in failed(out))


# preflight


def test_preflight_passes_without_a_pr_or_review(repo, finished):
    tree, _ = finished
    repo.prs()
    code, out = repo.run("preflight", "F05", cwd=tree)
    assert code == 0, out
    assert "ok   Changed backend tests" in out.splitlines()


@pytest.mark.parametrize(
    ("old", "new", "said"),
    [
        ("- Tested `{sha}`.\n", "", "no tested commit"),
        ("Tested `{sha}`", "Tested `{base}`", "changed since tested"),
        ("Tested `{sha}`", "Tested `1234567`", "not on this branch"),
        ("- `uv run pytest` passed 2.\n", "", "no command"),
        ("`uv run pytest` passed 2.", "`uv run pytest`", "no outcome for `uv run pytest`"),
        ("passed 2.", "passed EVIDENCE_PENDING.", "EVIDENCE_PENDING"),
        ("passed 2.", "passed __ROWS__ rows.", "__ROWS__"),
        ("`test_changed`", "`test_chnged`", "no such test: test_chnged"),
        ("`test_changed`", "`tests/test_write.py::test_changed`", "no such test: test_write.py"),
    ],
)  # fmt: skip
def test_preflight_stops_on_a_record_the_branch_contradicts(repo, finished, old, new, said):
    tree, sha = finished
    names = {"sha": sha[:7], "base": git(tree, "rev-parse", "--short", "origin/main")}
    edit(tree, old.format(**names), new.format(**names))
    repo.commit(tree, "F05: Record", {})
    code, out = repo.run("preflight", "F05", cwd=tree)
    assert code == 1
    [line] = failed(out)
    assert line.startswith("FAIL Evidence") and said in line


def test_a_replaced_test_or_a_guide_edit_needs_no_new_evidence(repo, finished):
    tree, _ = finished
    repo.on_main("Old test", {"backend/tests/test_old.py": "def test_before(): pass\n"})
    edit(tree, "passed 2.", "passed 2. It replaces `test_before`.")
    repo.commit(tree, "F05: Record", {"backend/AGENTS.md": "# Map\n"})
    code, out = repo.run("preflight", "F05", cwd=tree)
    assert code == 0, out


def test_a_gap_is_closed_only_by_a_merged_pr(repo, finished):
    tree, _ = finished
    register = "docs/platform/followups.md"
    row = "| F05-G1 | Retries repeat | [F05](tickets/F05.md) | {} |\n"
    text = (tree / register).read_text("utf-8") + "\n| ID | Gap | Owner | Status |\n| --- | --- | --- | --- |\n"
    early = "Closed. The first part merged in #5"
    for status, holds in ((early, False), ("Fixed by #5", True), ("Open. The rest is in #5", True)):
        repo.commit(tree, "F05: Register", {register: text + row.format(status)})
        code, out = repo.run("preflight", "F05", cwd=tree)
        assert (code == 0) is holds, out
        assert ("F05-G1 (#5)" in out) is not holds
    repo.commit(tree, "F05: Register", {register: text + row.format(early)})
    repo.prs(pull(tree, state="MERGED"))
    assert repo.run("preflight", "F05", cwd=tree)[0] == 0


def test_a_new_platform_module_needs_a_map_row(repo, npm, finished):
    tree, _ = finished
    folder = "backend/platform_app/"
    repo.commit(tree, "F05: Module", {
        folder + "AGENTS.md": "# Map\n\n[`main`](main.py)\n", folder + "main.py": "", folder + "retry.py": "",
        folder + "__init__.py": "",
    })  # fmt: skip
    _, out = repo.run("preflight", "F05", cwd=tree)
    assert "FAIL Maps · backend/platform_app/AGENTS.md does not link retry.py" in out.splitlines()


def test_preflight_stops_on_a_committed_file_git_should_ignore(repo, finished):
    tree, _ = finished
    (tree / "__pycache__").mkdir()
    (tree / "__pycache__/code.pyc").write_text("x")
    git(tree, "add", "-f", "__pycache__/code.pyc")
    git(tree, "commit", "-qm", "F05: Cache")
    code, out = repo.run("preflight", "F05", cwd=tree)
    assert code == 1
    [line] = [line for line in failed(out) if line.startswith("FAIL Commits")]
    assert ".gitignore" in line and "__pycache__/code.pyc" in line


def test_a_visual_check_does_not_start_without_its_screenshots(tmp_path):
    script = Path(__file__).parents[2] / ".agents/skills/stockpot-implement/scripts/review.py"
    packet = tmp_path / "packet.md"
    (tmp_path / "here.png").write_bytes(b"x")
    command = [sys.executable, script, "ask", "visual", "--worktree", tmp_path, "--packet", packet]
    for text, said in (("A1 shots/gone.png, A2 here.png", "shots/gone.png"), ("A1", "names no screenshot")):
        packet.write_text(text)
        done = subprocess.run(command, capture_output=True, text=True)
        assert done.returncode == 2, done.stderr
        assert said in done.stdout and "here.png" not in done.stdout


def test_preflight_reports_broken_code_and_failing_changed_tests(repo, finished):
    tree, _ = finished
    repo.commit(tree, "F05: Break", {
        "backend/learning.py": "def broken(:\n", "backend/tests/test_more.py": "def test_more(): assert False\n",
    })  # fmt: skip
    code, out = repo.run("preflight", "F05", cwd=tree)
    assert code == 1
    assert "FAIL Python lint" in out and "learning.py:1" in out
    assert "FAIL Changed backend tests" in out and "test_more" in out


def test_preflight_reports_a_type_error_in_checked_code(repo, npm, finished):
    tree, _ = finished
    repo.commit(tree, "F05: Mistype", {
        "backend/platform_app/AGENTS.md": "# Map\n\n[`amount`](amount.py)\n",
        "backend/platform_app/amount.py": 'def grams() -> int:\n    return "60"\n',
    })  # fmt: skip
    code, out = repo.run("preflight", "F05", cwd=tree)
    assert code == 1
    assert "FAIL Python types" in out and "amount.py:2" in out


# API types and merge order

TYPES = "frontend/src/platform/apiSchema.d.ts"


@pytest.fixture
def npm(repo):
    """Stand-ins for npm and npx. Here the API types are current if they give the number of files in `routes`."""
    scripts = {"api:check": 'test "$(cat src/platform/apiSchema.d.ts)" = "$(ls ../backend/platform_app/routes | wc -l)" || { echo "Run npm run api:types"; exit 1; }',
               "typecheck": "! grep -r broken src"}
    cases = "".join(f"{name}) {command};;\n" for name, command in scripts.items())
    (repo.gh / "npm").write_text(f'#!/bin/sh\ncase "$3" in\n{cases}esac\n')
    # ESLint warns about a file that it ignores, and a warning fails.
    (repo.gh / "npx").write_text('#!/bin/sh\ncase "$*" in eslint*apiSchema*|*eslint*apiSchema*) echo ignored; exit 1;; esac\n')
    for name in ("npm", "npx"):
        (repo.gh / name).chmod(0o755)
    repo.on_main("Client", {TYPES: "1\n", "backend/platform_app/routes/one.txt": "", "frontend/src/screen.ts": "", "shared.txt": "a\n"})
    tool = repo.root / "frontend/node_modules/.bin/openapi-typescript"
    tool.parent.mkdir(parents=True)
    tool.touch()
    (repo.root / "backend/.venv").mkdir()


def pull_request(repo, number, files):
    """A PR on its own copy of main, as GitHub keeps it."""
    git(repo.root, "checkout", "-q", "--detach", "origin/main")
    sha = repo.commit(repo.root, f"PR {number}", files)
    git(repo.root, "push", "-q", "origin", f"HEAD:refs/pull/{number}/head")
    git(repo.root, "checkout", "-q", "main")
    return sha


def route(name, count):
    return {TYPES: f"{count}\n", f"backend/platform_app/routes/{name}.txt": ""}


def test_preflight_stops_on_stale_api_types(repo, npm, finished):
    tree, _ = finished
    module = {"backend/platform_app/AGENTS.md": "# Map\n\n[`main`](main.py)\n", "backend/platform_app/main.py": "x = 1\n"}
    repo.commit(tree, "F05: Route", {**module, "backend/platform_app/routes/two.txt": ""})
    code, out = repo.run("preflight", "F05", cwd=tree)
    assert code == 1
    assert "FAIL API types · exit 1\n      Run npm run api:types" in out
    assert (tree / TYPES).read_text() == "1\n" and not git(tree, "status", "--porcelain")


def test_preflight_checks_api_types_after_a_package_change(repo, npm, finished):
    tree, _ = finished
    repo.commit(tree, "F05: Route", {"backend/platform_app/routes/two.txt": ""})
    for name in ("backend/uv.lock", "frontend/package.json", "frontend/package-lock.json", "backend/platform_app/foods.csv"):
        assert "npm run api:types" in ticket_workflow.code_gates(tree, [name])["API types"]
    assert "API types" not in ticket_workflow.code_gates(tree, ["backend/platform_app/AGENTS.md"])


def test_preflight_accepts_regenerated_api_types(repo, npm, finished):
    tree, _ = finished
    repo.commit(tree, "F05: Route", {**route("two", 2), "frontend/src/screen.ts": "export {};\n"})
    _, out = repo.run("preflight", "F05", cwd=tree)
    assert {"ok   API types", "ok   Types", "ok   Frontend lint"} <= set(out.splitlines())


def test_merges_names_the_pr_that_breaks_the_types(repo, npm):
    pull_request(repo, 1, route("two", 2))
    pull_request(repo, 2, route("three", 2))
    pull_request(repo, 3, {"frontend/src/screen.ts": "broken\n"})
    for each in ("1", "2"):
        assert repo.run("merges", each) == (0, f"ok   #{each}\n\nThese can merge in this order\n")
    # Both say 2, so Git merges them without a conflict.
    code, out = repo.run("merges", "1", "2", "3")
    assert (code, out.splitlines()[:2]) == (1, ["ok   #1", "FAIL #2 · exit 1"]) and "npm run api:types" in out
    code, out = repo.run("merges", "1", "3")
    assert code == 1 and "FAIL #3" in out and "screen.ts" in out


def test_merges_names_the_pr_that_conflicts(repo, npm):
    pull_request(repo, 1, {"shared.txt": "b\n"})
    pull_request(repo, 2, {"shared.txt": "c\n"})
    conflict = (1, "ok   #1\nFAIL #2 · conflicts in shared.txt\n")
    assert repo.run("merges", "1", "2") == conflict
    # GitHub does not know this setting, so it refuses the merge all the same.
    repo.on_main("Union", {".gitattributes": "shared.txt merge=union\n"})
    assert repo.run("merges", "1", "2") == conflict
    assert repo.run("merges", "9") == (2, "There is no PR #9\n")


def test_merges_reads_each_pr_while_others_fetch(repo, npm, monkeypatch):
    pull_request(repo, 1, {"shared.txt": "b\n"})
    repo.on_main("Later", {"shared.txt": "c\n"})
    plain = ticket_workflow.run

    def busy(*command, cwd=None):
        if "merge-tree" in command:
            git(repo.root, "fetch", "-q", "origin")
        return plain(*command, cwd=cwd)

    monkeypatch.setattr(ticket_workflow, "run", busy)
    assert repo.run("merges", "1") == (1, "FAIL #1 · conflicts in shared.txt\n")


def test_merges_blames_no_pr_for_what_is_wrong_already(repo, npm):
    pull_request(repo, 1, {"other.txt": ""})
    repo.on_main("Stale", {"backend/platform_app/routes/two.txt": ""})
    code, out = repo.run("merges", "1")
    assert code == 1 and "FAIL origin/main, before any PR" in out and "#1" not in out
    (repo.root / "frontend/node_modules/.bin/openapi-typescript").unlink()
    code, out = repo.run("merges", "1")
    assert code == 2 and "npm ci" in out


def test_merges_changes_no_branch_or_worktree(repo, npm):
    pull_request(repo, 1, route("two", 2))
    (repo.root / "shared.txt").write_text("unsaved")

    def state():
        return [git(repo.root, *args) for args in (("for-each-ref",), ("status", "--porcelain"), ("worktree", "list"), ("ls-remote", "origin"))]

    before = state()
    assert repo.run("merges", "1")[0] == 0
    assert state() == before and not repo.calls("pr")


def test_merges_says_when_a_pr_has_other_packages(repo, npm):
    pull_request(repo, 1, {"frontend/package-lock.json": "{}"})
    code, out = repo.run("merges", "1")
    assert code == 0 and "the answer may be wrong: frontend/package-lock.json" in out


# cleanup


@pytest.fixture
def merged(repo, ticket):
    repo.prs(pull(ticket, state="MERGED", isDraft=False, mergeCommit={"oid": "5" * 40}))
    return ticket


def test_cleanup_lists_first_and_removes_only_when_told(repo, merged):
    (merged / "node_modules").mkdir()
    (merged / "node_modules" / "a.js").write_text("x")
    code, out = repo.run("cleanup")
    assert code == 0
    assert "stockpot-f05" in out and merged.exists()
    head = git(merged, "rev-parse", "HEAD")
    code, out = repo.run("cleanup", "--apply")
    assert code == 0, out
    assert not merged.exists()
    assert git(repo.root, "rev-parse", "claude/stockpot-f05") == head


@pytest.mark.parametrize(
    ("name", "said"),
    [("notes.txt", "notes.txt"), ("household.db", "household.db")],
)
def test_cleanup_keeps_files_git_does_not_have(repo, merged, name, said):
    (merged / name).write_text("mine")
    _, out = repo.run("cleanup", "--apply")
    assert (merged / name).read_text() == "mine"
    assert said in out


def test_cleanup_keeps_commits_the_pr_does_not_have(repo, merged):
    repo.commit(merged, "Later idea", {"idea.txt": "x"})
    _, out = repo.run("cleanup", "--apply")
    assert merged.exists()
    assert "1 commit" in out


def test_cleanup_keeps_a_locked_or_busy_worktree(repo, merged):
    with subprocess.Popen(["sleep", "60"], cwd=merged) as busy:
        _, out = repo.run("cleanup", "--apply")
        busy.kill()
    assert merged.exists()
    assert "in use" in out
    git(repo.root, "worktree", "lock", str(merged))
    _, out = repo.run("cleanup", "--apply")
    assert merged.exists()
    assert "locked" in out


def test_cleanup_keeps_unmerged_and_current_worktrees(repo, ticket):
    repo.run("cleanup", "--apply")
    assert ticket.exists()
    repo.prs(pull(ticket, state="MERGED"), pull(ticket, number=6))
    repo.run("cleanup", "--apply")
    assert ticket.exists()
    repo.prs(pull(ticket, state="MERGED"))
    repo.run("cleanup", "--apply", cwd=ticket)
    assert ticket.exists()


def test_cleanup_removes_only_named_worktrees(repo, merged):
    code, _ = repo.run("cleanup", "--apply", "stockpot-p01")
    assert code == 2
    assert merged.exists()
    code, _ = repo.run("cleanup", "--apply", "stockpot-f05")
    assert code == 0
    assert not merged.exists()


def test_cleanup_saves_review_records(repo, merged):
    folder = Path(git(merged, "rev-parse", "--absolute-git-dir")) / "stockpot"
    folder.mkdir()
    (folder / "spec-1.json").write_text("{}")
    code, _ = repo.run("cleanup", "--apply")
    assert code == 0
    assert not merged.exists()
    saved = repo.root / ".git/stockpot-reviews/stockpot-f05/spec-1.json"
    assert saved.read_text() == "{}"
