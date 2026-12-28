import { expect, test } from "vitest";
import { changed, type Added } from "./shoppingWords";

const flour = (over: Partial<Added>) =>
  changed({ name: "Flour", unit: "g", earlier_unit: "g", ...over } as Added);

test("an estimate says about, now and before", () => {
  const was = { earlier_amount: "150", earlier_estimated: true as const };
  expect(flour({ amount: "300", estimated: true, ...was })).toBe(
    "Flour: now about 300 g, was about 150 g",
  );
  expect(flour({ amount: "300", ...was })).toBe(
    "Flour: now 300 g, was about 150 g",
  );
});
