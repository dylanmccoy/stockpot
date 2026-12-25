import { expect, test } from "vitest";
import { recipeOf, dishOf, planOf } from "../mealGraph.fixture";
import type { Recipe } from "../api";
import { inOwnWords, linksAsWritten, previewBody } from "./planView";

const sauce = recipeOf("Sauce", { fat: "30 g butter" }, ["Melt"], [], false);
const [food] = sauce.ingredients[0].interpretation!.requirements;
food.choices.push({ ...food.choices[0], id: "oil", food: "olive oil" });
const own = recipeOf("Pasta", { salt: "5 g salt" }, ["Boil"], [], false);
const recipe = {
  ...{ id: "r1", revision_id: "rev1", number: 1, document: own },
} as Recipe;

/** An answer whose sauce uses this choice of the author's two. */
function answer(choice_id: string) {
  const plan = planOf([dishOf("temp:recipe", own, "1")]);
  plan.dishes[0].batches = [
    {
      ...{ paths: [["use"]], revision_id: "s1", output_id: "o" },
      document: sauce,
      requirements: [{ selection: { choice_id }, choices: food.choices }],
    },
  ] as never;
  return plan;
}

test("a linked food that stock picked is asked for again as the author wrote it", () => {
  const body = previewBody(recipe, null, "3/2");
  expect(linksAsWritten(body, answer(food.choices[0].id!))).toBeNull();
  const again = linksAsWritten(body, answer("oil"))!;
  expect(again.dishes).toEqual([
    {
      ...body.dishes[0],
      component_choices: [
        {
          ...{ path: ["use"], revision_id: "s1", output_id: "o" },
          ...{ separate: false, measurement_context: "" },
          selections: {
            [food.id!]: {
              ...{ choice_id: food.choices[0].id, explicit: true },
              ...{ included: true, inclusion_explicit: true },
            },
          },
        },
      ],
    },
  ]);
});

test("a food of a recipe as written keeps the name that its author gave it", () => {
  const plan = answer(food.choices[0].id!);
  plan.dishes[0].batches![0].requirements![0].food = "Unsalted butter";
  const [dish] = inOwnWords(plan).dishes;
  expect(dish.batches![0].requirements![0].food).toBe("butter");
});
