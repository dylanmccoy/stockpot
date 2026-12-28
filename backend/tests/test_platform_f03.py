"""One current platform schema: fresh creation, compatibility checks and staged recovery."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time

from fastapi.testclient import TestClient
import pytest

from platform_app import backup, database, owned_jobs
from platform_app.backup import (
    BackupError, RestoreError, backup_status, create_platform_backup, stage_restore, validate_backup_archive,
)
from platform_app.catalog_seed import ALIASES, FOODS, RELATIONS
from platform_app.main import create_app
from platform_app.schema import Feature
from tests import (
    test_platform_e03a1 as proposals, test_platform_e04a1 as links, test_platform_p18 as receipts,
    test_platform_p19 as cooks, test_platform_p20 as captures, test_platform_p22a1a as jobs,
)

NOTES = Feature(
    ddl=(
        "CREATE TABLE test_notes (id TEXT PRIMARY KEY NOT NULL, household_id TEXT NOT NULL REFERENCES households(id))",
        "CREATE INDEX test_notes_household ON test_notes(household_id)",
    ),
    seeds=(("INSERT INTO foods(id,name,normalized,form,state) VALUES (?,?,?,?,?)",
            ("food:test-note", "Test note", "test note", "", "curated")),),
)


def fresh(path):
    database.open_database(path).dispose()
    return path


def rows(path, sql):
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as connection:
        return connection.execute(sql).fetchall()


def objects(path):
    return {(kind, name) for kind, name in rows(
        path, "SELECT type, name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' "
              "AND name NOT IN (SELECT name FROM pragma_table_list WHERE type = 'shadow')")}


def identity(path):
    (value,), = rows(path, "SELECT version FROM platform_version")
    return value


def dump(path):
    """Every row of every table, so a restart or restore can be compared without choosing columns."""
    return {name: sorted(rows(path, f'SELECT * FROM "{name}"'), key=repr)
            for kind, name in objects(path) if kind == "table"}


def test_fresh_file_matches_registered_definitions(tmp_path):
    path = fresh(tmp_path / "fresh.sqlite")
    defined = " ".join(sql for feature in database.FEATURES for sql in feature.ddl)
    found = objects(path)
    assert found >= {("table", "owned_jobs"), ("table", "conversions"), ("table", "recipe_view_overrides"),
                     ("index", "owned_jobs_due"), ("trigger", "order_learning_observation")}
    assert all(name in defined for kind, name in found - {("table", "platform_version")})
    assert len(found) == 1 + sum(sql.lstrip().startswith("CREATE") for f in database.FEATURES for sql in f.ddl)
    assert rows(path, "SELECT count(*) FROM households") == [(0,)]
    counts = {name: len(content) for name, content in dump(path).items() if content}
    assert counts == {"platform_version": 1, "food_categories": 8, "foods": len(FOODS) + 1, "food_aliases": len(ALIASES) + 6,
                      "food_relations": len(RELATIONS)}
    assert rows(path, "SELECT name, category_id, household_id FROM foods WHERE id = 'food:tap-water'") == [
        ("Tap water", None, None)]


def test_identity_and_seeds_are_reproducible_across_processes(tmp_path):
    code = "import sys; from pathlib import Path; from platform_app.database import open_database; " \
           "open_database(Path(sys.argv[1])).dispose()"
    paths = [tmp_path / f"{seed}.sqlite" for seed in ("1", "2")]
    for path in paths:
        subprocess.run([sys.executable, "-c", code, str(path)], check=True, cwd=Path(__file__).parents[1],
                       env={**os.environ, "PYTHONHASHSEED": path.stem})
    first, second = (dump(path) for path in paths)
    assert first == second
    assert identity(paths[0]) == identity(paths[1])


def test_seed_change_changes_identity(tmp_path, monkeypatch):
    before = identity(fresh(tmp_path / "before.sqlite"))
    reseeded = Feature(ddl=(), seeds=NOTES.seeds)
    monkeypatch.setattr(database, "FEATURES", (*database.FEATURES, reseeded))
    after = fresh(tmp_path / "after.sqlite")
    assert identity(after) != before
    assert objects(after) == objects(tmp_path / "before.sqlite")


def test_feature_definition_joins_creation_and_backup(tmp_path, monkeypatch):
    # Another starter food makes this a version that no build knows. H02 lets backups of a known one through.
    current = database.FEATURES
    monkeypatch.setattr(database, "FEATURES", (*current, Feature(ddl=(), seeds=NOTES.seeds)))
    plain = fresh(tmp_path / "plain.sqlite")
    archive = create_platform_backup(plain, tmp_path / "plain-backups")
    monkeypatch.setattr(database, "FEATURES", (*current, NOTES))
    path = fresh(tmp_path / "notes.sqlite")
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("INSERT INTO households VALUES ('h')")
        connection.execute("INSERT INTO test_notes VALUES ('n', 'h')")
        connection.commit()
    created = create_platform_backup(path, tmp_path / "backups")
    assert created["manifest"]["table_counts"]["test_notes"] == 1
    restored = tmp_path / "restored.sqlite"
    stage_restore(created["manifest_path"], restored)
    database.open_database(restored).dispose()
    assert rows(restored, "SELECT id, household_id FROM test_notes") == [("n", "h")]
    # The same registration makes files without the feature incompatible.
    with pytest.raises(RestoreError, match="test_notes"):
        validate_backup_archive(archive["manifest_path"])
    with pytest.raises(RuntimeError, match="test_notes"):
        database.open_database(plain)


CRASH = """if True:
    import os, signal, sqlite3, sys
    c = sqlite3.connect(sys.argv[1], isolation_level=None)
    c.execute("PRAGMA cache_size=5")
    c.execute("BEGIN IMMEDIATE")
    c.execute(sys.argv[2])
    os.kill(os.getpid(), signal.SIGKILL)"""
REWRITE = "UPDATE households SET id = 'x' || id"
GROW = "INSERT INTO households SELECT 'x' || id FROM households"


def fill(path):
    with closing(sqlite3.connect(path)) as connection:
        connection.executemany("INSERT INTO households VALUES (?)", [(f"{n:0500}",) for n in range(4000)])
        connection.commit()


def crash(path, statement):
    """Kill a writer after SQLite has already changed the file, which leaves a journal to roll back."""
    subprocess.run([sys.executable, "-c", CRASH, str(path), statement])
    assert path.with_name(path.name + "-journal").stat().st_size


def half_commit(path):
    """The first page of a growing commit reaches the file before its last pages do."""
    with path.open("r+b") as file:
        file.seek(28)
        file.write((10 ** 6).to_bytes(4, "big"))


def start_together(path, count=4):
    code = "import sys, time; from pathlib import Path; from platform_app.database import open_database; " \
           "time.sleep(max(0, float(sys.argv[2]) - time.time())); open_database(Path(sys.argv[1])).dispose()"
    start = str(time.time() + 2)
    processes = [subprocess.Popen([sys.executable, "-c", code, str(path), start], cwd=Path(__file__).parents[1])
                 for _ in range(count)]
    assert [process.wait(timeout=60) for process in processes] == [0] * count


@pytest.mark.parametrize("state", ["rewrite", "growth", "half commit"])
def test_interrupted_write_recovers_on_the_next_start(tmp_path, state):
    path = fresh(tmp_path / "platform.sqlite")
    fill(path)
    before = dump(path)
    crash(path, REWRITE if state == "rewrite" else GROW)
    if state == "half commit":
        half_commit(path)
    database.open_database(path).dispose()
    assert dump(path) == before
    assert list(listing(tmp_path)) == ["platform.sqlite"]


def test_simultaneous_starts_recover_an_interrupted_write(tmp_path):
    path = fresh(tmp_path / "platform.sqlite")
    fill(path)
    before = dump(path)
    crash(path, REWRITE)
    start_together(path)
    assert dump(path) == before


@pytest.mark.parametrize("case", ["identity different", "seed missing", "missing index"])
def test_interrupted_write_in_an_incompatible_file_is_left_alone(tmp_path, case):
    path = tmp_path / "platform.sqlite"
    problem = incompatible(case, path)
    fill(path)
    crash(path, REWRITE)
    before = listing(tmp_path)
    assert set(before) == {"platform.sqlite", "platform.sqlite-journal"}
    with pytest.raises(RuntimeError, match=problem):
        database.open_database(path)
    with pytest.raises(BackupError):
        create_platform_backup(path, tmp_path / "archive")
    assert listing(tmp_path) == before


def test_backup_waits_for_a_commit_in_progress(tmp_path):
    path = fresh(tmp_path / "platform.sqlite")
    fill(path)
    writer = subprocess.Popen([sys.executable, "-c", """if True:
        import sqlite3, sys, time
        c = sqlite3.connect(sys.argv[1], isolation_level=None)
        c.execute("PRAGMA cache_size=5")
        c.execute("BEGIN IMMEDIATE")
        c.execute(sys.argv[2])
        print("holding", flush=True)
        sys.stdin.readline()
        time.sleep(1)
        c.execute("ROLLBACK")""", str(path), GROW], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    assert writer.stdout.readline() == "holding\n"
    half_commit(path)
    writer.stdin.write("\n")
    writer.stdin.flush()
    created = create_platform_backup(path, tmp_path / "archive")
    writer.communicate(timeout=30)
    assert created["manifest"]["table_counts"]["households"] == 4000


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def listing(folder):
    return {str(path.relative_to(folder)): digest(path) for path in folder.rglob("*") if path.is_file()}


def alter(path, *statements):
    with closing(sqlite3.connect(path)) as connection:
        for statement in statements:
            connection.execute(statement)
        connection.commit()


def redefine(old, new):
    """The current definitions with one fragment replaced."""
    changed = tuple(Feature(tuple(sql.replace(old, new) for sql in feature.ddl), feature.seeds)
                    for feature in database.FEATURES)
    assert changed != database.FEATURES, old
    return changed


# Each file keeps the current identity unless the case is about the identity.
REDEFINED = {
    "column": ("plan_version INTEGER,", "plan_version TEXT,", "different table grocery_lists"),
    "key": ("PRIMARY KEY(user_id, recipe_id)", "PRIMARY KEY(recipe_id, user_id)",
            "different table recipe_view_overrides"),
    "default": ("archived INTEGER NOT NULL DEFAULT 0", "archived INTEGER NOT NULL DEFAULT 1",
                "different table recipes"),
    "check": ("'review', 'approved', 'rejected'", "'review', 'approved'", "different table conversions"),
    "foreign key": ("REFERENCES recipes(id) ON DELETE CASCADE", "REFERENCES recipes(id)",
                    "different table recipe_view_overrides"),
    "index": ("owned_jobs(state, next_due)", "owned_jobs(next_due)", "different index owned_jobs_due"),
    "trigger": ("BEFORE UPDATE ON cook_records", "BEFORE UPDATE OF id ON cook_records",
                "different trigger immutable_cook_record_update"),
}
ALTERED = {
    "missing table": ("DROP TABLE owned_jobs", "missing table owned_jobs"),
    "missing index": ("DROP INDEX owned_jobs_due", "missing index owned_jobs_due"),
    "missing trigger": ("DROP TRIGGER immutable_revision_delete", "missing trigger immutable_revision_delete"),
    "extra table": ("CREATE TABLE extra (id TEXT)", "unexpected table extra"),
    "extra index": ("CREATE INDEX extra ON users(household_id)", "unexpected index extra"),
    "extra trigger": ("CREATE TRIGGER extra AFTER INSERT ON users BEGIN SELECT 1; END", "unexpected trigger extra"),
    "extra view": ("CREATE VIEW extra AS SELECT id FROM users", "unexpected view extra"),
    "identity missing": ("DELETE FROM platform_version", "schema identity"),
    "identity duplicated": ("INSERT INTO platform_version SELECT version FROM platform_version", "schema identity"),
    "identity different": ("UPDATE platform_version SET version = 'another build'", "schema identity"),
    "identity 17": ("UPDATE platform_version SET version = 17", "schema identity"),
    "seed missing": ("DELETE FROM foods WHERE id = 'food:tap-water'", "foods is missing required rows"),
}


def incompatible(case, path):
    if case in ALTERED:
        statement, problem = ALTERED[case]
        alter(fresh(path), statement)
        return problem
    old, new, problem = REDEFINED[case]
    current = identity(fresh(path.with_name("current.sqlite")))
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(database, "FEATURES", redefine(old, new))
        fresh(path)
    alter(path, f"UPDATE platform_version SET version = '{current}'")
    return problem


def archive_of(path, folder):
    """An archive whose manifest is honest about its snapshot, whatever the snapshot contains."""
    good = create_platform_backup(fresh(path.with_name("good.sqlite")), folder)
    snapshot, manifest = Path(good["snapshot_path"]), Path(good["manifest_path"])
    snapshot.write_bytes(path.read_bytes())
    reseal(manifest)
    return manifest


def reseal(manifest, **changes):
    content = json.loads(manifest.read_text())
    snapshot = manifest.parent / content["snapshot_file"]
    content.update(snapshot_sha256=digest(snapshot), byte_size=snapshot.stat().st_size, **changes)
    manifest.write_text(json.dumps(content))


@pytest.mark.parametrize("case", [*REDEFINED, *ALTERED])
def test_every_entry_point_gives_the_same_verdict(tmp_path, case):
    live = tmp_path / "live"
    live.mkdir()
    path = live / "platform.sqlite"
    problem = incompatible(case, path)
    manifest = archive_of(path, tmp_path / "archive")
    target = tmp_path / "restored" / "platform.sqlite"
    before = listing(tmp_path)

    with pytest.raises(RuntimeError, match=problem) as refused:
        database.open_database(path)
    assert str(path) in str(refused.value) and "Choose an unused platform path" in str(refused.value)
    with pytest.raises(BackupError, match=problem) as refused:
        create_platform_backup(path, tmp_path / "new-archive")
    assert str(path) in str(refused.value) and "Use the build that created it" in str(refused.value)
    snapshot = json.loads(manifest.read_text())["snapshot_file"]
    for attempt in (lambda: validate_backup_archive(manifest), lambda: stage_restore(manifest, target)):
        with pytest.raises(RestoreError, match=problem) as refused:
            attempt()
        assert snapshot in str(refused.value) and "Use the build that created it" in str(refused.value)
    status = backup_status(manifest.parent)
    assert status["healthy_count"] == 0 and problem in status["corrupt_archives"][0]["error"]
    assert listing(tmp_path) == before


def test_every_entry_point_accepts_a_current_file(tmp_path):
    path = fresh(tmp_path / "platform.sqlite")
    before = digest(path)
    created = create_platform_backup(path, tmp_path / "archive")
    assert created["manifest"]["platform_db_version"] == identity(path)
    assert validate_backup_archive(created["manifest_path"])["valid"]
    staged = stage_restore(created["manifest_path"], tmp_path / "restored.sqlite")
    assert staged["platform_db_version"] == identity(path)
    status = backup_status(tmp_path / "archive")
    assert status["healthy_count"] == 1 and status["latest"]["platform_db_version"] == identity(path)
    database.open_database(path).dispose()
    database.open_database(tmp_path / "restored.sqlite").dispose()
    assert digest(path) == before


def v1_household(path):
    fixture = Path(__file__).parent / "fixtures" / "pre_engineering_household.sql"
    with closing(sqlite3.connect(path)) as connection:
        connection.executescript(fixture.read_text(encoding="utf-8"))


def numbered(path, version, *statements):
    alter(fresh(path), *statements, "DROP TABLE platform_version",
          "CREATE TABLE platform_version (version INTEGER NOT NULL)",
          f"INSERT INTO platform_version VALUES ({version})")


def write_ahead(path):
    with closing(sqlite3.connect(path)) as connection:
        assert connection.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)


FOREIGN = {
    "v1": v1_household,
    "v1 in WAL mode": lambda path: (v1_household(path), write_ahead(path)),
    "version 17": lambda path: numbered(path, 17),
    "version 14": lambda path: numbered(path, 14, "DROP TABLE conversions", "DROP TABLE owned_jobs"),
    "zero bytes": lambda path: path.touch(),
    "text": lambda path: path.write_text("not a database\n" * 200),
    "empty SQLite": lambda path: alter(path, "CREATE TABLE gone (id)", "DROP TABLE gone"),
}


@pytest.mark.parametrize("kind", FOREIGN)
def test_startup_rejects_foreign_files_untouched(tmp_path, kind):
    path = tmp_path / "existing.sqlite"
    FOREIGN[kind](path)
    before = listing(tmp_path)
    assert list(before) == ["existing.sqlite"]
    with pytest.raises(RuntimeError, match="unused platform path") as refused:
        create_app(path, "fixture")
    assert str(path) in str(refused.value)
    assert listing(tmp_path) == before


@pytest.mark.parametrize("case", ["identity different", "seed missing", "missing index"])
def test_incompatible_write_ahead_file_gains_no_side_files(tmp_path, case):
    path = tmp_path / "platform.sqlite"
    problem = incompatible(case, path)
    write_ahead(path)
    before = listing(tmp_path)
    assert list(before) == ["platform.sqlite"]
    with pytest.raises(RuntimeError, match=problem):
        database.open_database(path)
    with pytest.raises(BackupError, match=problem):
        create_platform_backup(path, tmp_path / "archive")
    assert listing(tmp_path) == before


def test_current_write_ahead_file_backs_up_to_plain_files(tmp_path):
    path = fresh(tmp_path / "platform.sqlite")
    write_ahead(path)
    database.open_database(path).dispose()
    created = create_platform_backup(path, tmp_path / "archive")
    stage_restore(created["manifest_path"], tmp_path / "restored" / "platform.sqlite")
    assert set(listing(tmp_path / "archive")) == {
        Path(created["snapshot_path"]).name, Path(created["manifest_path"]).name}
    assert list(listing(tmp_path / "restored")) == ["platform.sqlite"]
    assert dump(tmp_path / "restored" / "platform.sqlite") == dump(path)


@pytest.mark.parametrize("broken", [
    Feature(ddl=("CREATE TABLE unfinished (id TEXT",)),
    Feature(ddl=(), seeds=(("INSERT INTO foods(id) VALUES (?)", ("food:garlic",)),)),
], ids=["definition", "seed"])
def test_failed_initialization_leaves_no_file(tmp_path, monkeypatch, broken):
    path = tmp_path / "platform.sqlite"
    with monkeypatch.context() as patch:
        patch.setattr(database, "FEATURES", (*database.FEATURES, broken))
        with pytest.raises(sqlite3.Error):
            database.open_database(path)
    assert listing(tmp_path) == {}
    database.open_database(path).dispose()
    assert rows(path, "SELECT count(*) FROM foods") == [(len(FOODS) + 1,)]


def test_simultaneous_first_start_seeds_once(tmp_path):
    path = tmp_path / "platform.sqlite"
    start_together(path)
    assert list(listing(tmp_path)) == ["platform.sqlite"]
    assert dump(path) == dump(fresh(tmp_path / "alone.sqlite"))


def login(client):
    response = client.post("/api/login", json={"username": "alice", "password": "password123"})
    assert response.status_code == 200, response.text
    return {"Authorization": "Bearer " + response.json()["token"]}


def populate(path):
    """One household using every consolidated area, saved through the shipped operations."""
    app = create_app(path, "fixture")
    with TestClient(app) as client:
        auth = receipts.register(client, "alice")
        receipts.quantity(client, auth, "food:flour", "0")
        receipts.purchase_size(client, auth, "food:flour", "g", "500")
        shopping = receipts.recipe(client, auth, [
            ("800 g flour", [receipts.choice("Wheat flour", "flour", "800")], False)])
        current = receipts.mark(client, auth, receipts.draft(client, auth, shopping))
        line = receipts.line_for(current, "food:flour")
        assert receipts.receive(client, auth, current, [{"id": line["id"], "packages": 1}]).status_code == 200
        cooked = cooks.recipe(client, auth, [("flour", "200")])
        completed = cooks.finish(client, auth, cooks.review(client, auth, cooked, "review"), "complete")
        assert completed.status_code == 201, completed.text
        for url, choice in (("display", {"mode": "us"}), ("recipe-view", {
                "version": 0, "format": "engineering", "recipe_id": cooked["id"], "recipe_format": "traditional"})):
            saved = client.request("PATCH" if url == "recipe-view" else "POST", "/api/preferences/" + url,
                                   headers=auth, json={"operation_id": "prefer-" + url, **choice})
            assert saved.status_code == 200, saved.text
        *_, parent = links.chain(client, auth)
        butter = proposals.save(client, auth, proposals.butter_document(), "butter")
        assert proposals.start(client, auth, butter).status_code == 201
        source = captures.capture(client, auth)
        reads = ["/api/recipes/" + parent["id"], "/api/recipes/" + cooked["id"], "/api/groceries",
                 "/api/groceries/" + current["id"], "/api/stock/history/food:flour",
                 "/api/cook-records/" + completed.json()["id"] + "/proposal", "/api/preferences/display",
                 "/api/preferences/recipe-view?recipe_id=" + cooked["id"],
                 f"/api/recipes/{butter['id']}/engineering-conversions", f"/api/imports/{source['id']}/source"]
        engine = app.state.engine
        (household,), = rows(path, "SELECT id FROM households")
        uncertain = jobs.run(engine, jobs.enqueue, household=household, owner="O1")["id"]
        token = jobs.claim(engine)["claim_token"]
        jobs.run(engine, owned_jobs.uncertain, household_id=household, token=token, now=jobs.NOW)
        acknowledged = jobs.run(engine, jobs.enqueue, household=household, owner="O2")["id"]
        token = jobs.claim(engine, jobs.NOW + 1)["claim_token"]
        jobs.run(engine, owned_jobs.acknowledge, household_id=household, token=token, remote_id="remote-9",
                 now=jobs.NOW + 1)
        answers = {url: read(client, auth, url) for url in reads}
    engine.dispose()
    return auth, answers, {uncertain: ("uncertain", None), acknowledged: ("submitted", "remote-9")}


def read(client, auth, url):
    response = client.get(url, headers=auth)
    assert response.status_code == 200, (url, response.text)
    return response.content


def saved_jobs(path):
    return {identity: rest for identity, *rest in rows(path, "SELECT id, state, remote_id FROM owned_jobs")}


def test_populated_restart_keeps_every_row(tmp_path):
    path = tmp_path / "platform.sqlite"
    auth, answers, pending = populate(path)
    before = dump(path)
    empty = {name for name, content in before.items() if not content}
    assert not empty & {"stock_changes", "grocery_lists", "cook_records", "conversions", "owned_jobs",
                        "personal_display_preferences", "recipe_view_overrides", "source_blobs"}
    app = create_app(path, "fixture")
    assert dump(path) == before
    with TestClient(app) as client:
        assert {url: read(client, auth, url) for url in answers} == answers
    app.state.engine.dispose()
    assert {key: tuple(value) for key, value in saved_jobs(path).items()} == pending


def test_staged_restore_keeps_every_feature_record(tmp_path):
    path = tmp_path / "platform.sqlite"
    old_auth, answers, pending = populate(path)
    before = dump(path)
    created = create_platform_backup(path, tmp_path / "archive")
    restored = tmp_path / "elsewhere" / "platform.sqlite"
    assert stage_restore(created["manifest_path"], restored)["cleared_sessions"] == 1
    assert dump(restored) == {**before, "sessions": []}
    app = create_app(restored, "fixture")
    with TestClient(app) as client:
        assert client.get("/api/groceries", headers=old_auth).status_code == 401
        auth = login(client)
        assert {url: read(client, auth, url) for url in answers} == answers
        assert client.get(next(url for url in answers if url.endswith("/source")),
                          headers=auth).content == answers[next(u for u in answers if u.endswith("/source"))]
    app.state.engine.dispose()
    assert {key: tuple(value) for key, value in saved_jobs(restored).items()} == pending
    assert dump(path) == before


@pytest.mark.parametrize(("damage", "problem"), [
    ("UPDATE source_blobs SET compressed = x'00'", "truncated for digest"),
    ("UPDATE recipes SET head_id = 'nowhere'", "Foreign key check failed"),
])
def test_damaged_backup_fails_staged_recovery(tmp_path, damage, problem):
    path = tmp_path / "platform.sqlite"
    populate(path)
    created = create_platform_backup(path, tmp_path / "archive")
    alter(Path(created["snapshot_path"]), damage)
    reseal(Path(created["manifest_path"]))
    before = listing(tmp_path)
    with pytest.raises(RestoreError, match=problem):
        stage_restore(created["manifest_path"], tmp_path / "restored.sqlite")
    assert listing(tmp_path) == before


def test_restore_refuses_an_existing_destination_unchanged(tmp_path):
    created = create_platform_backup(fresh(tmp_path / "platform.sqlite"), tmp_path / "archive")
    fresh(tmp_path / "occupied.sqlite")
    before = listing(tmp_path)
    with pytest.raises(RestoreError, match="Refusing to restore over existing path"):
        stage_restore(created["manifest_path"], tmp_path / "occupied.sqlite")
    assert listing(tmp_path) == before


def test_failed_staged_restore_leaves_nothing(tmp_path, monkeypatch):
    path = tmp_path / "platform.sqlite"
    populate(path)
    created = create_platform_backup(path, tmp_path / "archive")
    before = listing(tmp_path)

    def fail(staged, target):
        assert rows(staged, "SELECT count(*) FROM sessions") == [(0,)]
        raise OSError("disk full")

    monkeypatch.setattr(backup, "_publish_no_replace", fail)
    with pytest.raises(RestoreError, match="disk full"):
        stage_restore(created["manifest_path"], tmp_path / "restored.sqlite")
    assert listing(tmp_path) == before


def test_staged_copy_is_checked_again_before_publishing(tmp_path, monkeypatch):
    created = create_platform_backup(fresh(tmp_path / "platform.sqlite"), tmp_path / "archive")
    before = listing(tmp_path)
    copy = backup._online_copy

    def damaged(source, staged):
        copy(source, staged)
        alter(staged, "DROP INDEX owned_jobs_due")

    monkeypatch.setattr(backup, "_online_copy", damaged)
    with pytest.raises(RestoreError, match="missing index owned_jobs_due"):
        stage_restore(created["manifest_path"], tmp_path / "restored.sqlite")
    assert listing(tmp_path) == before


@pytest.mark.parametrize("field", ["snapshot_sha256", "byte_size", "platform_db_version", "table_counts",
                                   "artifact_digests", "observations_count"])
def test_manifest_must_match_its_snapshot(tmp_path, field):
    created = create_platform_backup(fresh(tmp_path / "platform.sqlite"), tmp_path / "archive")
    manifest = Path(created["manifest_path"])
    content = json.loads(manifest.read_text())
    manifest.write_text(json.dumps({**content, field: "changed"}))
    with pytest.raises(RestoreError, match="digest/size mismatch" if field in ("snapshot_sha256", "byte_size") else field):
        validate_backup_archive(manifest)


def test_schema_change_keeps_record_versions(tmp_path, monkeypatch):
    def versions(folder):
        path = folder / "platform.sqlite"
        populate(path)
        manifest = create_platform_backup(path, folder / "archive")["manifest"]
        return (
            {json.loads(document)["version"] for document, in rows(path, "SELECT document FROM revisions")},
            {json.loads(envelope)["version"] for envelope, in rows(path, "SELECT envelope FROM observations")},
            {version for version, in rows(path, "SELECT input_version FROM owned_jobs")},
            manifest["schema_version"], manifest["platform_db_version"])

    *before, old = versions(tmp_path / "before")
    monkeypatch.setattr(database, "FEATURES", (*database.FEATURES, NOTES))
    *after, new = versions(tmp_path / "after")
    assert before == after == [{1}, {1}, {1}, 1]
    assert old != new
