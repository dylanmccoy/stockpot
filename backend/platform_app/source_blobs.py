"""The bytes of saved sources, images and recipe pictures, stored once for each household and digest.

Only this module writes `source_blobs`. A record names its bytes by their digest. Remove the record first, then call
`release_bytes`, which keeps them while another record still names them.
"""

import zlib

from platform_app.database import one
from platform_app.persistence import execute


def keep_bytes(connection, household, digest, compressed, size):
    """Store household evidence once. A record naming the digest must commit with it."""
    execute(connection, "INSERT OR IGNORE INTO source_blobs VALUES (:household, :digest, :blob, :size)",
            household=household, digest=digest, blob=compressed, size=size)


def stored_bytes(connection, household, digest):
    row = one(connection, "SELECT compressed FROM source_blobs WHERE household_id = :household AND digest = :digest",
              household=household, digest=digest)
    return zlib.decompress(row["compressed"])


def release_bytes(connection, household, digest):
    """Delete bytes once no text source, image or recipe picture names them. Returns the remaining references."""
    remaining = one(connection, """SELECT
        (SELECT count(*) FROM import_sources WHERE household_id = :household AND digest = :digest)
        + (SELECT count(*) FROM image_sources WHERE household_id = :household AND digest = :digest)
        + (SELECT count(*) FROM recipe_pictures WHERE household_id = :household AND digest = :digest) AS n""",
        household=household, digest=digest)["n"]
    if not remaining:
        execute(connection, "DELETE FROM source_blobs WHERE household_id = :household AND digest = :digest",
                household=household, digest=digest)
    return remaining
