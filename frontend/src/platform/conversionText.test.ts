import { expect, test } from "vitest";
import type { Document } from "./api";
import { amountText as connected } from "./connections";
import { actionText, amountText } from "./conversionText";

const document: Document = {
  version: 1,
  title: "Sauce",
  ingredients: [{ id: "milk", text: "0.5 g saffron" }],
  steps: [{ id: "s", text: "Steep." }],
  engineering: {
    complete: false,
    totals: [{ ingredient_id: "milk", quantity: "1/2", unit: "g" }],
    actions: [],
  },
};
const input = { source: "ingredient" as const, source_id: "milk" };

test.each([
  [{ quantity: "59147/250" }, "236.588", "236.588 g"],
  [{ quantity: "1/2" }, "0.5", "0.5 g"],
  [{ quantity: "1/3" }, "1/3", "1/3 g"],
  [{ fraction: "1/40" }, "0.025 of the total", "0.025 of total"],
  [{ fraction: "1/3" }, "1/3 of the total", "1/3 of total"],
])("a share of %j reads the same way it was written", (share, review, link) => {
  expect(amountText(share, "g")).toBe(review);
  expect(connected(document, { ...input, ...share })).toBe(link);
});

test("an action's amounts and times read as decimals", () => {
  const action = {
    id: "a",
    step_id: "s",
    label: "Steep",
    prerequisites: [],
    active_minutes: "5/2",
    inputs: [{ ...input, quantity: "1/2" }],
    outputs: [],
  };
  expect(actionText(action, document)).toContain("0.5 g saffron (0.5)");
  expect(actionText(action, document)).toContain("2.5 active minutes");
});
