import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { asOpened, openPhoto, PhotoRefusal, turn } from "./photoFile";

/** What the browser finds in the next file. Null when it cannot open it. */
let opens: { width: number; height: number } | null;
const revoked = vi.fn();

beforeEach(() => {
  opens = { width: 4000, height: 3000 };
  vi.stubGlobal(
    "Image",
    class {
      onload = () => {};
      onerror = () => {};
      naturalWidth = opens?.width ?? 0;
      naturalHeight = opens?.height ?? 0;
      set src(_: string) {
        queueMicrotask(() => (opens ? this.onload() : this.onerror()));
      }
    },
  );
  revoked.mockClear();
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: () => "blob:photo",
      revokeObjectURL: revoked,
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const file = (bytes = 10, type = "image/jpeg") => {
  const made = new File(["x"], "soup.jpg", { type });
  Object.defineProperty(made, "size", { value: bytes });
  return made;
};
const why = (made = file()) =>
  openPhoto(made).then(
    () => null,
    (e: unknown) => {
      expect(e).toBeInstanceOf(PhotoRefusal);
      return (e as Error).message;
    },
  );

it("each limit and one past it", async () => {
  expect(await why(file(52_428_800))).toBeNull();
  expect(await why(file(52_428_801))).toContain("over 50 MB");
  opens = { width: 8000, height: 8000 };
  expect(await why()).toBeNull();
  opens = { width: 8001, height: 8000 };
  expect(await why()).toContain("over 64 megapixels");
  opens = { width: 320, height: 180 };
  expect(await why()).toBeNull();
  opens = { width: 319, height: 1000 };
  expect(await why()).toContain("at least 320 by 180 pixels");
});

it("what the browser cannot open", async () => {
  opens = null;
  const words = await why();
  expect(words).toContain("cannot open this file as a photo");
  expect(words).toContain("Use a JPEG or PNG");
  expect(words).toContain("HEIC");
  expect(revoked).toHaveBeenCalledWith("blob:photo");
  opens = { width: 4000, height: 3000 };
  expect(await why(file(10, "image/svg+xml"))).toBe(words);
});

it("a photo opens with its largest crop, and turns", async () => {
  const opened = asOpened(await openPhoto(file()));
  expect(opened).toMatchObject({ turns: 0, crop: { top: 375, width: 4000 } });
  const once = turn(opened);
  expect(once).toMatchObject({ turns: 1, crop: { left: 0, width: 3000 } });
  expect(once.crop.top).toBe(1156.25);
  expect(turn(turn(turn(once)))).toMatchObject(opened);
});
