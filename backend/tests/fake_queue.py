"""A loopback stand-in for the local queue. It speaks the original broker contract.

`dedup=True` adds the upgraded broker's idempotency keys and cancel replies.
`health` adds its health report. `port` fixes the port, for a queue that other processes share.
"""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Lock, Thread


class FakeQueue:
    def __init__(self, dedup=False, port=0):
        self.dedup = dedup
        self.jobs = {}
        self.submissions = []
        self.requests = []
        self.lose_acknowledgement = False
        self.submit_status = None        # refuse every submission with an HTTP status
        self.poll_status = None          # force an HTTP status on every poll
        self.health = None               # (HTTP status, body) for GET /health. None is a queue without one
        self.location = None             # where a redirecting health report points
        self.on_submit = None            # called with each accepted body
        self.on_cancel = None            # called with a running job that is asked to stop
        self.gate = None                 # threading.Event that holds submit and poll
        self.entered = Event()
        self._lock = Lock()
        queue = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                if 300 <= status < 400:
                    self.send_header("Location", queue.location)
                self.end_headers()
                self.wfile.write(data)

            def hold(self):
                queue.entered.set()
                if queue.gate:
                    queue.gate.wait(10)

            def do_POST(self):
                queue.requests.append(("POST", self.path))
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                self.hold()
                if self.path != "/queue/submit":
                    return self.reply(404, {"error": "Not found"})
                if queue.submit_status:
                    return self.reply(queue.submit_status, {"error": "refused"})
                job, created = queue.accept(body)
                if queue.lose_acknowledgement:
                    self.close_connection = True
                    return None
                answer = {"job_id": job["id"], "status": job["status"]}
                if queue.dedup:
                    answer["deduplicated"] = not created
                return self.reply(202 if created else 200, answer)

            def do_GET(self):
                queue.requests.append(("GET", self.path))
                self.hold()
                if self.path == "/health" and queue.health:
                    return self.reply(*queue.health)
                if self.path == "/health":
                    return self.reply(404, {"error": "Not found"})
                if queue.poll_status:
                    return self.reply(queue.poll_status, {"error": "unavailable"})
                job = queue.jobs.get(self.path.removeprefix("/queue/jobs/"))
                if not job:
                    return self.reply(404, {"error": "Job not found"})
                return self.reply(200, {k: v for k, v in job.items() if k != "body"})

            def do_DELETE(self):
                queue.requests.append(("DELETE", self.path))
                job = queue.jobs.get(self.path.removeprefix("/queue/jobs/"))
                if job and job["status"] == "queued":
                    job["status"] = "cancelled"
                    return self.reply(200, {"cancelled": True, "job_id": job["id"]})
                if queue.on_cancel and job and job["status"] == "running":
                    queue.on_cancel(job)
                if queue.dedup and job:
                    return self.reply(200, {"cancelled": False, "status": job["status"], "job_id": job["id"]})
                return self.reply(404, {"cancelled": False})

        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        # shutdown() waits for the next poll, so the default 0.5 s would slow every test's teardown.
        Thread(target=self.server.serve_forever, args=(0.01,), daemon=True).start()

    def accept(self, body):
        with self._lock:
            key = body.get("idempotency_key")
            if self.dedup and key:
                for job in self.jobs.values():
                    if job["body"].get("idempotency_key") == key:
                        return job, False
            job = {"id": f"job-{len(self.jobs) + 1}", "status": "queued", "attempts": 0,
                   "error": None, "result": None, "body": body}
            self.jobs[job["id"]] = job
            self.submissions.append(body)
        if self.on_submit:
            self.on_submit(job)
        return job, True

    def job(self, number=-1):
        return list(self.jobs.values())[number]

    def complete(self, content, number=-1, **extra):
        job = self.job(number)
        text = content if isinstance(content, str) else json.dumps(content)
        job.update(status="completed", result={"choices": [{"message": {"content": text}}]}, **extra)

    def close(self):
        if self.gate:
            self.gate.set()
        self.server.shutdown()
        self.server.server_close()
