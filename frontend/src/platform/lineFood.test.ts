import { describe, expect, test } from "vitest";
import type { Food } from "./Catalog";
import type { Choice } from "./IngredientReview";
import { withFood } from "./lineFood";

const measured = (value: string, unit: string) => ({
  kind: "measured" as const,
  ...{ value, min: null, max: null, unit, approximate: false },
});
/** What “1 (15 oz) can diced tomatoes, drained” says beside its food. */
const said = {
  package: measured("15", "oz"),
  size: "large",
  preparation: ["drained"],
  state: "drained",
};
const nothing = { package: null, size: null, preparation: [], state: "" };
const line = (changes: Partial<Choice> = {}): Choice => ({
  ...{ id: null, food: "diced tomatoes", food_id: null },
  amount: measured("1", "can"),
  ...{ form_constraint: null, purpose: null, notes: null },
  ...said,
  ...changes,
});
const food = (name: string, changes: object = {}) =>
  ({
    ...{ id: "food:" + name, name, form: "", state: "curated" },
    ...{ category_id: null, household_id: null, ...changes },
  }) as Food;
const related = (kind: "satisfies" | "substitute") => ({
  relationship: {
    ...{ id: "rel", source_id: "a", target_id: "b", kind, note: "" },
    target_name: "Tomatoes",
  },
});
const chosen = { food_id: "food:Tomatoes", food: "Tomatoes" };

describe("a first food keeps what the line says", () => {
  test.each([
    ["with another name", food("Canned tomatoes"), null],
    ["that is more specific", food("Plum", related("satisfies")), null],
    ["with a form", food("Canned tomatoes", { form: "diced" }), "diced"],
  ])("%s", (_, picked, form_constraint) => {
    const { choice, changed } = withFood(line(), { food: picked });
    expect(changed).toBe(false);
    expect(choice).toMatchObject({
      ...said,
      food_id: picked.id,
      form_constraint,
    });
  });
  test("and takes the form of a food in another form", () => {
    const { choice, changed } = withFood(line({ form_constraint: "whole" }), {
      food: food("Canned tomatoes", { form: "diced" }),
    });
    expect(changed).toBe(false);
    expect(choice).toMatchObject({ ...said, form_constraint: "diced" });
  });
});

describe("what was true of the old food only goes", () => {
  test("with another food than the one that was chosen", () => {
    const old = line({ ...chosen, form_constraint: "whole" });
    const { choice, changed } = withFood(old, { food: food("Peppers") });
    expect(changed).toBe(true);
    expect(choice).toMatchObject({ ...nothing, form_constraint: null });
  });
  test("with another food than one that only names what it satisfies", () => {
    const old = line({
      food: "Plum",
      satisfaction: { relation_id: "rel", requested_food: "Tomatoes" },
    });
    const { choice, changed } = withFood(old, { food: food("Peppers") });
    expect(changed).toBe(true);
    expect(choice).toMatchObject(nothing);
  });
  test("with a substitute, also as the first food", () => {
    const { choice, changed } = withFood(line(), {
      food: food("Passata", related("substitute")),
      ...{ factor: "400", unit: "g" },
    });
    expect(changed).toBe(true);
    expect(choice).toMatchObject({
      ...nothing,
      amount: { value: "400", unit: "g" },
      substitution: { requested_amount: { value: "1", unit: "can" } },
    });
  });
  test("and not with the same food again", () => {
    const { choice, changed } = withFood(line(chosen), {
      food: food("Tomatoes"),
    });
    expect(changed).toBe(false);
    expect(choice).toMatchObject(said);
  });
});
