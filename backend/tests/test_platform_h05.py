"""A recipe's picture: one photo or one chosen drawing, its versions, its bytes and its recovery."""

from contextlib import closing
import hashlib
import io
import json
import sqlite3
from threading import Event, Thread
import zlib

import pytest
from PIL import Image, ImageFile
from sqlalchemy import event

from platform_app import recipe_pictures
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import as_saved, platform, purge_preview, recipe
from tests.test_platform_e03b1 import (
    LIMIT, REFUSED, declared_jpeg, declared_png, encoded, lifecycle, noise, padded, page, private_exif, purge, remove,
    rows, stored, upload)
from tests.test_platform_h01 import joined, make

BIG = encoded(page((2400, 1200)), "JPEG", quality=90)
SMALL = encoded(page((64, 48)))
OTHER = encoded(page((48, 64)))
EMPTY = {"kind": None, "version": 0, "updated_at": None, "photo": None, "drawing": None}
SOUP = {"dish_type": "soup", "color": "orange", "ingredients": ["squash", "herbs", "cream"]}
FILLED = ("source_blobs", "recipe_pictures")


def url(saved):
    return f"/api/recipes/{saved['id']}/picture"


def send(client, saved, data=SMALL, version=0, key="photo", media="image/png"):
    return client.put(url(saved) + "/photo", content=data, headers={
        "Content-Type": media, "X-Operation-Key": key, "X-Picture-Version": str(version)})


def draw(client, saved, version=0, key="draw", **changes):
    return client.put(url(saved) + "/drawing", json={"operation_id": key, "version": version, **SOUP, **changes})


def clear(client, saved, version, key="clear"):
    return client.request("DELETE", url(saved), json={"operation_id": key, "version": version})


def done(response):
    assert response.status_code == 200, response.text
    return response.json()


def shown(client, saved):
    return done(client.get(url(saved)))


def photo(client, saved):
    response = client.get(url(saved) + "/photo")
    assert response.status_code == 200, response.text
    return response.content


def refused(response, status, code):
    assert (response.status_code, response.json()["detail"]["code"]) == (status, code), response.text
    return response.json()["detail"]


def digests(instance):
    with closing(sqlite3.connect(instance.path)) as db:
        return [digest for digest, in db.execute("SELECT digest FROM source_blobs")]


def digest(data):
    return hashlib.sha256(data).hexdigest()


# Photos


@pytest.mark.parametrize("kind, size, expected", [
    ("JPEG", (2400, 1200), (1600, 800)), ("PNG", (1200, 2400), (800, 1600)), ("JPEG", (1601, 1601), (1600, 1600)),
    ("PNG", (1600, 1200), (1600, 1200)), ("JPEG", (4000, 2), (1600, 1))])
def test_a_large_photo_reads_back_small_upright_and_clean(platform, kind, size, expected):
    alice = platform.register()
    soup, exif = recipe(alice), private_exif()
    exif[0x0112] = 6
    data = encoded(page(size).transpose(Image.Transpose.ROTATE_90), kind, exif=exif)
    assert b"SECRET" in data

    reply = done(send(alice, soup, data, media="image/" + kind.lower()))

    assert reply["photo"] == {"media_type": "image/" + kind.lower(), "width": expected[0], "height": expected[1],
                              "origin": None}
    assert (reply["kind"], reply["drawing"]) == ("photo", None) and reply["version"] > 0 and reply["updated_at"]
    assert shown(alice, soup) == reply
    copy = photo(alice, soup)
    assert b"SECRET" not in copy and digests(platform) == [digest(copy)]
    image = Image.open(io.BytesIO(copy))
    image.load()
    assert image.size == expected and not image.getexif() and "icc_profile" not in image.info
    if min(expected) > 1:
        (width, height), colors = expected, {(0, 0): (255, 0, 0), (1, 0): (0, 255, 0), (0, 1): (0, 0, 255), (1, 1): (255,) * 3}
        for (x, y), color in colors.items():
            spot = (width // 4 + x * width // 2, height // 4 + y * height // 2)
            assert all(abs(a - b) < 12 for a, b in zip(image.convert("RGB").getpixel(spot), color)), spot


@pytest.mark.parametrize("mode", ["1", "P", "L"])
def test_a_shrunk_png_blends_its_shades(platform, mode):
    """Dropping pixels instead would lose thin lines."""
    alice = platform.register()
    soup, lines = recipe(alice), Image.new("L", (3200, 40), "white")
    lines.paste(0, (0, 0, 3200, 20))
    for x in range(0, 3200, 2):
        lines.paste(0, (x, 20, x + 1, 40))
    done(send(alice, soup, encoded(lines.convert(mode))))
    image = Image.open(io.BytesIO(photo(alice, soup))).convert("L")
    assert image.size == (1600, 20) and image.getpixel((800, 4)) < 10 and 90 < image.getpixel((800, 15)) < 165


def test_a_refused_file_keeps_the_old_picture(platform, subtests):
    alice = platform.register()
    soup = recipe(alice)
    saved = done(send(alice, soup))
    before = rows(platform)
    for name, (data, media, status) in {**REFUSED, "over 10 MiB": (padded(SMALL, LIMIT + 1, "PNG"), "image/png", 413)}.items():
        with subtests.test(name):
            reply = send(alice, soup, data, saved["version"], "bad", media)
            refused(reply, status, {413: "too_large", 415: "unsupported_type", 422: "invalid_request"}[status])
            assert reply.json()["detail"]["message"]
            assert rows(platform) == before and shown(alice, soup) == saved


def test_a_file_of_exactly_the_limit_is_kept(platform):
    alice = platform.register()
    assert done(send(alice, recipe(alice), padded(SMALL, LIMIT, "PNG")))["photo"]["width"] == 64


def test_an_oversized_header_is_never_decoded_here(platform, monkeypatch):
    alice, decoded = platform.register(), []
    soup = recipe(alice)
    monkeypatch.setattr(ImageFile.ImageFile, "load_prepare", lambda self: decoded.append(self.size))
    for number, (data, media) in enumerate([(declared_png(20_000, 20_000), "image/png"), (declared_png(5001, 4000), "image/png"),
                                            (declared_jpeg(5001, 4000), "image/jpeg")]):
        refused(send(alice, soup, data, key=str(number), media=media), 422, "invalid_request")
    assert decoded == [] and shown(alice, soup) == EMPTY


def test_a_replaced_photo_loses_its_bytes(platform):
    alice = platform.register()
    soup, stew = recipe(alice), recipe(alice, "stew")
    first = done(send(alice, soup))
    again = done(send(alice, soup, version=first["version"], key="again"))
    assert again["version"] != first["version"] and photo(alice, soup) and len(digests(platform)) == 1
    done(send(alice, stew, key="stew photo"))
    second = done(send(alice, soup, OTHER, again["version"], "other"))
    assert len(digests(platform)) == 2 and Image.open(io.BytesIO(photo(alice, stew))).size == (64, 48)
    done(send(alice, stew, BIG, shown(alice, stew)["version"], "big", "image/jpeg"))
    assert sorted(digests(platform)) == sorted([digest(photo(alice, soup)), digest(photo(alice, stew))])
    done(draw(alice, soup, second["version"]))
    assert digests(platform) == [digest(photo(alice, stew))]


@pytest.mark.parametrize("first_to_go", ["cleared", "replaced", "removed", "image", "import"])
def test_shared_bytes_stay_while_one_record_uses_them(platform, first_to_go):
    alice = platform.register()
    soup, source = recipe(alice), upload(alice, SMALL)
    saved = done(send(alice, soup))
    copy = stored(alice, source)
    assert photo(alice, soup) == copy and digests(platform) == [digest(copy)]
    if first_to_go == "import":
        draft = alice.post("/api/imports", content="Soup\nIngredients\nSalt", headers={
            "Content-Type": "text/plain", "X-Operation-Key": "text"}).json()
        with closing(sqlite3.connect(platform.path)) as db:  # No text file can hold a picture's bytes.
            db.execute("UPDATE import_sources SET digest = ?", (digest(copy),))
            db.commit()
        remove(alice, source, 1)
        gone = done(alice.request("DELETE", f"/api/imports/{draft['id']}", json={"operation_id": "gone"}))
        assert (gone["blob_deleted"], gone["remaining_blob_references"]) == (False, 1)
        assert photo(alice, soup) == copy
        return
    if first_to_go == "image":
        assert done(remove(alice, source, 1))["bytes_deleted"] is False
        assert photo(alice, soup) == copy
        done(clear(alice, soup, saved["version"]))
        assert digest(copy) not in digests(platform)
        return
    if first_to_go == "cleared":
        done(clear(alice, soup, saved["version"]))
    elif first_to_go == "replaced":
        done(send(alice, soup, OTHER, saved["version"], "other"))
    else:
        done(lifecycle(alice, soup["id"], "archive"))
        done(purge(alice, soup["id"]))
    assert stored(alice, source) == copy
    assert done(remove(alice, source, 1))["bytes_deleted"] is True
    assert digest(copy) not in digests(platform)


def test_a_photo_is_served_safely(platform):
    alice = platform.register()
    soup, before = recipe(alice), 0
    refused(alice.get(url(soup) + "/photo"), 404, "not_found")
    for data, media in ((SMALL, "image/png"), (BIG, "image/jpeg")):
        before = done(send(alice, soup, data, before, media, media))["version"]
        headers = alice.get(url(soup) + "/photo").headers
        assert (headers["content-type"], headers["x-content-type-options"], headers["cache-control"]) == (
            media, "nosniff", "no-store")
    done(draw(alice, soup, before))
    refused(alice.get(url(soup) + "/photo"), 404, "not_found")


# Drawings and clearing


def test_a_recipe_has_a_photo_or_a_drawing(platform):
    alice = platform.register()
    soup = recipe(alice)
    assert shown(alice, soup) == EMPTY
    drawn = done(draw(alice, soup))
    assert drawn == {**EMPTY, "kind": "drawing", "version": drawn["version"], "updated_at": drawn["updated_at"],
                     "drawing": SOUP}
    kept = done(send(alice, soup, version=drawn["version"]))
    assert (kept["kind"], kept["drawing"]) == ("photo", None) and shown(alice, soup) == kept
    plain = done(draw(alice, soup, kept["version"], "plain", ingredients=[], dish_type="ice_cream"))
    assert (plain["kind"], plain["photo"], plain["drawing"]) == (
        "drawing", None, {"dish_type": "ice_cream", "color": "orange", "ingredients": []})
    assert digests(platform) == []


INVALID = {
    "dish type": {"dish_type": "sushi"}, "no dish type": {"dish_type": None}, "color": {"color": "#ff0000"},
    "ingredient": {"ingredients": ["squash", "unicorn"]}, "ingredients": {"ingredients": None},
    "seven": {"ingredients": ["squash", "herbs", "cream", "onion", "garlic", "carrot", "leek"]},
    "seven known": {"ingredients": ["squash", "herbs", "cream", "onion", "garlic", "carrot", "celery"]},
    "repeated": {"ingredients": ["squash", "herbs", "squash"]}, "unknown field": {"plate": "blue"},
    "negative": {"version": -1}, "no version": {"version": None}, "reserved key": {"operation_id": "internal:x"},
    "empty key": {"operation_id": ""}, "long key": {"operation_id": "x" * 129},
}


@pytest.mark.parametrize("old", [None, "drawing"])
def test_an_invalid_request_changes_nothing(platform, old):
    alice = platform.register()
    soup = recipe(alice)
    version = done(draw(alice, soup))["version"] if old else 0
    before, valid = rows(platform), {"operation_id": "new", "version": version, **SOUP}
    for name, changes in INVALID.items():
        response = alice.put(url(soup) + "/drawing", json={**valid, **changes})
        assert response.status_code == 422, (name, response.text)
        refused(response, 422, "invalid_request")
    for name in valid:
        assert alice.put(url(soup) + "/drawing", json={k: v for k, v in valid.items() if k != name}).status_code == 422
    headers = {"Content-Type": "image/png", "X-Operation-Key": "new", "X-Picture-Version": str(version)}
    for changes in ({"X-Operation-Key": None}, {"X-Operation-Key": ""}, {"X-Operation-Key": "x" * 129}, {"X-Operation-Key": "internal:x"},
                    {"X-Picture-Version": None}, {"X-Picture-Version": "-1"}, {"X-Picture-Version": "one"}):
        sent = {name: value for name, value in {**headers, **changes}.items() if value is not None}
        refused(alice.put(url(soup) + "/photo", content=SMALL, headers=sent), 422, "invalid_request")
    for body in ({"version": 1}, {"operation_id": "new"}, {"operation_id": "new", "version": 0},
                 {"operation_id": "new", "version": 1, "force": True}, {"operation_id": "internal:x", "version": 1}):
        refused(alice.request("DELETE", url(soup), json=body), 422, "invalid_request")
    assert rows(platform) == before


def test_clearing_leaves_nothing_stored(platform):
    alice = platform.register()
    soup = recipe(alice)
    refused(clear(alice, soup, 1, "none"), 409, "picture_changed")
    for change in (send, draw):
        saved = done(change(alice, soup, key=change.__name__))
        assert done(clear(alice, soup, saved["version"], "clear " + change.__name__)) == EMPTY
        assert shown(alice, soup) == EMPTY
        assert [rows(platform)[table] for table in FILLED] == [[], []]


# Versions, retries and two people


def test_the_later_of_two_changes_is_refused(platform):
    alice = platform.register()
    soup = recipe(alice)
    make(alice)
    carol = joined(platform)
    changes = {"photo": lambda client, version, key: send(client, soup, OTHER, version, key),
               "drawing": lambda client, version, key: draw(client, soup, version, key, color="green"),
               "clear": lambda client, version, key: clear(client, soup, version, key)}
    for first in changes:
        for later in changes:
            for start in ("photo", "drawing", "none"):
                name, version = f"{first} {later} {start} ", shown(alice, soup)["version"]
                if version:
                    done(clear(alice, soup, version, name + "reset"))
                if start == "none" and "clear" in (first, later):
                    continue
                version = 0 if start == "none" else done(changes[start](alice, 0, name + "start"))["version"]
                now = done(changes[first](alice, version, name + "first"))
                before = rows(platform)
                assert refused(changes[later](carol, version, name + "later"), 409, "picture_changed")["version"] == now["version"]
                assert rows(platform) == before and shown(carol, soup) == now


def test_two_changes_at_once_keep_one(platform):
    alice = platform.register()
    soup = recipe(alice)
    make(alice)
    carol = joined(platform)
    replies = fixtures.race_writes(platform.app.state.engine, lambda: send(alice, soup), lambda: draw(carol, soup))
    assert sorted(reply.status_code for reply in replies) == [200, 409]
    kept, lost = sorted(replies, key=lambda reply: reply.status_code)
    assert refused(lost, 409, "picture_changed")["version"] == kept.json()["version"]
    assert shown(alice, soup) == kept.json()
    assert len(digests(platform)) == (kept.json()["kind"] == "photo")


def test_a_version_never_returns(platform):
    alice = platform.register()
    soup = recipe(alice)
    first = done(draw(alice, soup))["version"]
    done(clear(alice, soup, first))
    second = done(send(alice, soup))
    before = rows(platform)
    for late in (send(alice, soup, OTHER, first, "late photo"), draw(alice, soup, first, "late drawing"),
                 clear(alice, soup, first, "late clear")):
        assert refused(late, 409, "picture_changed")["version"] == second["version"]
    assert rows(platform) == before


def test_a_repeated_upload_stores_one_picture(platform, monkeypatch):
    alice = platform.register()
    soup, stew = recipe(alice), recipe(alice, "stew")
    fixtures.discard_success(lambda: send(alice, soup, BIG, media="image/jpeg"))
    first, before = shown(alice, soup), rows(platform)

    def changed(*_):
        raise AssertionError("A repeated upload needs no decoding")
    with monkeypatch.context() as patch:
        patch.setattr(recipe_pictures, "sanitize", changed)
        assert done(send(alice, soup, BIG, media="image/jpeg")) == first
        for other in ({"data": SMALL}, {"media": "image/png"}, {"version": first["version"]}, {"saved": stew}):
            again = {"saved": soup, "data": BIG, "media": "image/jpeg", **other}
            refused(send(alice, **again), 409, "key_reused")
    refused(draw(alice, soup, key="photo"), 409, "key_reused")
    assert rows(platform) == before

    later = done(draw(alice, soup, first["version"]))
    assert done(send(alice, soup, BIG, media="image/jpeg")) == first
    cleared = done(clear(alice, soup, later["version"]))
    assert done(draw(alice, soup, first["version"])) == later
    assert done(clear(alice, soup, later["version"])) == cleared
    assert shown(alice, soup) == EMPTY and digests(platform) == []


def test_a_key_belongs_to_one_recipe(platform):
    alice = platform.register()
    soup, stew = recipe(alice), recipe(alice, "stew")
    drawn = done(draw(alice, soup))
    before = rows(platform)
    refused(draw(alice, stew), 409, "key_reused")
    assert rows(platform) == before and shown(alice, stew) == EMPTY
    done(clear(alice, soup, drawn["version"]))
    other = done(draw(alice, stew, key="other"))
    before = rows(platform)
    refused(clear(alice, stew, drawn["version"]), 409, "key_reused")
    assert rows(platform) == before and shown(alice, stew) == other


def test_two_devices_send_one_upload(platform):
    alice = platform.register()
    phone, soup = platform.login(), recipe(alice)
    replies = fixtures.race_writes(platform.app.state.engine, lambda: send(alice, soup), lambda: send(phone, soup))
    assert done(replies[0]) == done(replies[1]) == shown(alice, soup)
    assert [len(rows(platform)[table]) for table in FILLED] == [1, 1]


class Held:
    """Stops a picture halfway through decoding until `finish` is set."""

    def __init__(self, monkeypatch):
        self.started, self.finish, self.replies = Event(), Event(), []
        load = ImageFile.ImageFile.load

        def held(image):
            self.started.set()
            assert self.finish.wait(10)
            return load(image)
        monkeypatch.setattr(ImageFile.ImageFile, "load", held)

    def during(self, upload, act):
        sender = Thread(target=lambda: self.replies.append(upload()))
        sender.start()
        try:
            assert self.started.wait(10)
            act()
            assert not self.replies
        finally:
            self.finish.set()
            sender.join(10)
        return self.replies[0]


def test_another_write_commits_during_decode(platform, monkeypatch):
    alice = platform.register()
    phone, soup = platform.login(), recipe(alice)
    done(Held(monkeypatch).during(lambda: send(alice, soup), lambda: recipe(phone, "stew")))
    assert len(alice.get("/api/recipes").json()["recipes"]) == 2


def test_an_upload_after_removal_leaves_no_bytes(platform, monkeypatch):
    alice = platform.register()
    phone, soup = platform.login(), recipe(alice)

    def removal():
        done(lifecycle(phone, soup["id"], "archive"))
        done(purge(phone, soup["id"]))
    refused(Held(monkeypatch).during(lambda: send(alice, soup), removal), 404, "not_found")
    assert [rows(platform)[table] for table in FILLED] == [[], []]


def test_a_change_during_decode_is_kept(platform, monkeypatch):
    alice = platform.register()
    soup = recipe(alice)
    make(alice)
    carol = joined(platform)
    late = Held(monkeypatch).during(lambda: send(alice, soup), lambda: done(draw(carol, soup)))
    refused(late, 409, "picture_changed")
    assert shown(alice, soup)["drawing"] == SOUP and digests(platform) == []


def test_a_failure_at_any_write_changes_nothing(platform):
    alice = platform.register()
    engine, soup = platform.app.state.engine, recipe(alice)
    head = {"base_revision": soup["revision_id"], "revision_id": soup["revision_id"]}
    steps = {
        "photo": lambda: send(alice, soup),
        "other photo": lambda: send(alice, soup, OTHER, shown(alice, soup)["version"], "other"),
        "variant": lambda: alice.post(f"/api/recipes/{soup['id']}/variants", json={"operation_id": "variant", **head}),
        "drawing": lambda: draw(alice, soup, shown(alice, soup)["version"]),
        "clear": lambda: clear(alice, soup, shown(alice, soup)["version"]),
        "archive": lambda: lifecycle(alice, soup["id"], "archive"),
    }

    def fails_at_each_write(name, act):
        before, failures = rows(platform), 0
        while True:
            left = [failures]

            def fail(connection, cursor, statement, *_):
                if statement.lstrip().startswith(("INSERT", "UPDATE", "DELETE")):
                    if not left[0]:
                        raise RuntimeError("fixture failure")
                    left[0] -= 1
            event.listen(engine, "before_cursor_execute", fail)
            try:
                response = act()
            except RuntimeError:
                response = None
            finally:
                event.remove(engine, "before_cursor_execute", fail)
            if response is not None:
                assert response.is_success, (name, response.text)
                return failures
            assert rows(platform) == before, (name, failures)
            failures += 1
    counts = {name: fails_at_each_write(name, act) for name, act in steps.items()}
    # Bytes, row, released bytes, observation and saved reply. The variant keeps the last bytes in use.
    assert (counts["photo"], counts["other photo"], counts["drawing"], counts["clear"]) == (4, 5, 3, 3)
    variant = next(item for item in alice.get("/api/recipes").json()["recipes"] if item["id"] != soup["id"])
    assert variant["picture"]["kind"] == "photo"
    done(lifecycle(alice, variant["id"], "archive", "archive variant"))
    seen = purge_preview(alice, f"/api/recipes/{variant['id']}")
    assert fails_at_each_write("removal", lambda: lifecycle(
        alice, variant["id"], "purge", preview_digest=seen["preview_digest"])) > 5
    assert [rows(platform)[table] for table in FILLED] == [[], []]


# The recipe around it


def test_a_picture_leaves_revisions_and_open_edits_alone(platform):
    alice = platform.register()
    phone, soup = platform.login(), recipe(alice)
    before = rows(platform)
    kept = done(send(alice, soup))
    drawn = done(draw(alice, soup, kept["version"]))
    done(clear(alice, soup, drawn["version"]))
    now = done(draw(alice, soup, 0, "again"))
    after = rows(platform)
    assert (after["recipes"], after["revisions"]) == (before["recipes"], before["revisions"])
    assert as_saved(alice.get(f"/api/recipes/{soup['id']}").json()) == soup
    edited = done(phone.put(f"/api/recipes/{soup['id']}", json={
        "operation_id": "edit", "base_revision": soup["revision_id"], "document": {**soup["document"], "title": "Stew"}}))
    assert edited["number"] == 2 and "picture" not in edited["document"]
    assert shown(alice, soup) == now
    done(lifecycle(alice, soup["id"], "restore", revision_id=soup["revision_id"]))
    assert shown(alice, soup) == now
    done(send(alice, soup, version=now["version"], key="after the edit"))


def test_only_the_household_reaches_a_picture(platform):
    alice, bob = platform.register(), platform.register("bob")
    soup, guest = recipe(alice), platform.client()
    saved = done(send(alice, soup))
    before = rows(platform)

    def requests(client, version):
        return [client.get(url(soup)), client.get(url(soup) + "/photo"), send(client, soup, OTHER, version, "x"),
                draw(client, soup, version, "y"), clear(client, soup, version or 1, "z")]
    for response in requests(guest, saved["version"]):
        refused(response, 401, "sign_in_required")
    for version in (0, saved["version"]):
        for response in requests(bob, version):
            assert refused(response, 404, "not_found").keys() == {"code", "message"}
    # Whether the file is good says nothing about the recipe.
    refused(send(bob, soup, b"\x89PNG\r\n\x1a\nbad", 0, "bad"), 404, "not_found")
    assert bob.get("/api/recipes").json() == {"recipes": []}
    assert rows(platform) == before


def test_the_recipe_list_names_kinds_without_bytes(platform):
    alice = platform.register()
    soup, stew, pie = (recipe(alice, key) for key in ("soup", "stew", "pie"))
    done(send(alice, soup))
    done(draw(alice, stew))
    done(lifecycle(alice, stew["id"], "archive"))
    listing = alice.get("/api/recipes?include_archived=true")
    found = {item["id"]: item["picture"] for item in listing.json()["recipes"]}
    assert found == {item["id"]: shown(alice, item) for item in (soup, stew, pie)}
    assert [found[item["id"]]["kind"] for item in (soup, stew, pie)] == ["photo", "drawing", None]
    with closing(sqlite3.connect(platform.path)) as db:
        [(kept, packed)] = db.execute("SELECT digest, compressed FROM source_blobs")
    assert kept not in listing.text and "digest" not in listing.text and len(listing.content) < 2500
    assert zlib.decompress(packed) == photo(alice, soup)


def test_an_archived_recipe_keeps_its_picture(platform):
    alice = platform.register()
    soup = recipe(alice)
    saved = done(send(alice, soup))
    copy = photo(alice, soup)
    done(lifecycle(alice, soup["id"], "archive"))
    before = rows(platform)
    for response in (send(alice, soup, OTHER, saved["version"], "a"), draw(alice, soup, saved["version"], "b"),
                     clear(alice, soup, saved["version"], "c")):
        refused(response, 409, "recipe_archived")
    assert done(send(alice, soup)) == saved, "A retry still gets its reply"
    assert rows(platform) == before and shown(alice, soup) == saved and photo(alice, soup) == copy
    done(lifecycle(alice, soup["id"], "unarchive"))
    done(send(alice, soup, OTHER, saved["version"], "d"))


@pytest.mark.parametrize("change", [send, draw])
def test_removal_takes_the_picture_and_archiving_keeps_it(platform, change):
    alice = platform.register()
    soup = recipe(alice)
    saved = done(change(alice, soup, key="picture"))
    done(lifecycle(alice, soup["id"], "archive"))
    assert shown(alice, soup) == saved
    seen = purge_preview(alice, f"/api/recipes/{soup['id']}")
    assert seen["picture"] == {"kind": saved["kind"], "version": saved["version"]} and seen["blocked_reason"] is None
    done(purge(alice, soup["id"]))
    assert [rows(platform)[table] for table in FILLED] == [[], []]
    refused(alice.get(url(soup)), 404, "not_found")
    refused(change(alice, soup, key="picture"), 410, "removed")


def test_a_variant_has_its_own_picture(platform):
    alice = platform.register()
    soup = recipe(alice)
    edited = done(alice.put(f"/api/recipes/{soup['id']}", json={
        "operation_id": "edit", "base_revision": soup["revision_id"], "document": {**soup["document"], "title": "Stew"}}))

    def variant(key):
        response = alice.post(f"/api/recipes/{soup['id']}/variants", json={
            "operation_id": key, "base_revision": edited["revision_id"], "revision_id": soup["revision_id"]})
        assert response.status_code == 201, response.text
        return response.json()
    assert shown(alice, variant("plain")) == EMPTY
    saved = done(send(alice, soup))
    made = variant("with a photo")
    own = shown(alice, made)
    assert own["photo"] == saved["photo"] and own["version"] != saved["version"]
    assert digests(platform) == [digest(photo(alice, soup))]
    drawn = done(draw(alice, soup, saved["version"]))
    assert shown(alice, made) == own and digests(platform) == [digest(photo(alice, made))]
    drawing = variant("with a drawing")
    done(clear(alice, drawing, shown(alice, drawing)["version"]))
    assert shown(alice, soup) == drawn
    done(lifecycle(alice, made["id"], "archive"))
    done(purge(alice, made["id"]))
    assert digests(platform) == [] and shown(alice, soup) == drawn


def test_a_picture_changed_after_the_preview_stops_removal(platform):
    alice = platform.register()
    phone, soup = platform.login(), recipe(alice)
    version = done(send(alice, soup))["version"]
    base = f"/api/recipes/{soup['id']}"
    for number, change in enumerate([lambda now: send(phone, soup, OTHER, now, "other"), lambda now: draw(phone, soup, now),
                                     lambda now: clear(phone, soup, now), lambda now: draw(phone, soup, 0, "new")]):
        done(lifecycle(alice, soup["id"], "archive", f"archive {number}"))
        seen = purge_preview(alice, base)
        done(lifecycle(phone, soup["id"], "unarchive", f"unarchive {number}"))
        now = done(change(version))
        version = now["version"]
        done(lifecycle(phone, soup["id"], "archive", f"archive again {number}"))
        before = rows(platform)
        refused(lifecycle(alice, soup["id"], "purge", f"purge {number}", preview_digest=seen["preview_digest"]),
                409, "preview_changed")
        assert rows(platform) == before and shown(alice, soup) == now
        done(lifecycle(alice, soup["id"], "unarchive", f"end {number}"))


def test_each_change_records_one_observation(platform):
    alice = platform.register()
    soup = recipe(alice)
    saved = done(send(alice, soup))
    drawn = done(draw(alice, soup, saved["version"]))
    done(alice.get(url(soup)))
    alice.post(f"/api/recipes/{soup['id']}/variants", json={
        "operation_id": "variant", "base_revision": soup["revision_id"], "revision_id": soup["revision_id"]})
    for _ in range(2):
        done(clear(alice, soup, drawn["version"]))
        done(send(alice, soup))
        done(draw(alice, soup, saved["version"]))
        refused(draw(alice, soup, saved["version"], "stale"), 409, "picture_changed")
    with closing(sqlite3.connect(platform.path)) as db:
        events = [json.loads(row) for row, in db.execute("SELECT envelope FROM observations ORDER BY rowid")]
    found = [(event["action"], event["source"], event["revision"], event["result"], event["choice"]) for event in events
             if event["action"].startswith(("recipe.photo", "recipe.drawing", "recipe.picture"))]
    assert found == [("recipe.photo_saved", soup["id"], None, "photo", "deliberate"),
                     ("recipe.drawing_chosen", soup["id"], None, "drawing", "deliberate"),
                     ("recipe.picture_cleared", soup["id"], None, "none", "deliberate")]
    assert [event["action"] for event in events] == ["recipe.saved", "recipe.photo_saved", "recipe.drawing_chosen",
                                                     "recipe.saved", "recipe.fork", "recipe.picture_cleared"]


# The table and recovery


def change_row(instance, sql, *values):
    with closing(sqlite3.connect(instance.path)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute(sql, values)
        db.commit()


def test_the_table_refuses_mixed_and_second_rows(platform):
    alice = platform.register()
    soup, stew = recipe(alice), recipe(alice, "stew")
    done(send(alice, soup))
    done(draw(alice, stew))
    before, words = rows(platform), json.dumps(SOUP)
    a_photo, a_drawing = "WHERE digest IS NOT NULL", "WHERE digest IS NULL"
    for sql in (
            f"UPDATE recipe_pictures SET drawing = '{words}' {a_photo}",
            f"UPDATE recipe_pictures SET drawing = NULL {a_drawing}",
            f"UPDATE recipe_pictures SET digest = NULL, media_type = NULL, width = NULL, height = NULL {a_photo}",
            f"UPDATE recipe_pictures SET digest = NULL, drawing = '{words}' {a_photo}",
            f"UPDATE recipe_pictures SET digest = NULL, drawing = '{words}', media_type = NULL {a_photo}",
            *(f"UPDATE recipe_pictures SET {name} = NULL {a_photo}" for name in ("digest", "media_type", "width", "height")),
            f"UPDATE recipe_pictures SET media_type = 'image/svg+xml' {a_photo}",
            *(f"UPDATE recipe_pictures SET {name} = 0 {a_photo}" for name in ("width", "height")),
            f"UPDATE recipe_pictures SET digest = 'unknown' {a_photo}",
            *(f"UPDATE recipe_pictures SET drawing = '{words}' {a_drawing}" for words in ("soup", "null", "5", "[]")),
            f"UPDATE recipe_pictures SET origin = 'https://example.com/soup.jpg' {a_drawing}",
            "UPDATE recipe_pictures SET version = 0", "UPDATE recipe_pictures SET recipe_id = 'unknown'",
            "DELETE FROM source_blobs",
            "INSERT INTO recipe_pictures SELECT * FROM recipe_pictures",
            """INSERT INTO recipe_pictures (recipe_id, household_id, version, drawing, actor_id, updated_at)
               SELECT recipe_id, household_id, 7, '{}', actor_id, updated_at FROM recipe_pictures"""):
        with pytest.raises(sqlite3.IntegrityError):
            change_row(platform, sql)
    assert rows(platform) == before


def test_a_photo_can_have_a_web_address(platform):
    alice = platform.register()
    soup = recipe(alice)
    assert done(send(alice, soup))["photo"]["origin"] is None
    change_row(platform, "UPDATE recipe_pictures SET origin = ?", "https://example.com/soup.jpg")
    saved = shown(alice, soup)
    assert saved["photo"]["origin"] == "https://example.com/soup.jpg"
    made = alice.post(f"/api/recipes/{soup['id']}/variants", json={
        "operation_id": "variant", "base_revision": soup["revision_id"], "revision_id": soup["revision_id"]}).json()
    assert shown(alice, made)["photo"] == saved["photo"]
    # The next upload came from nowhere else.
    assert done(send(alice, soup, version=saved["version"], key="own"))["photo"]["origin"] is None


def test_pictures_survive_restart_and_restore(tmp_path):
    path, target = tmp_path / "platform.sqlite", tmp_path / "restored" / "platform.sqlite"

    def seen(client):
        items = client.get("/api/recipes").json()["recipes"]
        return [(item, shown(client, item), photo(client, item) if item["picture"]["kind"] == "photo" else None)
                for item in items]
    with fixtures.installation(path) as instance:
        alice = instance.register()
        soup, stew, _ = (recipe(alice, key) for key in ("soup", "stew", "pie"))
        big = done(send(alice, soup, encoded(noise((2000, 1000))), media="image/png"))
        done(draw(alice, stew))
        before, saved = seen(alice), rows(instance, "sessions")
        assert big["photo"]["width"] == 1600
    with fixtures.installation(path) as instance:
        assert seen(instance.login()) == before and rows(instance, "sessions") == saved
    manifest, _ = fixtures.restore_backup(path, target)
    assert manifest["categories"] == {"recipe-picture": 1} and manifest["table_counts"]["recipe_pictures"] == 2
    with fixtures.installation(target) as instance:
        alice = instance.login()
        assert seen(alice) == before and rows(instance, "sessions") == saved
        assert shown(alice, stew)["drawing"]["ingredients"] == ["squash", "herbs", "cream"]
        assert done(send(alice, soup, encoded(noise((2000, 1000))), media="image/png")) == big
        done(clear(alice, soup, big["version"]))
        assert digests(instance) == []
