"""One module stores the reply to every retryable write on the `operations` table."""
import pytest
from pydantic import BaseModel

from platform_app import operations
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform  # noqa: F401


class Before(BaseModel):
    operation_id: str
    name: str = "Soup"


class After(Before):
    note: str | None = None


def receipts(instance):
    with instance.app.state.engine.connect() as db:
        return db.exec_driver_sql("SELECT operation_id FROM operations ORDER BY rowid").scalars().all()


def test_a_field_added_later_leaves_an_older_request_the_same():
    request = {"operation_id": "k", "name": "Stew"}
    assert operations.sent(Before(**request)) == operations.sent(After(**request))
    assert operations.sent(After(**request)) != operations.sent(After(**request, note="hot"))


def test_an_import_and_a_recipe_save_cannot_share_a_key(platform):  # noqa: F811
    alice = platform.register()
    capture = {"Content-Type": "text/plain", "X-Import-Key": "capture"}
    draft = alice.post("/api/imports", content=b"Soup\nIngredients\nSalt\nMethod\nBoil", headers=capture)
    assert draft.is_success, draft.text
    approve = f"/api/imports/{draft.json()['id']}/approve"
    fixtures.recipe(alice, "shared")
    refused = alice.post(approve, json={"operation_id": "shared", "revision": draft.json()["revision"]})
    assert refused.status_code == 409 and refused.json() == {"detail": operations.REUSED}
    assert alice.post(approve, json={"operation_id": "import", "revision": draft.json()["revision"]}).is_success
    again = alice.post("/api/recipes", json={"operation_id": "import", "document": {"title": "Stew"}})
    assert again.status_code == 409 and again.json() == {"detail": operations.REUSED}


def test_the_record_in_the_url_is_part_of_the_request(platform):  # noqa: F811
    alice = platform.register()
    first, second = (fixtures.recipe(alice, key, {"title": key}) for key in ("one", "two"))
    body = {"operation_id": "edit", "document": {"title": "New"}}
    saved = alice.put(f"/api/recipes/{first['id']}", json={**body, "base_revision": first["revision_id"]})
    assert saved.status_code == 200
    other = alice.put(f"/api/recipes/{second['id']}", json={**body, "base_revision": first["revision_id"]})
    assert other.status_code == 409 and other.json() == {"detail": operations.REUSED}


@pytest.mark.parametrize("route", ["restore", "fork"])
def test_a_save_inside_another_write_has_no_receipt_of_its_own(platform, route):  # noqa: F811
    alice = platform.register()
    recipe = fixtures.recipe(alice)
    before = receipts(platform)
    body = {"operation_id": "outer", "base_revision": recipe["revision_id"], "revision_id": recipe["revision_id"]}
    done = alice.post(f"/api/recipes/{recipe['id']}/{route}", json=body)
    assert done.is_success, done.text
    assert receipts(platform) == before
    with platform.app.state.engine.connect() as db:
        events = db.exec_driver_sql("SELECT event_key FROM observations WHERE operation_id = 'outer'").scalars().all()
        assert {"recipe.saved", f"recipe.{route}"} <= set(events)
        assert not db.exec_driver_sql("SELECT 1 FROM observations WHERE operation_id LIKE 'internal:%'").all()
    assert alice.post(f"/api/recipes/{recipe['id']}/{route}", json=body).json() == done.json()
