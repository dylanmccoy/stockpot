import { expect, test } from "vitest";
import type { Document } from "./api";
import {
  canonicalizeDraftGroups,
  reconcileDraftWithLatest,
  sectionsOf,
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

test("sections stand in the order of the lines, whatever the order of the groups", () => {
  const groups = [
    { id: "b", title: "Bake" },
    { id: "a", title: "Make the dough" },
    { id: "empty", title: "Nothing" },
  ];
  const cut = (...of: Array<string | null>) =>
    sectionsOf(
      of.map((group, i) => ({ id: "s" + i, text: "", group })),
      groups,
    ).map(({ title, from, lines }) => [title, from, lines.length]);
  expect(cut("a", "a", "b")).toEqual([
    ["Make the dough", 0, 2],
    ["Bake", 2, 1],
  ]);
  // As in an import where only the middle has a section.
  expect(cut(null, "a", null)).toEqual([
    [null, 0, 1],
    ["Make the dough", 1, 1],
    [null, 2, 1],
  ]);
  expect(cut("a", "b", "a", "unknown").map(([title]) => title)).toEqual([
    "Make the dough",
    "Bake",
    "Make the dough",
    null,
  ]);
  expect(cut()).toEqual([]);
});
