"""Work out each route once per process instead of once per app.

Most tests build an app, and FastAPI spends about 0.1 s of each build reading the same
signatures. The apps differ only in the functions their routes close over, so a repeated
route reuses what FastAPI worked out and takes the new functions. Production code and
subprocesses are untouched. `test_route_cache.py` compares cached and uncached apps.
"""

import dataclasses
from types import FunctionType
from typing import Annotated, get_origin

from fastapi import params, routing
from fastapi.dependencies import models
from pydantic.fields import FieldInfo

_work_out = routing._populate_api_route_state
_identity = models._CallIdentity
_FACTS = tuple(routing._APIRouteLike.__annotations__)
_DEPENDANT = tuple(field.name for field in dataclasses.fields(models.Dependant))
_seen = {}


def _plain(call):
    """A function whose behaviour in FastAPI depends only on its code, defaults and annotations."""
    return type(call) is FunctionType and not call.__dict__


def _defaults(call):
    """The default of each parameter that has one, by name."""
    code, values = call.__code__, call.__defaults__ or ()
    names = code.co_varnames[:code.co_argcount]
    return {**dict(zip(names[len(names) - len(values):], values)), **(call.__kwdefaults__ or {})}


def _value(value):
    """A default, annotation or route option as a key. Equal types match, as does another `Header(default=None)`."""
    if value is None or value is True or value is False:
        return value
    if isinstance(value, FieldInfo):
        # What the code asked for. FastAPI writes the alias and annotation to the other attributes on first use.
        facts = {"asked": value._attributes_set, "metadata": value.metadata, **getattr(value, "__dict__", {})}
        return type(value), repr(sorted(facts.items(), key=lambda item: item[0]))
    if get_origin(value) is Annotated:
        # A route inside `create_app` writes a new `Query(…)` for each app. Kept by number, none would ever match, and
        # each saved route would keep its whole app in memory.
        return Annotated, _value(value.__origin__), tuple(_value(item) for item in value.__metadata__)
    if type(value) in (list, set):
        return type(value), tuple(_value(item) for item in value)
    if type(value) is dict:
        return dict, tuple((name, _value(item)) for name, item in value.items())
    try:
        return type(value), hash(value), value
    except TypeError:
        return id(value)  # The saved route keeps this object, so the number is not reused.


def _shape(call):
    """What FastAPI reads from a function. Two functions with one shape have the same parameters."""
    if not _plain(call):
        return id(call)
    defaults = tuple(
        (name, type(value), value.use_cache, value.scope, tuple(getattr(value, "scopes", None) or ()),
         _shape(value.dependency)) if isinstance(value, params.Depends) and value.dependency else (name, _value(value))
        for name, value in _defaults(call).items())
    return call.__code__, tuple((name, _value(value)) for name, value in call.__annotations__.items()), defaults


def _rebind(dependant, call):
    """A copy of saved parameters for another function of the same shape."""
    defaults = _defaults(call) if _plain(call) else {}
    facts = {name: getattr(dependant, name) for name in _DEPENDANT}
    facts.update(
        {name: facts[name].copy() for name in ("path_params", "query_params", "header_params", "cookie_params",
                                               "body_params")},
        call=call,
        dependencies=[_rebind(child, defaults[child.name].dependency)
                      if isinstance(defaults.get(child.name), params.Depends) else child
                      for child in dependant.dependencies])
    return models.Dependant(**facts)


def _populate(route, path, endpoint, *, dependency_overrides_provider=None, **options):
    key = path, _shape(endpoint), _value(options)
    if key not in _seen:
        _work_out(route, path, endpoint, dependency_overrides_provider=dependency_overrides_provider, **options)
        facts = {name: getattr(route, name) for name in _FACTS}
        facts["dependant"] = _rebind(route.dependant, endpoint)
        fresh = [name for name, value in facts.items() if type(value) in (list, dict, set)]
        _seen[key] = facts, fresh, options  # `options` holds every object the key names by number.
        return
    facts, fresh, _ = _seen[key]
    vars(route).update(facts, endpoint=endpoint, dependency_overrides_provider=dependency_overrides_provider,
                       dependant=_rebind(facts["dependant"], endpoint),
                       **{name: facts[name].copy() for name in fresh})


class _CodeIdentity(_identity):
    """Whether a function is a coroutine or a generator depends only on its code."""

    __slots__ = ("key",)

    def __init__(self, call):
        super().__init__(call)
        self.key = call.__code__ if _plain(call) else id(call)

    def __hash__(self):
        return hash(self.key)

    def __eq__(self, other):
        return isinstance(other, _CodeIdentity) and self.key == other.key


def install():
    routing._populate_api_route_state = _populate
    models._CallIdentity = _CodeIdentity


def uninstall():
    routing._populate_api_route_state = _work_out
    models._CallIdentity = _identity
