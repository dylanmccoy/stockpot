"""Reads that judge recipes against stock, and the cards of all recipes, one at a time.

Such a read takes thousands of rows, and Python hands its one interpreter over at each of them. A few at
once spend nearly all of their time on that: eight took twelve times as long as they take one after another.
"""
from contextlib import nullcontext
import sys
from time import perf_counter

from anyio import CapacityLimiter, to_thread
from anyio.lowlevel import RunVar

from platform_app.database import read_transaction

_turn: RunVar[CapacityLimiter] = RunVar("reads that judge recipes")
_pieces: RunVar[CapacityLimiter] = RunVar("reads that are worked out in pieces")
_every_recipe: RunVar[CapacityLimiter] = RunVar("reads that judge every recipe")
PIECE = 0.15  # seconds
# How long a thread waits for the interpreter while a piece keeps it busy, in seconds. A save asks for it back about a
# thousand times, once for each row or statement. With Python's own 0.005 that took it up to six seconds.
HANDOVER = 0.0002


async def read_in_turn(engine, read):
    """What `read(connection)` gives from one snapshot, once the reads that came before it are done.

    The turn comes first and the snapshot after it. A read that waits holds no thread, connection or lock, so
    nothing else waits for it. The turn ends with the read, also when that fails.

    Await it only when nothing is held, so after a write has committed. Within `read` the turn is there already.
    """
    def snapshot():
        with read_transaction(engine) as connection:
            return read(connection)

    return await to_thread.run_sync(snapshot, limiter=_only_one(_turn))


async def read_in_pieces(engine, begin):
    """What the generator of `begin(connection)` returns, worked out in turns of about `PIECE`.

    `begin` reads all that it needs from one snapshot. The generator has no database, and steps often. So a save never
    waits for it, and any other read gets its turn after the piece at hand.
    """
    async with _only_one(_pieces):
        return await _work_out(engine, begin, nullcontext())


async def read_every_recipe(engine, begin):
    """`read_in_pieces` for what judges all recipes. The next one starts after this and finds what it kept.

    It takes long, so it lets every `read_in_pieces` that comes meanwhile go first.
    """
    async with _only_one(_every_recipe):
        return await _work_out(engine, begin, _only_one(_pieces))


async def _work_out(engine, begin, each):
    """Do the work of `read_in_pieces`, within `each` for every piece."""
    work = await read_in_turn(engine, begin)

    def piece():
        end, usual = perf_counter() + PIECE, sys.getswitchinterval()
        sys.setswitchinterval(HANDOVER)
        try:
            while perf_counter() < end:
                try:
                    next(work)
                except StopIteration as done:
                    return True, done.value
            return False, None
        finally:
            sys.setswitchinterval(usual)

    try:
        finished, value = False, None
        while not finished:
            async with each:
                finished, value = await to_thread.run_sync(piece, limiter=_only_one(_turn))
        return value
    finally:
        work.close()


def _only_one(line):
    """The limiter of this event loop for a line that one read at a time gets through."""
    try:
        return line.get()
    except LookupError:
        limiter = CapacityLimiter(1)
        line.set(limiter)
        return limiter
