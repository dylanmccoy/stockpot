/** The part of a photo that a recipe keeps. It is always 16:9, so its width gives its height. */
export type Crop = {
  /** In pixels of the photo, upright and as the cook turned it. */
  left: number;
  top: number;
  width: number;
};
export type Size = { width: number; height: number };

const WIDE = 16;
const HIGH = 9;
/** A crop with fewer pixels of the photo than this looks blurred on the page. */
export const LEAST_WIDTH = 320;
/** 1600 × 900 px. The server keeps no larger photo. */
const MOST_PARTS = 100;

export const heightOf = ({ width }: Pick<Crop, "width">) =>
  (width * HIGH) / WIDE;
const widest = ({ width, height }: Size) =>
  Math.min(width, (height * WIDE) / HIGH);

/** Whether a photo of this size has a crop that is large enough. */
export const fits = (photo: Size) => widest(photo) >= LEAST_WIDTH;

/** The size of a photo after so many quarter turns. */
export const turned = ({ width, height }: Size, turns: number): Size =>
  turns % 2 ? { width: height, height: width } : { width, height };

const between = (least: number, value: number, most: number) =>
  Math.max(least, Math.min(value, most));

/** Never past an edge of the photo, so the frame is always filled. */
const inside = (crop: Crop, photo: Size): Crop => ({
  left: between(0, crop.left, photo.width - crop.width),
  top: between(0, crop.top, photo.height - heightOf(crop)),
  width: crop.width,
});

/** The largest crop, from the middle. */
export function first(photo: Size): Crop {
  const width = widest(photo);
  return {
    left: (photo.width - width) / 2,
    top: (photo.height - heightOf({ width })) / 2,
    width,
  };
}

export const move = (crop: Crop, photo: Size, right: number, down: number) =>
  inside({ ...crop, left: crop.left + right, top: crop.top + down }, photo);

/** Another width around the same middle. */
export function resize(crop: Crop, photo: Size, wanted: number): Crop {
  const width = between(LEAST_WIDTH, wanted, widest(photo));
  const less = { width: crop.width - width };
  return inside(
    {
      left: crop.left + less.width / 2,
      top: crop.top + heightOf(less) / 2,
      width,
    },
    photo,
  );
}

export const mostNarrow = (crop: Crop) => crop.width <= LEAST_WIDTH;
export const mostWide = (crop: Crop, photo: Size) =>
  crop.width >= widest(photo);

/** The size of the photo that is sent: exactly 16:9 and never enlarged. */
export function sentSize(crop: Crop): Size {
  const parts = Math.min(MOST_PARTS, Math.floor(crop.width / WIDE));
  return { width: parts * WIDE, height: parts * HIGH };
}
