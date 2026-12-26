"""Reads that judge recipes against stock, one at a time.

Such a read takes thousands of rows, and Python hands its one interpreter over at each of them. A few at
once spend nearly all of their time on that: eight took twelve times as long as they take one after another.
"""
from anyio import CapacityLimiter, to_thread
from anyio.lowlevel import RunVar

from platform_app.database import read_transaction

_turn: RunVar[CapacityLimiter] = RunVar("reads that judge recipes")


async def read_in_turn(engine, read):
    """What `read(connection)` gives from one snapshot, once the reads that came before it are done.

    The turn comes first and the snapshot after it. A read that waits holds no thread, connection or lock, so
    nothing else waits for it. The turn ends with the read, also when that fails.

    Await it only when nothing is held, so after a write has committed. Within `read` the turn is there already.
    """
    try:
        turn = _turn.get()
    except LookupError:
        turn = CapacityLimiter(1)
        _turn.set(turn)

    def snapshot():
        with read_transaction(engine) as connection:
            return read(connection)

    return await to_thread.run_sync(snapshot, limiter=turn)
