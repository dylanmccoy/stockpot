"""P23B1a: redacted evaluation bundles. Synthetic fixtures and a temporary database."""
from contextlib import closing
import hashlib
import json
import time
from pathlib import Path
import sqlite3

import pytest
from sqlalchemy import text

from platform_app import evaluation, evaluation_bundle, evaluation_runs
from platform_app.database import read_transaction, write_transaction
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform

BACKEND = Path(__file__).resolve().parents[1]
BUNDLES = "/api/evaluation-bundles"
TWO = ["rep_grouped_bread", "chal_temp_conflict"]
FILE = BACKEND / "tests/fixtures/bundle_v1.json"
FILE_SHA = "2dc85550c0791bc8d87c5e639f96c5e75befe32764aa46133d65a3e8c3400ec2"
DIGESTS = {"chal_temp_conflict": "e9e1bf99794b86a1abea4b29b20fb9b900007b289912ac014b7c9010453b82b7",
           "rep_grouped_bread": "d87d13244d9602f939f9839e47da09544e6cea3334e8760d2369fce166a818c9"}


def preview(client, case_ids=TWO, manifest_id="p09", **more):
    return client.post(BUNDLES + "/preview", json={"manifest_id": manifest_id, "case_ids": case_ids, **more})


def export(client, shown, **changes):
    """Export what a preview showed, with everything in it reviewed unless a change says otherwise."""
    entries = (shown["bundle"] or {"entries": []})["entries"]
    body = {"manifest_id": "p09", "case_ids": TWO, "preview_digest": shown["preview_digest"],
            "reviewed_case_ids": [entry["case_id"] for entry in entries],
            "reviewed_import_ids": shown["attachment_import_ids"], **changes}
    return client.post(BUNDLES + "/export", json=body)


def refusal(response):
    return response.status_code, response.json()["detail"]["code"]


def case(case_id="one", page="<p>1 cup sugar</p>", **changes):
    """One verified case. `page` is its input."""
    digest = hashlib.sha256(page.encode()).hexdigest()
    return {"id": case_id, "split": "representative", "source_family": "family-" + case_id, "page": page,
            "input_path": case_id + ".html", "media_type": "text/html", "origin": "https://synthetic.invalid/r",
            "input_sha256": digest, "review_level": "verified", "accepted": True,
            "correction_origin": "source_correction",
            "verification": {"verified_by": "fixture-curator", "verified_at": "2026-12-18T00:00:00+00:00",
                             "source_digest": digest, "reason": "Checked."},
            "provenance": "Synthetic", "license": "Synthetic", "expected": {
                "title": "Syrup", "ingredients": [{"text": "1 cup sugar", "group": None}], "steps": []}, **changes}


@pytest.fixture
def dataset(tmp_path, monkeypatch):
    """Registers a dataset of the given cases. A second call with the same name replaces its files."""
    def register(*cases, name="one", **changes):
        folder = tmp_path / ("dataset-" + name)
        folder.mkdir(exist_ok=True)
        for item in cases:
            if item["split"] != "held_out":
                (folder / item["input_path"]).write_bytes(item["page"].encode())
        kept = [{key: value for key, value in item.items() if key != "page"} for item in cases]
        (folder / "manifest.json").write_text(json.dumps(
            {"schema_version": 1, "dataset_version": "one-1", "cases": kept, **changes}))
        monkeypatch.setitem(evaluation_runs.MANIFESTS, name, folder / "manifest.json")
    return register


def capture(client, page, key="capture", origin="https://private.example/kitchen"):
    """Import a page, and return its import."""
    response = client.post("/api/imports", content=page.encode(), headers={
        "Content-Type": "text/html", "X-Operation-Key": key, "X-Source-Origin": origin})
    assert response.status_code == 201, response.text
    return response.json()


def dump(platform):
    """Every row of every table."""
    with read_transaction(platform.app.state.engine) as connection:
        names = [name for name, in connection.execute(text(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"))]
        return {name: sorted(map(repr, connection.execute(text(f'SELECT * FROM "{name}"')))) for name in names}


def member(platform, username, beside="alice"):
    """Registration always creates a household, so a second member is inserted."""
    with write_transaction(platform.app.state.engine) as connection:
        connection.execute(text("""INSERT INTO users SELECT :id, household_id, :name, 'unused' FROM users
            WHERE username = :beside"""), {"id": f"member-{username}-id", "name": username, "beside": beside})


def compact(value):
    """The canonical form, written here on its own so that it can disagree with the app."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def test_two_cases_match_the_saved_file(platform):
    saved = FILE.read_bytes()
    assert len(saved) == 3535 and hashlib.sha256(saved).hexdigest() == FILE_SHA

    shown = preview(platform.register("alice")).json()
    assert shown["bundle"] == json.loads(saved)
    assert (shown["byte_size"], shown["preview_digest"]) == (3535, FILE_SHA)
    assert shown["removals"] == shown["exclusions"] == []

    entries = shown["bundle"]["entries"]
    assert {entry["case_id"]: entry["digest"] for entry in entries} == DIGESTS
    for entry in entries:
        digest = entry.pop("digest")
        assert hashlib.sha256(compact(entry)).hexdigest() == digest
    p09 = {case["id"]: case for case in json.loads((BACKEND / "tests/fixtures/p09/manifest.json").read_text())["cases"]}
    for entry in entries:
        case = p09[entry["case_id"]]
        assert entry["expected"] == case["expected"]
        assert entry["input"]["text"] == (BACKEND / "tests/fixtures/p09" / case["input_path"]).read_text()


def test_an_entry_has_exactly_the_v1_fields(platform):
    entry = preview(platform.register()).json()["bundle"]["entries"][1]
    page = entry["input"].pop("text")
    assert entry == {
        "case_id": "rep_grouped_bread", "split": "representative", "source_family": "family-bakery-a",
        "input": {"media_type": "text/html", "origin": "https://synthetic.invalid/bakery-a/country-bread",
                  "sha256": hashlib.sha256(page.encode()).hexdigest()},
        "expected": entry["expected"],
        "verification": {
            "review_level": "verified", "correction_origin": "source_correction", "verified_by": "fixture-curator",
            "verified_at": "2026-12-18T00:00:00+00:00",
            "reason": "Checked visible headings, duplicate salt lines, and ordered steps against saved HTML."},
        "provenance": "Synthetic fixture authored for P09 replay",
        "license": "Synthetic fixture written for Stockpot. No third-party content.",
        "versions": {"dataset": "p09-synthetic-1", "scorer": evaluation.SCORER, "redaction": "bundle-redaction/2"},
        "digest": DIGESTS["rep_grouped_bread"]}
    assert entry["expected"].keys() == {"title", "ingredients", "steps"}


def test_left_out_cases_have_a_reason(platform):
    alice = platform.register()
    chosen = ["excl_household_pref", "excl_unreviewed", "excl_accepted_not_verified", "sealed_pasta",
              "rep_grouped_bread"]
    shown = preview(alice, chosen).json()
    assert [entry["case_id"] for entry in shown["bundle"]["entries"]] == ["rep_grouped_bread"]
    assert {item["id"]: item["code"] for item in shown["exclusions"]} == {
        "excl_household_pref": "household_preference_excluded", "excl_unreviewed": "unreviewed",
        "excl_accepted_not_verified": "accepted_not_verified", "sealed_pasta": "sealed"}
    assert all(item["kind"] == "case" and item["message"] for item in shown["exclusions"])
    assert export(alice, shown, case_ids=chosen).status_code == 200

    nothing = preview(alice, ["excl_unreviewed"]).json()
    assert (nothing["bundle"], nothing["preview_digest"], nothing["byte_size"]) == (None, None, 0)
    assert refusal(export(alice, nothing, case_ids=["excl_unreviewed"], preview_digest="none")) == (
        409, "preview_changed")


@pytest.mark.parametrize(("changes", "field"), [
    ({"id": "one case"}, "case_id"),
    ({"id": "token:abcdef"}, "case_id"),
    ({"source_family": "x0EDSm_wGKPwU5oS7b6SU7n0LtniQ_Tunv9lqmcZwR8"}, "source_family"),
    ({"source_family": "cakes-by-alice"}, "source_family"),
    ({"id": "connect.sid:s3cr3tSess10n"}, "case_id"),
    ({"source_family": "PHPSESSID:9c1f0d2ab34cd56ef"}, "source_family"),
    ({"source_family": "eyJhbGciOiJub25lIn0.eyJwaW4iOjQyfQ.c2ln"}, "source_family"),
    ({"media_type": "image/png"}, "input.media_type"),
    ({"correction_origin": "someone"}, "verification.correction_origin"),
    ({"origin": 5}, "origin"),
    ({"license": ["MIT"]}, "license"),
    ({"expected": {"title": "Syrup", "ingredients": []}}, "expected"),
    ({"expected": {"title": "Syrup", "ingredients": [], "steps": [], "note": "secret plan"}}, "expected"),
    ({"expected": {"title": "Syrup", "ingredients": [{"text": 1, "group": None}], "steps": []}},
     "expected.ingredients[0].text"),
])
def test_a_case_that_does_not_fit_is_left_out(platform, dataset, changes, field):
    odd = case(**changes)
    dataset(odd, case("fits"))
    shown = preview(platform.register(), [odd["id"], "fits"], "one").json()
    assert [entry["case_id"] for entry in shown["bundle"]["entries"]] == ["fits"]
    [left_out] = shown["exclusions"]
    assert left_out["code"] == "unsupported_case" and f"this case. {field} " in left_out["message"]
    assert "secret plan" not in json.dumps(shown)


@pytest.mark.parametrize("moment", ["2026-12-18", "yesterday", "2026-13-01T00:00:00Z", "2026-12-18 by Bob"])
def test_a_verification_needs_a_real_time(platform, dataset, moment):
    one = case()
    dataset({**one, "verification": {**one["verification"], "verified_at": moment}})
    [left_out] = preview(platform.register(), ["one"], "one").json()["exclusions"]
    assert "verification.verified_at" in left_out["message"] and moment not in left_out["message"]


def test_a_page_that_is_not_text_is_left_out(platform, dataset, monkeypatch):
    raw = b"\xff\xfe1 cup"
    digest = hashlib.sha256(raw).hexdigest()
    one = case(input_sha256=digest)
    one["verification"]["source_digest"] = digest
    dataset(case())
    folder = evaluation_runs.MANIFESTS["one"].parent
    (folder / "one.html").write_bytes(raw)
    one.pop("page")
    (folder / "manifest.json").write_text(json.dumps({"schema_version": 1, "dataset_version": "1", "cases": [one]}))
    [left_out] = preview(platform.register(), ["one"], "one").json()["exclusions"]
    assert left_out["code"] == "unsupported_case"


def test_a_source_that_is_not_text_is_left_out(platform, monkeypatch):
    alice = platform.register()
    saved = capture(alice, "<h1>Soup</h1><p>1 cup oats</p>")
    monkeypatch.setattr(evaluation_bundle.source_blobs, "stored_bytes", lambda *_: b"\xff\xfe1 cup")
    shown = preview(alice, import_ids=[saved["id"]]).json()
    assert len(shown["bundle"]["entries"]) == 2 and shown["bundle"]["attachments"] == []
    assert [(item["kind"], item["id"], item["code"]) for item in shown["exclusions"]] == [
        ("import", saved["id"], "not_text")]


# --- Sealed families --------------------------------------------------------------

def test_related_held_out_cases_seal_a_family(platform, dataset, monkeypatch):
    held = case("s", "<p>Held page</p>", split="held_out", source_family="family-x", input_path="secret-path.html",
                expected={"title": "Held title", "ingredients": [], "steps": []})
    dataset(case("a", "<p>1</p>", source_family="Family-X "),
            case("b", "<p>Held page</p>", split="challenge", source_family="family-y"),
            case("c", "<p>3</p>", split="challenge", source_family="family-y"),
            case("d", "<p>4</p>", source_family="family-z"),
            case("e", "<p>5</p>", source_family="family-x", review_level="unreviewed"))
    dataset(held, name="two")
    opened = []
    read = evaluation.case_input
    monkeypatch.setattr(evaluation, "case_input", lambda path, item: opened.append(item["id"]) or read(path, item))

    alice = platform.register()
    response = preview(alice, ["a", "b", "c", "d", "e"], "one")
    shown = response.json()
    assert [entry["case_id"] for entry in shown["bundle"]["entries"]] == ["d"]
    sealed = {"kind": "case", "code": "sealed",
              "message": "Held back for final testing, together with everything related to it."}
    assert shown["exclusions"] == [{**sealed, "id": case_id} for case_id in "abce"]
    assert preview(alice, ["s"], "two").json()["exclusions"] == [{**sealed, "id": "s"}]
    assert opened == ["d"]

    listed = alice.get(BUNDLES + "/choices")
    manifests = {item["manifest_id"]: item for item in listed.json()["manifests"]}
    assert [item["case_id"] for item in manifests["one"]["cases"]] == ["d"]
    assert (manifests["one"]["sealed_count"], manifests["two"]["sealed_count"]) == (4, 1)
    for answer in (response.text, listed.text):
        for secret in ("Held page", "Held title", "secret-path", held["input_sha256"], "family-x", "Family-X", '"s"'):
            assert secret not in answer


def test_a_sealed_page_cannot_be_attached(platform, dataset):
    dataset(case("d", "<p>4</p>"))
    page = "<h1>Held</h1><p>1 cup rice</p>"
    dataset(case("s", page, split="held_out", input_sha256=hashlib.sha256(page.encode()).hexdigest().upper()), name="two")
    alice = platform.register()
    held, other = capture(alice, page), capture(alice, "<h1>Other</h1><p>1 cup oats</p>", "other",
                                                "https://other.example/kitchen")
    # Another capture of the held-out page's own address is the same source.
    again = capture(alice, "<h1>Held</h1><p>1 cup of rice</p>", "again")
    shown = preview(alice, ["d"], "one", import_ids=[held["id"], other["id"], again["id"]]).json()
    assert shown["attachment_import_ids"] == [other["id"]]
    assert [(item["kind"], item["id"], item["code"]) for item in shown["exclusions"]] == [
        ("import", identity, "sealed") for identity in sorted([held["id"], again["id"]])]


# --- Redaction --------------------------------------------------------------------

TOKEN = "x0EDSm_wGKPwU5oS7b6SU7n0LtniQ_Tunv9lqmcZwR8"
COOKIE = "9c1f0d2ab34cd56ef7890a1b2c3d4e5f"


# Wording, what is left of it, and the kinds that were removed.
REDACTIONS = [
    ("Saved by household 0b9f7a52-3c1d-4e8a-9f60-7d2c41a5e913", "Saved by household [REDACTED]", ["identifier"]),
    (f"Your visit {TOKEN} was saved", "Your visit [REDACTED] was saved", ["token"]),
    (f"PHPSESSID={COOKIE}; path=/", "PHPSESSID=[REDACTED]; path=/", ["token"]),
    ("PHPSESSID=short1; connect.sid=s%3Aab; sid=k9", "PHPSESSID=[REDACTED]; connect.sid=[REDACTED]; sid=[REDACTED]",
     ["token"]),
    (f'<input name="PHPSESSID" value="{COOKIE}">', '<input name="PHPSESSID" value="[REDACTED]">', ["token"]),
    ("Authorization: Bearer abc.def.ghi-123", "Authorization: Bearer [REDACTED]", ["bearer_token"]),
    ("Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [REDACTED]", ["secret_assignment"]),
    # Long enough for the last rules, which would leave its end.
    ('{"Proxy-Authorization": "Basic dXNlcm5hbWU6UGFzc3dvcmQxMjM0NQ=="}',
     '{"Proxy-Authorization": "Basic [REDACTED]"}', ["secret_assignment"]),
    (r'{\"Authorization\":\"Basic YTpi\"}', r'{\"Authorization\":\"Basic [REDACTED]\"}', ["secret_assignment"]),
    # The ways that scripts, settings and escaped page data write the header.
    ('x.setRequestHeader("Authorization", "Basic dXNlcjpwYXNz")',
     'x.setRequestHeader("Authorization", "Basic [REDACTED]")', ["secret_assignment"]),
    ("headers: {Authorization: `Basic dXNlcjpwYXNz`}", "headers: {Authorization: `Basic [REDACTED]`}",
     ["secret_assignment"]),
    ("headers['Authorization'] = 'Basic dXNlcjpwYXNz'", "headers['Authorization'] = 'Basic [REDACTED]'",
     ["secret_assignment"]),
    ("{&quot;Authorization&quot;:&quot;Basic dXNlcjpwYXNz&quot;}",
     "{&quot;Authorization&quot;:&quot;Basic [REDACTED]&quot;}", ["secret_assignment"]),
    ("f(&#39;Authorization&#39;, &#39;Basic dXNlcjpwYXNz&#39;)",
     "f(&#39;Authorization&#39;, &#39;Basic [REDACTED]&#39;)", ["secret_assignment"]),
    *((f"{{{mark}Authorization{mark}: {mark}Basic dXNlcjpwYXNz{mark}}}",
       f"{{{mark}Authorization{mark}: {mark}Basic [REDACTED]{mark}}}", ["secret_assignment"])
      for mark in ("&#34;", "&#039;", "&#x27;", "&#x22;", r"\u0022", r"\u0027")),
    ('{"name": "Authorization", "value": "Basic dXNlcjpwYXNz"}', '{"name": "Authorization", "value": "Basic [REDACTED]"}',
     ["secret_assignment"]),
    (r'{\"key\":\"Authorization\",\"value\":\"Basic dXNlcjpwYXNz\"}',
     r'{\"key\":\"Authorization\",\"value\":\"Basic [REDACTED]\"}', ["secret_assignment"]),
    ('<add key="Authorization" value="Basic dXNlcjpwYXNz"/>', '<add key="Authorization" value="Basic [REDACTED]"/>',
     ["secret_assignment"]),
    ("HTTP_AUTHORIZATION=Basic dXNlcjpwYXNz", "HTTP_AUTHORIZATION=Basic [REDACTED]", ["secret_assignment"]),
    ("proxy_authorization: Basic dXNlcjpwYXNz", "proxy_authorization: Basic [REDACTED]", ["secret_assignment"]),
    ("'Authorization' => \"Basic dXNlcjpwYXNz\"", "'Authorization' => \"Basic [REDACTED]\"", ["secret_assignment"]),
    ("Basic buttermilk pancakes", "Basic buttermilk pancakes", None),
    ("With authorization, basic training starts", "With authorization, basic training starts", None),
    ("password: hunter2", "password: [REDACTED]", ["secret_assignment"]),
    ("Mail cook@home.example or call 555-867-5309", "Mail [REDACTED] or call [REDACTED]", ["email", "phone"]),
    ("Mail alice@home.example", "Mail [REDACTED]", ["email"]),
    ("Checked by Alice on 2026-12-18.", "Checked by [REDACTED] on [REDACTED].", ["phone", "username"]),
    ("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----", "[REDACTED]", ["private_key"]),
    # One rule must not break the shape that another one looks for.
    ("Authorization: Bearer ya29a0AfH6SMBx7Qm2Lk9Pz4Rt8+Wq/Hunter/Secret+Tail==", "Authorization: Bearer [REDACTED]",
     ["bearer_token"]),
    ("Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJwaW4iOiI0MiJ9.c2lnbmF0dXJl", "Bearer [REDACTED]",
     ["bearer_token"]),
    ("saw eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJwaW4iOiI0MiJ9.c2lnbmF0dXJl here", "saw [REDACTED] here", ["token"]),
    ("defaultDatabaseAdministratorAccountPassword: correct horse battery", "[REDACTED]: [REDACTED]",
     ["secret_assignment", "token"]),
    ("PAYMENTS_GATEWAY_PRODUCTION2024_SECRET_KEY=s3cr3tvalue", "[REDACTED]=[REDACTED]",
     ["secret_assignment", "token"]),
    ("Mail john.smithfamilykitchen1985recipes@smithhouse.net", "Mail [REDACTED]", ["email"]),
    ("-----BEGIN PRIVATE KEY-----MIIEvQIBADANBgkqhkiG9w0BAQEFAASC+BKcwggSj/AgEAAoIBAQC7\nVJTUt9Us8cKj+MzEfYyj\n"
     "-----END PRIVATE KEY-----", "[REDACTED]", ["private_key"]),
    ("sid=0b9f7a52-3c1d-4e8a-9f60-7d2c41a5e913.Zm9vYmFyc2ln", "sid=[REDACTED]", ["token"]),
    ("Mail 0b9f7a52-3c1d-4e8a-9f60-7d2c41a5e913@home.example", "Mail [REDACTED]", ["email"]),
    ("Visit x0EDSm_1234567890-abcDEF12345678", "Visit [REDACTED]", ["token"]),
    # A named session loses its whole value, however short or oddly written it is.
    ("Set-Cookie: session=k9xyz; path=/", "Set-Cookie: [REDACTED]", ["token"]),
    ("Cookie: auth=k9xyz; theme=dark\nServes 4", "Cookie: [REDACTED]\nServes 4", ["token"]),
    ('{"sid": "k9", "b": 1}', '{"sid": "[REDACTED]", "b": 1}', ["token"]),
    ("ASPSESSIONIDQQ=k9xyz", "ASPSESSIONIDQQ=[REDACTED]", ["token"]),
    ("session=hckkw1lxZMSmBYoAWBoisi3lBHJDPS5E/ti2uDV+RM0=", "session=[REDACTED]", ["token"]),
    ("var laravel_session = 'k9 x,y;z';", "var laravel_session = '[REDACTED]';", ["token"]),
    (r'{\"session\":\"k9xyz\",\"b\":1}', r'{\"session\":\"[REDACTED]\",\"b\":1}', ["token"]),
    ('"session": {"id": "k9xyz", "user": {"n": 1}}, "b": 1', '"session": [REDACTED], "b": 1', ["token"]),
    ('{"name": "connect.sid", "value": "k9xyz"}', '{"name": "connect.sid", "value": "[REDACTED]"}', ["token"]),
    ('<input name="session" type="hidden" value="k9xyz">', '<input name="session" type="hidden" value="[REDACTED]">',
     ["token"]),
    ("PHPSESSID: k9, session: k9xyz and sid: 'k9'", "PHPSESSID: [REDACTED], session: [REDACTED] and sid: '[REDACTED]'",
     ["token"]),
    ("session_token: A6+OBwfrfO/bjePwDHhlHw==", "session_token: [REDACTED]", ["secret_assignment", "token"]),
    ("key hckkw1lxZMSmBYoA/WBoisi3lBHJDPS5E+ti2uDVRM0= end", "key [REDACTED] end", ["token"]),
    ("Session: knead 45min, then rest. Possessions: 2 bowls", "Session: knead 45min, then rest. Possessions: 2 bowls",
     None),
    ("Session: 45min of kneading", "Session: 45min of kneading", None),
    ('<p class="session">Knead</p>', '<p class="session">Knead</p>', None),
    ("https://soup.example/2026/recipes/Tomato/soup1", "https://soup.example/2026/recipes/Tomato/soup1", None),
    # A bracket runs to its match and a quote to its own kind, however deep they are.
    ('"session": {"a": {"b": {"c": ["k9xyz"]}}}, "b": 1', '"session": [REDACTED], "b": 1', ["token"]),
    ('{"session": ["k9xyz"], "sessions": [{"id": "k9xyz"}]}', '{"session": [REDACTED], "sessions": [REDACTED]}',
     ["token"]),
    ('"session": {"a": "}", "b": "k9\\"}"}, "b": 1', '"session": [REDACTED], "b": 1', ["token"]),
    ('"session": {\n  "id": "k9xyz"\n}, "b": 1', '"session": [REDACTED], "b": 1', ["token"]),
    (r'{\"session\":{\"id\":\"k}9\\\"\"},\"b\":1}', r'{\"session\":[REDACTED],\"b\":1}', ["token"]),
    ("{session: {id: 'k9xyz'}, b: 1}", "{session: [REDACTED], b: 1}", ["token"]),
    ("""session = JSON.parse('{"id":"k9xyz"}'); b = 1""", "session = [REDACTED]; b = 1", ["token"]),
    ('"session_id": {"a": "k9xyz"}, "b": 1', '"session_id": [REDACTED], "b": 1', ["token"]),
    # Without an end, a quote stops at its line and a bracket at the next closing tag or the end.
    ("<p>var sid = '" + "\\" * 34, "<p>var sid = '[REDACTED]", ["token"]),
    ("sid = 'k9 xyz\nServes 4", "sid = '[REDACTED]\nServes 4", ["token"]),
    ("PHPSESSID={abc123", "PHPSESSID=[REDACTED]", ["token"]),
    ('<p>"session": {"id": "k9xyz",\n "n": 1</p><p>Serves 4</p>',
     '<p>"session": [REDACTED]</p><p>Serves 4</p>', ["token"]),
    # Every separator, pair and escape that a label may have.
    ("'session' => 'k9xyz', session == \"k9xyz\"", "'session' => '[REDACTED]', session == \"[REDACTED]\"", ["token"]),
    ("session[id]=k9xyz&b=1 and Session ID: k9xyz", "session[id]=[REDACTED]&b=1 and Session ID: [REDACTED]", ["token"]),
    (r'"https://soup.example/?a=1\u0026sid=k9xyz"', r'"https://soup.example/?a=1\u0026sid=[REDACTED]"', ["token"]),
    ('<meta name="session" content="k9xyz">', '<meta name="session" content="[REDACTED]">', ["token"]),
    ("<input name=sid value=k9xyz>", "<input name=sid value=[REDACTED]>", ["token"]),
    ('{"name": "sid",\n "value": "k9xyz"}', '{"name": "sid",\n "value": "[REDACTED]"}', ["token"]),
    (r'"Cookie": "a=\"x\"; b=k9xyz", "c": 1', '"Cookie": "[REDACTED]", "c": 1', ["token"]),
    ("""localStorage.setItem("sid", "k9"); f(['session', 'title'])""",
     """localStorage.setItem("sid", "[REDACTED]"); f(['session', 'title'])""", ["token"]),
    ("""setItem('sid' , 'k9'); {sid:(window.s||"k9xyz")}""", "setItem('sid' , '[REDACTED]'); {sid:[REDACTED]}",
     ["token"]),
    ("setItem(\n" + " " * 24 + "'sid',\n 'k9')", "setItem(\n" + " " * 24 + "'sid',\n '[REDACTED]')", ["token"]),
    ("session: 4815162s, sid: step4815162", "session: [REDACTED], sid: [REDACTED]", ["token"]),
    (r"a=1\x26sid=k9xyz", r"a=1\x26sid=[REDACTED]", ["token"]),
    # A tag ends an unquoted cookie header, and its closing form a quote that never closes.
    ("<p>Cookie: a=k9xyz</p><p>sid='k9xyz</p>", "<p>Cookie: [REDACTED]</p><p>sid='[REDACTED]</p>", ["token"]),
    # Recipe wording stays.
    ("Session: 1h30min rest", "Session: 1h30min rest", None),
    ("Session: gas4 oven", "Session: gas4 oven", None),
    ("Session: (30 min) rest", "Session: (30 min) rest", None),
    (".session-list:hover{color:red}", ".session-list:hover{color:red}", None),
    ("?description=Easy+Chicken+Tacos+30+Minutes", "?description=Easy+Chicken+Tacos+30+Minutes", None),
    ("malice in 1 cup sugar", "malice in 1 cup sugar", None),
    ("Country-Bread-With-Roasted-Garlic-And-2-Tomatoes", "Country-Bread-With-Roasted-Garlic-And-2-Tomatoes", None),
    ("Bake at 350 degrees for 25 - 30 minutes", "Bake at 350 degrees for 25 - 30 minutes", None),
]


def test_redaction_table(platform, dataset):
    names = [f"case-{number:03}" for number in range(len(REDACTIONS))]
    dataset(*(case(name, page=wording, provenance=wording) for name, (wording, _, _) in zip(names, REDACTIONS)))
    alice = platform.register("alice")
    response = preview(alice, names, "one")
    shown = response.json()
    assert [(entry["case_id"], entry["input"]["text"], entry["provenance"]) for entry in shown["bundle"]["entries"]] == [
        (name, expected, expected) for name, (_, expected, _) in zip(names, REDACTIONS)]
    assert [(item["kind"], item["id"], item["path"], item["categories"]) for item in shown["removals"]] == [
        ("case", name, path, kinds) for name, (_, _, kinds) in zip(names, REDACTIONS) if kinds
        for path in ("input.text", "provenance")]
    file = export(alice, shown, manifest_id="one", case_ids=names)
    assert file.json() == shown["bundle"]
    for secret in (TOKEN, COOKIE, "0b9f7a52", "short1", "hunter2", "abc.def", "home.example", "867-5309", "Hunter", "eyJ", "dXNl", "YTpi",
                   "c2ln", "k9", "481516", "hckk", "RM0", "HhlH", "horse", "s3cr3t", "smith", "MIIE", "VJTU", "Zm9v", "1234567890"):
        assert secret not in response.text and secret not in file.text


@pytest.mark.parametrize("unit", [
    " ", "\n", "\\", '\\"', "'\"`", "{", "}", "(", "session={\n", "session={</", "sid='</", "session:", "session=a:sid=",
    '"sid" value:', "session[", "{'", "Cookie: a=(\n", "Authorization: Basic ", "Authorization&quot;", '"Authorization" , ', '"Authorization" value', "Authorization\\u0022", "1.", 'f("sid",', "a+"])
def test_hostile_text_is_read_in_one_pass(unit):
    """A pattern that reads the same text again and again would take minutes here."""
    identifiers = evaluation_bundle.Identifiers("household", [{"id": "member", "username": "alice"}])
    started = time.monotonic()
    for start in ("", "Cookie:", "session", "session:", "session: ", "session=", "session='", "session={", "session['",
                  '"sid" value', 'f("sid"'):
        text = start + unit * (2**16 // len(unit))
        once = evaluation_bundle._redact(text, identifiers)[0]
        assert evaluation_bundle._redact(once, identifiers)[:2] == (once, 0)
    assert time.monotonic() - started < 20


def test_removals_are_counted(platform, dataset):
    dataset(case(page="a@b.example, c@d.example and PHPSESSID=k9"))
    response = preview(platform.register(), ["one"], "one")
    assert response.json()["removals"] == [
        {"kind": "case", "id": "one", "path": "input.text", "categories": ["email", "token"], "count": 3}]


def test_a_private_group_heading_is_redacted(platform, dataset):
    dataset(case(expected={"title": "Syrup by bob@home.example", "steps": [], "ingredients": [
        {"text": "1 cup sugar", "group": "From bob@home.example"}]}))
    [entry] = preview(platform.register(), ["one"], "one").json()["bundle"]["entries"]
    assert entry["expected"] == {"title": "Syrup by [REDACTED]", "steps": [], "ingredients": [
        {"text": "1 cup sugar", "group": "From [REDACTED]"}]}


def test_household_identifiers_are_removed(platform, dataset):
    alice = platform.register("alice")
    member(platform, "ben.b")
    platform.register("carol")
    with read_transaction(platform.app.state.engine) as connection:
        household, user = connection.execute(text(
            "SELECT household_id, id FROM users WHERE username = 'alice'")).one()
    private = f"{household.upper()} x{user}x member-BEN.B-id by Alice and Ben.B, not carol"
    dataset(case(page=private, provenance=private, origin="https://synthetic.invalid/alice/r?token=abc#ben.b",
                 verification={**case()["verification"], "verified_by": "alice", "reason": private,
                               "source_digest": hashlib.sha256(private.encode()).hexdigest()}))
    saved = capture(alice, f"<h1>Soup</h1><p>{private}</p>")
    shown = preview(alice, ["one"], "one", import_ids=[saved["id"]]).json()
    file = export(alice, shown, manifest_id="one", case_ids=["one"], import_ids=[saved["id"]])
    assert file.status_code == 200
    written = file.text.casefold()
    for name in (household, user, "member-", "alice", "ben.b", "token", saved["id"], saved["source"]["source_id"]):
        assert name.casefold() not in written
    [entry] = file.json()["entries"]
    assert entry["input"]["text"] == "[REDACTED] x[REDACTED]x [REDACTED] by [REDACTED] and [REDACTED], not carol"
    assert entry["input"]["origin"] == "https://synthetic.invalid/[REDACTED]/r"
    assert "carol" in file.json()["attachments"][0]["text"]


def test_a_username_that_is_a_recipe_word(platform, dataset):
    eggs = {"title": "Eggs", "ingredients": [{"text": "1 egg", "group": None}], "steps": []}
    dataset(case("boiled", expected=eggs, page="<p>1 egg</p>"),
            case("grouped", expected={"title": "Bun", "ingredients": [{"text": "1 bun", "group": "Egg wash"}], "steps": []}),
            case("plain", page="<p>2 cups eggplant</p>"))
    cook = platform.register("egg")
    shown = preview(cook, ["boiled", "grouped", "plain"], "one").json()
    assert {item["id"]: item["code"] for item in shown["exclusions"]} == {
        "boiled": "username_in_recipe", "grouped": "username_in_recipe"}
    assert [entry["input"]["text"] for entry in shown["bundle"]["entries"]] == ["<p>2 cups eggplant</p>"]
    # Another household's cook keeps the wording too.
    other = preview(platform.register("alice"), ["boiled"], "one").json()
    assert other["bundle"]["entries"][0]["expected"] == eggs


@pytest.mark.parametrize("username", ["html", "redacted", "source_correction", "verified", "2026-12-18"])
def test_a_username_like_a_fixed_word_changes_no_code(platform, dataset, username):
    dataset(case(page="Call 555-867-5309"))
    shown = preview(platform.register(username), ["one"], "one").json()
    [entry] = shown["bundle"]["entries"]
    assert entry["input"]["media_type"] == "text/html" and entry["input"]["text"] == "Call [REDACTED]"
    assert entry["verification"]["verified_at"] == "2026-12-18T00:00:00+00:00"


def test_no_hash_of_the_original_text(platform, dataset):
    page = "Call 555-867-5309"
    original = hashlib.sha256(page.encode()).hexdigest()
    dataset(case(page=page))
    alice = platform.register()
    saved = capture(alice, f"<p>{page}</p>")
    response = preview(alice, ["one"], "one", import_ids=[saved["id"]])
    file = export(alice, response.json(), manifest_id="one", case_ids=["one"], import_ids=[saved["id"]])
    for answer in (response.text, file.text):
        assert original not in answer and saved["source"]["digest"] not in answer
    assert file.json()["entries"][0]["input"]["sha256"] == hashlib.sha256(b"Call [REDACTED]").hexdigest()
    assert file.json()["attachments"][0]["sha256"] == hashlib.sha256(b"<p>Call [REDACTED]</p>").hexdigest()


def test_a_key_across_fields_is_refused(platform, dataset):
    lines = ["-----BEGIN PRIVATE KEY-----", "MIIEvQIBADANBg", "-----END PRIVATE KEY-----"]
    dataset(case(expected={"title": "Syrup", "ingredients": [], "steps": [
        {"text": line, "group": None} for line in lines]}))
    alice = platform.register()
    refused = preview(alice, ["one"], "one")
    assert refusal(refused) == (422, "invalid_request")
    assert "one.expected.steps[0].text" in refused.json()["detail"]["message"] and "MIIE" not in refused.text
    sent = {"preview_digest": "x", "bundle": None, "attachment_import_ids": []}
    assert refusal(export(alice, sent, manifest_id="one", case_ids=["one"])) == (422, "invalid_request")


def test_only_named_fields_leave(platform, dataset):
    note = "Grandma hides the good butter behind the peas"
    one = case(notes=note, household_note=note)
    dataset({**one, "verification": {**one["verification"], "note": note}}, notes=note)
    alice = platform.register()
    fixtures.recipe(alice, document={"title": "Peas", "steps": [{"text": note}]})
    saved = capture(alice, "<h1>Private soup title</h1><p>1 cup oats</p>", origin="https://private.example/kitchen")
    edited = alice.put("/api/imports/" + saved["id"], json={
        "operation_id": "edit", "draft_id": saved["draft_id"], "document": fixtures.whole(
            {**saved["document"], "steps": [{"text": note}]})})
    assert edited.status_code == 200, edited.text
    shown = preview(alice, ["one"], "one", import_ids=[saved["id"]]).json()
    file = export(alice, shown, manifest_id="one", case_ids=["one"], import_ids=[saved["id"]])
    assert file.json()["attachments"] == [{
        "media_type": "text/html", "text": "<h1>Private soup title</h1><p>1 cup oats</p>",
        "sha256": hashlib.sha256(b"<h1>Private soup title</h1><p>1 cup oats</p>").hexdigest()}]
    for private in (note, "note", "private.example", saved["id"], saved["draft_id"], saved["source"]["source_id"],
                    saved["source"]["captured_at"], "recipe-source", "utf-8", "one.html", "source_digest"):
        assert private not in file.text


# --- Sources, review and drift ----------------------------------------------------

def test_sources_need_their_own_choice_and_review(platform):
    alice = platform.register()
    saved = capture(alice, "<h1>Soup</h1><p>Call 555-867-5309</p>")
    assert [item["title"] for item in alice.get(BUNDLES + "/choices").json()["imports"]] == ["Soup"]
    assert preview(alice).json()["bundle"]["attachments"] == []

    shown = preview(alice, import_ids=[saved["id"]]).json()
    [attached] = shown["bundle"]["attachments"]
    assert attached["text"] == "<h1>Soup</h1><p>Call [REDACTED]</p>"
    assert shown["removals"] == [
        {"kind": "import", "id": saved["id"], "path": "text", "categories": ["phone"], "count": 1}]
    refused = export(alice, shown, import_ids=[saved["id"]], reviewed_import_ids=[])
    assert refusal(refused) == (422, "review_required")
    assert (refused.json()["detail"]["case_ids"], refused.json()["detail"]["import_ids"]) == ([], [saved["id"]])
    assert export(alice, shown, import_ids=[saved["id"]]).json()["attachments"] == [attached]


def test_unreviewed_text_is_refused(platform):
    alice = platform.register()
    shown = preview(alice).json()
    for reviewed, missing in ([], sorted(TWO)), (["rep_grouped_bread"], ["chal_temp_conflict"]):
        refused = export(alice, shown, reviewed_case_ids=reviewed)
        assert refusal(refused) == (422, "review_required")
        assert refused.json()["detail"]["case_ids"] == missing


def test_export_returns_the_previewed_bytes(platform):
    alice = platform.register()
    file = export(alice, preview(alice, list(reversed(TWO))).json())
    assert file.status_code == 200 and file.content == FILE.read_bytes()
    assert file.headers["content-type"] == "application/json"
    assert file.headers["content-disposition"] == 'attachment; filename="stockpot-evaluation-bundle-v1.json"'
    assert (file.headers["cache-control"], file.headers["x-content-type-options"]) == ("no-store", "nosniff")


@pytest.mark.parametrize("shared", ["bytes", "source"])
def test_a_deleted_import_cannot_be_exported(platform, shared):
    alice = platform.register()
    cards = "".join(f"""<script type="application/ld+json">{{"@type": "Recipe", "name": "{name}",
        "recipeIngredient": ["1 cup oats"], "recipeInstructions": ["Stir."]}}</script>""" for name in ("Soup", "Pie"))
    first = capture(alice, cards)
    if shared == "bytes":
        second = capture(alice, cards, "again")
        assert second["source"]["source_id"] != first["source"]["source_id"]
    else:
        chosen = alice.post(f"/api/imports/{first['id']}/candidate", json={
            "operation_id": "card", "draft_id": first["draft_id"], "index": 1})
        assert chosen.status_code == 200, chosen.text
        second = chosen.json()
        assert second["source"]["source_id"] == first["source"]["source_id"]
    assert second["id"] != first["id"]
    shown = {item["id"]: preview(alice, import_ids=[item["id"]]).json() for item in (first, second)}
    gone = alice.request("DELETE", "/api/imports/" + first["id"], json={"operation_id": "delete"})
    assert gone.status_code == 200 and gone.json()["blob_deleted"] is False

    assert refusal(export(alice, shown[first["id"]], import_ids=[first["id"]])) == (404, "not_found")
    kept = export(alice, shown[second["id"]], import_ids=[second["id"]])
    assert kept.status_code == 200 and kept.json()["attachments"][0]["text"] == cards


def test_changed_bundle_is_refused(platform, dataset, monkeypatch):
    alice = platform.register("alice")
    first = case(page="<p>1 cup sugar from mildred</p>")
    held = case("s", "<p>held</p>", split="held_out", source_family="family-one")
    dataset(first)
    shown = preview(alice, ["one"], "one").json()

    def answer():
        response = export(alice, shown, manifest_id="one", case_ids=["one"], reviewed_case_ids=["one"])
        return response.status_code if response.status_code == 200 else refusal(response)

    changed = (409, "preview_changed")
    assert answer() == 200
    for changes in ({"license": "Other"}, {"provenance": None}, {"review_level": "unreviewed"},
                    {"expected": {**first["expected"], "title": "Sirup"}},
                    {"verification": {**first["verification"], "reason": "Checked twice."}}):
        dataset({**first, **changes})
        assert answer() == changed, changes
    dataset(first, dataset_version="one-2")
    assert answer() == changed
    # Nothing that leaves has changed.
    dataset({**first, "accepted": False}, case("extra"), notes="Other")
    assert answer() == 200
    dataset(held, name="two")
    assert answer() == changed
    monkeypatch.delitem(evaluation_runs.MANIFESTS, "two")
    with monkeypatch.context() as patch:
        patch.setattr(evaluation_bundle, "REDACTION", "bundle-redaction/3")
        assert answer() == changed
    member(platform, "nobody")
    assert answer() == 200
    member(platform, "mildred")
    assert answer() == changed


def test_another_member_can_export_the_same_file(platform):
    alice = platform.register("alice")
    shown = preview(alice).json()
    carol = platform.register("carol")
    with write_transaction(platform.app.state.engine) as connection:
        connection.execute(text("""UPDATE users SET household_id =
            (SELECT household_id FROM users WHERE username = 'alice') WHERE username = 'carol'"""))
    assert export(carol, shown).content == FILE.read_bytes()


# --- Limits and refusals ----------------------------------------------------------

@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf"), "\ud800"])
def test_unwritable_values_are_refused(platform, dataset, value):
    dataset(case("fits"), case(expected={"title": "Syrup", "ingredients": [
        {"text": "1 cup sugar", "group": None, "amount": value}], "steps": []}))
    refused = preview(platform.register(), ["one", "fits"], "one")
    assert refusal(refused) == (422, "invalid_request")
    assert refused.json()["detail"]["message"].startswith("one: expected.ingredients[0].amount ")


def test_non_finite_numbers_are_refused(platform, dataset):
    one = case()
    dataset({**one, "verification": {**one["verification"], "score": "HUGE"}})
    path = evaluation_runs.MANIFESTS["one"]
    path.write_text(path.read_text().replace('"HUGE"', "1e999"))
    alice = platform.register()
    refused = preview(alice, ["one"], "one")
    assert refused.json()["detail"]["message"] == "one: verification.score is not a finite number."
    sent = {"preview_digest": "x", "bundle": None, "attachment_import_ids": []}
    assert refusal(export(alice, sent, manifest_id="one", case_ids=["one"])) == (422, "invalid_request")
    with pytest.raises(ValueError):
        evaluation_bundle.encode_bundle({"amount": float("nan")})
    # The list still opens.
    assert alice.get(BUNDLES + "/choices").status_code == 200


def test_case_limit(platform, dataset):
    ids = [f"case-{number:03}" for number in range(501)]
    dataset(*(case(case_id, f"<p>{case_id}</p>") for case_id in ids))
    alice = platform.register()
    shown = preview(alice, ids[:500], "one").json()
    file = export(alice, shown, manifest_id="one", case_ids=ids[:500])
    assert file.status_code == 200 and len(file.json()["entries"]) == 500
    refused = preview(alice, ids, "one")
    assert refusal(refused) == (422, "invalid_request")
    assert refused.json()["detail"]["message"] == "Choose at most 500 cases."
    assert refused.json()["detail"]["fields"][0]["field"] == "case_ids"
    assert refusal(export(alice, shown, manifest_id="one", case_ids=ids)) == (422, "invalid_request")


def test_size_limit(platform, dataset, monkeypatch):
    alice = platform.register()
    dataset(case())
    size = preview(alice, ["one"], "one").json()["byte_size"]
    monkeypatch.setattr(evaluation_bundle, "BYTE_LIMIT", size)
    shown = preview(alice, ["one"], "one").json()
    assert export(alice, shown, manifest_id="one", case_ids=["one"]).status_code == 200
    monkeypatch.setattr(evaluation_bundle, "BYTE_LIMIT", size - 1)
    for refused in (preview(alice, ["one"], "one"), export(alice, shown, manifest_id="one", case_ids=["one"])):
        assert refusal(refused) == (413, "too_large")
        assert (refused.json()["detail"]["byte_size"], refused.json()["detail"]["byte_limit"]) == (size, size - 1)


def test_the_real_size_limit(platform, dataset):
    # JSON writes each quotation mark as two bytes, so 6 MiB of them passes only the first check.
    dataset(case("quotes", '"' * (6 * 1024 * 1024)), case("large", "a " * (5 * 1024 * 1024 + 1)))
    alice = platform.register()
    finished = preview(alice, ["quotes"], "one").json()["detail"]
    assert finished["code"] == "too_large" and finished["byte_size"] > finished["byte_limit"] == 10_485_760
    before = preview(alice, ["large"], "one").json()["detail"]
    assert before["code"] == "too_large" and "byte_size" not in before


def test_a_large_case_that_is_left_out_does_not_count(platform, dataset, monkeypatch):
    large = "x " * 5000
    dataset(case("fits"), case("wrong", large, media_type="image/png"), case("named", large, expected={
        "title": "Eggs", "ingredients": [{"text": "1 egg", "group": None}], "steps": []}))
    monkeypatch.setattr(evaluation_bundle, "BYTE_LIMIT", 5000)
    shown = preview(platform.register("egg"), ["fits", "wrong", "named"], "one").json()
    assert [entry["case_id"] for entry in shown["bundle"]["entries"]] == ["fits"]
    assert [item["id"] for item in shown["exclusions"]] == ["named", "wrong"]


def test_the_list_still_names_a_chosen_source_past_its_end(platform, monkeypatch):
    monkeypatch.setattr(evaluation_bundle, "LISTED_IMPORTS", 1)
    alice, bob = platform.register("alice"), platform.register("bob")
    first, last = capture(alice, "<h1>Soup</h1><p>1</p>"), capture(alice, "<h1>Stew</h1><p>2</p>", "second")
    foreign = capture(bob, "<h1>Bob's pie</h1><p>3</p>")

    def listed(*chosen):
        answer = alice.get(BUNDLES + "/choices", params={"import_id": chosen}).json()
        return [item["title"] for item in answer["imports"]], answer["imports_truncated"]

    assert listed() == (["Stew"], True)
    assert listed(first["id"], last["id"], foreign["id"], "nothing") == (["Stew", "Soup"], True)
    gone = alice.request("DELETE", "/api/imports/" + first["id"], json={"operation_id": "delete"})
    assert gone.status_code == 200
    assert listed(first["id"]) == (["Stew"], False)


def test_unknown_and_foreign_ids_look_the_same(platform):
    alice, bob = platform.register("alice"), platform.register("bob")
    saved = capture(bob, "<h1>Bob's stew</h1><p>1 cup oats</p>")
    shown = preview(alice).json()
    answers = [
        preview(alice, ["rep_grouped_bread", "nothing"]), preview(alice, manifest_id="nothing"),
        preview(alice, import_ids=["nothing"]), preview(alice, import_ids=[saved["id"]]),
        preview(alice, import_ids=[saved["source"]["source_id"]]),
        export(alice, shown, import_ids=["nothing"]), export(alice, shown, import_ids=[saved["id"]])]
    assert {answer.status_code for answer in answers} == {404}
    assert len({answer.text for answer in answers}) == 1 and "Bob" not in answers[0].text
    assert alice.get(BUNDLES + "/choices").json()["imports"] == []


def test_an_id_that_is_not_text_is_refused(platform):
    body = r'{"manifest_id": "p09", "case_ids": ["rep_grouped_bread"], "import_ids": ["\ud800"]}'
    refused = platform.register().post(BUNDLES + "/preview", content=body, headers={"Content-Type": "application/json"})
    assert refusal(refused) == (422, "invalid_request")


def test_signed_out(platform):
    guest = platform.client()
    shown = {"preview_digest": FILE_SHA, "bundle": None, "attachment_import_ids": []}
    for answer in (guest.get(BUNDLES + "/choices"), preview(guest), export(guest, shown)):
        assert refusal(answer) == (401, "sign_in_required")


@pytest.mark.parametrize("changes", [
    {"case_ids": []}, {"case_ids": ["a", "a"]}, {"case_ids": [""]}, {"case_ids": ["a" * 129]}, {"case_ids": None},
    {"case_ids": [f"c{n}" for n in range(501)]}, {"import_ids": ["a", "a"]}, {"import_ids": list("abcdefghijk")},
    {"manifest_id": ""}, {"household_id": "x"}])
def test_invalid_requests(platform, changes):
    alice = platform.register()
    shown = preview(alice).json()
    for route in ("/preview", "/export"):
        body = {"manifest_id": "p09", "case_ids": TWO, **changes}
        if route == "/export":
            body = {**body, "preview_digest": shown["preview_digest"], "reviewed_case_ids": []}
        refused = alice.post(BUNDLES + route, json=body)
        assert refusal(refused) == (422, "invalid_request") and refused.json()["detail"]["fields"]


@pytest.mark.parametrize("changes", [
    {"reviewed_case_ids": ["sealed_pasta"]}, {"reviewed_case_ids": TWO + TWO}, {"reviewed_import_ids": ["x"]},
    {"preview_digest": ""}, {"preview_digest": None}])
def test_invalid_reviews(platform, changes):
    alice = platform.register()
    refused = export(alice, preview(alice).json(), **changes)
    assert refusal(refused) == (422, "invalid_request") and refused.json()["detail"]["fields"]


def test_an_unreadable_dataset_is_unavailable(platform, dataset, monkeypatch):
    alice = platform.register()
    dataset(case())
    read = evaluation.case_input
    monkeypatch.setattr(evaluation, "case_input", lambda path, item: read(path, item) + b" ")
    assert refusal(preview(alice, ["one"], "one")) == (503, "unavailable")
    monkeypatch.setattr(evaluation, "case_input", read)
    # Any dataset can hold the case that seals another, so none may be missing.
    evaluation_runs.MANIFESTS["one"].write_text("{")
    for answer in (preview(alice), alice.get(BUNDLES + "/choices")):
        assert refusal(answer) == (503, "unavailable")


def test_a_missing_license_is_null(platform, dataset):
    without = case("without")
    del without["license"]
    dataset(without, case("blank", license=" "))
    alice = platform.register()
    shown = preview(alice, ["without", "blank"], "one").json()
    assert [entry["license"] for entry in shown["bundle"]["entries"]] == [None, None]
    listed = {item["manifest_id"]: item for item in alice.get(BUNDLES + "/choices").json()["manifests"]}["one"]
    assert [item["license"] for item in listed["cases"]] == [None, None]


def test_choices(platform):
    alice = platform.register()
    capture(alice, "<h1>Soup</h1><p>1 cup oats</p>")
    capture(alice, "<h1>Stew</h1><p>1 cup rice</p>", "second")
    listed = alice.get(BUNDLES + "/choices").json()
    [p09] = listed["manifests"]
    assert (p09["manifest_id"], p09["dataset_version"], p09["sealed_count"], p09["cases_truncated"]) == (
        "p09", "p09-synthetic-1", 1, False)
    assert {item["case_id"]: (item["available"], item["code"]) for item in p09["cases"]} == {
        "rep_grouped_bread": (True, None), "rep_jsonld_soup": (True, None), "excl_unreviewed": (False, "unreviewed"),
        "excl_accepted_not_verified": (False, "accepted_not_verified"),
        "excl_household_pref": (False, "household_preference_excluded"), "chal_temp_conflict": (True, None),
        "chal_plain_unstructured": (True, None), "reg_nested_howto": (True, None)}
    assert all(item["available"] or item["reason"] for item in p09["cases"])
    assert p09["cases"][0]["title"] == "Country Bread"
    assert [item["title"] for item in listed["imports"]] == ["Stew", "Soup"]
    assert (listed["case_limit"], listed["import_limit"], listed["byte_limit"]) == (500, 10, 10_485_760)


def test_nothing_is_written_or_queued(platform):
    alice = platform.register()
    saved = capture(alice, "<h1>Soup</h1><p>1 cup oats</p>")
    before = dump(platform)
    with closing(sqlite3.connect(platform.path)) as watcher:
        # SQLite changes this number after any commit by another connection.
        version = watcher.execute("PRAGMA data_version").fetchone()
        assert alice.get(BUNDLES + "/choices").status_code == 200
        shown = preview(alice, import_ids=[saved["id"]]).json()
        assert export(alice, shown, import_ids=[saved["id"]]).status_code == 200
        for refused in (export(alice, shown), preview(alice, ["nothing"]), preview(alice, []),
                        export(alice, shown, import_ids=[saved["id"]], reviewed_case_ids=[])):
            assert refused.status_code >= 400
        assert watcher.execute("PRAGMA data_version").fetchone() == version
    assert dump(platform) == before
