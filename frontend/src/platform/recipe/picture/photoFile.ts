import {
  first,
  fits,
  LEAST_WIDTH,
  sentSize,
  turned,
  type Crop,
  type Size,
} from "./crop";

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_PIXELS = 64_000_000;

/** A photo that this browser has opened. It stays on the device until its crop is saved. */
export type Photo = {
  image: HTMLImageElement;
  /** Upright, as the camera held it. */
  size: Size;
  /** For an `<img>`. `forget` ends it. */
  url: string;
};

/** A file that cannot be used, with why and what to do instead. */
export class PhotoRefusal extends Error {}

const NOT_OPENED =
  "This browser cannot open this file as a photo. Use a JPEG or PNG. Many iPhone photos are HEIC files, which not every browser opens.";

const NOT_CROPPED =
  "This browser could not crop the photo, so nothing was sent. Try again, or choose a smaller photo.";

/** Lets the browser open the image, whatever its format. Its size is known before it is drawn. */
const load = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new PhotoRefusal(NOT_OPENED));
    image.src = url;
  });

/** Opens a chosen file. Nothing is sent: the server only gets the crop. */
export async function openPhoto(file: File): Promise<Photo> {
  if (file.size > MAX_BYTES)
    throw new PhotoRefusal(
      "This file is over 50 MB. Choose a smaller photo, or save this one smaller first.",
    );
  // A browser draws one, but it is no photo.
  if (/svg/i.test(file.type)) throw new PhotoRefusal(NOT_OPENED);
  const url = URL.createObjectURL(file);
  try {
    const image = await load(url);
    const size = { width: image.naturalWidth, height: image.naturalHeight };
    if (!size.width || !size.height) throw new PhotoRefusal(NOT_OPENED);
    if (size.width * size.height > MAX_PIXELS)
      throw new PhotoRefusal(
        "This photo has over 64 megapixels. Save it smaller first, or take it again with a smaller setting.",
      );
    if (!fits(size))
      throw new PhotoRefusal(
        `This photo is too small. Use one of at least ${LEAST_WIDTH} by 180 pixels.`,
      );
    return { image, size, url };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

export const forget = ({ url }: Photo) => URL.revokeObjectURL(url);

/** A photo with what the cook did to it. */
export type Cropped = { photo: Photo; turns: number; crop: Crop };

/** A photo as it first stands in the frame. */
export const asOpened = (photo: Photo): Cropped => ({
  photo,
  turns: 0,
  crop: first(photo.size),
});

/** One more quarter turn to the right, with the largest crop from the middle again. */
export function turn({ photo, turns }: Cropped): Cropped {
  const next = (turns + 1) % 4;
  return { photo, turns: next, crop: first(turned(photo.size, next)) };
}

/**
 * The crop as a JPEG. It is drawn anew, so nothing of the file comes along: no place, time or
 * preview. The browser draws the photo upright by itself.
 */
export function cut({ photo, turns, crop }: Cropped) {
  const { width, height } = sentSize(crop);
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const pen = canvas.getContext("2d");
  if (!pen) throw new PhotoRefusal(NOT_CROPPED);
  // Under what is transparent, which a JPEG would show in black.
  pen.fillStyle = "white";
  pen.fillRect(0, 0, width, height);
  pen.imageSmoothingQuality = "high";
  const shrink = width / crop.width;
  pen.scale(shrink, shrink);
  pen.translate(-crop.left, -crop.top);
  // Turned around the middle, which then lies elsewhere if the sides swap.
  const now = turned(photo.size, turns);
  pen.translate(now.width / 2, now.height / 2);
  pen.rotate((turns * Math.PI) / 2);
  pen.drawImage(photo.image, -photo.size.width / 2, -photo.size.height / 2);
  // Not with `toBlob`: Chromium encodes that when it is idle, which can take seven seconds.
  const [type, data] = canvas.toDataURL("image/jpeg", 0.9).split(",");
  if (type !== "data:image/jpeg;base64" || !data)
    throw new PhotoRefusal(NOT_CROPPED);
  return Uint8Array.from(atob(data), (each) => each.charCodeAt(0)).buffer;
}
