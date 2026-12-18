"""Create a review draft from an explicitly selected local image."""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.database import SessionDep, TransactionRoute
from app.routers.conversion_drafts import create_draft
from app.schemas.conversion_drafts import DraftRead, DraftStart
from app.security import CurrentUser, get_current_user
from app.services.image_import import ImageImportError, transcribe, validate_image

router = APIRouter(
    prefix="/api/image-import", tags=["image-import"], route_class=TransactionRoute,
    dependencies=[Depends(get_current_user)],
)


class ImageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    data: str = Field(max_length=5592408)
    media_type: str = Field(max_length=40)
    filename: str = Field(min_length=1, max_length=200)
    source_text: str | None = Field(default=None, max_length=100000)
    source_url: str | None = Field(default=None, max_length=500)
    attribution: str | None = Field(default=None, max_length=500)


@router.post("/preview", response_model=DraftRead)
def preview(payload: ImageRequest, user: CurrentUser, db: SessionDep):
    db.rollback()
    try:
        data = validate_image(payload.data, payload.media_type)
        if payload.source_text and payload.source_text.strip():
            source, flags = payload.source_text, []
        else:
            source, flags = transcribe(data)
    except ImageImportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    # Retain the source through conversion, approval and provenance lookup.
    metadata = {
        "method": "image", "imports": 0,
        "source_image": {"data": payload.data, "media_type": payload.media_type, "filename": payload.filename},
    }
    return create_draft(
        DraftStart(source_text=source, source_url=payload.source_url, attribution=payload.attribution),
        user, db, metadata=metadata, extra_flags=flags,
    )
