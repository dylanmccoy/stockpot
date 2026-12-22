"""One uploaded picture in, one clean copy out. Bounds are checked before pixels are decoded.

The copy is encoded from pixels alone, so nothing else in the file can survive.
"""
from dataclasses import dataclass
import hashlib
import io
from threading import Lock

from PIL import Image, ImageCms, ImageOps, JpegImagePlugin

from platform_app.capture import MAX_BYTES as MAX_COPY_BYTES  # a backup refuses anything larger

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 20_000_000
SIGNATURES = {"image/jpeg": b"\xff\xd8\xff", "image/png": b"\x89PNG\r\n\x1a\n"}
# A full frame takes up to 80 MB, so pictures take turns.
_decoding = Lock()


class ImageRefused(ValueError):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class Copy:
    data: bytes
    digest: str
    media_type: str
    width: int
    height: int


def check_type(media_type):
    if media_type not in SIGNATURES:
        raise ImageRefused(415, "Use a JPEG or PNG image.")


def sanitize(data, media_type):
    """An upright still copy holding pixels only, or ImageRefused."""
    check_type(media_type)
    if not data.startswith(SIGNATURES[media_type]):
        raise ImageRefused(415, "This file is not the image type it claims to be.")
    try:
        with _decoding:
            image, options = _upright(data, media_type)
            target = io.BytesIO()
            image.save(target, **options)
    except ImageRefused:
        raise
    except Exception as exc:  # Decoders raise many types on damaged files. All mean the same here.
        raise ImageRefused(422, "This image is damaged or cannot be read.") from exc
    copy = target.getvalue()
    if len(copy) > MAX_COPY_BYTES:
        raise ImageRefused(413, "This image is too large once its private details are removed.")
    return Copy(copy, hashlib.sha256(copy).hexdigest(), media_type, *image.size)


def _upright(data, media_type):
    """The bare picture and the options that encode it at about its original size."""
    kind = media_type[6:].upper()
    with Image.open(io.BytesIO(data), formats=[kind]) as source:
        # Opening reads the header only.
        if source.width * source.height > MAX_PIXELS:
            raise ImageRefused(422, "Use an image of up to 20 megapixels.")
        options = {"format": kind}
        if kind == "PNG":
            if source.is_animated:
                raise ImageRefused(422, "Use a still image. This one is animated.")
            with Image.open(io.BytesIO(data), formats=[kind]) as unread:
                unread.verify()  # Decoding alone skips checksums.
        else:
            # A JPEG may carry a second picture, such as a phone's gain map. Only its first is read.
            options.update(_jpeg_options(source))
        source.load()
        image = _srgb(_flat(ImageOps.exif_transpose(source)), source.info.get("icc_profile"))
    if kind == "JPEG" and image.mode not in ("L", "RGB"):
        image = image.convert("RGB")
    image = image.copy()
    image.info = {}  # Encoders write comments, profiles and resolution found here.
    return image, options


def _jpeg_options(source):
    """Reuse the file's own tables. A fixed quality would grow it or lose detail."""
    if source.mode not in ("L", "RGB"):
        return {"quality": 95, "subsampling": 0}
    return {"qtables": [table for _, table in sorted(source.quantization.items())],
            "subsampling": max(JpegImagePlugin.get_sampling(source), 0)}


def _flat(image):
    """No transparency, and eight bits a channel."""
    clear = image.info.get("transparency")
    if image.mode.startswith("I"):
        image = image.point(lambda value: value / 257).convert("L")
        clear = image.info["transparency"] = None if clear is None else clear // 257
    if image.mode == "P" and clear is not None:
        alphas = clear if isinstance(clear, bytes) else bytes(0 if i == clear else 255 for i in range(256))
        palette = image.getpalette()
        for index, alpha in enumerate(alphas[:len(palette) // 3]):
            for channel in range(index * 3, index * 3 + 3):
                palette[channel] = (palette[channel] * alpha + 255 * (255 - alpha)) // 255
        result = image.copy()
        result.putpalette(palette)
        return result
    if image.mode in ("LA", "RGBA") or clear is not None:
        grey = image.mode in ("1", "L", "LA")
        layer = image.convert("RGBA")
        backing = Image.new("RGB", image.size, "white")
        backing.paste(layer, mask=layer.getchannel("A"))
        return backing.convert("L") if grey else backing
    return image


def _srgb(image, profile):
    """Colors as a browser shows them, since the copy keeps no profile."""
    if not profile or image.mode not in ("RGB", "CMYK", "P"):
        return image
    try:
        origin, target = ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB")
        if image.mode == "P":
            colors = Image.frombytes("RGB", (len(image.getpalette()) // 3, 1), bytes(image.getpalette()))
            colors = ImageCms.profileToProfile(colors, origin, target)
            result = image.copy()
            result.putpalette(colors.tobytes())
            return result
        return ImageCms.profileToProfile(image, origin, target, outputMode="RGB")
    except ImageCms.PyCMSError:
        return image  # A broken profile is ignored, as browsers do.
