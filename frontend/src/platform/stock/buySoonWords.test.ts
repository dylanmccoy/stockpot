import { expect, test } from "vitest";
import { soonBar, soonWords, type Soon } from "./buySoonWords";

const left = (
  amount: string | null,
  unit: string,
  level: number | null,
  more: Partial<Soon["left"][number]> = {},
) => ({ amount, unit, state: "", basis: "", estimated: false, level, ...more });
const need = (amount: string, unit: string, estimated = false) => ({
  amount,
  unit,
  estimated,
});
const soon = (row: Partial<Soon>): Soon => ({
  food: { id: "egg", name: "Egg", category: null },
  status: "low",
  reason: "Running low",
  runs_out_on: null,
  presence: null,
  left: [],
  needed: [],
  planned_meals: [],
  ...row,
});
const DRY = left("500", "g", 0.5, { state: "dry" });
const COOKED = left("200", "g", 0.2, { state: "cooked" });

test.each<[words: string, row: Partial<Soon>]>([
  [
    "2 left, 4 needed this week",
    { left: [left("2", "unit", 0.5)], needed: [need("4", "unit")] },
  ],
  [
    "500 g left, about 300 g needed this week",
    { left: [left("500", "g", 0.5)], needed: [need("300", "g", true)] },
  ],
  [
    "500 g dry and 200 g cooked left, 600 g needed this week",
    { left: [DRY, COOKED], needed: [need("600", "g")] },
  ],
  ["About 500 g left", { left: [left("500", "g", 0.5, { estimated: true })] }],
  [
    "None left, 4 needed this week",
    { left: [left("0", "unit", 0)], needed: [need("4", "unit")] },
  ],
  ["No stock recorded, 4 needed this week", { needed: [need("4", "unit")] }],
  ["Needs a count", { left: [left(null, "g", null)] }],
  [
    "500 g dry left, 1 more needs a count",
    { left: [DRY, left(null, "g", null)] },
  ],
  ["A little", { presence: "low" }],
  [
    "A little, 20 ml needed this week",
    { presence: "low", needed: [need("20", "ml")] },
  ],
])("what there is and what the week needs: %s", (words, row) => {
  expect(soonWords(soon(row))).toBe("Running low. " + words);
});

test("“None left” is not said twice", () => {
  const out = { reason: "None left", needed: [need("4", "unit")] };
  expect(soonWords(soon({ ...out, left: [left("0", "unit", 0)] }))).toBe(
    "None left, 4 needed this week",
  );
  expect(soonWords(soon({ reason: "None left", presence: "out" }))).toBe(
    "None left",
  );
});

test.each<
  [row: string, bar: ReturnType<typeof soonBar>, values: Partial<Soon>]
>([
  [
    "3 needed",
    { part: 0.5, need: 0.75 },
    { left: [left("2", "unit", 0.5)], needed: [need("3", "unit")] },
  ],
  [
    "more than fits",
    { part: 0.25, need: 1 },
    { left: [left("2", "unit", 0.5)], needed: [need("8", "unit")] },
  ],
  [
    "just enough",
    { part: 1, need: 1 },
    { left: [left("500", "g", 1)], needed: [need("500", "g")] },
  ],
  [
    "none left",
    { part: 0, need: 1 },
    { left: [left("0", "unit", 0)], needed: [need("4", "unit")] },
  ],
  ["none left or needed", { part: 0 }, { left: [left("0", "unit", 0)] }],
  ["no stock", { part: 0, need: 1 }, { needed: [need("4", "unit")] }],
  [
    "another unit",
    { part: 0.5 },
    { left: [left("500", "g", 0.5)], needed: [need("2", "unit")] },
  ],
  [
    "two units needed",
    { part: 0.5 },
    {
      left: [left("500", "g", 0.5)],
      needed: [need("2", "g"), need("1", "unit")],
    },
  ],
  [
    "two balances in the unit",
    { part: 0.5 },
    { left: [DRY, COOKED], needed: [need("600", "g")] },
  ],
  [
    "needs a count",
    null,
    { left: [left(null, "g", null)], needed: [need("5", "g")] },
  ],
  ["a little", { part: 0.25 }, { presence: "low", needed: [need("5", "g")] }],
  ["unknown", null, { presence: "unknown" }],
])("the bar and its line: %s", (_, bar, values) => {
  expect(soonBar(soon(values))).toEqual(bar);
});
