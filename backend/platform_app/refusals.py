"""Every refusal the API sends, as `{"detail": {"code", "message", ...}}`.

Raise `HTTPException` with a plain message and the handler here adds the code for its status.
Use `refuse` when a client could act on the cause, and `stale_edit` for an edit that started
from something no longer current. The client reads `code`, never `message`. Do not change a
code once it ships. See the API conventions in docs/platform/api-conventions.md.
"""
from typing import Literal

from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as AnyHTTPException

Code = Literal[
    "already_closed",
    "already_exists",
    "imported_before",
    "invalid_credentials",
    "key_reused",
    "other_unit",
    "recipe_archived",
    "review_required",
    "wrong_state",
]

# What a refusal says when nothing more exact is known.
STATUS_CODES = {
    401: "sign_in_required",
    403: "not_allowed",
    404: "not_found",
    405: "method_not_allowed",
    409: "blocked",
    410: "removed",
    413: "too_large",
    415: "unsupported_type",
    422: "invalid_request",
    503: "unavailable",
}


def refuse(status: int, code: Code, message: str, /, **values):
    """The refusal to raise. `values` are what the client needs to act on it."""
    return HTTPException(status, {"code": code, "message": message, **values})


def described(status, detail):
    values = detail if isinstance(detail, dict) else {"message": str(detail)}
    return {"code": STATUS_CODES.get(status, "request_failed"), **values}


def install(app):
    @app.exception_handler(AnyHTTPException)
    def refused(request, exc):
        return JSONResponse({"detail": described(exc.status_code, exc.detail)}, exc.status_code, exc.headers)

    @app.exception_handler(RequestValidationError)
    def invalid(request, exc):
        """Names each field at fault, without repeating what was sent."""
        fields = [{"field": ".".join(str(part) for part in error["loc"][1:]), "message": error["msg"]}
                  for error in exc.errors()]
        # A rule of our own says what to do. The library's wording is for a developer.
        ours = [error["msg"].removeprefix("Value error, ") for error in exc.errors() if error["type"] == "value_error"]
        message = ours[0] if ours else "Part of this request is missing or not valid."
        return JSONResponse({"detail": {**described(422, message), "fields": fields}}, 422)
