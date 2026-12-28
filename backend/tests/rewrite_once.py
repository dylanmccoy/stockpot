"""Rewrite the asserts of all test files once, before the workers of a run start.

On a fresh checkout nothing is cached yet, so every worker rewrote every file, all at the same time. That was
about half of the minute before the first test in CI. Now each worker finds the files that pytest itself would
have written. A file that is up to date is only read.
"""
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import suppress
import importlib.util
import multiprocessing
import os
from pathlib import Path
import sys

from _pytest.assertion import rewrite

_hook = None


def _without_running(path):
    """What pytest does on the import of a test file, except for running it."""
    rewrite.exec = lambda *_: None  # Only in this process, which ends after this.
    spec = importlib.util.spec_from_file_location("tests." + path.stem, path, loader=_hook)
    with suppress(Exception):  # Such as a syntax error. The workers come across it too, and report it as always.
        _hook.exec_module(importlib.util.module_from_spec(spec))


def files(config):
    """The test files of a run over whole folders. A run of single files has little to gain."""
    folders = [config.invocation_params.dir / name for name in config.args]
    return sorted(path for folder in folders if folder.is_dir() for path in folder.glob("test_*.py"))


def rewrite_once(config):
    global _hook
    _hook = next((hook for hook in sys.meta_path if isinstance(hook, rewrite.AssertionRewritingHook)), None)
    found = files(config)
    if not _hook or not found or sys.dont_write_bytecode:
        return
    # Forked, so that each process has this run's hook. If one is killed, the workers do what is left.
    fork = multiprocessing.get_context("fork")
    with suppress(BrokenProcessPool), ProcessPoolExecutor(min(8, os.cpu_count() or 1), mp_context=fork) as pool:
        list(pool.map(_without_running, found, chunksize=4))
