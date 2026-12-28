"""The request that a cook copies to a chat, and a first look at its answer. These routes store nothing."""
from typing import Annotated, Any, TypedDict

from fastapi import Depends
from pydantic import Field

from platform_app import chat_answer, chat_request, imports
from platform_app.contracts import StrictModel
from platform_app.database import read_transaction
from platform_app.import_saving import closed
from platform_app.persistence import execute


class Pasted(StrictModel):
    chat_answer: chat_answer.ChatAnswer


# What the routes reply. These only document, as in measurement_evidence.py.
class PageRequest(TypedDict):
    text: str
    cut: Annotated[bool, Field(description="Whether the page is too long to be in the request as a whole.")]
    removed_count: Annotated[int, Field(description="How many private things were taken out of its words.")]


class GeneralRequest(TypedDict):
    text: str


class ChatReading(TypedDict):
    document: dict[str, Any]
    doubts: list[imports.ShownDoubt]
    split_lines: Annotated[dict[str, list[str] | None], Field(description="By the ID of a doubt about several foods.")]
    review_reasons: list[str]
    reason_lines: Annotated[dict[str, list[str]], Field(description="The IDs of the lines that a reason is about.")]
    left_out_lines: list[str]
    not_used: Annotated[list[str], Field(description="The lines of the answer's recipe that were read as nothing.")]


class RecipeText(TypedDict):
    text: Annotated[str, Field(description="The recipe of the answer in the form that was asked for.")]


def _open(connection, actor, import_id):
    view = imports.read_import(connection, actor, import_id)
    if view["state"] != "review":
        raise closed(view)
    return view


def _in_form(text):
    lines = text.splitlines()
    with imports.told_apart():
        return chat_answer.in_form(chat_answer.read(lines), lines)


def install(app, authenticate, engine):
    @app.get("/api/chat-request", responses={200: {"model": GeneralRequest}})
    def read_general_request(_=Depends(authenticate)):
        return {"text": chat_request.WITHOUT_PAGE}

    @app.post("/api/chat-answers/preview", responses={200: {"model": RecipeText}})
    def preview_text(payload: Pasted, _=Depends(authenticate)):
        return {"text": _in_form(payload.chat_answer)}

    @app.get("/api/imports/{import_id}/chat-request", responses={200: {"model": PageRequest}})
    def read_request(import_id: str, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            view = _open(connection, actor, import_id)
            members = execute(connection, "SELECT username FROM users WHERE household_id = :household",
                              household=actor["household_id"]).scalars().all()
        return chat_request.of_import(view, members)._asdict()

    @app.post("/api/imports/{import_id}/chat-answer/preview", responses={200: {"model": ChatReading}})
    def preview_answer(import_id: str, payload: Pasted, actor=Depends(authenticate)):
        with read_transaction(engine) as connection:
            view = _open(connection, actor, import_id)
        return imports.preview_answer(engine, actor, view, payload.chat_answer)
