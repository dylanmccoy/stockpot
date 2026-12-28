"""Reads that judge recipes against stock, one at a time.

Such a read takes thousands of rows, and Python hands its one interpreter over at each of them. A few at
once spend nearly all of their time on that: eight took twelve times as long as they take one after another.
"""
from time import perf_counter

from anyio import CapacityLimiter, to_thread
from anyio.lowlevel import RunVar

from platform_app.database import read_transaction

_turn: RunVar[CapacityLimiter] = RunVar("reads that judge recipes")
_every_recipe: RunVar[CapacityLimiter] = RunVar("reads that judge every recipe")
PIECE = 0.15  # seconds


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
    work = await read_in_turn(engine, begin)

    def piece():
        end = perf_counter() + PIECE
        while perf_counter() < end:
            try:
                next(work)
            except StopIteration as done:
                return True, done.value
        return False, None

    try:
        finished, value = False, None
        while not finished:
            finished, value = await to_thread.run_sync(piece, limiter=_only_one(_turn))
        return value
    finally:
        work.close()


async def read_every_recipe(engine, begin):
    """`read_in_pieces` for what judges all recipes. The next one starts after this and finds what it kept."""
    async with _only_one(_every_recipe):
        return await read_in_pieces(engine, begin)


def _only_one(line):
    """The limiter of this event loop for a line that one read at a time gets through."""
    try:
        return line.get()
    except LookupError:
        limiter = CapacityLimiter(1)
        line.set(limiter)
        return limiter
