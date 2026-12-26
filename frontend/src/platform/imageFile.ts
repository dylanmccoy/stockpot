// Reads a chosen file's header before any preview exists. The server repeats every check.
/** What the server takes. */
export const SENT_BYTES = 10 * 1024 * 1024;
export const SENT_PIXELS = 20_000_000;
/** What this device makes smaller first. */
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_PIXELS = 64_000_000;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export type ImageFile = {
  type: "image/jpeg" | "image/png";
  width: number;
  height: number;
  /** It has to be made smaller before it goes up. */
  tooLarge: boolean;
};

/** A file that cannot be used, with a reason to show. */
export class ImageRefusal extends Error {}

const damaged = () =>
  new ImageRefusal("This image is damaged or cannot be read.");

export async function readImageFile(file: Blob): Promise<ImageFile> {
  if (file.size > MAX_BYTES)
    throw new ImageRefusal("Use an image of up to 50 MB.");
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
    throw new ImageRefusal("Use an image of up to 64 megapixels.");
  const tooLarge =
    file.size > SENT_BYTES || size.width * size.height > SENT_PIXELS;
  // Else the server finds it. A browser draws what is there, and the rest in one colour.
  if (tooLarge && !(type === "image/png" ? pngEnds(view) : jpegEnds(view)))
    throw damaged();
  return { type, ...size, tooLarge };
}

function pngEnds(view: DataView) {
  for (let at = 8; at + 12 <= view.byteLength; at += 12 + view.getUint32(at))
    if (view.getUint32(at + 4) === 0x49454e44) return true; // IEND
  return false;
}

/** Whether the first picture in it has its end. Another may follow. */
function jpegEnds(view: DataView) {
  const last = view.byteLength - 1;
  let at = 2;
  while (at < last) {
    const marker = view.getUint8(at + 1);
    // Between markers there are packed pixels, where FF is followed by 00 or a restart.
    if (
      view.getUint8(at) !== 0xff ||
      marker === 0 ||
      marker === 0xff ||
      (marker >= 0xd0 && marker <= 0xd7)
    )
      at += 1;
    else if (marker === 0xd9) return true;
    else if (at + 3 > last) return false;
    else at += 2 + view.getUint16(at + 2);
  }
  return false;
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
