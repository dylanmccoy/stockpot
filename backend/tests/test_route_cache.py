"""The route cache in `route_cache.py` must not change what the tests exercise."""

import gc
import weakref

import pytest

from app.main import create_app as create_v1
from platform_app.main import create_app as create_platform
from tests import route_cache


@pytest.fixture
def build(request, tmp_path, test_settings, test_engine):
    made = []

    def platform():
        app = create_platform(tmp_path / f"{len(made)}.sqlite", "fixture-code")
        made.append(app)
        request.addfinalizer(app.state.engine.dispose)
        return app

    return {"platform": platform, "v1": lambda: create_v1(test_settings, test_engine)}[request.param]


def dependants(app):
    """Every parameter of every route, down through its dependencies."""
    def describe(dependant):
        fields = [[(field.name, field.alias, repr(field.field_info), field.mode) for field in getattr(dependant, name)]
                  for name in ("path_params", "query_params", "header_params", "cookie_params", "body_params")]
        return (dependant.name, dependant.path, dependant.scope, dependant.use_cache, dependant.call.__qualname__,
                dependant.request_param_name, dependant.response_param_name, fields,
                [describe(child) for child in dependant.dependencies])

    return [(route.path, sorted(route.methods), describe(route.dependant))
            for route in app.routes if hasattr(route, "dependant")]


@pytest.mark.parametrize("build", ["platform", "v1"], indirect=True)
def test_a_cached_app_equals_an_uncached_one(build):
    build()  # Fill the cache, so the next app comes from it.
    cached = build()
    route_cache.uninstall()
    try:
        plain = build()
    finally:
        route_cache.install()
    assert cached.openapi() == plain.openapi()
    assert dependants(cached) == dependants(plain)


@pytest.mark.parametrize("build", ["platform"], indirect=True)
def test_a_cached_app_calls_its_own_functions(build):
    first, second = build(), build()

    def calls(dependant):
        yield dependant.call
        for child in dependant.dependencies:
            yield from calls(child)

    def closures(app):
        return {id(call) for route in app.routes if hasattr(route, "dependant") for call in calls(route.dependant)
                if call.__closure__}

    assert closures(first) and not closures(first) & closures(second)


@pytest.mark.parametrize("build", ["platform", "v1"], indirect=True)
def test_a_second_app_adds_nothing_to_the_cache(build):
    """What it adds holds the functions of that app, and with them the app. A worker once grew to 3 GB that way."""
    build()
    before = len(route_cache._seen)
    build()
    assert len(route_cache._seen) == before


def test_an_app_that_is_done_leaves_memory(tmp_path):
    def app(name):
        made = create_platform(tmp_path / name, "fixture-code")
        made.state.engine.dispose()
        return weakref.ref(made)

    app("first")  # The cache may keep this one.
    second = app("second")
    gc.collect()
    assert second() is None


def test_annotations_that_differ_only_in_a_limit_stay_apart():
    from typing import Annotated

    from fastapi import FastAPI, Query

    def app(most):
        app = FastAPI()

        @app.get("/")
        def read(count: Annotated[int, Query(le=most)] = 1):
            return count

        return app

    def limit(app):
        return app.routes[-1].dependant.query_params[0].field_info.metadata

    assert limit(app(5)) == limit(app(5)) != limit(app(9))


def test_functions_that_differ_only_in_a_default_stay_apart():
    from fastapi import Depends, FastAPI, Query

    def app(limit, dependency):
        app = FastAPI()

        @app.get("/")
        def read(count: int = Query(default=1, le=limit), actor=Depends(dependency)):
            return count, actor

        return app

    def query(app):
        dependant = app.routes[-1].dependant
        return dependant.query_params[0].field_info.metadata, dependant.dependencies[0].call

    def alice():
        return "alice"

    def bob():
        return "bob"

    (five, first), (nine, second) = query(app(5, alice)), query(app(9, bob))
    assert five != nine
    assert (first, second) == (alice, bob)
