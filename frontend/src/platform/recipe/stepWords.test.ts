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

test("an amount in a unit that the server does not know says that it did not scale", () => {
  const read = (text: string) =>
    kinds(stepWords({ id: "s", text }, undefined, "2")).map((part) =>
      part.replace("unscaled ", ""),
    );
  expect(read("Heat 2 glugs oil in a pan.")).toEqual(["2 glugs"]);
  expect(read("Pour in 2-3 dl cream and two glugs of oil.")).toEqual([
    "2-3 dl",
    "two glugs",
  ]);
  expect(read("Finish with a glug of oil and a cup of stock.")).toEqual([
    "a glug",
    "a cup",
  ]);
  for (const size of [
    "Put a can on a slice of bread, in a 2-cup dish.",
    "Heat the oven to 200°C or 400 F.",
    "Use a 9 x 13 tin and a 3 quart pot.",
    "Drain a 14 oz can and a 14-ounce tin.",
    "Cut it into 8 pieces, each 1 inch thick.",
    "Nobody but one can see it.",
  ])
    expect(read(size)).toEqual([]);
});

/** What a step without any place from the server marks at another size. */
const marked = (text: string) =>
  kinds(stepWords({ id: "s", text }, undefined, "2")).map((part) =>
    part.replace("unscaled ", ""),
  );

test("a number with an unknown unit says that it did not scale", () => {
  expect(marked("Add 2 sachets yeast.")).toEqual(["2 sachets"]);
  expect(marked("Stir in another 1-2 tubs of yoghurt.")).toEqual(["1-2 tubs"]);
  expect(marked("Dissolve two cubes stock.")).toEqual(["two cubes"]);
  expect(marked("Add the remaining 3 nests noodles.")).toEqual(["3 nests"]);
  for (const [text, amount] of [
    ["Mix 2 sachets yeast with the flour.", "2 sachets"],
    ["Whisk 1 sachet yeast into the milk.", "1 sachet"],
    ["Use two tubs yoghurt.", "two tubs"],
    ["Combine the flour, salt and 2 sachets of yeast.", "2 sachets"],
    ["Stir the flour with one sachet yeast.", "one sachet"],
    ["Top with 3 large nests.", "3 large"],
    ["Add 2 more sachets.", "2 more"],
    ["Break up 2 cubes. Heat the pan.", "2 cubes"],
    ["Sprinkle over 2 sachets yeast.", "2 sachets"],
    ["Pour over 2 tubs yoghurt.", "2 tubs"],
    ["Make stock from 2 cubes.", "2 cubes"],
    ["Stir through 2 dsp sugar.", "2 dsp"],
    ["Sprinkle over one sachet yeast.", "one sachet"],
    ["Add one sachet.", "one sachet"],
    ["Fry in 2 blobs ghee.", "2 blobs"],
    ["Heat 2 pouches rice.", "2 pouches"],
    ["Make 2 sachets custard.", "2 sachets"],
    ["Add 2 lightly packed punnets berries.", "2 lightly"],
    ["Soak 2 sheets gelatine.", "2 sheets"],
  ])
    expect([text, marked(text)]).toEqual([text, [amount]]);
});

test("heat, tins, times and steps are no amounts", () => {
  for (const text of [
    "Heat the oven to 200 °C.",
    "Add it to a 23 cm tin, for 10 minutes.",
    "Add 10 minutes if it is still wet.",
    "Repeat step 3, then add 2 more.",
    "Cut it into 4 pieces.",
    "Add 2 layers and turn it 3 times.",
    "Add 2 at a time.",
    "Serve in 4 bowls for 6 people.",
    "Fry them in 2 batches, 3 minutes on each side.",
    "Use 2 large bowls and 1 baking tray.",
    "Repeat steps 3 and 4 twice.",
    "One goes in the oven, the other 2 in the fridge.",
    "Set gas mark 4 before you start.",
    "Fold the 4 corners in and turn it 2 more times.",
    "Take 1 out and make 3 slits.",
    "Cut into 4 wedges and fry in 2 goes.",
    "Simmer until half cooked.",
    "Serves 4 friends.",
    "Turn 2 slowly. Repeat steps 3 and 4 slowly until brown.",
    "Roll it between 2 sheets of baking paper, then use 2 spoons to turn it.",
    "Turn it when one side is brown, then rest one minute.",
  ])
    expect([text, marked(text)]).toEqual([text, []]);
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
