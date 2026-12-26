import { expect, test } from "vitest";
import type { Document } from "./api";
import {
  canonicalizeDraftGroups,
  reconcileDraftWithLatest,
} from "./recipeDocument";

test("an unchanged value follows the latest revision when a draft is kept", () => {
  const document = (changes: Partial<Document>): Document => ({
    version: 1,
    title: "Soup",
    ingredients: [],
    steps: [],
    ...changes,
  });
  const base = document({ servings: 4, total_minutes: 30 });
  const latest = document({
    title: "Broth",
    convention: "metric",
    servings: 8,
    total_minutes: null,
  });
  expect(
    reconcileDraftWithLatest({ ...base, servings: 6 }, latest, base),
  ).toMatchObject({
    title: "Broth",
    convention: "metric",
    servings: 6,
    total_minutes: null,
  });
  // A cook who empties a value means it, whatever anyone else typed.
  expect(
    reconcileDraftWithLatest({ ...base, servings: null }, latest, base),
  ).toMatchObject({ servings: null });
});

test("canonicalizeDraftGroups trims and merges duplicate temp group titles", () => {
  const result = canonicalizeDraftGroups({
    version: 1,
    title: "Bread",
    ingredient_groups: [
      { id: "g1", title: "Dough" },
      { id: "temp:dup", title: "Dough " },
    ],
    ingredients: [
      { id: "i1", text: "Flour", group: "g1" },
      { id: "i2", text: "Salt", group: "temp:dup" },
    ],
    instruction_groups: [],
    steps: [],
  });
  expect(result.ingredient_groups).toEqual([{ id: "g1", title: "Dough" }]);
  expect(result.ingredients.map((l) => l.group)).toEqual(["g1", "g1"]);
});

test("reconcileDraftWithLatest preserves draft-added temp groups and merges matching titles", () => {
  const reconciled = reconcileDraftWithLatest(
    {
      version: 1,
      title: "Soup",
      ingredient_groups: [
        { id: "temp:sauce", title: "Sauce" },
        { id: "temp:base-dup", title: "Base " },
      ],
      ingredients: [
        { id: "i1", text: "Water", group: "temp:base-dup" },
        { id: "i2", text: "Salt", group: "temp:sauce" },
      ],
      instruction_groups: [],
      steps: [],
    },
    {
      version: 1,
      title: "Soup (renamed remotely)",
      ingredient_groups: [{ id: "g-base", title: "Base" }],
      ingredients: [{ id: "i1", text: "Water", group: "g-base" }],
      instruction_groups: [],
      steps: [],
    },
  );
  expect(reconciled.ingredient_groups).toEqual([
    { id: "g-base", title: "Base" },
    { id: "temp:sauce", title: "Sauce" },
  ]);
  expect(reconciled.ingredients.map((l) => l.group)).toEqual([
    "g-base",
    "temp:sauce",
  ]);
});
