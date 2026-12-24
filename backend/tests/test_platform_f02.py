"""F02 exercises opt-in fixtures through the same operations as feature suites."""

import pytest
from sqlalchemy.exc import IntegrityError

from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, clock, platform, queue


def test_authenticated_devices_and_households(platform):
    alice = platform.register("alice")
    other = platform.login("alice")
    bob = platform.register("bob")
    assert alice.headers["Authorization"] != other.headers["Authorization"]
    recipe = fixtures.recipe(alice)
    url = "/api/recipes/" + recipe["id"]
    assert platform.client().get(url).status_code == 401
    assert as_saved(other.get(url).json()) == recipe
    assert bob.get(url).status_code == 404


def test_fresh_installations_are_isolated(platform):
    alice = platform.register()
    assert alice.get("/api/recipes").json()["recipes"] == []
    child, parent = fixtures.linked_recipes(alice)
    output, = child["document"]["outputs"]
    link, = parent["document"]["components"]
    assert output["id"] and link["id"]
    assert output["yield"] == {"amount": "400", "unit": "g"}
    assert (link["recipe_id"], link["revision_id"], link["output_id"]) == (
        child["id"], child["revision_id"], output["id"])
    assert (link["amount"], link["unit"]) == ("100", "g")

    bob = platform.register("bob")
    foreign = bob.post("/api/recipes", json={"operation_id": "foreign", "document": {
        "title": "Foreign", "components": [{k: v for k, v in link.items() if k != "id"}]}})
    assert foreign.status_code == 404
    assert "Sauce" not in foreign.text
    assert bob.get("/api/recipes").json()["recipes"] == []


def test_public_seed_records(platform):
    alice = platform.register()
    food = fixtures.food(alice)
    evidence = fixtures.measurement(alice, food)
    change = fixtures.stock(alice)
    assert food["id"] and food["name"] == "Fixture flour"
    assert evidence["id"] and evidence["version"] and evidence["food_id"] == food["id"]
    assert evidence["from_amount"]["value"] == "1"
    assert evidence["to_amount"]["value"] == "120"
    assert alice.get("/api/measurements/evidence").json()["evidence"] == [evidence]
    assert change["id"] and (change["value"], change["unit"], change["version"]) == ("600", "g", 1)
    item, = alice.get("/api/stock").json()["foods"]
    balance, = item["balances"]
    assert item["id"] == "food:butter"
    assert (balance["value"], balance["unit"], balance["version"]) == ("600", "g", 1)


def save_counts(platform):
    with platform.app.state.engine.connect() as db:
        return {table: db.exec_driver_sql(f"SELECT count(*) FROM {table}").scalar_one()
                for table in ("recipes", "revisions", "operations", "observations")}


def test_discarded_save_response_replays(platform):
    alice = platform.register()
    first = fixtures.recipe(alice)
    url = "/api/recipes/" + first["id"]
    edit = {"operation_id": "edit", "base_revision": first["revision_id"],
            "document": fixtures.whole({"title": "Updated soup"})}
    fixtures.discard_success(lambda: alice.put(url, json=edit))
    saved = as_saved(alice.get(url).json())
    assert saved["number"] == 2 and saved["document"]["title"] == "Updated soup"
    assert saved["revision_id"] != first["revision_id"]
    replay = alice.put(url, json=edit)
    assert replay.status_code == 200 and fixtures.recipe_of(replay.json()) == saved
    assert alice.put(url, json={**edit, "operation_id": "stale"}).status_code == 409
    assert alice.put(url, json={**edit, "document": fixtures.whole({"title": "Changed"})}).status_code == 409
    assert as_saved(alice.get(url).json()) == saved
    assert save_counts(platform) == dict(recipes=1, revisions=2, operations=2, observations=2)
    with platform.app.state.engine.connect() as db:
        assert db.exec_driver_sql(
            "SELECT event_key, json_extract(envelope, '$.revision') FROM observations "
            "WHERE operation_id = 'edit'").all() == [("recipe.saved", saved["revision_id"])]


def test_identical_concurrent_saves_commit_once(platform):
    alice, other = platform.register(), platform.login()
    body = {"operation_id": "create", "document": {"title": "Soup"}}
    left, right = fixtures.race_writes(
        platform.app.state.engine, lambda: alice.post("/api/recipes", json=body),
        lambda: other.post("/api/recipes", json=body))
    assert left.status_code == right.status_code == 201
    assert left.json() == right.json()
    assert as_saved(alice.get("/api/recipes/" + left.json()["id"]).json()) == fixtures.recipe_of(left.json())
    assert save_counts(platform) == dict(recipes=1, revisions=1, operations=1, observations=1)


def test_failed_save_rolls_back(platform):
    alice = platform.register()
    empty = dict(recipes=0, revisions=0, operations=0, observations=0)
    invalid = alice.post("/api/recipes", json={"operation_id": "invalid", "document": {}})
    assert invalid.status_code == 422
    assert save_counts(platform) == empty
    with fixtures.fail_after_write(platform.app.state.engine):
        with pytest.raises(IntegrityError, match="fixture failure"):
            fixtures.recipe(alice)
    assert alice.get("/api/recipes").json()["recipes"] == []
    assert save_counts(platform) == empty
    assert fixtures.recipe(alice)["number"] == 1


def test_populated_fixture_restart_and_restore(tmp_path):
    def household_foods(instance):
        with instance.app.state.engine.connect() as db:
            return db.exec_driver_sql(
                "SELECT * FROM foods WHERE household_id IS NOT NULL ORDER BY id").all()

    source, target = tmp_path / "source.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(source) as original:
        alice = original.register()
        child, parent = fixtures.linked_recipes(alice)
        food = fixtures.food(alice)
        evidence = fixtures.measurement(alice, food)
        change = fixtures.stock(alice)
        foods = household_foods(original)
        assert len(foods) == 1
        food_url = "/api/catalog/foods/" + food["id"]
        detail = alice.get(food_url).json()
        assert {key: detail[key] for key in food} == food
        history = alice.get("/api/stock/history/food:butter").json()["changes"]
        counts = save_counts(original)
        headers = {"Authorization": alice.headers["Authorization"]}

    def check_records(client):
        assert sorted(r["id"] for r in client.get("/api/recipes").json()["recipes"]) == sorted(
            [child["id"], parent["id"]])
        for recipe in (child, parent):
            assert as_saved(client.get("/api/recipes/" + recipe["id"]).json()) == recipe
        assert client.get("/api/measurements/evidence").json()["evidence"] == [evidence]
        reopened = client.get(food_url)
        assert reopened.status_code == 200
        assert reopened.json() == detail
        item, = client.get("/api/stock").json()["foods"]
        balance, = item["balances"]
        assert item["id"] == "food:butter"
        assert (balance["value"], balance["unit"], balance["version"]) == ("600", "g", change["version"])
        assert client.get("/api/stock/history/food:butter").json()["changes"] == history
        entry, = history
        assert entry["id"] == change["id"]

    with fixtures.installation(source) as restarted:
        device = restarted.client()
        device.headers.update(headers)
        check_records(device)
        assert household_foods(restarted) == foods
        assert save_counts(restarted) == counts
        before = source.read_bytes()
        manifest, result = fixtures.restore_backup(source, target)
        assert result["platform_db_version"] == manifest["platform_db_version"]
        assert result["cleared_sessions"] == 1
        with fixtures.installation(target) as recovered:
            assert recovered.client().get("/api/recipes", headers=headers).status_code == 401
            check_records(recovered.login())
            assert household_foods(recovered) == foods
            assert save_counts(recovered) == counts
        assert source.read_bytes() == before
        check_records(device)


@pytest.mark.parametrize("seconds", [5, 30])
def test_controlled_queue_and_clock(queue, clock, seconds):
    assert queue.url.startswith("http://127.0.0.1:")
    assert queue.jobs == {}
    assert clock() == 1_000_000
    clock.advance(seconds)
    assert clock() == 1_000_000 + seconds
    queue.accept({"task": "fixture"})
    assert len(queue.jobs) == 1


def test_fixture_cleanup_after_failure(tmp_path):
    with pytest.raises(AssertionError, match="intentional failure"):
        with fixtures.temporary_platform(tmp_path) as failed:
            client = failed.register()
            fixtures.recipe(client)
            pool = failed.app.state.engine.pool
            raise AssertionError("intentional failure")
    assert not failed.path.parent.exists()
    assert failed.app.state.engine.pool is not pool
    assert client.portal is None
    with fixtures.temporary_platform(tmp_path) as clean:
        assert clean.register().get("/api/recipes").json()["recipes"] == []
