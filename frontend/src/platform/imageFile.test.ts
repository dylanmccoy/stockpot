// @vitest-environment node
// jsdom has no Blob.arrayBuffer.
import { expect, test } from "vitest";
import { ImageRefusal, readImageFile } from "./imageFile";

const MB = 1024 * 1024;
const text = (value: string) => Array.from(value, (char) => char.charCodeAt(0));
const u16 = (value: number) => [value >> 8, value & 255];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 65535)];
const chunk = (kind: string, data: number[] = []) => [
  ...u32(data.length),
  ...text(kind),
  ...data,
  0,
  0,
  0,
  0,
];
const png = (width: number, height: number, ...rest: number[][]) => [
  0x89,
  ...text("PNG\r\n\x1a\n"),
  ...chunk("IHDR", [...u32(width), ...u32(height), 8, 2, 0, 0, 0]),
  ...rest.flat(),
  ...chunk("IDAT"),
  ...chunk("IEND"),
];
const segment = (marker: number, data: number[]) => [
  0xff,
  marker,
  ...u16(data.length + 2),
  ...data,
];
const frame = (width: number, height: number, marker = 0xc0) =>
  segment(marker, [8, ...u16(height), ...u16(width), 1, 1, 0x11, 0]);
const jpeg = (...segments: number[][]) => [
  0xff,
  0xd8,
  ...segments.flat(),
  0xff,
  0xda,
  0,
  2,
  0xff,
  0xd9,
];
const file = (bytes: number[], type = "") =>
  new File([new Uint8Array(bytes)], "secret-name", { type });

test("reads type and dimensions from the header, whatever the file is called", async () => {
  expect(await readImageFile(file(png(640, 480), "image/jpeg"))).toEqual({
    type: "image/png",
    width: 640,
    height: 480,
    tooLarge: false,
  });
  expect(
    await readImageFile(file(jpeg(segment(0xc4, [0]), frame(300, 200, 0xc2)))),
  ).toEqual({ type: "image/jpeg", width: 300, height: 200, tooLarge: false });
});

test("reads dimensions past an embedded thumbnail", async () => {
  const thumbnail = segment(0xe1, [
    ...text("Exif\0\0"),
    ...jpeg(frame(160, 120)),
  ]);
  expect(
    await readImageFile(file(jpeg(thumbnail, [0xff], frame(4000, 3000)))),
  ).toMatchObject({ width: 4000, height: 3000 });
  expect(
    await readImageFile(file(jpeg(thumbnail, frame(5001, 4000)))),
  ).toMatchObject({ width: 5001, tooLarge: true });
});

/** A small picture with this many bytes in all. */
const padding = (size: number, bytes = png(10, 10)) =>
  new File(
    [new Uint8Array(bytes), new Uint8Array(size - bytes.length)],
    "a.png",
  );

test("the largest that goes up as it is, and one more", async () => {
  for (const [made, tooLarge] of [
    [file(png(5000, 4000)), false],
    [file(png(5001, 4000)), true],
    [padding(10 * MB), false],
    [padding(10 * MB + 1), true],
  ] as const)
    expect(await readImageFile(made)).toMatchObject({ tooLarge });
});

test("the largest file and one more", async () => {
  expect(await readImageFile(file(png(8000, 8000)))).toMatchObject({
    tooLarge: true,
  });
  await expect(readImageFile(file(png(8001, 8000)))).rejects.toThrow(
    "Use an image of up to 64 megapixels.",
  );
  expect(await readImageFile(padding(50 * MB))).toMatchObject({ width: 10 });
  await expect(readImageFile(padding(50 * MB + 1))).rejects.toThrow(
    "Use an image of up to 50 MB.",
  );
});

test.each([
  ["a PDF", text("%PDF-1.7"), "PDF files are not supported"],
  [
    "an animated PNG",
    png(10, 10, chunk("acTL", [...u32(2), ...u32(0)])),
    "Use a still image. This one is animated.",
  ],
  ["a JPEG without a frame", jpeg(), "damaged"],
])("refused at any size · %s", async (_, bytes, reason) => {
  await expect(readImageFile(padding(11 * MB, bytes))).rejects.toThrow(reason);
});

test("a file over a limit that ends too early", async () => {
  const scan = [0xff, 0xda, 0, 2, 1, 0xff, 0, 2, 0xff, 0xd3, 3];
  const start = [0xff, 0xd8, ...frame(5001, 4000)];
  const damaged = "This image is damaged or cannot be read.";
  for (const [bytes, whole] of [
    [[...start, ...scan], false],
    [[...start, ...scan, 0xff, 0xc4, 0, 2, ...scan], false],
    [[...start, ...scan, 0xff], false],
    [[...start, ...scan, 0xff, 0xc4, 0, 2, ...scan, 0xff, 0xd9], true],
    // A phone may add a second picture after the first.
    [[...start, ...scan, 0xff, 0xd9, 0xff, 0xd8, 0xff], true],
    [png(5001, 4000), true],
    [png(5001, 4000).slice(0, -1), false],
    [png(5001, 4000).slice(0, -12), false],
  ] as const) {
    const read = readImageFile(file([...bytes]));
    if (whole) expect(await read).toMatchObject({ width: 5001 });
    else await expect(read).rejects.toThrow(damaged);
  }
  // Within the limits the server says so, as before.
  expect(
    await readImageFile(file([0xff, 0xd8, ...frame(9, 9), ...scan])),
  ).toMatchObject({ width: 9 });
});

test.each([
  ["a PDF", text("%PDF-1.7"), "PDF"],
  ["a GIF", text("GIF89a"), "JPEG or PNG"],
  ["an empty file", [], "JPEG or PNG"],
  ["a cut PNG", png(10, 10).slice(0, 20), "damaged"],
  ["a cut JPEG", jpeg(frame(10, 10)).slice(0, 8), "damaged"],
  ["a JPEG without a frame", jpeg(), "damaged"],
  ["an image without pixels", png(0, 10), "damaged"],
  [
    "an animated PNG",
    png(10, 10, chunk("acTL", [...u32(2), ...u32(0)])),
    "animated",
  ],
])("refuses %s", async (_, bytes, reason) => {
  const refusal = await readImageFile(file(bytes)).catch((e: unknown) => e);
  expect(refusal).toBeInstanceOf(ImageRefusal);
  expect((refusal as Error).message).toContain(reason);
});

test("accepts a PNG that declares a single frame", async () => {
  expect(
    await readImageFile(
      file(png(10, 10, chunk("acTL", [...u32(1), ...u32(0)]))),
    ),
  ).toMatchObject({ width: 10 });
});
