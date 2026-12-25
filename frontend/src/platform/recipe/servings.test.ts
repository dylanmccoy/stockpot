import { expect, test } from "vitest";
import { nextScale, sameScale, servingsText } from "./servings";

test("the buttons go one serving down or up, as an exact fraction", () => {
  // Shown at 4 of 4, then at 7 and at 5.
  expect(nextScale("1", 4, -1)).toBe("3/4");
  expect(nextScale("1", 4, 1)).toBe("5/4");
  expect(nextScale("7/4", 4, 1)).toBe("2");
  expect(nextScale("5/4", 4, 1)).toBe("3/2");
  expect(nextScale("2/3", 3, -1)).toBe("1/3");
});

test("a recipe without servings goes by half batches", () => {
  expect(nextScale("1", null, -1)).toBe("1/2");
  expect(nextScale("1", null, 1)).toBe("3/2");
  expect(nextScale("3/2", null, 1)).toBe("2");
  expect(nextScale("2/3", null, 1)).toBe("1");
  expect(nextScale("2/3", null, -1)).toBe("1/2");
});

test("between two whole numbers they go to the next one on each side", () => {
  expect(nextScale("1/3", 4, 1)).toBe("1/2");
  expect(nextScale("1/3", 4, -1)).toBe("1/4");
});

test("nothing goes below one serving or half a batch, nor above a scale of 1000", () => {
  expect(nextScale("1/4", 4, -1)).toBeNull();
  expect(nextScale("1/8", 4, -1)).toBeNull();
  expect(nextScale("1/8", 4, 1)).toBe("1/4");
  expect(nextScale("1/2", null, -1)).toBeNull();
  expect(nextScale("1/3", null, -1)).toBeNull();
  expect(nextScale("1000", 4, 1)).toBeNull();
  expect(nextScale("999", 1, 1)).toBe("1000");
  expect(nextScale("1999/2", null, 1)).toBe("1000");
  expect(nextScale("1000", null, 1)).toBeNull();
});

test.each([
  ["1", 4, "4 servings"],
  ["1/4", 4, "1 serving"],
  ["1/3", 4, "1⅓ servings"],
  ["1/8", 4, "½ serving"],
  ["1/7", 9, "1 2/7 servings"],
  ["1", null, "1 batch"],
  ["1/2", null, "½ batch"],
  ["3/2", null, "1½ batches"],
  ["2", null, "2 batches"],
  ["0.5", 4, "2 servings"],
])("scale %s of %s servings reads “%s”", (scale, servings, words) => {
  expect(servingsText(scale, servings)).toBe(words);
});

test("two ways to write a scale are the same scale", () => {
  expect(sameScale("0.50", "1/2")).toBe(true);
  expect(sameScale("1/3", "0.333")).toBe(false);
});
