"""One uploaded picture in, one clean copy out. Bounds are checked before pixels are decoded.

The copy is encoded from pixels alone, so nothing else in the file can survive.
"""
from dataclasses import dataclass
import hashlib
import io
import struct
from threading import Lock
import zlib

from PIL import Image, ImageChops, ImageCms, JpegImagePlugin

from platform_app.capture import MAX_BYTES as MAX_COPY_BYTES  # a backup refuses anything larger

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 20_000_000
SIGNATURES = {"image/jpeg": b"\xff\xd8\xff", "image/png": b"\x89PNG\r\n\x1a\n"}
TURNS = {2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180, 4: Image.Transpose.FLIP_TOP_BOTTOM,
         5: Image.Transpose.TRANSPOSE, 6: Image.Transpose.ROTATE_270, 7: Image.Transpose.TRANSVERSE,
         8: Image.Transpose.ROTATE_90}
SAMPLES = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}  # per pixel, by PNG color type
# Where each pass of an interlaced PNG starts, and its steps: x, y, across, down.
PASSES = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2))
# Cleaning one full frame can take several hundred megabytes, so pictures take turns.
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


def sanitize(data, media_type, max_side=None):
    """An upright still copy holding pixels only, or ImageRefused. `max_side` shrinks a larger one to fit."""
    check_type(media_type)
    if not data.startswith(SIGNATURES[media_type]):
        raise ImageRefused(415, "This file is not the image type it claims to be.")
    try:
        with _decoding:
            image, options = _upright(data, media_type)
            if max_side and max(image.size) > max_side:
                image = _shrunk(image, max_side)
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
            _check_rows(data)
        else:
            # A JPEG may carry a second picture, such as a phone's gain map. Only its first is read.
            options.update(_jpeg_options(source))
        source.load()
        image = _srgb(_flat(source, data), source.info.get("icc_profile"))
        turn = TURNS.get(_orientation(source.info.get("exif")))
        if turn is not None:
            image = image.transpose(turn)
    if kind == "JPEG" and image.mode not in ("L", "RGB"):
        image = image.convert("RGB")
    image = image.copy()
    image.info = {}  # Encoders write comments, profiles and resolution found here.
    return image, options


def _shrunk(image, max_side):
    """Blending needs real shades, which a palette or one bit cannot hold."""
    image = image.convert({"1": "L", "P": "RGB"}.get(image.mode, image.mode))
    image.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    return image


def _check_rows(data):
    """Every row the header promises is in the file. The decoder leaves missing ones blank without a word."""
    if data[12:16] != b"IHDR":
        raise ValueError("The header is not first")
    width, height, depth, colour, _, _, interlaced = struct.unpack(">IIBBBBB", data[16:29])
    missing = 0
    for x, y, across, down in PASSES if interlaced else ((0, 0, 1, 1),):
        columns, rows = -((x - width) // across), -((y - height) // down)
        if columns > 0 and rows > 0:
            missing += rows * (1 + (columns * depth * SAMPLES[colour] + 7) // 8)
    packed, at = bytearray(), 8
    while (kind := data[at + 4:at + 8]) not in (b"", b"IEND") and (kind == b"IDAT" or not packed):
        size = int.from_bytes(data[at:at + 4])
        if kind == b"IDAT":
            packed += data[at + 8:at + 8 + size]
        at += size + 12
    stream, rest = zlib.decompressobj(), bytes(packed)
    while missing > 0:
        part = stream.decompress(rest, 1024 * 1024)
        if not part:
            raise ValueError("Rows are missing")
        missing, rest = missing - len(part), stream.unconsumed_tail


def _orientation(exif):
    """From EXIF alone, as browsers read it. A damaged block turns nothing."""
    found = Image.Exif()
    try:
        found.load(exif or b"")
        return int(found.get(0x0112, 1))
    except Exception:  # Like the decoders, this raises many types on damaged data.
        return 1


def _jpeg_options(source):
    """Reuse the file's own tables. A fixed quality would grow it or lose detail."""
    if source.mode not in ("L", "RGB"):
        return {"quality": 95, "subsampling": 0}
    return {"qtables": [table for _, table in sorted(source.quantization.items())],
            "subsampling": max(JpegImagePlugin.get_sampling(source), 0)}


def _flat(source, data):
    """No transparency, and eight bits a channel."""
    clear = source.info.get("transparency")
    if source.mode == "P":
        if clear is None:
            return source
        alphas = clear if isinstance(clear, bytes) else bytes(0 if i == clear else 255 for i in range(256))
        palette = source.getpalette()
        for index, alpha in enumerate(alphas[:len(palette) // 3]):
            for channel in range(index * 3, index * 3 + 3):
                palette[channel] = (palette[channel] * alpha + 255 * (255 - alpha)) // 255
        result = source.copy()
        result.putpalette(palette)
        return result
    if source.mode in ("LA", "RGBA"):
        backing = Image.new("RGB", source.size, "white")
        backing.paste(source.convert("RGB"), mask=source.getchannel("A"))
        return backing.convert("L") if source.mode == "LA" else backing
    image = source.point(lambda value: value / 257).convert("L") if source.mode.startswith("I") else source
    if clear is not None:
        image = image.convert("L") if image.mode == "1" else image.copy()
        image.paste("white", mask=_clear_pixels(source, data, clear))
    return image


def _clear_pixels(source, data, clear):
    """Where a PNG has its one clear color, compared at the depth of the file."""
    depth = data[24]
    wanted = [value & (1 << depth) - 1 for value in (clear if isinstance(clear, tuple) else (clear,))]
    if depth < 16:
        planes = source.convert("L").split() if source.mode == "1" else source.split()
        wanted = [value * 255 // ((1 << depth) - 1) for value in wanted]  # The decoder spreads shallow grays.
    else:
        if source.mode == "RGB":
            # Decoding keeps the high byte of each sample, so read the low ones too.
            with Image.open(io.BytesIO(data), formats=["PNG"]) as low:
                low.tile = [tile._replace(args="RGB;16L") for tile in low.tile]
                planes = (*source.split(), *low.split())
        else:
            pairs = source.tobytes("raw", "I;16B")
            planes = tuple(Image.frombytes("L", source.size, pairs[start::2]) for start in (0, 1))
        wanted = [value >> 8 for value in wanted] + [value & 255 for value in wanted]
    mask = Image.new("L", source.size, 255)
    for plane, value in zip(planes, wanted, strict=True):
        mask = ImageChops.darker(mask, plane.point([255 if shade == value else 0 for shade in range(256)]))
    return mask


def _srgb(image, profile):
    """Colors as a browser shows them, since the copy keeps no profile."""
    if not profile or image.mode not in ("L", "RGB", "CMYK", "P"):
        return image
    try:
        origin, target = ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB")
        colors = _sample(image)
        shown = ImageCms.profileToProfile(colors, origin, target, outputMode="RGB")
        # Vendors' own sRGB profiles differ by a hair. Converting would only disturb the pixels.
        if colors.mode != "CMYK" and max(
                high for _, high in ImageChops.difference(shown, colors.convert("RGB")).getextrema()) <= 3:
            return image
        if image.mode == "P":
            result = image.copy()
            result.putpalette(shown.tobytes())
            return result
        result = ImageCms.profileToProfile(image, origin, target, outputMode="RGB")
        return result.convert("L") if image.mode == "L" else result
    except (ImageCms.PyCMSError, OSError):
        return image  # A broken profile is ignored, as browsers do.


def _sample(image):
    """Colors that show what a profile does: the whole palette, every gray, or an even spread."""
    if image.mode == "P":
        return Image.frombytes("RGB", (len(image.getpalette()) // 3, 1), bytes(image.getpalette()))
    if image.mode == "L":
        return Image.frombytes("L", (256, 1), bytes(range(256)))
    steps = range(0, 256, 15)
    spread = bytes(value for r in steps for g in steps for b in steps for value in (r, g, b))
    return Image.frombytes("RGB", (len(spread) // 3, 1), spread) if image.mode == "RGB" else image.crop((0, 0, 1, 1))
