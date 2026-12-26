import { drawJpeg, openImage } from "../../drawing";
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
    const image = await openImage(url).catch(() => {
      throw new PhotoRefusal(NOT_OPENED);
    });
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

/** The crop as a JPEG. The browser draws the photo upright by itself. */
export function cut({ photo, turns, crop }: Cropped) {
  const { width, height } = sentSize(crop);
  const jpeg = drawJpeg(width, height, (pen) => {
    const shrink = width / crop.width;
    pen.scale(shrink, shrink);
    pen.translate(-crop.left, -crop.top);
    // Turned around the middle, which then lies elsewhere if the sides swap.
    const now = turned(photo.size, turns);
    pen.translate(now.width / 2, now.height / 2);
    pen.rotate((turns * Math.PI) / 2);
    pen.drawImage(photo.image, -photo.size.width / 2, -photo.size.height / 2);
  })(0.9);
  if (!jpeg) throw new PhotoRefusal(NOT_CROPPED);
  return jpeg.bytes().buffer;
}
