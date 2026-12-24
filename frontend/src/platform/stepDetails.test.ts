import { expect, test } from "vitest";
import examples from "../../../backend/tests/fixtures/step_details_b06.json";
import { sliceCodePoints } from "./codePoints";

// test_platform_b06.py checks that the server returns these places for the same text.
test.each(examples.cases)(
  "cuts the shared examples at the same places: $text",
  ({ text, times, written_amounts }) => {
    const places = [...times, ...written_amounts];
    expect(places.length).toBeGreaterThan(0);
    for (const { start, end, said } of places)
      expect(sliceCodePoints(text, start, end)).toBe(said);
  },
);

test("the examples hold text that a plain slice cuts elsewhere", () => {
  expect(
    examples.cases.some(({ text, times }) =>
      times.some(({ start, end, said }) => text.slice(start, end) !== said),
    ),
  ).toBe(true);
});
