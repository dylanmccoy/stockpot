"""Runs one program and ends all that it started: when it exits, on a signal, or when whoever started this is gone.

    python3 -I guard.py <pid of the starter> <command> …

A signal that Linux sends for a dead parent reaches only its direct child, so that child is this program. Processes
that lose their own parent come to it as well. It keeps every lock file it was given until all of them have ended.
Exits like the program, or with 128 plus the number of the signal that ended it.
"""
import ctypes
import os
import signal
import sys
import time

PR_SET_PDEATHSIG, PR_SET_CHILD_SUBREAPER = 1, 36
STOPS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)
WAKES = {*STOPS, signal.SIGCHLD}
PATIENCE = 15  # One call to the local queue can take 10 s.
LAST_PATIENCE = 5


def tie_to_parent(parent):
    """Get SIGTERM when the parent ends. False when it is gone already."""
    ctypes.CDLL(None, use_errno=True).prctl(PR_SET_PDEATHSIG, signal.SIGTERM)
    return os.getppid() == parent


def children():
    found = []
    for entry in os.listdir("/proc"):
        if entry.isdigit():
            try:
                with open(f"/proc/{entry}/stat", "rb") as file:
                    stat = file.read()
            except OSError:
                continue
            if int(stat[stat.rindex(b")") + 2:].split()[1]) == os.getpid():
                found.append(int(entry))
    return found


def send(pid, signum):
    try:
        os.kill(pid, signum)
    except ProcessLookupError:
        pass


class Program:
    def __init__(self, command, mask):
        self.pid = os.posix_spawnp(command[0], command, os.environ, setpgroup=0, setsigmask=mask)
        self.status = None

    def reap(self):
        """Collect all that has ended. False when nothing is left."""
        while True:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                return False
            if not pid:
                return True
            if pid == self.pid:
                self.status = os.waitstatus_to_exitcode(status)

    def wait(self, done, seconds):
        deadline = time.monotonic() + seconds
        while (some := self.reap()) and not done() and (left := deadline - time.monotonic()) > 0:
            signal.sigtimedwait(WAKES, min(left, 0.5))
        return not some or done()


def main():
    parent, *command = sys.argv[1:]
    os.dup2(os.open(os.devnull, os.O_RDONLY), 0)
    for entry in os.listdir("/proc/self/fd"):
        if int(entry) > 2:
            try:
                os.set_inheritable(int(entry), False)
            except OSError:
                pass  # The one that listed the folder.
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, WAKES)
    if not tie_to_parent(int(parent)):
        return 128 + signal.SIGTERM
    ctypes.CDLL(None).prctl(PR_SET_CHILD_SUBREAPER, 1)
    try:
        program = Program(command, mask)
    except OSError as exc:
        print(f"cannot start {command[0]}: {exc.strerror}", file=sys.stderr)
        return 127
    while program.reap() and program.status is None:
        if signal.sigwait(WAKES) in STOPS:
            # The program alone, because it stops what it started. A worker stops its child.
            send(program.pid, signal.SIGTERM)
            program.wait(lambda: program.status is not None, PATIENCE)
            break
    for signum in (signal.SIGTERM, signal.SIGKILL):
        for pid in children():
            send(pid, signum)
        if program.wait(lambda: False, LAST_PATIENCE):
            break
    while program.reap():  # Killed ones can leave others behind.
        for pid in children():
            send(pid, signal.SIGKILL)
        time.sleep(0.05)
    status = program.status if program.status is not None else -signal.SIGKILL
    return status if status >= 0 else 128 - status


if __name__ == "__main__":
    raise SystemExit(main())
