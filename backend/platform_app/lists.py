"""Replies for lists the server cuts short."""


def capped(name, rows, limit):
    """The first `limit` rows under their name, and whether more exist. Read one row past the limit."""
    return {name: rows[:limit], f"{name}_truncated": len(rows) > limit}
