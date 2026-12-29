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
from sqlalchemy.exc import OperationalError
from starlette.exceptions import HTTPException as AnyHTTPException

from platform_app.database import CountCommits, is_busy, request_committed

Code = Literal[
    "already_bought",
    "already_closed",
    "already_exists",
    "answer_needed",
    "busy",
    "diagram_does_not_fit",
    "holds_credential",
    "imported_before",
    "invalid_credentials",
    "invalid_join_code",
    "key_reused",
    "no_recipe",
    "other_unit",
    "purchase_protected",
    "recipe_archived",
    "review_required",
    "somebody_cooks",
    "tag_gone",
    "tag_name_taken",
    "too_many_tags",
    "undo_refused",
    "update_not_set_up",
    "update_running",
    "wrong_password",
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
    500: "server_error",
    503: "unavailable",
}


def refuse(status: int, code: Code, message: str, /, **values):
    """The refusal to raise. `values` are what the client needs to act on it."""
    return HTTPException(status, {"code": code, "message": message, **values})


def described(status, detail):
    values = detail if isinstance(detail, dict) else {"message": str(detail)}
    return {"code": STATUS_CODES.get(status, "request_failed"), **values}


BUSY = "The database is busy. This attempt saved nothing, and trying again is safe."
BUSY_READING = "The database is busy, so this could not be loaded. Trying again is safe."
BUSY_AFTER_SAVING = "The database is busy. Your change was saved, but could not be shown. Trying again is safe."
# Whether anything was saved is not known here, so this says nothing of it. The screen knows what it asked for.
FAULT = "Something went wrong on the server. Trying again is safe."


def install(app):
    app.add_middleware(CountCommits)

    @app.exception_handler(OperationalError)
    def busy(request, exc):
        """The one answer to a lock timeout. Every transaction has rolled back by now."""
        if not is_busy(exc):
            raise exc
        # A page often reads right after it saved something, so a read says nothing about saving.
        message = (BUSY_READING if request.method == "GET" else
                   BUSY_AFTER_SAVING if request_committed() else BUSY)
        return JSONResponse({"detail": {"code": "busy", "message": message}}, 503)

    @app.exception_handler(Exception)
    def fault(request, exc):
        """What nothing else answers. It keeps the reason for the log, where the server still writes it."""
        return JSONResponse({"detail": described(500, FAULT)}, 500)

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
