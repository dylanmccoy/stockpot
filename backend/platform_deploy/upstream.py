"""Main on GitHub: which commit a night may install. It has a checkout of its own and never uses a login.

A commit is green when every run and every check of it ended well, `checks.yml` is among the runs, and CI proved its
code. A commit that changes only docs starts no `ci.yml`, so it takes the run of the code that it stands on. CI also
skips the suites for code that a pull request passed. The mark that `ci.yml` leaves then proves that they ran.
"""
from dataclasses import dataclass, field
import http.client
import json
from pathlib import Path
import shutil
import subprocess
import urllib.error
import urllib.parse
import urllib.request

from platform_deploy import processes
from platform_deploy.problems import Problem
from platform_deploy.releases import code_key
from platform_deploy.settings import clean_environment

CI, CHECKS = ".github/workflows/ci.yml", ".github/workflows/checks.yml"
KEY_RULE = ".github/code-key.sh"
VERSIONS = "backend/platform_app/schema_versions"
FINE = frozenset({"success", "skipped", "neutral"})  # For one check. A run has to be a success.
PER_PAGE, MOST_PAGES = 100, 10
MOST_ASKED = 12  # Commits that a look asks about. Without a login GitHub answers 60 requests in an hour.
SECONDS = 30
MAIN, OURS = "refs/heads/main", "refs/upstream/main"
# A repository that moved is another one until a person says so.
NO_LOGIN = ("-c", "credential.helper=", "-c", "http.followRedirects=false")
FETCH_SECONDS = 900


class NoAnswer(Problem):
    """GitHub does not answer, or says something that cannot be read."""


class Damaged(Problem):
    """The checkout cannot be used."""


class _NotGreen(Exception):
    def __init__(self, outcome, reason):
        super().__init__(reason)
        self.outcome = outcome


@dataclass
class Choice:
    """What a night does: the commit to install, or why there is none. `waits` changes the database version."""
    commit: str | None = None
    outcome: str = ""
    reason: str = ""
    waits: dict | None = None


@dataclass
class Upstream:
    source: str
    folder: Path
    home: Path  # Of the installation, for the processes that this starts.
    marks: list[str] = field(default_factory=list)  # Code keys whose mark was seen. GitHub deletes one after a week.
    keys: dict[str, str] = field(default_factory=dict)  # By commit. Main need not contain one that failed.

    # --- Git ------------------------------------------------------------------

    def _environment(self):
        """Without the user's own Git, whose settings and `.netrc` can hold a login."""
        home = self.folder.with_name("git-home")
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        return clean_environment(HOME=str(home), GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null",
                                 GIT_TERMINAL_PROMPT="0")

    def _git(self, *arguments, wrong=Damaged):
        done = subprocess.run(["git", "-C", str(self.folder), *arguments], env=self._environment(),
                              capture_output=True, text=True)
        if done.returncode:
            raise wrong(f"git {arguments[0]} failed: {done.stderr.strip()[-300:]}")
        return done.stdout

    def _far(self, *arguments):
        """A Git command that asks GitHub. It ends with this process, and after a while in any case."""
        process = processes.start(self.home, "night-task", [
            "git", *NO_LOGIN, "-C", self.folder, *arguments],
            folder="/", environment=self._environment())
        try:
            return process.wait(FETCH_SECONDS) == 0
        except subprocess.TimeoutExpired:
            return False
        finally:
            process.terminate()
            process.wait()

    def fetch(self):
        """Bring main into the checkout. One that is damaged is made again."""
        if self._is_whole() and self._fetch():
            return
        if self.folder.exists():
            if not self._answers():
                raise NoAnswer(f"{self.source} does not answer")
            shutil.rmtree(self.folder)
        self._make()
        if not self._fetch():
            raise NoAnswer(f"{self.source} does not answer")

    def _is_whole(self):
        if not (self.folder / ".git").is_dir():
            return False
        try:
            top = self._git("rev-parse", "--show-toplevel").strip()
            self._git("fsck", "--no-dangling", "--no-progress")  # A power cut can leave an empty object. It takes a second.
            return top == str(self.folder.resolve())
        except Damaged:
            return False

    def _make(self):
        self.folder.mkdir(mode=0o700, parents=True)
        self._git("init", "-q", "-b", "unused")

    def _fetch(self):
        return self._far("fetch", "-q", "--no-tags", "--no-write-fetch-head", self.source,
                         f"+{MAIN}:{OURS}")

    def _answers(self):
        """Whether GitHub has main, whatever state the checkout is in."""
        process = processes.start(self.home, "night-task",
                                  ["git", *NO_LOGIN, "ls-remote", "-q", self.source, MAIN],
                                  folder="/", environment=self._environment(), capture=True)
        try:
            said, _ = process.communicate(timeout=SECONDS * 2)
        except subprocess.TimeoutExpired:
            return False
        finally:
            process.terminate()
            process.wait()
        return MAIN.encode() in (said or b"")

    def check_out(self, commit):
        """Leave the files of this commit and nothing else. A damaged checkout shows here, and is made again."""
        try:
            self._check_out(commit)
        except Damaged:
            shutil.rmtree(self.folder)
            self.fetch()
            self._check_out(commit)

    def _check_out(self, commit):
        self._git("checkout", "-q", "--force", "--detach", commit)
        self._git("clean", "-ffdxq")

    def _has(self, commit):
        try:
            self._git("cat-file", "-e", commit + "^{commit}")
        except Damaged:
            return False
        return True

    def contains(self, later, commit):
        try:
            self._git("merge-base", "--is-ancestor", commit, later)
        except Damaged:
            return False
        return True

    def _newer_than(self, commit):
        """The commits that main went through since this one, newest first, or None if main does not contain it."""
        if not self._has(commit):
            return None
        if not self.contains(OURS, commit):
            return None
        with_it = set(self._git("rev-list", "--ancestry-path", f"{commit}..{OURS}").split())
        # A merge also brings commits from before it, which lack the one in use.
        return [each for each in self._git("rev-list", "--first-parent", f"{commit}..{OURS}").split() if each in with_it]

    def went_back(self, commit, installed):
        """Whether main took back this commit, which came after the installed one: it was reverted or removed."""
        commits = self._newer_than(installed) or []
        return commit not in commits or self._was_undone(commits, commits.index(commit), installed)

    def _was_undone(self, commits, place, installed):
        """Whether main later went back to other code from before this commit. It cannot see a revert that brings more."""
        own = self.key(commits[place])
        before = {self.key(each) for each in [*commits[place + 1:], installed]} - {own}
        return any(self.key(each) in before for each in commits[:place])

    def key(self, commit):
        if commit not in self.keys:
            self.keys[commit] = code_key(self._git("ls-tree", "-r", "--full-tree", commit))
        return self.keys[commit]

    def _blob(self, commit, path):
        return self._git("ls-tree", "--full-tree", commit, "--", path).strip()

    def version(self, commit):
        """The number of the database version of this commit and what identifies it."""
        names = self._git("ls-tree", "--full-tree", "--name-only", commit, "--", VERSIONS + "/").split()
        newest = max(name for name in names if name.endswith(".json"))
        return int(newest.rpartition("/")[2].removesuffix(".json")), json.loads(self._git("show", f"{commit}:{newest}"))["identity"]

    # --- GitHub ----------------------------------------------------------------

    def _ask(self, path, **query):
        """One read of the API. Nothing is sent but the name of the repository and what is asked for."""
        address = urllib.parse.urlsplit(self.source)
        api = "https://api.github.com" if address.hostname == "github.com" else f"{address.scheme}://{address.netloc}/api/v3"
        request = urllib.request.Request(f"{api}/repos{address.path}/{path}?{urllib.parse.urlencode(query)}",
                                         headers={"Accept": "application/vnd.github+json"})
        try:
            with urllib.request.build_opener(_NoRedirect()).open(request, timeout=SECONDS) as answer:
                return json.load(answer)
        except (OSError, ValueError, http.client.HTTPException) as exc:
            said = exc.code if isinstance(exc, urllib.error.HTTPError) else type(exc).__name__
            raise NoAnswer(f"GitHub gives no answer to go by ({said})") from None

    def _pages(self, path, wanted, **query):
        for page in range(1, MOST_PAGES + 1):
            found = self._ask(path, per_page=PER_PAGE, page=page, **query)
            try:
                yield (rows := found[wanted])
            except (KeyError, TypeError):
                raise NoAnswer("GitHub gives an answer that cannot be read") from None
            if len(rows) < PER_PAGE:
                return

    def _runs(self, commits):
        """The runs that pushes to main started, by commit."""
        found = {}
        for rows in self._pages("actions/runs", "workflow_runs", branch="main", event="push"):
            for run in rows:
                found.setdefault(run["head_sha"], []).append(run)
            if not commits & {run["head_sha"] for run in rows}:
                break  # They come newest first, so the rest is older too.
        return found

    # --- The choice -------------------------------------------------------------

    def choose(self, installed, refused):
        """The newest green commit after the installed one with other code and the same database version."""
        commits = self._newer_than(installed)
        if commits is None:
            return Choice(outcome="elsewhere", reason=f"main does not contain the release in use, {installed}")
        try:
            return self._choose(commits, installed, refused)
        except (KeyError, TypeError, AttributeError, ValueError) as exc:
            raise NoAnswer(f"GitHub gives an answer that cannot be read ({type(exc).__name__})") from None

    def _choose(self, commits, installed, refused):
        ours = self.key(installed)
        if not any(self.key(commit) != ours for commit in commits):
            return Choice(outcome="nothing_new", reason="main has no newer code")
        bad = self._failed(refused)
        runs = self._runs(set(commits))
        first_problem, waits = None, None
        before, asked = self.version(installed), 0
        for place, commit in enumerate(commits):
            if self.key(commit) == ours:  # What came between was taken back, whatever CI says by now.
                break
            if self._was_undone(commits, place, installed):
                continue
            number, identity = self.version(commit)
            if waits and identity != before[1]:
                continue  # One that waits is enough to name, and each question counts.
            try:
                self._check_runs(commit, commits[place:], runs, installed)
                if (same := bad.get(self.key(commit))) is not None:
                    return Choice(outcome="failed", waits=waits, reason=f"commit {commit} is not tried again: {refused[same]}")
                asked += 1
                if asked > MOST_ASKED:
                    break
                self._check_the_rest(commit)
            except _NotGreen as exc:
                first_problem = first_problem or (commit, exc)
                continue
            if identity == before[1]:
                return Choice(commit=commit, waits=waits)
            waits = {"commit": commit, "version": number, "from": before[0], "changes_database": True}
        if waits:
            return Choice(outcome="waits", waits=waits, reason=f"commit {waits['commit']} changes the database version")
        if first_problem:
            commit, problem = first_problem
            return Choice(outcome=problem.outcome, reason=f"commit {commit}: {problem}")
        return Choice(outcome="nothing_new", reason="main has no newer code")

    def _failed(self, refused):
        """Each code that no night tries again, with its commit."""
        return {self.key(commit): commit for commit in refused if commit in self.keys or self._has(commit)}

    def failed_code(self, refused, commit):
        return self.key(commit) in self._failed(refused)

    def _check_runs(self, commit, older, runs, installed):
        """Whether this commit can be green, by what is known already. Raises why not."""
        own = runs.get(commit, [])
        _all_ended_well(own)
        if CHECKS not in {run["path"] for run in own}:
            raise _NotGreen("not_green", "its checks did not run")
        self._look_for_ci(commit, older, runs)
        if self._blob(commit, KEY_RULE) != self._blob(installed, KEY_RULE):
            raise _NotGreen("other_rule", f"it changes {KEY_RULE}, so this release cannot tell which code CI tested. "
                                         "Update by hand once")

    def _check_the_rest(self, commit):
        """What GitHub has to be asked about each commit."""
        if not self._is_marked(self.key(commit)):
            raise _NotGreen("no_mark", "nothing proves that CI tested its code. A mark lasts a week")
        for rows in self._pages(f"commits/{commit}/check-runs", "check_runs"):
            _all_ended_well(rows, FINE)

    def _look_for_ci(self, commit, older, runs):
        """The run of `ci.yml` for this code. It is of an earlier commit when only docs came after that."""
        for each in older:
            if self.key(each) != self.key(commit):
                break
            if found := [run for run in runs.get(each, []) if run["path"] == CI]:
                return _all_ended_well(found)
        raise _NotGreen("not_green", "CI never ran for its code")

    def _is_marked(self, key):
        """Whether CI left a mark that every suite passed for this code. A fork's run could claim anything."""
        if key in self.marks:
            return True
        for rows in self._pages("actions/artifacts", "artifacts", name=f"tested-{key}"):
            for mark in rows:
                run = mark["workflow_run"]
                if mark["name"] == f"tested-{key}" and mark["expired"] is False and run and (
                        run["head_repository_id"] == run["repository_id"]):
                    self.marks.append(key)
                    return True
        return False


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        """None makes it an error, as for Git above."""


def _all_ended_well(rows, fine=frozenset({"success"})):
    for row in rows:
        name = "".join(filter(str.isprintable, row["name"]))[:80]
        if row["status"] != "completed":
            raise _NotGreen("unfinished", f"“{name}” has not ended")
        if row["conclusion"] not in fine:
            raise _NotGreen("not_green", f"“{name}” ended as {row['conclusion']}")
