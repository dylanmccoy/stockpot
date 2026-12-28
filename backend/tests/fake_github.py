"""A stand-in for GitHub: one public repository with its runs, checks and artifacts, on a port of this PC."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
from threading import Thread
from urllib.parse import parse_qs, urlsplit

CI, CHECKS, SYNC = (f".github/workflows/{name}.yml" for name in ("ci", "checks", "ticket-sync"))
NAME = "/someone/kitchen"
OURS, FORK = 1, 2


class FakeGitHub:
    def __init__(self, folder, checkout):
        self.repository, self.checkout = folder / NAME[1:], checkout
        self.repository.parent.mkdir(parents=True)
        self._git("init", "-q", "--bare", "-b", "main", self.repository, cwd=folder)
        self.runs, self.checks, self.marks, self.requests = [], {}, {}, []
        self.answers, self.limit, self.cuts_off, self.wants_login = True, None, False, False

        class Handler(SimpleHTTPRequestHandler):
            def __init__(handler, *arguments):
                super().__init__(*arguments, directory=str(folder))

            def do_GET(handler):
                self.requests.append((handler.path, dict(handler.headers)))
                if not self.answers:
                    handler.send_error(503)
                elif self.wants_login:
                    handler.send_response(401)
                    handler.send_header("WWW-Authenticate", "Basic")
                    handler.end_headers()
                elif handler.path.startswith("/api/v3/repos" + NAME):
                    self._tell(handler)
                else:  # Git reads a folder of files.
                    super().do_GET()

            def log_message(handler, *_):
                pass
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}{NAME}"
        Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def _git(self, *arguments, cwd=None):
        return subprocess.run(["git", *map(str, arguments)], cwd=cwd or self.repository, check=True,
                              capture_output=True, text=True).stdout.strip()

    # --- What happens on GitHub -------------------------------------------------

    def push(self, commit, ci="success", checks="success", mark=OURS, others=()):
        """Main moves to this commit. A run is `None` if it never started, or else how it ended. `unfinished` runs."""
        self._git("fetch", "-q", self.checkout.path, f"+{commit}:refs/heads/main")
        self._git("update-server-info")
        for path, ended in ((CI, ci), (CHECKS, checks), *others):
            if ended:
                self.run(commit, path, ended)
        if mark:
            self.mark(commit, mark)
        return commit

    def run(self, commit, path, ended):
        name = Path(path).stem
        state = {"name": name, "status": "in_progress", "conclusion": None} if ended == "unfinished" else {
            "name": name, "status": "completed", "conclusion": ended}
        self.runs.insert(0, {"head_sha": commit, "path": path, "event": "push", "head_branch": "main", **state})
        self.checks.setdefault(commit, []).append(state)

    def key(self):
        """Of the commit that was pushed last, from the real script."""
        return subprocess.run(["bash", self.checkout.path / ".github/code-key.sh"], check=True,
                              cwd=self.repository, capture_output=True, text=True).stdout.strip()

    def mark(self, commit, repository=OURS, expired=False):
        name = f"tested-{self.key()}"
        self.marks[name] = [{"name": name, "expired": expired,
                             "workflow_run": {"id": 5, "repository_id": OURS, "head_repository_id": repository}}]

    # --- What it says ------------------------------------------------------------

    def _tell(self, handler):
        address = urlsplit(handler.path)
        asked = {name: value[0] for name, value in parse_qs(address.query).items()}
        what = address.path.removeprefix("/api/v3/repos" + NAME + "/")
        if what == "actions/runs":
            wanted, rows = "workflow_runs", self.runs if (asked["branch"], asked["event"]) == ("main", "push") else []
        elif what == "actions/artifacts":
            wanted, rows = "artifacts", self.marks.get(asked["name"], [])
        elif what.endswith("/check-runs"):
            wanted, rows = "check_runs", self.checks.get(what.split("/")[1], [])
        else:
            return handler.send_error(404)
        if self.limit is not None:
            self.limit -= 1
            if self.limit < 0:
                return handler.send_error(403)
        size, page = int(asked["per_page"]), int(asked["page"])
        body = json.dumps({"total_count": len(rows), wanted: rows[(page - 1) * size:page * size]}).encode()
        handler.send_response(200)
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body[:20] if self.cuts_off else body)
