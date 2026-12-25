"""U17B: the replies that the four evaluation tools read are described. Synthetic fixtures and the fake queue."""
from pydantic import TypeAdapter
import pytest

from tests.platform_fixtures import clock, queue, unread_lines
from tests.test_platform_p23b1a import BUNDLES, case as registered_case, capture, dataset
from tests.test_platform_p23b1b import IMPORT, NAMESPACES, attachment, bundle, entry
from tests.test_platform_p23b2 import bench, expected_recipe, held_out, SQUASH
from tests.test_platform_p23b3 import allow, example, revoke
from tests.test_platform_t01 import reachable
from tests.test_platform_u17a import absent_and_optional, route_of

TRAINING, CONSENTS, CHALLENGES = "/api/training-exports", "/api/training-consents", "/api/challenges"
CASE = CHALLENGES + "/{challenge_id}"
ROUTES = {("GET", BUNDLES + "/choices"): 200, ("POST", BUNDLES + "/preview"): 200, ("POST", IMPORT + "/preview"): 200,
          ("POST", IMPORT): 201, ("GET", NAMESPACES + "/{namespace_id}"): 200, ("GET", TRAINING + "/choices"): 200,
          ("POST", TRAINING + "/preview"): 200, ("POST", CONSENTS + "/allow"): 200, ("POST", CONSENTS + "/revoke"): 200,
          ("GET", CHALLENGES): 200, ("GET", CASE): 200, ("POST", CASE + "/verify"): 200, ("POST", CASE + "/reject"): 200,
          ("POST", CASE + "/assign-family"): 200, ("POST", CHALLENGES + "/export/preview"): 200}
# These send the bytes of a file.
FILES = (BUNDLES + "/export", TRAINING + "/download", CHALLENGES + "/export")


def model_of(app, method, path):
    """What the route itself says that it replies."""
    return route_of(app, method, path).responses[ROUTES[method, path]]["model"]


@pytest.fixture
def replies(bench, dataset):
    """Real replies of every route. Pairs of a route and its JSON."""
    alice, found = bench.alice, []

    def saw(method, path, response):
        assert response.status_code == ROUTES[method, path], response.text
        found.append(((method, path), response.json()))
        return response.json()

    empty = {"title": "", "ingredients": [], "steps": []}
    dataset(example("one", "<p>1 cup sugar</p><p>ann@example.org</p>"), example("two", expected=empty, origin=None),
            example("kept", license=None, provenance=None), example("odd", media_type="image/png", expected=None),
            held_out())

    saw("GET", CHALLENGES, alice.get(CHALLENGES))
    bench.glugs()

    # Challenge cases: a line, a page from an import, a page from an attempt, and an answer that was refused.
    def opened(item):
        return saw("GET", CASE, alice.get(f"{CHALLENGES}/{item['challenge_id']}"))

    def act(item, action, **body):
        return opened(saw("POST", f"{CASE}/{action}", bench.act(item, action, **body)))

    bench.attempt("squash", without=(2,))
    bench.attempt("toast", content={"recipes": [{"title": 0, "ingredients": [99], "steps": []}]})
    bench.corrected(bench.imported(bench.page("1 cup oats") + "<p>ann@example.org</p>", "https://one.example/r"),
                    "2 cups oats", "3 cups oats")
    cases = {item["reasons"][0]: opened(item) for item in saw("GET", CHALLENGES, alice.get(CHALLENGES))["challenges"]}
    assert cases["invalid"]["recorded_answer"] is None
    line = act(cases["unfamiliar"], "assign-family", source_family="family-milk")
    line = act(line, "verify", reason="Read it.", expected={"terms": [
        {"field": "quantity", "start": 0, "end": 1, "value": "2"},
        {"field": "food", "start": 8, "end": 12, "value": None}], "abstain": ["unit"]})
    page = act(cases["repeatedly_corrected"], "verify", reason="Read it.",
               expected={"title": "Oats", "ingredients": [{"text": "1 cup oats", "group": None}], "steps": []})
    act(cases["disputed"], "verify", reason="Read it.", expected=expected_recipe(SQUASH))
    turned = act(bench.case(cases["disputed"]["challenge_id"]), "reject", reason="Our taste.",
                 correction_origin="household_preference")
    assert turned["earlier_decisions"]
    for chosen in ((line, page, turned), (turned,)):
        saw("POST", CHALLENGES + "/export/preview", alice.post(CHALLENGES + "/export/preview", json={
            "challenge_ids": [item["challenge_id"] for item in chosen]}))
    sealed = act(line, "assign-family", source_family="Kept-Back")
    assert sealed["sealed"] and sealed["decision"]["expected"] is None
    saw("GET", CHALLENGES, alice.get(CHALLENGES))

    # Evaluation bundles: with an import of a page, a removal, and cases left out.
    capture(alice, bench.page("1 cup rye", title="Rye") + "<p>ann@example.org</p>")
    chosen = saw("GET", BUNDLES + "/choices", alice.get(BUNDLES + "/choices"))
    kept = ("one", "two", "kept", "odd", "held")
    for case_ids in (kept, ("held",)):
        saw("POST", BUNDLES + "/preview", alice.post(BUNDLES + "/preview", json={
            "manifest_id": "one", "case_ids": case_ids, "import_ids": [chosen["imports"][0]["import_id"]]}))
    file = bundle(entry(), entry("two", "<p>none</p>", expected=empty, license=None), attachments=[attachment()])
    saw("POST", IMPORT + "/preview", alice.post(IMPORT + "/preview", content=file))
    saved = saw("POST", IMPORT, alice.post(IMPORT, content=file, headers={"X-Operation-Key": bench.key()}))
    saw("GET", NAMESPACES + "/{namespace_id}", alice.get(f"{NAMESPACES}/{saved['namespace_id']}"))

    # Training examples: allowed, revoked and never decided.
    for case_id in ("one", "two"):
        saw("POST", CONSENTS + "/allow", allow(alice, case_id))
    saw("GET", TRAINING + "/choices", alice.get(TRAINING + "/choices"))
    for case_ids in (kept, ("held",)):
        saw("POST", TRAINING + "/preview", alice.post(TRAINING + "/preview", json={
            "manifest_id": "one", "case_ids": case_ids}))
    saw("POST", CONSENTS + "/revoke", revoke(alice))
    saw("GET", TRAINING + "/choices", alice.get(TRAINING + "/choices"))
    return found


def test_real_replies_fit_their_models(bench, replies):
    for (method, path), reply in replies:
        TypeAdapter(model_of(bench.platform.app, method, path)).validate_python(reply, strict=True, extra="forbid")
    assert {route for route, _ in replies} == set(ROUTES)
    previews = [reply for (_, path), reply in replies if path.endswith("/preview") and path != IMPORT + "/preview"]
    assert all(any(reply[name] for reply in previews) for name in ("removals", "exclusions"))


def described(schema):
    return [schema["paths"][path][method.lower()]["responses"][str(status)] for (method, path), status in ROUTES.items()]


def test_a_field_may_be_absent_only_where_a_reply_lacks_it(bench, replies):
    seen = absent_and_optional((model_of(bench.platform.app, *route), reply) for route, reply in replies)
    schema = bench.platform.app.openapi()
    assert {model.__name__ for model in seen} == reachable(schema, described(schema))
    for model, (absent, optional) in seen.items():
        assert optional == absent, model.__name__


def test_the_replies_are_described_and_not_changed(bench):
    """`response_model` would rewrite a reply, also a saved one. A shared name would rename a body."""
    schema = bench.platform.app.openapi()
    assert all(route_of(bench.platform.app, *route).response_model is None for route in ROUTES)
    names = reachable(schema, described(schema))
    bodies = [method.get("requestBody") for path in schema["paths"].values() for method in path.values()]
    assert not names & reachable(schema, bodies)
    assert not [name for name in names if "__" in name]
    for path in FILES:
        assert "model" not in route_of(bench.platform.app, "POST", path).responses.get(200, {})
