"""Create a review draft from a user-requested public recipe page."""

from fastapi import APIRouter, Depends, HTTPException

from app.database import SessionDep, TransactionRoute
from app.routers.conversion_drafts import create_draft
from app.schemas.conversion_drafts import DraftRead, DraftStart, WebsiteRequest
from app.security import CurrentUser, get_current_user
from app.services.website_import import WebsiteImportError, extract_recipe, fetch_page

router = APIRouter(
    prefix="/api/website-import", tags=["website-import"],
    route_class=TransactionRoute, dependencies=[Depends(get_current_user)],
)


@router.post("/preview", response_model=DraftRead)
def preview(payload: WebsiteRequest, user: CurrentUser, db: SessionDep):
    # Release the authentication transaction while waiting for the website.
    db.rollback()
    try:
        html, resolved_url = fetch_page(payload.url)
        original, proposal, attribution = extract_recipe(html, payload.url)
    except WebsiteImportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    missing = [(key, question) for key, question in (
        ("ingredients", "Add the missing ingredient lines or confirm the source omits them."),
        ("steps", "Add the missing instructions or confirm the source omits them."),
    ) if not proposal.get(key)]
    if proposal["title"] == "Imported recipe":
        missing.append(("title", "Confirm the recipe title."))
    flags = [
        {"kind": "incomplete", "line": 0, "text": key, "question": question}
        for key, question in missing
    ]
    return create_draft(DraftStart(
        source_text=original, source_url=payload.url,
        attribution=attribution or None, proposal=proposal,
    ), user, db, metadata={"method": "website", "imports": 0, "resolved_url": resolved_url}, extra_flags=flags)
