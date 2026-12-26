"""One module stores the reply to every retryable write."""
from fastapi import HTTPException
import pytest
from pydantic import BaseModel

from platform_app import operations
from platform_app.database import one, write_transaction
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform


class Before(BaseModel):
    operation_id: str
    name: str = "Soup"


class After(Before):
    note: str | None = None


def saved_keys(instance):
    with instance.app.state.engine.connect() as db:
        return db.exec_driver_sql("SELECT operation_id FROM operations ORDER BY rowid").scalars().all()


def test_a_field_added_later_leaves_an_older_request_the_same():
    request = {"operation_id": "k", "name": "Stew"}
    assert operations.sent(Before(**request)) == operations.sent(After(**request))
    assert operations.sent(After(**request)) != operations.sent(After(**request, note="hot"))


def test_an_import_and_a_recipe_save_cannot_share_a_key(platform):
    alice = platform.register()
    capture = {"Content-Type": "text/plain", "X-Operation-Key": "capture"}
    draft = alice.post("/api/imports", content=b"Soup\nIngredients\nSalt\nMethod\nBoil", headers=capture)
    assert draft.is_success, draft.text
    approve = f"/api/imports/{draft.json()['id']}/approve"
    fixtures.recipe(alice, "shared")
    refused = alice.post(approve, json={"operation_id": "shared", "draft_id": draft.json()["draft_id"]})
    assert refused.status_code == 409 and refused.json()["detail"]["message"] == operations.REUSED
    assert alice.post(approve, json={"operation_id": "import", "draft_id": draft.json()["draft_id"]}).is_success
    again = alice.post("/api/recipes", json={"operation_id": "import", "document": {"title": "Stew"}})
    assert again.status_code == 409 and again.json()["detail"]["message"] == operations.REUSED


def test_a_key_works_for_one_write_across_features(platform):
    alice = platform.register()
    fixtures.recipe(alice, "shared")
    stock = {"operation_id": "shared", "food_id": "food:flour", "action": "add", "version": 0,
             "amount": "1", "reason": "Bought"}
    category = {"operation_id": "shared", "name": "Tins"}
    for path, body in (("/api/stock/change", stock), ("/api/catalog/categories", category)):
        refused = alice.post(path, json=body)
        assert refused.status_code == 409 and refused.json()["detail"]["message"] == operations.REUSED, path


def test_forgetting_a_record_erases_only_replies_about_it(platform):
    platform.register()
    engine = platform.app.state.engine
    with engine.connect() as connection:
        actor = one(connection, "SELECT * FROM users WHERE username = 'alice'")
    change = {"both": ["a", "b"], "one": ["a"], "other": ["b"], "none": []}
    for key, about in change.items():
        operations.run(engine, actor, key, "test", {}, lambda _: {"name": "a"}, about=about)
    with write_transaction(engine) as connection:
        operations.forget(connection, "a", "First reason")
        operations.forget(connection, "b", "Second reason")
    found = {}
    for key in change:
        with engine.connect() as connection:
            try:
                found[key] = operations.prior(connection, actor, key, "test", {})
            except HTTPException as exc:
                found[key] = (exc.status_code, exc.detail)
    assert found == {"both": (410, "First reason"), "one": (410, "First reason"), "other": (410, "Second reason"),
                     "none": {"name": "a"}}
    with engine.connect() as connection:
        kept = connection.exec_driver_sql("SELECT operation_id FROM operations WHERE response LIKE '%name%'").scalars().all()
    assert kept == ["none"]


def test_what_was_added_to_a_reply_first_stays(platform):
    platform.register()
    engine = platform.app.state.engine
    with engine.connect() as connection:
        actor = one(connection, "SELECT * FROM users WHERE username = 'alice'")

    def run():
        return operations.run(engine, actor, "save", "test", {}, lambda _: {"name": "a"}, about=["a"])

    def complete(summary):
        return operations.complete(engine, actor, "save", {"name": "a", "summary": summary}, "summary")
    assert run() == {"name": "a"}
    # Two of the same request can both get here, one of them after the stock has changed.
    first = {"name": "a", "summary": "missing"}
    assert [complete("missing"), complete("ready"), run()] == [first] * 3
    with write_transaction(engine) as connection:
        operations.forget(connection, "a", "Removed")
    for again in (run, lambda: complete("ready")):
        with pytest.raises(HTTPException) as refused:
            again()
        assert refused.value.status_code == 410


def test_the_record_in_the_url_is_part_of_the_request(platform):
    alice = platform.register()
    first, second = (fixtures.recipe(alice, key, {"title": key}) for key in ("one", "two"))
    body = {"operation_id": "edit", "document": fixtures.whole({"title": "New"})}
    saved = alice.put(f"/api/recipes/{first['id']}", json={**body, "base_revision": first["revision_id"]})
    assert saved.status_code == 200
    other = alice.put(f"/api/recipes/{second['id']}", json={**body, "base_revision": first["revision_id"]})
    assert other.status_code == 409 and other.json()["detail"]["message"] == operations.REUSED


@pytest.mark.parametrize("route, event", [("restore", "recipe.restore"), ("variants", "recipe.fork")])
def test_a_save_inside_another_write_saves_no_reply_of_its_own(platform, route, event):
    alice = platform.register()
    recipe = fixtures.recipe(alice)
    body = {"operation_id": "outer", "base_revision": recipe["revision_id"], "revision_id": recipe["revision_id"]}
    done = alice.post(f"/api/recipes/{recipe['id']}/{route}", json=body)
    assert done.is_success, done.text
    assert saved_keys(platform) == ["create", "outer"]
    with platform.app.state.engine.connect() as db:
        events = db.exec_driver_sql("SELECT event_key FROM observations WHERE operation_id = 'outer'").scalars().all()
        assert {"recipe.saved", event} <= set(events)
        assert not db.exec_driver_sql("SELECT 1 FROM observations WHERE operation_id LIKE 'internal:%'").all()
    assert alice.post(f"/api/recipes/{recipe['id']}/{route}", json=body).json() == done.json()
