"""Whether two releases read the same from one database. Each release says itself what it reads: `admin readings`."""
from contextlib import closing
import sqlite3

from platform_deploy.problems import DONE, Problem
from platform_deploy.releases import admin


def snapshot(database, copy):
    """A whole copy of a database that is in use."""
    with (closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True, timeout=30)) as source,
          closing(sqlite3.connect(copy)) as target):
        source.backup(target)
    copy.chmod(0o600)


def readings(installation, hold, release, copy):
    """What a release reads from this copy, by part, version of the part and household. None if it cannot read it."""
    code, lines = admin(installation, release, "readings", "--database", copy, locks=hold.files)
    if code >= 128:
        raise Problem(f"release {release} was ended by signal {code - 128} while it read")
    return lines if code == DONE else None


def known(installation, hold, release, copy):
    """What the release that works reads."""
    found = readings(installation, hold, release, copy)
    if not found:
        raise Problem(f"release {release} could not read a copy of the database, so there is nothing to compare with")
    return found


def difference(before, after):
    """What the new release reads wrongly, or None. It names parts, never a record or a household."""
    if after is None:
        return "it cannot read what is recorded"
    both = _parts(before) & _parts(after)
    if not both:
        return "it reads nothing that can be compared"
    wrong = {_part(name).split("/")[0] for name in before.keys() | after.keys()
             if _part(name) in both and before.get(name) != after.get(name)}
    return f"it reads something else than the release before: {', '.join(sorted(wrong))}" if wrong else None


def _part(name):
    """The part and its version, such as `stock/1`. The household follows."""
    return name.rpartition("/")[0]


def _parts(found):
    """A part of another version says something else, so only those that both releases know are compared."""
    return {_part(name) for name in found}
