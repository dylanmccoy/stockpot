import { expect, test } from "vitest";
import { mergeValue, mergeChecks } from "./draftMerge";
import type { Document } from "./api";
import {
  adoptIdentities,
  prepareDraft,
  reconcileDraftWithLatest,
} from "./recipeDocument";

test("three-way merge retains independent changes and reports competing edits", () => {
  const alone = (value: string) => ({ value, both: false });
  expect(mergeValue(["1"], "1", "2")).toEqual(alone("2"));
  expect(mergeValue(["1"], "3", "1")).toEqual(alone("3"));
  expect(mergeValue(["1"], "3", "3")).toEqual(alone("3"));
  expect(mergeValue(["1"], "3", "2")).toEqual({ value: "3", both: true });
  expect(mergeChecks([["a"]], ["b"], ["a", "c"])).toEqual(["b", "c"]);
});

test("a value that differs from one of two starting points is an edit", () => {
  // Saved as 2 without an answer, and left alone or changed back since.
  expect(mergeValue(["1", "2"], "2", "1")).toEqual({ value: "2", both: true });
  expect(mergeValue(["1", "2"], "1", "2")).toEqual({ value: "1", both: true });
  expect(mergeChecks([[], ["a"]], [], ["a", "b"])).toEqual(["b"]);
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
  // A stored plan returns sorted keys and a preview returns the model's order.
  const base = { path: ["a"], output_id: "o", sourcing: "make" };
  const local = { sourcing: "make", output_id: "o", path: ["a"] };
  const remote = { output_id: "o", path: ["a"], sourcing: "buy" };
  expect(mergeValue([base], local, remote)).toEqual({
    value: remote,
    both: false,
  });
});

const reading = (requirement?: string, choice?: string) =>
  ({
    needs_review: false,
    unresolved: [],
    requirements: [{ id: requirement, choices: [{ id: choice, name: "Oil" }] }],
  }) as unknown as NonNullable<Document["ingredients"][0]["interpretation"]>;

/** A draft with one new part of each kind, as sent and as the server saved it. */
function lostSave() {
  const sent = prepareDraft({
    version: 1,
    title: "Soup",
    ingredients: [
      { id: null, text: "Salt", group: null },
      { id: null, text: "Oil", group: null, interpretation: reading() },
    ],
    instruction_groups: [{ id: "temp:g", title: "Base" }],
    steps: [{ id: "temp:s", text: "Stir", group: "temp:g" }],
    components: [{ id: "temp:c", label: "Stock", amount: "1", unit: "cup" }],
  });
  const oil = sent.ingredients[1].id!;
  sent.engineering = {
    complete: false,
    totals: [{ ingredient_id: oil, quantity: "1", unit: "g" }],
    actions: [
      {
        id: "a",
        step_id: "temp:s",
        label: "Stir",
        prerequisites: [],
        inputs: [
          { source: "ingredient", source_id: oil },
          { source: "output", source_id: "o" },
        ],
        outputs: [],
      },
    ],
  };
  const saved: Document = {
    ...sent,
    ingredients: [
      { id: "i1", text: "Salt", group: null },
      { ...sent.ingredients[1], id: "i2", interpretation: reading("r", "c") },
    ],
    instruction_groups: [{ id: "g", title: "Base" }],
    steps: [{ id: "s", text: "Stir", group: "g" }],
    components: [{ ...sent.components![0], id: "c" }],
  };
  return { sent, saved };
}

test("a draft takes every name the server gave, wherever its parts moved", () => {
  const { sent, saved } = lostSave();
  const [salt, oil] = sent.ingredients;
  const added = { id: null, text: "Rice" };
  const adopted = adoptIdentities(
    {
      ...sent,
      ingredients: [added, { ...oil, text: "Olive oil" }, salt],
      steps: [added, ...sent.steps],
    },
    sent,
    saved,
  );
  expect(adopted.ingredients.map((l) => l.id)).toEqual([null, "i2", "i1"]);
  expect(adopted.ingredients[1]).toMatchObject({
    text: "Olive oil",
    interpretation: reading("r", "c"),
  });
  expect(adopted.instruction_groups).toEqual([{ id: "g", title: "Base" }]);
  expect(adopted.steps[1]).toMatchObject({ id: "s", group: "g" });
  expect(adopted.components![0].id).toBe("c");
  expect(adopted.engineering).toMatchObject({
    totals: [{ ingredient_id: "i2" }],
    actions: [
      { step_id: "s", inputs: [{ source_id: "i2" }, { source_id: "o" }] },
    ],
  });
});

test("a reading changed since the save keeps the change", () => {
  const { sent, saved } = lostSave();
  const changed = { ...reading(), unresolved: ["how much"] };
  const adopted = adoptIdentities(
    {
      ...sent,
      ingredients: [{ ...sent.ingredients[1], interpretation: changed }],
    },
    sent,
    saved,
  );
  expect(adopted.ingredients[0]).toMatchObject({
    id: "i2",
    interpretation: changed,
  });
});

test("a line removed elsewhere is offered as new, with a new reading", () => {
  const { saved } = lostSave();
  const draft = { ...saved, engineering: null };
  const merged = reconcileDraftWithLatest(
    draft,
    { ...draft, ingredients: [] },
    draft,
  );
  const [, oil] = merged.ingredients;
  expect(oil.id).toBeNull();
  // The server refuses a name that it does not hold for this line.
  expect(JSON.parse(JSON.stringify(oil.interpretation))).toEqual(
    JSON.parse(JSON.stringify(reading())),
  );
});

test("a draft takes a reading the server added, and loses one it dropped", () => {
  const { sent, saved } = lostSave();
  const automatic = { ...reading("r2", "c2"), automatic: true };
  const [salt, oil] = saved.ingredients;
  const adopted = adoptIdentities(
    { ...sent, ingredients: [sent.ingredients[0], sent.ingredients[1]] },
    sent,
    {
      ...saved,
      ingredients: [
        { ...salt, interpretation: automatic },
        { ...oil, interpretation: null },
      ],
    },
  );
  expect(adopted.ingredients.map((line) => line.interpretation)).toEqual([
    automatic,
    null,
  ]);
});

test("a reading the draft never changed follows the latest revision", () => {
  const { saved } = lostSave();
  const line = saved.ingredients[1];
  const automatic = { ...reading("r1", "c1"), automatic: true };
  const base = {
    ...saved,
    ingredients: [{ ...line, interpretation: automatic }],
  };
  const chosen = reading("r1", "c1");
  chosen.requirements[0].choices[0].food = "Shallot";
  const reworded = { ...reading("r9", "c9"), automatic: true };
  for (const theirs of [chosen, reworded, null]) {
    const latest = {
      ...base,
      ingredients: [{ ...line, interpretation: theirs }],
    };
    const merged = reconcileDraftWithLatest(
      { ...base, title: "Dinner" },
      latest,
      base,
    );
    expect(merged.title).toBe("Dinner");
    expect(merged.ingredients[0].interpretation ?? null).toEqual(theirs);
  }
});

test("a reading the draft changed keeps only the names that the latest line holds", () => {
  const { sent, saved } = lostSave();
  const line = saved.ingredients[1];
  const base = {
    ...saved,
    ingredients: [{ ...line, interpretation: reading("r1", "c1") }],
  };
  const mine = { ...reading("r1", "c1"), unresolved: ["how much"] };
  const draft = { ...base, ingredients: [{ ...line, interpretation: mine }] };
  const replaced = {
    ...base,
    ingredients: [{ ...line, interpretation: reading("r9", "c9") }],
  };
  const names = (doc: typeof saved) =>
    doc.ingredients[0].interpretation!.requirements.map((r) => [
      r.id,
      ...r.choices.map((c) => c.id),
    ]);
  const merged = reconcileDraftWithLatest(draft, replaced, base);
  expect(names(merged)).toEqual([[undefined, undefined]]);
  expect(merged.ingredients[0].interpretation!.unresolved).toEqual([
    "how much",
  ]);
  expect(names(reconcileDraftWithLatest(draft, base, base))).toEqual([
    ["r1", "c1"],
  ]);
  // The same on one device, when a save that replaced the reading was still under way.
  expect(names(adoptIdentities(draft, base, replaced))).toEqual([
    [undefined, undefined],
  ]);
  expect(sent.ingredients).toHaveLength(2);
});
