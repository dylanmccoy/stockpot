import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { call } from "./cooking";

type Input = { ingredient: string; quantity?: string } | { output: string };
const from = (...inputs: Input[]) =>
  inputs.map((input) =>
    "output" in input
      ? { source: "output", source_id: input.output }
      : {
          source: "ingredient",
          source_id: "temp:" + input.ingredient,
          ...(input.quantity ? { quantity: input.quantity } : {}),
        },
  );
const act = (
  id: string,
  step: number,
  label: string,
  minutes: string,
  inputs: Input[],
  prerequisites: string[] = [],
) => ({
  id,
  step_id: "temp:step" + step,
  label,
  active_minutes: minutes,
  passive_minutes: "0",
  prerequisites,
  inputs: from(...inputs),
  outputs: [{ id: id + "-out", label: label + ", done" }],
});

const LINES = {
  salt: "1 1/2 tsp kosher salt",
  chicken: "1 lb boneless chicken thighs, cut into pieces",
  garlic: "3 cloves garlic, minced",
  onion: "1 yellow onion, diced",
  oil: "2 tbsp olive oil, divided",
  tomatoes: "1 can crushed tomatoes",
  cream: "1/2 cup heavy cream",
  masala: "2 tsp garam masala",
  cumin: "1 tsp cumin",
  cilantro: "Cilantro, for garnish",
};
const STEPS = [
  "Season the 1 lb chicken with 1 1/2 tsp salt and 1 tsp garam masala.",
  "Heat 1 tbsp olive oil in a large skillet over medium-high heat.",
  "Brown the chicken for 5 minutes, then set aside.",
  "Add the remaining 1 tbsp oil and cook the onion until soft, about 8 minutes.",
  "Stir in 3 cloves garlic, 1 tsp cumin and the remaining 1 tsp garam masala for 1 minute.",
  "Add 1 can tomatoes and simmer for 10 minutes.",
  "Return the chicken, stir in 1/2 cup cream and simmer for 5 minutes.",
  "Garnish with cilantro and serve.",
];

/** The curry of the design files, for 4 people. With `plain` it has no diagram. */
export const curry = ({
  plain = false,
  title = "Weeknight chicken curry",
} = {}) => ({
  title,
  servings: 4,
  total_minutes: 40,
  ingredients: Object.entries(LINES).map(([id, text]) => ({
    id: "temp:" + id,
    text,
  })),
  steps: STEPS.map((text, index) => ({ id: `temp:step${index + 1}`, text })),
  ...(plain
    ? {}
    : {
        engineering: {
          complete: true,
          totals: [
            { ingredient_id: "temp:oil", quantity: "2", unit: "tbsp" },
            { ingredient_id: "temp:masala", quantity: "2", unit: "tsp" },
          ],
          actions: [
            act("season", 1, "Season", "3", [
              { ingredient: "chicken" },
              { ingredient: "salt" },
              { ingredient: "masala", quantity: "1" },
            ]),
            act("heat", 2, "Heat oil", "2", [
              { ingredient: "oil", quantity: "1" },
            ]),
            act("brown", 3, "Brown", "5", [
              { output: "season-out" },
              { output: "heat-out" },
            ]),
            act(
              "onion",
              4,
              "Cook onion",
              "8",
              [{ ingredient: "onion" }, { ingredient: "oil", quantity: "1" }],
              ["brown"],
            ),
            act("mince", 5, "Mince the garlic", "2", [
              { ingredient: "garlic" },
            ]),
            act("measure", 5, "Measure the spices", "1", [
              { ingredient: "cumin" },
              { ingredient: "masala", quantity: "1" },
            ]),
            act("bloom", 5, "Stir in", "1", [
              { output: "onion-out" },
              { output: "mince-out" },
              { output: "measure-out" },
            ]),
            act("simmer", 6, "Simmer sauce", "10", [
              { output: "bloom-out" },
              { ingredient: "tomatoes" },
            ]),
            act("together", 7, "Together", "6", [
              { output: "brown-out" },
              { output: "simmer-out" },
              { ingredient: "cream" },
            ]),
            act("garnish", 8, "Garnish", "2", [
              { output: "together-out" },
              { ingredient: "cilantro" },
            ]),
          ],
        },
      }),
});

export type Made = {
  id: string;
  revision_id: string;
  document: {
    title: string;
    steps: Array<{ id: string; text: string }>;
    ingredients: Array<{ id: string; text: string }>;
  };
};
export const makeRecipe = (page: Page, document: object) =>
  call<Made>(page, "POST", "/recipes", {
    operation_id: randomUUID(),
    document,
  });
