// Reads a chosen file's header before any preview exists. The server repeats every check.
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 20_000_000;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type ImageFile = {
  type: "image/jpeg" | "image/png";
  width: number;
  height: number;
};

/** A file that cannot be used, with a reason to show. */
export class ImageRefusal extends Error {}

const damaged = () =>
  new ImageRefusal("This image is damaged or cannot be read.");

export async function readImageFile(file: Blob): Promise<ImageFile> {
  if (file.size > MAX_BYTES)
    throw new ImageRefusal("Use an image of up to 10 MB.");
  const view = new DataView(await file.arrayBuffer());
  const starts = (bytes: number[]) =>
    view.byteLength >= bytes.length &&
    bytes.every((byte, i) => view.getUint8(i) === byte);
  if (starts([0x25, 0x50, 0x44, 0x46]))
    throw new ImageRefusal(
      "PDF files are not supported. Use a JPEG or PNG of one page.",
    );
  const type = starts(PNG)
    ? "image/png"
    : starts([0xff, 0xd8, 0xff])
      ? "image/jpeg"
      : null;
  if (!type) throw new ImageRefusal("Use a JPEG or PNG image.");
  let size: { width: number; height: number } | null;
  try {
    size = type === "image/png" ? pngSize(view) : jpegSize(view);
  } catch (e) {
    if (e instanceof RangeError) throw damaged(); // The file ends inside its header.
    throw e;
  }
  if (!size || !size.width || !size.height) throw damaged();
  if (size.width * size.height > MAX_PIXELS)
    throw new ImageRefusal("Use an image of up to 20 megapixels.");
  return { type, ...size };
}

function pngSize(view: DataView) {
  const size = { width: view.getUint32(16), height: view.getUint32(20) };
  for (let at = 8; ; at += 12 + view.getUint32(at)) {
    const kind = view.getUint32(at + 4);
    if (kind === 0x49444154) return size; // IDAT
    if (kind === 0x6163544c && view.getUint32(at + 8) > 1)
      // acTL
      throw new ImageRefusal("Use a still image. This one is animated.");
  }
}

function jpegSize(view: DataView) {
  for (let at = 2; ;) {
    if (view.getUint8(at) !== 0xff) return null;
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null;
    // Every other C0 to CF marker opens a frame. Skipping by length passes over embedded thumbnails.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    )
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    at += 2 + view.getUint16(at + 2);
  }
}
