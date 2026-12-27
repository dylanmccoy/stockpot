import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vitest";
import {
  CUTS,
  stateField,
  stateWords,
  stockedAs,
  typedState,
} from "./foodState";
import { headingOf, titleOf } from "./shopping/lines";
import { item } from "./shopping/shopping.fixture";
import { StateInput } from "./StateInput";

// The backend tests read the same cases.
const { places, words, cuts } = JSON.parse(
  readFileSync("../backend/tests/fixtures/stocked_food.json", "utf8"),
) as { places: string[][]; words: string[][]; cuts: string[] };

test.each(places)(
  "%s · “%s” · “%s” stands where the server keeps it",
  (unit, state, basis, keptState, keptBasis) => {
    const kept = { unit, state: keptState, basis: keptBasis };
    expect(stockedAs({ unit, state, basis })).toEqual(kept);
  },
);

test("the words of a cut are those of the server", () => {
  expect([...CUTS].sort()).toEqual(cuts);
});

test.each(words)("“%s” reads as “%s”, and a box keeps it", (state, said) => {
  expect(stateWords(state)).toBe(said);
  expect(typedState(stateField(state))).toBe(state);
});

test("a capital is no other state", () => {
  expect(typedState("Chopped Before measuring")).toBe("chop before measuring");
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

test("each letter in the box stays as it is typed", async () => {
  let saved = "slice before measuring";
  function Box() {
    const [state, setState] = useState(saved);
    saved = state;
    return <StateInput label="State" value={state} onChange={setState} />;
  }
  render(<Box />);
  const box = screen.getByLabelText("State");
  expect(box).toHaveValue("sliced before measuring");
  await userEvent.type(box, "{Backspace}", {
    initialSelectionStart: 6,
    initialSelectionEnd: 6,
  });
  expect(box).toHaveValue("slice before measuring");
  expect(saved).toBe("slice before measuring");
  await userEvent.clear(box);
  await userEvent.type(box, "chopped before measuring");
  expect(box).toHaveValue("chopped before measuring");
  expect(saved).toBe("chop before measuring");
});
