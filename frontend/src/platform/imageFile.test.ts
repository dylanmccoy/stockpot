// @vitest-environment node
// jsdom has no Blob.arrayBuffer.
import { expect, test } from "vitest";
import { ImageRefusal, readImageFile } from "./imageFile";

const LIMIT = 10 * 1024 * 1024;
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
  });
  expect(
    await readImageFile(file(jpeg(segment(0xc4, [0]), frame(300, 200, 0xc2)))),
  ).toEqual({ type: "image/jpeg", width: 300, height: 200 });
});

test("reads dimensions past an embedded thumbnail", async () => {
  const thumbnail = segment(0xe1, [
    ...text("Exif\0\0"),
    ...jpeg(frame(160, 120)),
  ]);
  expect(
    await readImageFile(file(jpeg(thumbnail, [0xff], frame(4000, 3000)))),
  ).toMatchObject({ width: 4000, height: 3000 });
  await expect(
    readImageFile(file(jpeg(thumbnail, frame(5001, 4000)))),
  ).rejects.toThrow("20 megapixels");
});

test("accepts exactly the limits and refuses anything above them", async () => {
  expect(await readImageFile(file(png(5000, 4000)))).toMatchObject({
    width: 5000,
  });
  await expect(readImageFile(file(png(5001, 4000)))).rejects.toThrow(
    "20 megapixels",
  );
  const padding = (size: number) =>
    new File(
      [new Uint8Array(png(10, 10)), new Uint8Array(size - png(10, 10).length)],
      "a.png",
    );
  expect(await readImageFile(padding(LIMIT))).toMatchObject({ width: 10 });
  await expect(readImageFile(padding(LIMIT + 1))).rejects.toThrow("10 MB");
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
