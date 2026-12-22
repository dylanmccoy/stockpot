import { expect, test } from "vitest";
import { mergeValue, mergeChecks, type DraftConflict } from "./draftMerge";
import { reconcileDraftWithLatest, type Document } from "./api";

test("three-way merge retains independent changes and reports competing edits", () => {
  const conflicts: DraftConflict[] = [];
  expect(mergeValue("1", "1", "2", "Scale", conflicts)).toBe("2");
  expect(mergeValue("1", "3", "1", "Amount", conflicts)).toBe("3");
  expect(mergeValue("1", "3", "2", "Choice", conflicts)).toBe("3");
  expect(conflicts).toEqual([{ label: "Choice", local: "3", remote: "2" }]);
  expect(mergeChecks(["a"], ["b"], ["a", "c"])).toEqual(["b", "c"]);
});

test("conflict recovery keeps draft outputs and links under identities the latest revision accepts", () => {
  const link = {
    label: "Sauce",
    recipe_id: "sauce",
    revision_id: "s1",
    output_id: "o",
    amount: "1",
    unit: "g",
  };
  const latest: Document = {
    version: 1,
    title: "Lasagna",
    ingredients: [],
    steps: [],
    outputs: [{ id: "kept", label: "Tray" }],
    components: [{ ...link, id: "used" }],
  };
  const draft: Document = {
    ...latest,
    outputs: [
      { id: "kept", label: "Big tray" },
      {
        id: "gone",
        label: "Extra",
        food_id: "food:garlic",
        yield: { amount: "2", unit: "kg" },
      },
    ],
    components: [
      { ...link, id: "used", amount: "2" },
      { ...link, id: "temp:new" },
      { ...link, id: "removed-elsewhere" },
    ],
  };
  const merged = reconcileDraftWithLatest(draft, latest);
  expect(merged.outputs).toEqual([
    { id: "kept", label: "Big tray" },
    {
      id: "temp:gone",
      label: "Extra",
      food_id: "food:garlic",
      yield: { amount: "2", unit: "kg" },
    },
  ]);
  expect(merged.components![0]).toEqual({ ...link, id: "used", amount: "2" });
  expect(merged.components!.map((c) => [c.id, c.amount])).toEqual([
    ["used", "2"],
    ["temp:new", "1"],
    ["temp:removed-elsewhere", "1"],
  ]);
});

test("conflict recovery takes an output food the draft never changed from the latest revision", () => {
  const base: Document = {
    version: 1,
    title: "Sauce",
    ingredients: [],
    steps: [],
    outputs: [
      { id: "kept", label: "Jar", food_id: "food:garlic" },
      { id: "picked", label: "Tub", food_id: "food:garlic" },
      { id: "cleared", label: "Cup", food_id: "food:garlic" },
    ],
  };
  const latest: Document = {
    ...base,
    outputs: [
      { id: "kept", label: "Jar", food_id: "food:onion" },
      { id: "picked", label: "Tub", food_id: "food:onion" },
      { id: "cleared", label: "Cup" },
    ],
  };
  const draft: Document = {
    ...base,
    outputs: [
      base.outputs![0],
      { ...base.outputs![1], food_id: "food:basil" },
      base.outputs![2],
    ],
  };
  expect(reconcileDraftWithLatest(draft, latest, base).outputs).toEqual([
    { id: "kept", label: "Jar", food_id: "food:onion" },
    { id: "picked", label: "Tub", food_id: "food:basil" },
    { id: "cleared", label: "Cup" },
  ]);
});

test("the order of an object's keys is not an edit", () => {
  const conflicts: DraftConflict[] = [];
  // A stored plan returns sorted keys and a preview returns the model's order.
  const base = { path: ["a"], output_id: "o", sourcing: "make" };
  const local = { sourcing: "make", output_id: "o", path: ["a"] };
  const remote = { output_id: "o", path: ["a"], sourcing: "buy" };
  expect(mergeValue(base, local, remote, "Linked recipe", conflicts)).toBe(
    remote,
  );
  expect(conflicts).toEqual([]);
});
