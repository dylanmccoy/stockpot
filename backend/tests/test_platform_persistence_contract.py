"""Restart, restore and purge, checked against every table the schema defines.

One file holds the effects of every retryable write, each in its own household. A new table
that no write fills fails here, so its restart, restore and purge cannot go untested.
"""
from contextlib import closing
import shutil
import sqlite3

import pytest

from tests import platform_fixtures as fixtures
from tests.test_platform_p07 import Remote
from tests.test_platform_write_contract import PROVIDER, SAMPLES, Kitchen
from tests.platform_fixtures import purge_preview

# Tables these writes leave empty, with the reason or the suite that proves them.
UNFILLED = {
    "purge_authorizations": "holds a row only inside the purge transaction",
    "owned_job_grants": "filled by the worker's owners, covered by P22A1a",
    "import_stage_grants": "needs a used-up import limit, covered by P07B",
    "learning_invalidations": "filled when learning evidence is deleted, covered by P25",
}


def dump(path):
    """Every row of every table."""
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as db:
        names = [name for name, in db.execute(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")]
        return {name: sorted(map(repr, db.execute(f'SELECT * FROM "{name}"'))) for name in names}


@pytest.fixture(scope="module")
def full(tmp_path_factory):
    path, tokens = tmp_path_factory.mktemp("full") / "platform.sqlite", []
    with pytest.MonkeyPatch.context() as patch, fixtures.installation(path, PROVIDER) as instance:
        for number, (route, build) in enumerate(SAMPLES.items()):
            remote = Remote()
            patch.setattr("platform_app.import_routes.fetch_public", remote.fetch)
            client = instance.register(f"cook-{number}")
            tokens.append(client.headers["Authorization"])
            values, body, _ = build(Kitchen(client, remote))
            method, url = route.split(" ")
            response = client.request(method, url.format(**values), json={"operation_id": "key", **body})
            assert response.is_success, (route, response.text)
    return path, tokens


def test_every_table_is_filled_or_explained(full):
    path, _ = full
    assert {name for name, rows in dump(path).items() if not rows} == UNFILLED.keys()


def test_restart_and_restore_keep_every_row(full, tmp_path):
    source, _ = full
    path, restored = tmp_path / "live" / "platform.sqlite", tmp_path / "restored.sqlite"
    path.parent.mkdir()
    shutil.copy(source, path)
    before = dump(path)
    with fixtures.installation(path, PROVIDER) as instance:
        assert instance.client().get("/api/recipes").status_code == 401
    assert dump(path) == before
    fixtures.restore_backup(path, restored)
    assert dump(restored) == {**before, "sessions": []}, "A restore signs everyone out and changes nothing else"


def test_purge_removes_or_refuses_every_recipe(full, tmp_path):
    """A table that references recipes must block a purge or be cleared by it.

    One that `history.dependencies` does not know about raises a foreign key error here.
    """
    source, tokens = full
    path = tmp_path / "platform.sqlite"
    shutil.copy(source, path)
    outcomes = set()
    with fixtures.installation(path, PROVIDER) as instance:
        client = instance.client()
        for token in tokens:
            client.headers["Authorization"] = token
            for recipe in client.get("/api/recipes?include_archived=true").json()["recipes"]:
                url, head = f"/api/recipes/{recipe['id']}", recipe["revision_id"]
                if not recipe.get("archived"):
                    archived = client.post(url + "/archive", json={"operation_id": "a" + recipe["id"], "base_revision": head})
                    assert archived.status_code == 200, archived.text
                seen = purge_preview(client, url)
                purged = client.post(url + "/purge", json={"operation_id": "p" + recipe["id"], "base_revision": head,
                                                           "preview_digest": seen["preview_digest"]})
                assert purged.status_code in (200, 409), purged.text
                assert client.get(url).status_code == (404 if purged.status_code == 200 else 200)
                outcomes.add(purged.status_code)
    assert outcomes == {200, 409}
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
