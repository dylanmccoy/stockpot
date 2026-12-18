"""Validate source images and optionally transcribe them on the local server."""

import base64
import binascii
import csv
import io
import subprocess

from PIL import Image, UnidentifiedImageError

MAX_BYTES = 4 * 1024 * 1024
MAX_PIXELS = 12_000_000
FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}


class ImageImportError(ValueError):
    """A source image cannot be used for a review."""


def validate_image(encoded: str, media_type: str) -> bytes:
    if media_type not in FORMATS:
        raise ImageImportError("Choose a PNG, JPEG or WebP image.")
    if len(encoded) > ((MAX_BYTES + 2) // 3) * 4:
        raise ImageImportError("Image exceeds the 4 MB limit.")
    try:
        data = base64.b64decode(encoded, validate=True)
        if not data or len(data) > MAX_BYTES:
            raise ImageImportError("Image is empty or exceeds the 4 MB limit.")
        with Image.open(io.BytesIO(data)) as image:
            if image.format != FORMATS[media_type] or image.width * image.height > MAX_PIXELS:
                raise ImageImportError("Image format or dimensions are unsupported.")
            if getattr(image, "n_frames", 1) != 1:
                raise ImageImportError("Choose a single page image.")
            image.verify()
        with Image.open(io.BytesIO(data)) as image:
            image.load()
    except (binascii.Error, OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError) as exc:
        if isinstance(exc, ImageImportError):
            raise
        raise ImageImportError("The selected file is not a valid supported image.") from exc
    return data


def transcribe(data: bytes) -> tuple[str, list[dict]]:
    """Run optional local Tesseract. Low-confidence lines require review."""
    try:
        result = subprocess.run(
            ["tesseract", "stdin", "stdout", "tsv"],
            input=data, capture_output=True, timeout=30, check=True,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise ImageImportError(
            "Local recognition is unavailable. Enter the source text manually to continue."
        ) from exc
    if len(result.stdout) > 1_000_000:
        raise ImageImportError("Recognition output is too large. Enter the source text manually.")
    lines = {}
    reader = csv.DictReader(
        io.StringIO(result.stdout.decode("utf-8", errors="replace")),
        delimiter="\t",
        quoting=csv.QUOTE_NONE,
    )
    for row in reader:
        try:
            word = (row.get("text") or "").strip()
            confidence = float(row.get("conf") or -1)
            key = tuple(row.get(k) for k in ("page_num", "block_num", "par_num", "line_num"))
        except (ValueError, TypeError):
            continue
        if word and confidence >= 0:
            lines.setdefault(key, []).append((word, confidence))
    text = []
    flags = []
    for words in lines.values():
        line = " ".join(word for word, _ in words)
        text.append(line)
        if any(confidence < 80 for _, confidence in words):
            flags.append({"kind": "recognition", "line": len(text), "text": line[:500],
                          "question": "Compare this uncertain reading with the original image."})
    source = "\n".join(text)
    if not source.strip() or len(source) > 100000:
        raise ImageImportError("No readable recipe text was found. Enter the source text manually.")
    return source, flags
