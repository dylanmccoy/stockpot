import { drawJpeg, openImage } from "../drawing";
import { ImageRefusal, SENT_BYTES, SENT_PIXELS } from "../imageFile";

/** What Safari on an older iPhone can draw at most. */
const LEAST_DRAWN = 16_777_216;
/** The better one first. Below the last one small print suffers more than with fewer pixels. */
const QUALITIES = [0.9, 0.8, 0.7];

/** The largest picture of the same shape with at most this many pixels. */
function fitting(
  { naturalWidth, naturalHeight }: HTMLImageElement,
  most: number,
) {
  const scale = Math.min(1, Math.sqrt(most / (naturalWidth * naturalHeight)));
  const side = (length: number) => Math.max(1, Math.floor(length * scale));
  return { width: side(naturalWidth), height: side(naturalHeight) };
}

/** Whether the browser drew anything. Short of memory, it may draw nothing and say nothing. */
function isEmpty(pen: CanvasRenderingContext2D) {
  const probe = document.createElement("canvas");
  Object.assign(probe, { width: 16, height: 16 });
  const small = probe.getContext("2d")!;
  small.drawImage(pen.canvas, 0, 0, 16, 16);
  return small
    .getImageData(0, 0, 16, 16)
    .data.every((value, at) => at % 4 !== 3 || !value);
}

/** The picture as a JPEG that the server takes, drawn with at most this many pixels. */
function drawn(
  image: HTMLImageElement,
  most: number,
  qualities = QUALITIES,
): Uint8Array<ArrayBuffer> | null {
  const { width, height } = fitting(image, most);
  let empty = true;
  const jpeg = drawJpeg(width, height, (pen) => {
    pen.drawImage(image, 0, 0, width, height);
    empty = isEmpty(pen);
  });
  if (empty) return null;
  let size = 0;
  for (const quality of qualities) {
    const made = jpeg(quality);
    if (!made || made.size <= SENT_BYTES) return made?.bytes() ?? null;
    size = made.size;
  }
  // As many pixels as its bytes allow. No better quality can fit by now, and each one takes long.
  const share = (SENT_BYTES / size) * 0.95;
  return drawn(image, Math.floor(width * height * share), QUALITIES.slice(-1));
}

/**
 * A photo that is over a limit of the server, as an upright JPEG with as many pixels as go up. It
 * is worked out on this device. The browser turns the photo upright by itself.
 */
export async function makeSmaller(file: Blob) {
  const url = URL.createObjectURL(file);
  try {
    const image = await openImage(url).catch(() => {
      throw new ImageRefusal("This image is damaged or cannot be read.");
    });
    // The work stops the page, so what it says meanwhile has to be on the screen by now.
    await new Promise((shown) => setTimeout(shown, 50));
    const bytes = drawn(image, SENT_PIXELS) ?? drawn(image, LEAST_DRAWN);
    if (!bytes)
      throw new ImageRefusal(
        "This browser could not make the photo smaller. Choose a smaller one.",
      );
    return new Blob([bytes], { type: "image/jpeg" });
  } finally {
    URL.revokeObjectURL(url);
  }
}
