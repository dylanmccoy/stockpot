"""Image sources: bounded intake, sanitized copies, transcripts, approval, release and recovery."""

import asyncio
from contextlib import closing
import hashlib
import io
import json
from random import Random
import sqlite3
import struct
from threading import Event, Thread
import zlib
from urllib.parse import quote

import pytest
from PIL import Image, ImageCms, ImageDraw, ImageFile, PngImagePlugin

from platform_app import image_source
from platform_app.backup import RestoreError, create_platform_backup, stage_restore
from tests import platform_fixtures as fixtures
from tests.platform_fixtures import platform, purge_preview, queue
from tests.test_platform_write_contract import Kitchen

MIB = 1024 * 1024
LIMIT = 10 * MIB
URL = "/api/image-sources"
PANCAKES = "Pancakes\nIngredients\n½ cup sugar\nSteps\nMix"


# Synthetic files


def encoded(image, kind="PNG", **options):
    target = io.BytesIO()
    image.save(target, kind, **options)
    return target.getvalue()


def page(size=(60, 40), mode="RGB"):
    """Four different corners, so any turn or flip shows."""
    image = Image.new("RGB", size, "white")
    draw, (width, height) = ImageDraw.Draw(image), size
    draw.rectangle((0, 0, width // 2 - 1, height // 2 - 1), fill="red")
    draw.rectangle((width // 2, 0, width, height // 2 - 1), fill="lime")
    draw.rectangle((0, height // 2, width // 2 - 1, height), fill="blue")
    return image.convert(mode)


def noise(size, mode="RGB"):
    image = Image.frombytes(mode, size, _random(size[0] * size[1] * len(mode)))
    if mode == "P":
        image.putpalette(_random(768))
    return image


def _random(count):
    return Random(7).randbytes(count)


def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def declared_png(width, height, pixels=b"", before=b""):
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + before
            + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))


def padded(data, size, kind):
    """The same picture at an exact file size, using metadata a sanitized copy drops."""
    missing = size - len(data)
    if kind == "PNG":
        return data[:-12] + chunk(b"prVt", b"\0" * (missing - 12)) + data[-12:]
    comments = b""
    while missing:
        part = min(missing, 65537)
        if 0 < missing - part < 4:
            part -= 4
        comments += b"\xff\xfe" + struct.pack(">H", part - 2) + b"\0" * (part - 4)
        missing -= part
    return data[:2] + comments + data[2:]


def growing_png():
    """Each row adds the same noise to the row above, so only a file filtered that one way is small."""
    row = b"\x02" + _random(15_000)
    return declared_png(5000, 4000, row * 4000)


PNG, JPEG = encoded(page()), encoded(page(), "JPEG", quality=95)


# Requests


def send(client, data=PNG, media="image/png", key="upload", attribution=None, origin=None):
    headers = {"Content-Type": media, "X-Operation-Key": key}
    if attribution is not None:
        headers["X-Source-Attribution"] = quote(attribution)
    if origin is not None:
        headers["X-Source-Origin"] = origin
    return client.post(URL, content=data, headers=headers)


def upload(client, *args, **options):
    response = send(client, *args, **options)
    assert response.status_code == 201, response.text
    return response.json()


def stored(client, source):
    response = client.get(f"{URL}/{source['id']}/image")
    assert response.status_code == 200, response.text
    return response.content


def picture(client, source):
    image = Image.open(io.BytesIO(stored(client, source)))
    image.load()
    return image


def edit(client, source, text, version, key="edit"):
    return client.patch(f"{URL}/{source['id']}/transcript",
                        json={"operation_id": key, "version": version, "text": text})


def transcript(client, source):
    return client.get(f"{URL}/{source['id']}/transcript").json()


def approve(client, source, version, key="approve"):
    return client.post(f"{URL}/{source['id']}/approve", json={"operation_id": key, "version": version})


def remove(client, source, version, key="remove"):
    return client.request("DELETE", f"{URL}/{source['id']}", json={"operation_id": key, "version": version})


def approved(client, text=PANCAKES, **options):
    source = upload(client, **options)
    assert edit(client, source, text, 1).status_code == 200
    response = approve(client, source, 2)
    assert response.status_code == 200, response.text
    return response.json()


def rows(instance, *ignored):
    """Every row of every table, so an unexpected write cannot hide."""
    with closing(sqlite3.connect(instance.path)) as db:
        names = [name for name, in db.execute(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")]
        return {name: sorted(map(repr, db.execute(f'SELECT * FROM "{name}"')))
                for name in names if name not in ignored}


def count(instance, table):
    return len(rows(instance)[table])


# Intake


def short_png(rows, colour=2, interlaced=0):
    """Valid checksums around fewer rows than the header promises."""
    header = struct.pack(">IIBBBBB", 100, 100, 8, colour, 0, 0, interlaced)
    width = 100 * (3 if colour == 2 else 1) + 1
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(b"\0" * width * rows))
            + chunk(b"IEND", b""))


def declared_jpeg(width, height):
    at = JPEG.index(b"\xff\xc0") + 5
    return JPEG[:at] + struct.pack(">HH", height, width) + JPEG[at + 4:]


REFUSED = {
    "empty": (b"", "image/png", 415),
    "pdf": (b"%PDF-1.7\n1 0 obj", "application/pdf", 415),
    "pdf named png": (b"%PDF-1.7\n1 0 obj", "image/png", 415),
    "jpeg named png": (JPEG, "image/png", 415),
    "png named jpeg": (PNG, "image/jpeg", 415),
    "gif": (encoded(page(), "GIF"), "image/gif", 415),
    "gif named png": (encoded(page(), "GIF"), "image/png", 415),
    "webp": (encoded(page(), "WEBP"), "image/webp", 415),
    "heic": (b"\0\0\0\x18ftypheic\0\0\0\0", "image/heic", 415),
    "corrupt png": (PNG[:60] + b"\0\0\0\0" + PNG[64:], "image/png", 422),
    "corrupt jpeg": (b"\xff\xd8\xff\xe0" + b"\0" * 400, "image/jpeg", 422),
    "half a jpeg": (encoded(noise((400, 400)), "JPEG")[:40_000], "image/jpeg", 422),
    "half a png": (encoded(noise((100, 100)))[:15_000], "image/png", 422),
    "rows missing": (short_png(99), "image/png", 422),
    "grey rows missing": (short_png(10, colour=0), "image/png", 422),
    "interlaced rows missing": (short_png(100, interlaced=1)[:-12] + chunk(b"IEND", b""), "image/png", 422),
    "pixels missing": (declared_png(10, 10), "image/png", 422),
    "large jpeg header": (declared_jpeg(5001, 4000), "image/jpeg", 422),
    "animated png": (encoded(page(), save_all=True, append_images=[page().rotate(180)]), "image/png", 422),
    "large header": (declared_png(20_000, 20_000), "image/png", 422),
    "just over the pixel cap": (declared_png(5001, 4000), "image/png", 422),
    "text bomb": (declared_png(1, 1, b"\0\0\0\0", chunk(b"zTXt", b"a\0\0" + zlib.compress(b"x" * (MIB + 1)))),
                  "image/png", 422),
}


@pytest.mark.parametrize("name", REFUSED)
def test_refused_uploads_store_nothing(platform, name):
    alice, (data, media, status) = platform.register(), REFUSED[name]
    before = rows(platform)
    response = send(alice, data, media)
    assert (response.status_code, response.json()["detail"]["fallback"]) == (status, "manual")
    assert response.json()["detail"]["message"]
    assert rows(platform) == before


@pytest.mark.parametrize("options", [
    {"attribution": "x" * 501}, {"attribution": "a\nb"}, {"origin": "https://me:secret@example.com/"},
    {"attribution": "a\u2028b"}, {"attribution": "a\x00b"}, {"origin": "file:///etc/passwd"}, {"key": ""}, {"key": "internal:x"}, {"key": "x" * 129},
    {"attribution": "password=correct-horse-battery"},
])
def test_refused_details_store_nothing(platform, options):
    alice = platform.register()
    before = rows(platform)
    assert send(alice, **options).status_code == 422
    assert rows(platform) == before


@pytest.mark.parametrize("text", ["Mamie\u202f: tarte\u00a0aux pommes", "Chef 👩\u200d🍳", "祖母\u3000の味", "Cook\u00adbook"])
def test_ordinary_attribution_is_kept(platform, text):
    alice = platform.register()
    source = upload(alice, attribution=text)
    assert alice.get(f"{URL}/{source['id']}").json()["attribution"] == text


def test_interlaced_picture_needs_every_pass(platform):
    alice = platform.register()
    header = struct.pack(">IIBBBBB", 8, 8, 8, 0, 0, 0, 1)
    for size, status in ((79, 201), (78, 422)):  # Seven passes of an 8 by 8 gray picture take 79 bytes.
        data = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(b"\0" * size))
                + chunk(b"IEND", b""))
        assert send(alice, data, key=str(size)).status_code == status


def test_attribution_header_must_be_encoded_text(platform):
    alice = platform.register()
    response = alice.post(URL, content=PNG, headers={"Content-Type": "image/png", "X-Operation-Key": "k",
                                                     "X-Source-Attribution": "%ff%fe"})
    assert response.status_code == 422


def test_size_and_pixel_limits(platform):
    alice = platform.register()
    for number, (data, kind) in enumerate([(PNG, "PNG"), (JPEG, "JPEG")]):
        media, exact = "image/" + kind.lower(), padded(data, LIMIT, kind)
        assert len(exact) == LIMIT
        assert upload(alice, exact, media, key=f"exact-{number}")["version"] == 1
        over = send(alice, padded(data, LIMIT + 1, kind), media, key=f"over-{number}")
        assert (over.status_code, over.json()["detail"]["fallback"]) == (413, "manual")
    full = upload(alice, encoded(Image.new("RGB", (5000, 4000), "white")), key="pixels")
    assert picture(alice, full).size == (5000, 4000)


def test_oversized_header_is_never_decoded(platform, monkeypatch):
    alice, decoded = platform.register(), []
    monkeypatch.setattr(ImageFile.ImageFile, "load_prepare", lambda self: decoded.append(self.size))
    for number, size in enumerate([(20_000, 20_000), (5001, 4000), (100_000, 1000)]):
        assert send(alice, declared_png(*size), key=str(number)).status_code == 422
    assert decoded == []


def test_stream_is_bounded(platform):
    """No declared length, and far more on offer than the limit. The rest is never asked for."""
    alice, taken, sent = platform.register(), [], []
    before = rows(platform)

    async def receive():
        taken.append(MIB)
        return {"type": "http.request", "body": b"\x89PNG\r\n\x1a\n".ljust(MIB, b"\0"), "more_body": True}

    async def send_back(message):
        sent.append(message)
    asyncio.run(platform.app({
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": URL, "raw_path": URL.encode(), "root_path": "", "query_string": b"", "server": ("testserver", 80),
        "client": ("testclient", 1), "headers": [
            (b"host", b"testserver"), (b"content-type", b"image/png"), (b"x-operation-key", b"k"),
            (b"authorization", alice.headers["Authorization"].encode())]}, receive, send_back))
    assert sent[0]["status"] == 413
    assert len(taken) == LIMIT // MIB + 1
    assert rows(platform) == before


# The stored copy


@pytest.mark.parametrize("kind", ["JPEG", "PNG"])
@pytest.mark.parametrize("orientation", range(2, 9))
def test_orientation_is_applied(platform, kind, orientation):
    undo = {2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180, 4: Image.Transpose.FLIP_TOP_BOTTOM,
            5: Image.Transpose.TRANSPOSE, 6: Image.Transpose.ROTATE_90, 7: Image.Transpose.TRANSVERSE,
            8: Image.Transpose.ROTATE_270}
    exif = Image.Exif()
    exif[0x0112] = orientation
    alice = platform.register()
    source = upload(alice, encoded(page((64, 48)).transpose(undo[orientation]), kind, exif=exif),
                    "image/" + kind.lower())
    copy = picture(alice, source)
    detail = alice.get(f"{URL}/{source['id']}").json()
    assert copy.size == (detail["width"], detail["height"]) == (64, 48)
    for spot, colour in {(8, 8): (255, 0, 0), (56, 8): (0, 255, 0), (8, 40): (0, 0, 255), (56, 40): (255, 255, 255)}.items():
        assert all(abs(a - b) < 12 for a, b in zip(copy.convert("RGB").getpixel(spot), colour)), spot
    assert 0x0112 not in copy.getexif()


def private_exif():
    exif = Image.Exif()
    exif[0x010F] = "SECRET-camera"
    exif[0x8825] = {1: "N", 2: (51.0, 30.0, 26.0), 29: "SECRET-gps"}
    return exif


def test_private_metadata_is_stripped(platform):
    alice = platform.register()
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    jpeg = encoded(page(), "JPEG", exif=private_exif(), comment=b"SECRET-comment", icc_profile=profile,
                   xmp=b"<x:xmpmeta>SECRET-xmp</x:xmpmeta>")
    iptc = b"Photoshop 3.0\x008BIM\x04\x04\0\0\0\0\0\x0bSECRET-iptc\0"
    thumbnail = b"JFXX\0\x10" + b"SECRET-thumbnail"
    jpeg = (jpeg[:2] + b"\xff\xed" + struct.pack(">H", len(iptc) + 2) + iptc
            + b"\xff\xe0" + struct.pack(">H", len(thumbnail) + 2) + thumbnail + jpeg[2:] + b"SECRET-trailer")
    details = PngImagePlugin.PngInfo()
    details.add_text("Author", "SECRET-author")
    details.add_text("Comment", "SECRET-zipped", zip=True)
    details.add_itxt("XML:com.adobe.xmp", "SECRET-xmp")
    details.add(b"tIME", struct.pack(">HBBBBB", 2026, 12, 21, 1, 2, 3))
    details.add(b"prVt", b"SECRET-private")
    png = encoded(page(), pnginfo=details, exif=private_exif(), icc_profile=profile) + b"SECRET-trailer"
    assert jpeg.count(b"SECRET") == 7 and png.count(b"SECRET") >= 5

    copy = stored(alice, upload(alice, jpeg, "image/jpeg", key="jpeg"))
    assert b"SECRET" not in copy and copy.endswith(b"\xff\xd9")
    segments, at = [], 2
    while copy[at + 1] != 0xDA:
        segments.append(copy[at + 1])
        at += 2 + int.from_bytes(copy[at + 2:at + 4])
    # A plain JFIF header without a thumbnail, then only tables and the frame.
    assert [kind for kind in segments if kind >= 0xE0] == [0xE0]
    assert copy[2:11] == b"\xff\xe0\x00\x10JFIF\0"
    copy = stored(alice, upload(alice, png, key="png"))
    kinds, at = [], 8
    while at < len(copy):
        size = int.from_bytes(copy[at:at + 4])
        kinds.append(copy[at + 4:at + 8])
        at += size + 12
    assert set(kinds) == {b"IHDR", b"IDAT", b"IEND"} and b"SECRET" not in copy


def test_png_pixels_are_kept(platform):
    alice = platform.register()
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    shades = Image.frombytes("RGB", (256, 256), _random(256 * 256 * 3))
    palette = page().quantize(8)
    for number, (image, options) in enumerate([
            (shades, {}), (shades, {"icc_profile": profile}), (shades.convert("RGBA"), {}), (shades.convert("L"), {}),
            (shades.convert("1"), {}), (palette, {}), (shades.quantize(256), {"icc_profile": profile})]):
        copy = picture(alice, upload(alice, encoded(image, **options), key=str(number)))
        assert copy.convert("RGB").tobytes() == image.convert("RGB").tobytes(), number


def test_sixteen_bit_scan_stays_legible(platform):
    alice = platform.register()
    scan = Image.new("I;16", (4, 1))
    for x, value in enumerate((0, 0x4000, 0x8000, 0xFFFF)):
        scan.putpixel((x, 0), value)
    copy = picture(alice, upload(alice, encoded(scan)))
    assert [copy.convert("L").getpixel((x, 0)) for x in range(4)] == [0, 63, 127, 255]


@pytest.mark.parametrize("colour, samples", [(0, 1), (2, 3)])
def test_sixteen_bit_transparency_is_flattened(platform, colour, samples):
    """The clear color is written with 16 bits, but pixels are read with eight."""
    alice, clear, black = platform.register(), b"\x90\x90" * samples, b"\0\0" * samples
    data = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 1, 16, colour, 0, 0, 0))
            + chunk(b"tRNS", clear) + chunk(b"IDAT", zlib.compress(b"\0" + clear + black)) + chunk(b"IEND", b""))
    copy = picture(alice, upload(alice, data)).convert("L")
    assert [copy.getpixel((x, 0)) for x in range(2)] == [255, 0]


def raw_png(width, depth, colour, pixels, clear):
    header = struct.pack(">IIBBBBB", width, 1, depth, colour, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"tRNS", clear)
            + chunk(b"IDAT", zlib.compress(b"\0" + pixels)) + chunk(b"IEND", b""))


@pytest.mark.parametrize("depth, pixels, clear, expected", [
    (1, b"\x40", 1, [0, 255]), (1, b"\x40", 0, [255, 255]), (2, b"\x1b", 1, [0, 255, 170, 255]),
    (4, b"\x07\xf8", 7, [0, 255, 255, 136]), (8, b"\x07\x08", 7, [255, 8]),
    (16, b"\0\0\0\xc8\x75\x30", 0, [255, 0, 116])])
def test_clear_grey_is_matched_at_the_depth_of_the_file(platform, depth, pixels, clear, expected):
    data = raw_png(len(expected), depth, 0, pixels, struct.pack(">H", clear))
    alice = platform.register()
    copy = picture(alice, upload(alice, data)).convert("L")
    assert [copy.getpixel((x, 0)) for x in range(len(expected))] == expected


def test_deep_clear_colour_leaves_near_matches(platform):
    clear, near = struct.pack(">HHH", 0x1234, 0x5678, 0x9ABC), struct.pack(">HHH", 0x1234, 0x5678, 0x9ABD)
    alice = platform.register()
    copy = picture(alice, upload(alice, raw_png(2, 16, 2, clear + near, clear)))
    assert [copy.getpixel((x, 0)) for x in range(2)] == [(255, 255, 255), (0x12, 0x56, 0x9A)]


def test_transparency_is_flattened_on_white(platform):
    alice = platform.register()
    clear = Image.new("RGBA", (3, 1), (0, 0, 0, 0))
    clear.putpixel((1, 0), (0, 0, 0, 255))
    clear.putpixel((2, 0), (0, 0, 0, 128))
    palette = Image.new("P", (3, 1))
    palette.putpalette([0, 0, 0, 0, 0, 0, 0, 0, 0])
    for x in range(3):
        palette.putpixel((x, 0), x)
    keyed = Image.new("RGB", (3, 1), (9, 9, 9))
    keyed.putpixel((1, 0), (0, 0, 0))
    grey = clear.convert("LA")
    for number, (image, options, expected) in enumerate([
            (clear, {}, [255, 0, 127]), (grey, {}, [255, 0, 127]),
            (palette, {"transparency": bytes([0, 255, 128])}, [255, 0, 127]),
            (keyed, {"transparency": (9, 9, 9)}, [255, 0, 255])]):
        copy = picture(alice, upload(alice, encoded(image, **options), key=str(number)))
        assert "transparency" not in copy.info and copy.mode in ("RGB", "L", "P")
        assert [copy.convert("L").getpixel((x, 0)) for x in range(3)] == expected, number


def swapped_profile():
    """An sRGB profile with red and green exchanged, so a skipped conversion is obvious."""
    swapped = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    red, green = swapped.index(b"rXYZ"), swapped.index(b"gXYZ")
    swapped[red:red + 4], swapped[green:green + 4] = b"gXYZ", b"rXYZ"
    return bytes(swapped)


def test_clear_colour_is_matched_before_conversion(platform):
    alice = platform.register()
    image = Image.new("RGB", (2, 1), (255, 0, 0))
    image.putpixel((1, 0), (0, 0, 255))
    layered = Image.new("RGBA", (2, 1), (0, 0, 0, 0))
    layered.putpixel((1, 0), (0, 0, 255, 255))
    for number, (picture_in, options) in enumerate([(image, {"transparency": (255, 0, 0)}), (layered, {})]):
        data = encoded(picture_in, icc_profile=swapped_profile(), **options)
        copy = picture(alice, upload(alice, data, key=str(number)))
        assert min(copy.getpixel((0, 0))) > 250, number


def test_wide_colour_is_converted(platform):
    alice, swapped = platform.register(), swapped_profile()
    image = Image.new("RGB", (8, 8), (255, 0, 0))
    for number, (kind, picture_in) in enumerate([("PNG", image), ("PNG", image.quantize(2)), ("JPEG", image)]):
        source = upload(alice, encoded(picture_in, kind, icc_profile=swapped), "image/" + kind.lower(), key=str(number))
        r, g, b = picture(alice, source).convert("RGB").getpixel((4, 4))
        assert g > 240 and r < 20 and b < 20, (number, r, g, b)


def test_near_srgb_profile_keeps_pixels(platform):
    """Vendors' own sRGB profiles differ by a hair. Converting would shift some values by one or two."""
    nudged = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    table = nudged.index(b"rXYZ")
    at = int.from_bytes(nudged[table + 4:table + 8]) + 8
    nudged[at:at + 4] = (int.from_bytes(nudged[at:at + 4]) + 50).to_bytes(4)
    shades, profile = noise((256, 256)), bytes(nudged)
    changed = ImageCms.profileToProfile(shades, ImageCms.ImageCmsProfile(io.BytesIO(profile)), ImageCms.createProfile("sRGB"))
    assert changed.tobytes() != shades.tobytes()
    alice = platform.register()
    copy = picture(alice, upload(alice, encoded(shades, icc_profile=profile)))
    assert copy.tobytes() == shades.tobytes()


def grey_profile():
    """A linear gray profile: the middle value is shown much lighter."""
    curve = b"curv\0\0\0\0\0\0\0\0"
    white = b"XYZ \0\0\0\0" + struct.pack(">iii", 63190, 65536, 54061)
    text = b"desc\0\0\0\0\0\0\0\x02g\0" + b"\0" * 80
    parts, table, body = [(b"desc", text), (b"wtpt", white), (b"kTRC", curve)], b"", b""
    for name, part in parts:
        part += b"\0" * (-len(part) % 4)
        table += name + struct.pack(">II", 132 + 12 * len(parts) + len(body), len(part))
        body += part
    size = 132 + len(table) + len(body)
    head = (struct.pack(">I", size) + b"\0\0\0\0" + struct.pack(">I", 0x02100000) + b"mntrGRAYXYZ " + b"\0" * 12
            + b"acsp" + b"\0" * 28 + struct.pack(">iii", 63190, 65536, 54061)).ljust(128, b"\0")
    return head + struct.pack(">I", len(parts)) + table + body


def test_grey_profile_is_converted(platform):
    alice = platform.register()
    copy = picture(alice, upload(alice, encoded(Image.new("L", (4, 4), 128), icc_profile=grey_profile())))
    assert 180 < copy.convert("L").getpixel((1, 1)) < 196


@pytest.mark.parametrize("profile", [b"garbage", b"\0" * 200])
def test_broken_profile_is_ignored(platform, profile):
    alice = platform.register()
    for kind in ("PNG", "JPEG"):
        source = upload(alice, encoded(page(), kind, icc_profile=profile), "image/" + kind.lower(), key=kind)
        assert picture(alice, source).size == (60, 40)


def test_only_exif_turns_a_picture(platform):
    """Browsers ignore an orientation written as XMP, so the copy must match the preview."""
    alice = platform.register()
    data = encoded(page(), "JPEG", xmp=b'<x:xmpmeta tiff:Orientation="6"/>')
    assert picture(alice, upload(alice, data, "image/jpeg")).size == (60, 40)


def test_unusual_jpegs_are_accepted(platform):
    alice = platform.register()
    exif = Image.Exif()
    exif[0x0112] = 6
    for number, data in enumerate([
            encoded(page(mode="CMYK"), "JPEG"), encoded(page(mode="L"), "JPEG"), encoded(page(), "JPEG", progressive=True),
            encoded(page(), "JPEG", subsampling=2),
            encoded(page(), "JPEG", exif=b"Exif\0\0broken")]):
        copy = picture(alice, upload(alice, data, "image/jpeg", key=str(number)))
        assert copy.size == (60, 40) and copy.mode in ("RGB", "L")


def test_second_picture_is_dropped(platform):
    alice = platform.register()
    data = encoded(page(), "MPO", save_all=True, append_images=[Image.new("RGB", (60, 40), "black")])
    copy = stored(alice, upload(alice, data, "image/jpeg"))
    image = Image.open(io.BytesIO(copy))
    assert (image.format, getattr(image, "n_frames", 1), copy.count(b"\xff\xd8\xff")) == ("JPEG", 1, 1)
    assert image.convert("RGB").getpixel((5, 5))[0] > 240


def test_ten_mebibyte_pictures_fit(platform, monkeypatch):
    """Noise is the worst ordinary case, since nothing in it compresses."""
    alice = platform.register()
    exif = Image.Exif()
    exif[0x0112] = 6
    grain = noise((1560, 1560))
    with monkeypatch.context() as patch:
        patch.setattr(ImageFile, "MAXBLOCK", 2 * LIMIT)  # Pillow needs the room to write the progressive one.
        # An optimized progressive file grows most, since the copy uses plain tables.
        jpegs = [encoded(source, "JPEG", quality=100, subsampling=0, **options) for source, options in (
            (grain, {}), (grain, {"exif": exif}), (noise((1850, 1850)), {"progressive": True}))]
    pngs = [encoded(noise((1860, 1870))), encoded(noise((3200, 3260), "P"))]
    for number, data in enumerate([*jpegs, *pngs]):
        assert 9 * MIB < len(data) <= LIMIT, (number, len(data) / MIB)
        kind = "PNG" if data in pngs else "JPEG"
        source = upload(alice, padded(data, LIMIT, kind), "image/" + kind.lower(), key=str(number))
        copy = stored(alice, source)
        assert len(copy) < 1.5 * LIMIT, number
        if data in jpegs[:1]:
            assert Image.open(io.BytesIO(copy)).quantization == Image.open(io.BytesIO(data)).quantization


def test_sanitized_copy_is_bounded(platform):
    alice = platform.register()
    before = rows(platform)
    response = send(alice, growing_png())
    assert (response.status_code, response.json()["detail"]["fallback"]) == (413, "manual")
    assert rows(platform) == before


def test_purchase_commits_during_decode(platform, monkeypatch):
    alice, started, finish = platform.register(), Event(), Event()
    shopping = Kitchen(alice, None).draft()
    load = ImageFile.ImageFile.load

    def held(self):
        started.set()
        assert finish.wait(10)
        return load(self)
    monkeypatch.setattr(ImageFile.ImageFile, "load", held)
    results = []
    sender = Thread(target=lambda: results.append(send(alice)))
    sender.start()
    try:
        assert started.wait(10)
        bought = platform.login().post(f"/api/groceries/{shopping['id']}/receive", json={
            "operation_id": "buy", "version": shopping["version"],
            "lines": [{"id": shopping["lines"][0]["id"], "packages": 1}]})
        assert bought.status_code == 200, bought.text
        assert not results
    finally:
        finish.set()
        sender.join(10)
    assert results[0].status_code == 201


# Transcripts


def test_upload_retry(platform):
    alice = platform.register()
    fixtures.discard_success(lambda: send(alice, attribution="Nan’s card, ½ page", origin="https://cook.example/a?token=x"))
    saved = rows(platform)
    again = upload(alice, attribution="Nan’s card, ½ page", origin="https://cook.example/a?token=x")
    assert rows(platform) == saved
    assert (again["version"], again["state"]) == (1, "review")
    assert alice.get(URL).json()["image_sources"] == [{**{k: again[k] for k in ("id", "state", "version")}, "recipe_id": None,
                                      "attribution": "Nan’s card, ½ page", "recipe_removed": False,
                                      "captured_at": alice.get(f"{URL}/{again['id']}").json()["captured_at"]}]
    assert alice.get(f"{URL}/{again['id']}").json()["origin"] == "https://cook.example/a"
    assert transcript(alice, again)["id"] == again["transcript_id"]
    for changed in ({"attribution": "Other"}, {"origin": "https://cook.example/b"},
                    {"data": encoded(page((61, 40)))}, {"data": JPEG, "media": "image/jpeg"}):
        options = {"attribution": "Nan’s card, ½ page", "origin": "https://cook.example/a?token=x", **changed}
        assert send(alice, **options).status_code == 409
    assert rows(platform) == saved


def test_identical_uploads_share_bytes(platform):
    alice, bob = platform.register(), platform.register("bob")
    first, second = upload(alice, key="one"), upload(alice, key="two")
    assert first["transcript_id"] != second["transcript_id"]
    assert count(platform, "source_blobs") == 1
    assert edit(alice, first, "First page", 1).json()["version"] == 2
    assert (transcript(alice, first)["text"], transcript(alice, second)["text"]) == ("First page", "")
    assert transcript(alice, second)["version"] == 1
    foreign = upload(bob, key="one")
    assert count(platform, "source_blobs") == 2
    remove(alice, first, 2, "a")
    remove(alice, second, 1, "b")
    assert stored(bob, foreign)


def test_transcript_versions(platform):
    alice, phone = platform.register(), platform.login()
    source = upload(alice)
    text = "  Pancakes\n\n½ cup sugar\n\tfold\n"
    assert transcript(alice, source)["text"] == "" and transcript(alice, source)["version"] == 1
    first = edit(alice, source, text, 1)
    assert first.json() == {"id": source["transcript_id"], "source_id": source["id"], "version": 2}
    stale = edit(phone, source, "Other", 1, "phone")
    assert (stale.status_code, stale.json()["detail"]["version"]) == (409, 2)
    assert (transcript(phone, source)["text"], transcript(phone, source)["version"]) == (text, 2)
    assert phone.get(URL).json()["image_sources"][0]["version"] == 2
    assert edit(alice, source, text, 2, "same").json()["version"] == 2
    assert edit(alice, source, "Later", 2, "later").json()["version"] == 3
    assert edit(alice, source, text, 1).json() == first.json()  # a lost reply, replayed after a later edit
    before = rows(platform)
    for refused in ("x" * 100_001, "password: hunter2hunter2", "a\x00b"):
        assert edit(alice, source, refused, 3, "refused").status_code == 422
    assert edit(alice, source, "x", 3, "internal:x").status_code == 422
    assert approve(alice, source, 3, "internal:x").status_code == 422
    assert remove(alice, source, 3, "internal:x").status_code == 422
    assert rows(platform) == before
    assert edit(alice, source, "x\n" * 5000, 3, "long").status_code == 200
    assert edit(alice, source, ("y" * 999 + "\n") * 100, 4, "longest").status_code == 200


ROUTES = [("GET", ""), ("GET", "/{id}"), ("GET", "/{id}/image"), ("GET", "/{id}/transcript"),
          ("PATCH", "/{id}/transcript"), ("POST", "/{id}/approve"), ("DELETE", "/{id}")]


def test_key_belongs_to_one_source(platform):
    alice = platform.register()
    first, second = upload(alice, key="one"), upload(alice, key="two")
    for source in (first, second):
        assert edit(alice, source, PANCAKES, 1, source["id"]).status_code == 200
    third, fourth = upload(alice, key="three"), upload(alice, key="four")
    assert edit(alice, third, "Soup", 1, "edit").status_code == 200
    assert approve(alice, first, 2).status_code == 200
    assert remove(alice, third, 2).status_code == 200
    before = rows(platform)
    assert edit(alice, fourth, "Soup", 1, "edit").status_code == 409
    assert approve(alice, second, 2).status_code == 409
    assert remove(alice, second, 2).status_code == 409
    assert rows(platform) == before


def test_household_access(platform):
    alice, bob, guest = platform.register(), platform.register("bob"), platform.client()
    source = upload(alice, attribution="Nan")
    edit(alice, source, "Private words", 1)
    before = rows(platform)
    assert send(guest).status_code == 401
    for method, path in ROUTES:
        url = URL + path.format(**source)
        body = {"operation_id": "k", "version": 2, **({"text": "x"} if method == "PATCH" else {})}
        options = {} if method == "GET" else {"json": body}
        assert guest.request(method, url, **options).status_code == 401
        response = bob.request(method, url, **options)
        assert response.json() == ({"image_sources": []} if not path else {
            "detail": {"code": "not_found", "message": "Image source not found"}})
        assert response.status_code == (200 if not path else 404)
    assert rows(platform) == before
    with closing(sqlite3.connect(platform.path)) as db:
        db.execute("UPDATE users SET household_id = (SELECT household_id FROM users WHERE username = 'alice')")
        db.commit()
    assert transcript(bob, source)["text"] == "Private words"
    assert edit(bob, source, "Shared words", 2).status_code == 200


def test_concurrent_writes(platform):
    alice, phone = platform.register(), platform.login()
    race = lambda write: fixtures.race_writes(platform.app.state.engine, lambda: write(alice), lambda: write(phone))
    left, right = race(send)
    assert left.json() == right.json() and count(platform, "image_sources") == 1
    source = left.json()
    left, right = race(lambda client: edit(client, source, PANCAKES, 1))
    assert left.json() == right.json() and transcript(alice, source)["version"] == 2
    left, right = race(lambda client: approve(client, source, 2))
    assert left.json() == right.json() and len(alice.get("/api/recipes").json()["recipes"]) == 1


def fail_late(*_):
    raise RuntimeError("late failure")


def test_failed_write_rolls_back(platform, monkeypatch):
    alice, engine = platform.register(), platform.app.state.engine
    source, spare = upload(alice, key="one"), upload(alice, JPEG, "image/jpeg", key="spare")
    edit(alice, source, PANCAKES, 1, "typed")
    before = rows(platform)
    for write in (lambda: send(alice, encoded(page((61, 40))), key="two"), lambda: edit(alice, source, "x", 2),
                  lambda: approve(alice, source, 2), lambda: remove(alice, spare, 1)):
        with fixtures.fail_after_write(engine), pytest.raises(Exception, match="fixture failure"):
            write()
        assert rows(platform) == before
    # The pin is already written when the event is recorded.
    with monkeypatch.context() as patch, pytest.raises(RuntimeError, match="late failure"):
        patch.setattr(image_source, "record", fail_late)
        approve(alice, source, 2)
    assert rows(platform) == before
    assert approve(alice, source, 2).status_code == 200


# Approval


@pytest.mark.parametrize("text, unused", [
    (PANCAKES, []), ("Pancakes\nServes 4\nIngredients\n½ cup sugar\nSteps\n1. Mix", ["Serves 4"])])
def test_reading_matches_saved_recipe(platform, text, unused):
    alice = platform.register()
    source = upload(alice)
    edit(alice, source, text, 1)
    seen = transcript(alice, source)["reading"]
    lines = {field: [line["text"] for line in seen["document"][field]] for field in ("ingredients", "steps")}
    assert (seen["document"]["title"], lines) == ("Pancakes", {"ingredients": ["½ cup sugar"], "steps": ["Mix"]})
    assert (seen["unassigned"], seen["warnings"]) == (unused, [])
    assert alice.get("/api/recipes").json()["recipes"] == []
    done = approve(alice, source, 2).json()
    recipe = alice.get(f"/api/recipes/{done['recipe_id']}").json()
    assert recipe["document"]["title"] == "Pancakes" and recipe["source_image_id"] == source["id"]
    assert {field: [line["text"] for line in recipe["document"][field]] for field in lines} == lines
    assert recipe["document"]["engineering"] is None


def test_overlong_title_is_listed_as_unused(platform):
    alice = platform.register()
    source = upload(alice)
    edit(alice, source, "T" * 301 + "\nIngredients\nSalt", 1)
    assert transcript(alice, source)["reading"]["unassigned"] == ["T" * 301]


@pytest.mark.parametrize("text", ["", " \n\t\n"])
def test_blank_transcript_is_refused(platform, text):
    alice = platform.register()
    source = upload(alice)
    version = edit(alice, source, text, 1).json()["version"]
    before = rows(platform)
    assert approve(alice, source, version).status_code == 422
    assert rows(platform) == before


def test_approval_pins_once(platform):
    alice, phone = platform.register(), platform.login()
    source = upload(alice)
    edit(alice, source, "Draft", 1, "a")
    edit(alice, source, PANCAKES, 2, "b")
    before = rows(platform)
    stale = approve(alice, source, 2, "stale")
    assert (stale.status_code, stale.json()["detail"]["version"]) == (409, 3)
    assert rows(platform) == before
    done = approve(alice, source, 3)
    assert set(done.json()) == {"id", "state", "version", "recipe_id", "revision_id", "unmatched_food_count"}
    saved = rows(platform, "operations")
    assert approve(alice, source, 3).json() == done.json()
    assert approve(phone, source, 3, "another").json() == {**done.json(), "unmatched_food_count": 0}  # It saved nothing.
    assert rows(platform, "operations") == saved and len(alice.get("/api/recipes").json()["recipes"]) == 1
    late = edit(alice, source, "Changed", 3, "late")
    assert late.status_code == 409 and transcript(alice, source)["text"] == PANCAKES
    pinned = alice.get(f"{URL}/{source['id']}").json()
    assert {k: pinned[k] for k in ("state", "recipe_id", "approved_revision", "approved_version", "reading_rules")} == {
        "state": "approved", "recipe_id": done.json()["recipe_id"], "approved_revision": done.json()["revision_id"],
        "approved_version": 3, "reading_rules": "simple-blocks/2"}
    assert pinned["digest"] == hashlib.sha256(stored(alice, source)).hexdigest()
    assert pinned["transcript_id"] == source["transcript_id"] and pinned["byte_size"] == len(stored(alice, source))


def convert(client, recipe):
    response = client.post(f"/api/recipes/{recipe['id']}/engineering-conversions", json={
        "operation_id": "convert", "base_revision": recipe["revision_id"], "document": recipe["document"]})
    assert response.status_code == 201, response.text
    return response.json()


def test_conversion_provenance(platform):
    alice = platform.register()
    done = approved(alice, attribution="Nan’s card", origin="https://cook.example/a")
    recipe = alice.get(f"/api/recipes/{done['recipe_id']}").json()
    assert alice.get(f"/api/recipes/{recipe['id']}/engineering-conversions").json()["engineering_conversions"] == []
    source = alice.get(f"{URL}/{done['id']}").json()
    found = convert(alice, recipe)["provenance"]
    assert found == {"method": "manual", "source_revision_id": done["revision_id"], "revision_number": 1,
                     "import_method": "image", "source_image_id": done["id"], "attribution": "Nan’s card",
                     "origin": "https://cook.example/a", "captured_at": source["captured_at"],
                     "image_digest": source["digest"], "transcript_id": source["transcript_id"],
                     "transcript_version": 2, "approved_revision": done["revision_id"]}


def lifecycle(client, recipe_id, action, key=None, **values):
    head = client.get(f"/api/recipes/{recipe_id}").json()["revision_id"]
    return client.post(f"/api/recipes/{recipe_id}/{action}",
                       json={"operation_id": key or action, "base_revision": head, **values})


def purge(client, recipe_id, key="purge"):
    seen = purge_preview(client, f"/api/recipes/{recipe_id}")
    return lifecycle(client, recipe_id, "purge", key, preview_digest=seen["preview_digest"])


def test_pin_and_attribution_outlive_recipe_changes(platform):
    alice = platform.register()
    done = approved(alice, attribution="Nan")
    before = alice.get(f"{URL}/{done['id']}").json()
    url = f"/api/recipes/{done['recipe_id']}"
    recipe = alice.get(url).json()
    document = {**recipe["document"], "title": "Crepes"}
    assert alice.put(url, json={"operation_id": "e", "base_revision": recipe["revision_id"], "document": document}).status_code == 200
    assert lifecycle(alice, done["recipe_id"], "archive").status_code == 200
    assert lifecycle(alice, done["recipe_id"], "unarchive").status_code == 200
    assert lifecycle(alice, done["recipe_id"], "restore", revision_id=done["revision_id"]).status_code == 200
    current = alice.get(url).json()
    assert (current["number"], current["document"]["title"], current["source_image_id"]) == (3, "Pancakes", done["id"])
    assert alice.get(f"{URL}/{done['id']}").json() == before and before["approved_revision"] == done["revision_id"]


def test_recipes_from_one_picture_are_one_source(platform):
    """Typing the same card twice does not make two independent opinions."""
    alice = platform.register()
    for number in range(2):
        source = upload(alice, key=f"card-{number}")
        edit(alice, source, f"Cake {number}\nIngredients\n1 cup flour", 1, f"edit-{number}")
        url = f"/api/recipes/{approve(alice, source, 2, f'approve-{number}').json()['recipe_id']}"
        recipe = alice.get(url).json()
        recipe["document"]["ingredients"][0]["interpretation"] = {"requirements": [{"choices": [{
            "food": "flour", "amount": {"value": "1", "unit": "cup"},
            "equivalents": [{"amount": {"value": "120", "unit": "g"}, "source": "author"}]}]}]}
        response = alice.put(url, json={"operation_id": f"weigh-{number}", "base_revision": recipe["revision_id"],
                                        "document": recipe["document"]})
        assert response.status_code == 200, response.text
    found = alice.get("/api/measurements/candidates").json()["candidates"]
    assert [len(item["sources"]) for item in found] == [2]


# Release


def test_rejection_releases_bytes(platform):
    alice = platform.register()
    first, second = upload(alice, key="one"), upload(alice, key="two")
    edit(alice, first, "SECRET words", 1)
    before = rows(platform)
    stale = remove(alice, first, 1, "stale")
    assert (stale.status_code, stale.json()["detail"]["version"]) == (409, 2)
    assert rows(platform) == before
    gone = remove(alice, first, 2)
    assert gone.json() == {"id": first["id"], "removed": True, "bytes_deleted": False}
    assert remove(alice, first, 2).json() == gone.json()
    assert alice.get(f"{URL}/{first['id']}").status_code == 404
    assert edit(alice, first, "More", 2, "late").status_code == 404
    assert stored(alice, second)
    # No table keeps the text, not even a saved reply.
    assert "SECRET" not in repr(rows(platform))
    assert remove(alice, second, 1, "last").json()["bytes_deleted"] is True
    assert count(platform, "source_blobs") == 0
    before = rows(platform)
    assert upload(alice, key="one") == first
    assert rows(platform) == before and alice.get(f"{URL}/{first['id']}").status_code == 404


def test_text_import_and_image_share_one_release(platform):
    """Both reference tables are counted, whichever goes last."""
    alice = platform.register()
    source = upload(alice)
    digest = alice.get(f"{URL}/{source['id']}").json()["digest"]
    capture = lambda key: alice.post("/api/imports", content="Soup\nIngredients\nSalt", headers={
        "Content-Type": "text/plain", "X-Operation-Key": key}).json()
    draft = capture("one")
    with closing(sqlite3.connect(platform.path)) as db:  # no text file can hold a picture's bytes
        db.execute("UPDATE import_sources SET digest = ?", (digest,))
        db.commit()
    gone = alice.request("DELETE", f"/api/imports/{draft['id']}", json={"operation_id": "d"}).json()
    assert (gone["blob_deleted"], gone["remaining_blob_references"]) == (False, 1)
    assert stored(alice, source)
    draft = capture("two")
    with closing(sqlite3.connect(platform.path)) as db:
        db.execute("UPDATE import_sources SET digest = ?", (digest,))
        db.commit()
    assert remove(alice, source, 1).json()["bytes_deleted"] is False


def test_rejection_races_upload(platform):
    alice, phone = platform.register(), platform.login()
    source = upload(alice, key="one")
    _, added = fixtures.race_writes(platform.app.state.engine, lambda: remove(alice, source, 1),
                                    lambda: send(phone, key="two"))
    assert added.status_code == 201 and stored(alice, added.json())
    assert count(platform, "source_blobs") == count(platform, "image_sources") == 1


def test_purge_detaches_image(platform):
    alice = platform.register()
    done = approved(alice, attribution="Nan")
    image = stored(alice, done)
    assert remove(alice, done, 2, "early").status_code == 409
    lifecycle(alice, done["recipe_id"], "archive")
    assert remove(alice, done, 2, "archived").status_code == 409
    seen = alice.get(f"/api/recipes/{done['recipe_id']}/dependencies").json()
    assert seen["preserved_image_count"] == [done["id"]]
    assert purge(alice, done["recipe_id"]).status_code == 200
    left = alice.get(f"{URL}/{done['id']}").json()
    assert (left["state"], left["recipe_id"], left["recipe_removed"], left["approved_version"], left["attribution"]) == (
        "approved", None, True, 2, "Nan")
    assert stored(alice, done) == image and transcript(alice, done)["text"] == PANCAKES
    assert approve(alice, done, 2).status_code == 410
    assert approve(alice, done, 2, "again").status_code == 409
    assert alice.get("/api/recipes?include_archived=true").json()["recipes"] == []
    assert remove(alice, done, 2, "gone").json()["bytes_deleted"] is True


def test_conversion_opened_after_preview_blocks_purge(platform):
    alice = platform.register()
    done = approved(alice)
    seen = purge_preview(alice, f"/api/recipes/{done['recipe_id']}")
    convert(alice, alice.get(f"/api/recipes/{done['recipe_id']}").json())
    lifecycle(alice, done["recipe_id"], "archive")
    before = rows(platform)
    assert lifecycle(alice, done["recipe_id"], "purge", preview_digest=seen["preview_digest"]).status_code == 409
    assert purge(alice, done["recipe_id"], "again").status_code == 409
    assert rows(platform) == before


# Observations and jobs


def test_one_event_per_action(platform):
    alice = platform.register()
    source = upload(alice)
    for _ in range(2):
        edit(alice, source, PANCAKES, 1)
        edit(alice, source, PANCAKES, 2, "same")
        transcript(alice, source)
        done = approve(alice, source, 2).json()
    draft = upload(alice, key="two")
    lifecycle(alice, done["recipe_id"], "archive")
    purge(alice, done["recipe_id"])
    for _ in range(2):
        remove(alice, draft, 1, "reject")
        remove(alice, source, 2, "remove")
    with closing(sqlite3.connect(platform.path)) as db:
        events = [json.loads(row) for row, in db.execute("SELECT envelope FROM observations ORDER BY rowid")]
    images = [event for event in events if event["action"].startswith("image.")]
    assert [event["action"] for event in images] == [
        "image.captured", "image.corrected", "image.approved", "image.captured", "image.rejected", "image.removed"]
    assert {event["choice"] for event in images} == {"deliberate"}
    # Reading the lines on every GET adds nothing.
    assert [event["action"] for event in events if event not in images] == ["recipe.saved", "recipe.archive", "recipe.purge"]
    assert "sugar" not in json.dumps(images)


def test_upload_starts_no_recognition(tmp_path, queue):
    """Saving the recipe asks for its diagram (B05), and nothing reads the picture."""
    from platform_app.queue_client import Provider
    with fixtures.installation(tmp_path / "platform.sqlite", Provider(queue.url)) as instance:
        done = approved(instance.register())
        assert done["state"] == "approved"
        tables = rows(instance)
        assert not any(tables[name] for name in tables if "stage" in name)
        with instance.app.state.engine.connect() as connection:
            assert connection.exec_driver_sql("SELECT owner_kind FROM owned_jobs").scalars().all() == ["conversion"]
        assert not queue.jobs


# Recovery


def test_restart_and_restore(tmp_path):
    path, target = tmp_path / "platform.sqlite", tmp_path / "restored" / "platform.sqlite"

    def seen(client):
        return [(client.get(f"{URL}/{item['id']}").json(), transcript(client, item), stored(client, item))
                for item in client.get(URL).json()["image_sources"]]
    with fixtures.installation(path) as instance:
        alice = instance.register()
        first, second = upload(alice, key="one"), upload(alice, key="two")
        edit(alice, first, "  ½ cup\n", 1, "a")
        edit(alice, first, "  ⅓ cup\n", 2, "b")
        done = approved(alice, data=JPEG, media="image/jpeg", key="three", attribution="Nan’s card")
        conversion = convert(alice, alice.get(f"/api/recipes/{done['recipe_id']}").json())
        before = seen(alice)
        saved = rows(instance, "sessions")
    with fixtures.installation(path) as instance:
        assert rows(instance, "sessions") == saved
        assert seen(instance.login()) == before
    manifest, _ = fixtures.restore_backup(path, target)
    assert manifest["categories"] == {"image-source": 3}
    with fixtures.installation(target) as instance:
        alice = instance.login()
        assert rows(instance, "sessions") == saved
        assert seen(alice) == before
        assert (transcript(alice, first)["text"], transcript(alice, first)["version"]) == ("  ⅓ cup\n", 3)
        recipe = alice.get(f"/api/recipes/{done['recipe_id']}").json()
        assert recipe["source_image_id"] == done["id"]
        assert alice.get(f"{URL}/{done['id']}").json()["attribution"] == "Nan’s card"
        assert alice.get(f"/api/engineering-conversions/{conversion['id']}").json()["provenance"] == conversion["provenance"]
        assert remove(alice, first, 3).json()["bytes_deleted"] is False
        assert stored(alice, second)


def test_altered_image_backup_is_refused(tmp_path):
    """The snapshot's own checksum is brought up to date, so only the image check can notice."""
    path, target = tmp_path / "platform.sqlite", tmp_path / "restored.sqlite"
    with fixtures.installation(path) as instance:
        upload(instance.register())
    backup = create_platform_backup(path, tmp_path / "backups")
    manifest = backup["manifest_path"]
    details = json.loads(open(manifest).read())
    snapshot = tmp_path / "backups" / details["snapshot_file"]
    with closing(sqlite3.connect(snapshot)) as db:
        raw = bytearray(zlib.decompress(db.execute("SELECT compressed FROM source_blobs").fetchone()[0]))
        raw[-20] ^= 1
        db.execute("UPDATE source_blobs SET compressed = ?", (zlib.compress(bytes(raw)),))
        db.commit()
    details.update(snapshot_sha256=hashlib.sha256(snapshot.read_bytes()).hexdigest(), byte_size=snapshot.stat().st_size)
    with open(manifest, "w") as file:
        json.dump(details, file)
    with pytest.raises(RestoreError, match="digest/size mismatch"):
        stage_restore(manifest, target)
    assert not target.exists()
