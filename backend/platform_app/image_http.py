"""How an image arrives in a request and leaves in a reply, for every feature that keeps one."""
from fastapi import Request, Response

from platform_app.image_copy import MAX_UPLOAD_BYTES, ImageRefused, check_type


def image_type(request: Request):
    media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    check_type(media_type)
    return media_type


async def receive_image(request: Request):
    """The uploaded bytes. The rest of a body over the limit is never asked for."""
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_UPLOAD_BYTES:
            raise ImageRefused(413, "Use an image of up to 10 MB.")
        data.extend(chunk)
    return bytes(data)


def image_response(data, media_type, name):
    """Never cached, so nothing private outlives a sign-out, and never read as another type."""
    return Response(data, media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="{name}.{media_type[6:]}"',
        "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})
