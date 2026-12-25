import { expect, it } from "vitest";
import {
  first,
  fits,
  LEAST_WIDTH,
  mostNarrow,
  mostWide,
  move,
  resize,
  sentSize,
  turned,
} from "./crop";

const size = (width: number, height: number) => ({ width, height });

it("the first crop", () => {
  // The whole width, from the middle of the height.
  expect(first(size(4032, 3024))).toEqual({ left: 0, top: 378, width: 4032 });
  expect(first(size(1000, 2000))).toEqual({
    ...{ left: 0, top: 718.75, width: 1000 },
  });
  // A photo wider than the frame keeps its whole height.
  expect(first(size(3000, 900))).toEqual({ left: 700, top: 0, width: 1600 });
  expect(first(size(320, 180))).toEqual({ left: 0, top: 0, width: 320 });
});

it("a photo without room for a crop", () => {
  expect(fits(size(320, 180))).toBe(true);
  expect(fits(size(319, 1000))).toBe(false);
  expect(fits(size(1000, 179))).toBe(false);
  expect(fits(size(1000, 300))).toBe(true);
  expect(fits(turned(size(1000, 300), 1))).toBe(false);
});

it("moves up to each edge and no further", () => {
  const photo = size(4000, 3000); // The crop is 2250 px high.
  const at = first(photo);
  expect(move(at, photo, 50, 100)).toEqual({ left: 0, top: 475, width: 4000 });
  expect(move(at, photo, 0, 9999).top).toBe(750);
  expect(move(at, photo, 0, -9999).top).toBe(0);
  const half = resize(at, photo, 2000);
  expect(move(half, photo, -9999, 0).left).toBe(0);
  expect(move(half, photo, 9999, 0).left).toBe(2000);
});

it("limits and turning", () => {
  const photo = size(4000, 3000);
  const at = first(photo);
  expect(mostWide(at, photo)).toBe(true);
  expect(mostNarrow(at)).toBe(false);
  // Around the middle of the frame.
  const half = resize(at, photo, 2000);
  expect(half).toEqual({ left: 1000, top: 937.5, width: 2000 });
  expect(mostWide(half, photo)).toBe(false);
  const least = resize(half, photo, 1);
  expect(least.width).toBe(LEAST_WIDTH);
  expect(mostNarrow(least)).toBe(true);
  // Out again from a corner, it stays on the photo.
  const corner = move(least, photo, 9999, 9999);
  expect(resize(corner, photo, 99_999)).toEqual({ ...at, top: 750 });
  expect(turned(photo, 1)).toEqual(size(3000, 4000));
  expect(turned(photo, 2)).toEqual(photo);
  expect(turned(photo, 3)).toEqual(size(3000, 4000));
});

it("the size that is sent", () => {
  const of = (width: number, height: number) =>
    sentSize(first(size(width, height)));
  expect(of(4032, 3024)).toEqual(size(1600, 900));
  expect(of(1000, 2000)).toEqual(size(992, 558));
  expect(of(640, 480)).toEqual(size(640, 360));
  expect(of(320, 180)).toEqual(size(320, 180));
  for (let width = LEAST_WIDTH; width < 1700; width += 7.3) {
    const sent = sentSize({ left: 0, top: 0, width });
    expect(sent.width * 9).toBe(sent.height * 16);
    expect(sent.width).toBeLessThanOrEqual(Math.min(width, 1600));
    expect(sent.width).toBeGreaterThan(Math.min(width, 1600) - 16);
  }
});
