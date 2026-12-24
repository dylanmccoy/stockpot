"""Threads of the web process for work that no request waits for.

They run only while there is work, so an app without any has none. Tests enter the lifespan of one app several
times at once, so starting is counted.
"""
from threading import Condition, Thread

from platform_app.worker_log import log_failure

RETRY_SECONDS = 1.0  # after an error, such as a locked database
SHORTEST_WAIT = 0.05


class Threads:
    """`work()` does one piece of work and returns whether there was any. `next_at()` says when there can be more, or
    None when all is done. Both must allow several threads and processes at once."""

    def __init__(self, work, next_at, clock, size):
        self.size = size  # a test that runs `work` by itself sets 0
        self._work, self._next_at, self._clock = work, next_at, clock
        self._changed = Condition()
        self._users = self._running = self._calls = 0

    def start(self):
        """Take up what an earlier process left."""
        with self._changed:
            self._users += 1
        if self._look() is not None:
            self.wake()

    def stop(self):
        """Take no more work. Does not wait for what is running, which a killed process would lose too."""
        with self._changed:
            self._users -= 1
            self._changed.notify_all()

    def wake(self):
        """Call after committing new work."""
        with self._changed:
            if not self._users:
                return
            self._calls += 1
            self._changed.notify_all()
            while self._running < self.size:
                self._running += 1
                Thread(target=self._run, name="stockpot-background", daemon=True).start()

    def _look(self):
        try:
            return self._next_at()
        except Exception:
            log_failure("Could not look for background work")
            return self._clock() + RETRY_SECONDS

    def _step(self):
        """Work once. Returns how long to wait before the next, or None when all is done."""
        try:
            if self._work():
                return 0
        except Exception:
            log_failure("Background work failed")
            return RETRY_SECONDS
        at = self._look()
        return None if at is None else max(at - self._clock(), SHORTEST_WAIT)

    def _run(self):
        while True:
            with self._changed:
                calls = self._calls
                if not self._users:
                    self._running -= 1
                    return
            seconds = self._step()
            with self._changed:
                if calls != self._calls:
                    continue  # There is new work, which `_step` may have looked for too early.
                if seconds is None or not self._users:
                    self._running -= 1
                    return
                if seconds:
                    self._changed.wait(seconds)
