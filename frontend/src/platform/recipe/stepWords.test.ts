import { expect, test } from "vitest";
import type { StepDetails } from "../api";
import { stepWords } from "./stepWords";

const TEXT =
  "🍳 Fry 100 g butter and 1 1/2 cups flour for 25-30 minutes, then add 2 glugs oil.";
const place = (words: string) => {
  const start = [...TEXT.slice(0, TEXT.indexOf(words))].length;
  return { start, end: start + [...words].length };
};
const amount = (value: string, unit: string) => ({
  ...{ kind: "measured" as const, value, unit, min: null, max: null },
  approximate: false,
});
const details: StepDetails = {
  step_id: "s",
  times: [{ ...place("25-30 minutes"), min_seconds: 1500, max_seconds: 1800 }],
  written_amounts: [
    {
      ...place("100 g"),
      ...{
        as_written: false,
        ingredient_id: "butter",
        amount: amount("200", "g"),
      },
    },
    {
      ...place("1 1/2 cups"),
      ...{
        as_written: false,
        ingredient_id: "flour",
        amount: amount("3", "cup"),
      },
    },
    {
      ...place("2 glugs"),
      ...{ as_written: true, ingredient_id: null, amount: null },
    },
  ],
  ingredients: [],
};
const step = { id: "s", text: TEXT };
const kinds = (parts: ReturnType<typeof stepWords>) =>
  parts.flatMap(({ text, kind }) => (kind ? [`${kind} ${text}`] : []));

test("amounts and times in a step, cut by characters", () => {
  const parts = stepWords(step, details, "2");
  expect(parts.map((part) => part.text).join("")).toBe(
    "🍳 Fry 200 g butter and 3 cups flour for 25-30 minutes, then add 2 glugs oil.",
  );
  expect(kinds(parts)).toEqual([
    "amount 200 g",
    "amount 3 cups",
    "time 25-30 minutes",
    "unscaled 2 glugs",
  ]);
  expect(parts.find((part) => part.kind === "time")).toMatchObject({
    time: { min_seconds: 1500, max_seconds: 1800 },
  });
});

test("at the recipe's own size the words stay", () => {
  expect(kinds(stepWords(step, details, "1"))).toEqual([
    "amount 100 g",
    "amount 1½ cups",
    "time 25-30 minutes",
    "amount 2 glugs",
  ]);
  expect(stepWords(step, undefined, "1")).toEqual([{ text: TEXT }]);
});

test("a step with a food that the plan changes keeps that amount", () => {
  const parts = stepWords(step, details, "2", (id) => id === "butter");
  expect(kinds(parts)).toEqual([
    "unscaled 100 g",
    "amount 3 cups",
    "time 25-30 minutes",
    "unscaled 2 glugs",
  ]);
});
