import { expect, test } from "vitest";
import { stateField, stateWords, typedState } from "./foodState";
import { headingOf, titleOf } from "./shopping/lines";
import { item } from "./shopping/shopping.fixture";

test.each([
  ["", "", ""],
  ["cooked", "cooked", "cooked"],
  ["chop before measuring", "chopped", "chopped before measuring"],
  [
    "chop after measuring",
    "chopped after measuring",
    "chopped after measuring",
  ],
  [
    "cooked; finely chopped before measuring",
    "cooked; finely chopped",
    "cooked; finely chopped before measuring",
  ],
])("%s reads as words, and a box keeps its meaning", (state, words, box) => {
  expect(stateWords(state)).toBe(words);
  expect(stateField(state)).toBe(box);
  expect(typedState(box)).toBe(state);
});

test("a volume of cut food says so on the list", () => {
  const cups = item("Onion", {
    ...{ amount: "2", unit: "cup" },
    state: "chop before measuring",
  });
  expect(titleOf([cups])).toBe("2 cups chopped onion");
  expect(headingOf([{ ...cups, amount: null, unit: null }])).toBe(
    "Chopped onion",
  );
});
