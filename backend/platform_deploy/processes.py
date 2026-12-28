"""Starts, finds and ends the processes of one installation.

Each carries the installation's folder and its own role in its environment. Nothing is signalled without them.
"""
from datetime import datetime, timedelta
from functools import cache
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

GUARD = Path(__file__).with_name("guard.py")
PLACE, ROLE = "STOCKPOT_INSTALLATION", "STOCKPOT_ROLE"
PATIENCE = 25  # More than a guard gives its program.
LAST_PATIENCE = 5


@cache
def boot():
    return Path("/proc/sys/kernel/random/boot_id").read_text(encoding="utf-8").strip()


def linux_started():
    seconds = float(Path("/proc/uptime").read_text(encoding="utf-8").split()[0])
    return (datetime.now().astimezone() - timedelta(seconds=seconds)).isoformat(timespec="seconds")


def start(home, role, command, *, folder, environment, log=None, capture=False, locks=()):
    """Start a program under a guard, which ends with it. The guard keeps the given locks until then."""
    return subprocess.Popen(
        [sys.executable, "-I", str(GUARD), str(os.getpid()), *map(str, command)], cwd=folder,
        env={**environment, PLACE: str(home), ROLE: role}, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE if capture else log or sys.stderr, stderr=log, pass_fds=locks)


def start_alone(home, role, command, *, environment, log):
    """Start a program that goes on when this one ends. `end` finds it by its role."""
    return subprocess.Popen([*map(str, command)], cwd="/", env={**environment, PLACE: str(home), ROLE: role},
                            stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)


def _environment(pid):
    try:
        entries = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
    except OSError:  # It ended, or is not ours to read.
        return {}
    return dict(entry.split(b"=", 1) for entry in entries if b"=" in entry)


def is_ours(pid, home, roles):
    found = _environment(pid)
    return found.get(PLACE.encode()) == os.fsencode(home) and found.get(ROLE.encode(), b"").decode() in roles


def running(home, *roles):
    """The processes with one of these roles, guards included."""
    return [int(entry) for entry in os.listdir("/proc") if entry.isdigit() and is_ours(entry, home, roles)]


def memory(home, role):
    """The bytes that the processes with this role use, with what they share counted once."""
    total = 0
    for pid in running(home, role):
        try:
            lines = Path(f"/proc/{pid}/smaps_rollup").read_text(encoding="utf-8").splitlines()
        except OSError:  # It ended.
            continue
        total += sum(int(line.split()[1]) * 1024 for line in lines if line.startswith("Pss:"))
    return total


def _send(pid, signum, home, roles):
    try:
        handle = os.pidfd_open(pid)
    except ProcessLookupError:
        return
    try:
        if is_ours(pid, home, roles):  # Checked after opening, so the number cannot have changed hands.
            signal.pidfd_send_signal(handle, signum)
    except ProcessLookupError:
        pass
    finally:
        os.close(handle)


def _is_guard(pid):
    try:
        return os.fsencode(GUARD.name) in Path(f"/proc/{pid}/cmdline").read_bytes()
    except OSError:
        return False


def end(home, roles):
    """End every process with one of these roles. Guards end their own, and what lost its guard is ended here."""
    found = running(home, *roles)
    guards = [pid for pid in found if _is_guard(pid)]
    for pid in guards or found:
        _send(pid, signal.SIGTERM, home, roles)
    deadline = time.monotonic() + PATIENCE
    while (left := running(home, *roles)) and time.monotonic() < deadline:
        if guards and not any(_is_guard(pid) for pid in left):
            guards = []
            for pid in left:
                _send(pid, signal.SIGTERM, home, roles)
        time.sleep(0.05)
    deadline = time.monotonic() + LAST_PATIENCE
    while (left := running(home, *roles)) and time.monotonic() < deadline:
        for pid in left:
            _send(pid, signal.SIGKILL, home, roles)
        time.sleep(0.05)
    if left:
        raise RuntimeError(f"processes {left} did not end")


def listeners(port):
    """The addresses and socket numbers that listen on this port, in this Linux."""
    found = []
    for table in ("tcp", "tcp6"):
        try:
            lines = Path(f"/proc/net/{table}").read_text(encoding="utf-8").splitlines()[1:]
        except FileNotFoundError:
            continue
        for fields in map(str.split, lines):
            address, _, number = fields[1].partition(":")
            if fields[3] == "0A" and int(number, 16) == port:
                found.append((address, fields[9]))
    return found


def listens(home, role, port):
    """Whether a process with this role, and nobody else, listens on the port."""
    sockets = {f"socket:[{number}]" for _, number in listeners(port)}
    ours = set()
    for pid in running(home, role):
        try:
            handles = list(Path(f"/proc/{pid}/fd").iterdir())
        except OSError:
            continue
        for handle in handles:
            try:
                ours.add(os.readlink(handle))
            except OSError:
                continue
    return bool(sockets) and sockets <= ours
