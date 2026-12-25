"""U05B: the picture routes describe what they reply."""
from pydantic import TypeAdapter

from tests.platform_fixtures import platform, recipe
from tests.test_platform_h05 import SMALL, clear, done, draw, send, shown, url


def test_the_picture_replies_are_described(platform):
    """Real replies with a photo, a drawing and no picture fit exactly what each route says."""
    alice = platform.register()
    soup = recipe(alice)
    before = shown(alice, soup)
    photo = done(send(alice, soup, SMALL))
    seen = shown(alice, soup)
    drawing = done(draw(alice, soup, photo["version"]))
    picked = shown(alice, soup)
    empty = done(clear(alice, soup, drawing["version"]))
    assert [each["kind"] for each in (before, photo, seen, drawing, picked, empty)] == [
        None, "photo", "photo", "drawing", "drawing", None]

    routes = {(method, route.path): route for route in platform.app.routes for method in getattr(route, "methods", ())}
    path = url({"id": "{recipe_id}"})
    for method, at, replies in (
        ("GET", path, (before, seen, picked)),
        ("PUT", path + "/photo", (photo,)),
        ("PUT", path + "/drawing", (drawing,)),
        ("DELETE", path, (empty,)),
    ):
        model = routes[method, at].responses[200]["model"]
        assert model.__name__ == "RecipePicture"
        for reply in replies:
            TypeAdapter(model).validate_python(reply, strict=True, extra="forbid")
