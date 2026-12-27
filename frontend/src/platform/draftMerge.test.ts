import { describe, expect, test } from "vitest";
import { mergeValue, mergeChecks } from "./draftMerge";
import type { Document } from "./api";
import { carbonara } from "./connections.fixture";
import {
  adoptIdentities,
  keepingWords,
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

/** A soup with the pasta diagram, one output and one linked recipe, and changes to it. */
const pasta = (changes: Partial<Document> = {}): Document => ({
  ...carbonara(),
  outputs: [
    { id: "o1", label: "Tray", yield: { amount: "1", unit: "kg" } },
    { id: "o2", label: "Rest" },
  ],
  components: [
    {
      ...{ id: "c1", label: "Sauce", recipe_id: "r", revision_id: "r1" },
      ...{ output_id: "o", amount: "200", unit: "g", action_id: "toss" },
    },
  ],
  ...changes,
});
/** The keys as the server takes them, without those that hold nothing. */
const plain = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;
const keep = (draft: Document, latest: Document, base: Document) => ({
  kept: plain(reconcileDraftWithLatest(draft, latest, base)),
  words: keepingWords(draft, latest, base),
});

test("a draft that changed only the title takes the diagram, outputs and links saved since", () => {
  const base = pasta({ engineering: null, outputs: [], components: [] });
  const latest = pasta();
  const { kept, words } = keep({ ...base, title: "Dinner" }, latest, base);
  expect(kept).toMatchObject({
    title: "Dinner",
    engineering: latest.engineering,
    outputs: latest.outputs,
    components: latest.components,
  });
  expect(words).toEqual([
    "The saved diagram stays.",
    "Outputs as in the saved recipe: “Tray”, “Rest”.",
    "Linked recipes as in the saved recipe: “Sauce”.",
  ]);
  // The other way round, what they took out goes too.
  const back = keep({ ...latest, title: "Dinner" }, base, latest);
  expect(back.kept).toMatchObject({
    engineering: null,
    outputs: [],
    components: [],
  });
  expect(back.words).toEqual([
    "The diagram goes, as in the saved recipe.",
    "Outputs that go, as in the saved recipe: “Tray”, “Rest”.",
    "Linked recipes that go, as in the saved recipe: “Sauce”.",
  ]);
  // Nothing to say where nobody else changed any of it.
  expect(keep({ ...latest, title: "Dinner" }, latest, latest).words).toEqual(
    [],
  );
});

test("outputs and links that both changed are merged value by value", () => {
  const base = pasta();
  const [tray, rest] = base.outputs!;
  const [sauce] = base.components!;
  const added = { id: "o3", label: "Bones" };
  const latest = pasta({
    outputs: [
      { ...tray, label: "Big tray", yield: { amount: "2", unit: "kg" } },
      { ...rest, label: "Leftovers" },
      added,
    ],
    components: [{ ...sauce, revision_id: "r2" }],
  });
  const { kept, words } = keep(
    {
      ...base,
      outputs: [{ ...tray, yield: { amount: "900", unit: "g" } }],
      components: [{ ...sauce, amount: "300" }],
    },
    latest,
    base,
  );
  expect(kept.outputs).toEqual([
    { id: "o1", label: "Big tray", yield: { amount: "900", unit: "g" } },
    added,
  ]);
  expect(kept.components).toEqual([
    { ...sauce, revision_id: "r2", amount: "300" },
  ]);
  expect(words).toEqual([
    "Outputs as in the saved recipe: “Bones”.",
    "Outputs where your changes take the place of the saved ones: “Big tray”.",
    "Outputs that go, because you removed them: “Leftovers”.",
    "Linked recipes as in the saved recipe: “Sauce”.",
  ]);
});

test.each<[string, (doc: Document) => Partial<Document>, string]>([
  [
    "a step",
    ({ steps }) => ({ steps: steps.slice(0, 3) }),
    "your draft lacks “Finish over low heat.”",
  ],
  [
    "an ingredient",
    ({ ingredients }) => ({ ingredients: ingredients.slice(1) }),
    "your draft lacks “200 g spaghetti”",
  ],
  [
    "the order",
    ({ steps: [a, b, c, d] }) => ({ steps: [a, c, b, d] }),
    "your steps have another order",
  ],
  [
    "the mark of a result",
    ({ steps: [a, , c, d] }) => ({
      steps: [a, { id: "s2", text: "Loosen the yolks." }, c, d],
    }),
    "your steps no longer say [A]",
  ],
])(
  "a saved diagram stays but is unfinished when a draft lacks %s that it needs",
  (_, change, why) => {
    const base = pasta({ engineering: null });
    const latest = pasta();
    const { kept, words } = keep({ ...base, ...change(base) }, latest, base);
    expect(kept.engineering).toEqual({
      ...latest.engineering,
      complete: false,
    });
    expect(words).toEqual([
      `The saved diagram stays but is unfinished then, so the recipe shows as text: ${why}.`,
    ]);
  },
);

test("removing a line is no change of the diagram, so the saved one stays, unfinished", () => {
  const base = pasta();
  const latest = pasta();
  latest.engineering!.actions[0].label = "Boil well";
  const { kept, words } = keep(
    {
      ...base,
      ingredients: base.ingredients.slice(1),
      engineering: { ...base.engineering!, complete: false },
    },
    latest,
    base,
  );
  expect(kept.engineering).toEqual({ ...latest.engineering, complete: false });
  expect(words[0]).toContain("your draft lacks “200 g spaghetti”");
});

test("a changed diagram of the draft takes the place of the saved one, and says so", () => {
  const base = pasta();
  const latest = pasta();
  latest.engineering!.actions[0].label = "Boil well";
  latest.engineering!.actions.push({
    ...latest.engineering!.actions[3],
    id: "serve",
  });
  latest.components![0].action_id = "serve";
  const mine = pasta().engineering!;
  mine.actions[0].label = "Boil hard";
  const { kept, words } = keep({ ...base, engineering: mine }, latest, base);
  expect(kept.engineering).toEqual(mine);
  // The server refuses a finished diagram without the action that a link names.
  expect(kept.components![0].action_id).toBeUndefined();
  expect(words).toEqual([
    "Your changes to the diagram take the place of the saved diagram.",
    "Linked recipes as in the saved recipe: “Sauce”.",
    "Linked recipes no longer tied to an action of the diagram: “Sauce”.",
  ]);
});

test("a saved diagram that may not fit an amount of the draft is left for Save to judge", () => {
  const base = pasta({ engineering: null });
  const [spaghetti, ...others] = base.ingredients;
  const { kept, words } = keep(
    {
      ...base,
      ingredients: [{ ...spaghetti, text: "300 g spaghetti" }, ...others],
    },
    pasta(),
    base,
  );
  expect(kept.engineering!.complete).toBe(true);
  expect(words).toEqual([
    "The saved diagram stays. If it does not fit your “300 g spaghetti”, Save says so and changes nothing.",
  ]);
});

test("a line that they removed comes back, so the diagram stays finished", () => {
  const base = pasta();
  const latest = pasta({ ingredients: base.ingredients.slice(1) });
  latest.engineering!.complete = false;
  const { kept, words } = keep({ ...base, title: "Dinner" }, latest, base);
  const { complete, totals, actions } = kept.engineering!;
  expect(complete).toBe(true);
  // The line is offered as a new one, and the diagram names it so.
  expect(totals[0].ingredient_id).toBe("temp:spaghetti");
  expect(actions[0].inputs[0].source_id).toBe("temp:spaghetti");
  expect(kept.ingredients[0].id).toBe("temp:spaghetti");
  expect(words).toEqual(["The diagram stays finished, as in your draft."]);
});

test("a saved diagram that fits stays finished when both removed the same line", () => {
  const base = pasta();
  const ingredients = base.ingredients.slice(0, 2);
  base.engineering!.actions[1].inputs.push({
    source: "ingredient",
    source_id: "pepper",
  });
  const latest = pasta({ ingredients });
  const mine = { ...base.engineering!, complete: false };
  const { kept, words } = keep(
    { ...base, ingredients, engineering: mine },
    latest,
    base,
  );
  expect(kept.engineering).toEqual(latest.engineering);
  expect(words).toEqual(["The saved diagram stays."]);
  // With every line still there, it was marked by hand, and that holds.
  const byHand = keep({ ...base, engineering: mine }, latest, base);
  expect(byHand.kept.engineering!.complete).toBe(false);
  expect(byHand.words[0]).toContain("you marked it unfinished");
});

test("a line that is still in doubt in the draft may not fit the saved diagram", () => {
  const latest = pasta();
  const base = pasta({ engineering: null });
  base.ingredients[0].unresolved = true;
  expect(keep(base, latest, base).words).toEqual([
    "The saved diagram stays. If it does not fit your “200 g spaghetti”, Save says so and changes nothing.",
  ]);
  const cups = { ...pasta({ engineering: null }), convention: "uk" as const };
  expect(keep(cups, latest, { ...cups, convention: null }).words[0]).toContain(
    "If it does not fit your",
  );
});

test("lines that come back beside a new link are named, as they may be in it twice", () => {
  const base = pasta({ engineering: null, components: [] });
  const latest = pasta({
    engineering: null,
    ingredients: base.ingredients.slice(1),
  });
  const { words } = keep({ ...base, title: "Dinner" }, latest, base);
  expect(words).toEqual([
    "Linked recipes as in the saved recipe: “Sauce”.",
    "Your draft puts back “200 g spaghetti”. Check that “Sauce” does not bring the same.",
  ]);
});

type Row = [line: string, section?: string];
/**
 * A cake with these lines, as a list or as steps. A section is “id:Title”, or a title that is its own
 * ID. `empty` names sections without lines.
 */
const cake = (
  field: "ingredients" | "steps",
  rows: Row[],
  empty: string[] = [],
): Document => {
  const named = (section: string) => {
    const [id, title = id] = section.split(/:(?=[A-Z])/);
    return { id, title };
  };
  const groups = [...empty, ...rows.flatMap(([, section]) => section ?? [])];
  return {
    ...{ version: 1, title: "Cake", ingredients: [], steps: [] },
    [field === "ingredients" ? "ingredient_groups" : "instruction_groups"]: [
      ...new Set(groups),
    ].map(named),
    [field]: rows.map(([line, section]) => ({
      ...{ id: line, text: line },
      group: section ? named(section).id : null,
    })),
  };
};
const FLOUR: Row = ["flour"];

describe.each([
  ["ingredients", "ingredient_groups"],
  ["steps", "instruction_groups"],
] as const)("the sections of a kept draft · %s", (field, groupField) => {
  /** Each line with its section, the sections in their order, and the lines that the page names. */
  const kept = (
    draft: Row[],
    latest: Row[] | Document,
    base: Row[] | undefined,
  ) => {
    const of = (rows: Row[]) => cake(field, rows);
    const theirs = Array.isArray(latest) ? of(latest) : latest;
    const mine = of(draft);
    const before = JSON.stringify([mine, theirs]);
    const doc = reconcileDraftWithLatest(mine, theirs, base && of(base));
    expect(JSON.stringify([mine, theirs])).toBe(before);
    const groups = doc[groupField]!;
    const held = new Set(theirs[groupField]!.map(({ id }) => id));
    // The server refuses a name that is neither its own nor a new one, and one that is there twice.
    expect(
      groups.filter(({ id }) => !held.has(id) && !/^temp:./.test(id!)),
    ).toEqual([]);
    expect(new Set(groups.map(({ id }) => id)).size).toBe(groups.length);
    return {
      lines: doc[field].map(({ text, group }) => {
        const section = groups.find(({ id }) => id === group);
        expect(section?.id ?? null).toBe(group ?? null);
        return section ? `${text} · ${section.title}` : text;
      }),
      groups: groups.map(({ title }) => title),
      words: base ? keepingWords(mine, theirs, of(base)) : [],
    };
  };
  const says = (...lines: string[]) =>
    `Sections as in the saved recipe, for: ${lines.map((line) => `“${line}”`).join(", ")}.`;

  const TOPPING: Row[] = [FLOUR, ["sugar", "Topping"]];
  test.each<
    [string, Row[], Row[], Row[], { lines: string[]; groups: string[] }, Row[]]
  >([
    [
      "a section that they gave another name follows them",
      TOPPING,
      TOPPING,
      [FLOUR, ["sugar", "Glaze"]],
      { lines: ["flour", "sugar · Glaze"], groups: ["Glaze"] },
      [["sugar"]],
    ],
    [
      "a section that they renamed in place follows them",
      TOPPING,
      TOPPING,
      [FLOUR, ["sugar", "Topping:Glaze"]],
      { lines: ["flour", "sugar · Glaze"], groups: ["Glaze"] },
      [["sugar"]],
    ],
    [
      "a section that they took away, with its line kept, goes",
      TOPPING,
      TOPPING,
      [FLOUR, ["sugar"]],
      { lines: ["flour", "sugar"], groups: [] },
      [["sugar"]],
    ],
    [
      "a section that they gave a line without one is taken",
      [FLOUR],
      [FLOUR],
      [["flour", "Dough"]],
      { lines: ["flour · Dough"], groups: ["Dough"] },
      [["flour"]],
    ],
    [
      "a line that I moved into a section that is gone brings it back",
      [["flour", "Topping"], TOPPING[1]],
      TOPPING,
      [FLOUR, ["sugar", "Glaze"]],
      {
        lines: ["flour · Topping", "sugar · Glaze"],
        groups: ["Topping", "Glaze"],
      },
      [["sugar"]],
    ],
    [
      "a line that I moved into a section that they renamed in place brings it back",
      [["flour", "Topping"], TOPPING[1]],
      TOPPING,
      [FLOUR, ["sugar", "Topping:Glaze"]],
      {
        lines: ["flour · Topping", "sugar · Glaze"],
        groups: ["Topping", "Glaze"],
      },
      [["sugar"]],
    ],
    [
      "a line that they removed comes back with its section",
      TOPPING,
      TOPPING,
      [FLOUR],
      { lines: ["flour", "sugar · Topping"], groups: ["Topping"] },
      [],
    ],
    [
      "a line that I added stays in its section",
      [...TOPPING, ["temp:cream", "Topping"]],
      TOPPING,
      [FLOUR, ["sugar", "Glaze"]],
      {
        lines: ["flour", "sugar · Glaze", "temp:cream · Topping"],
        groups: ["Glaze", "Topping"],
      },
      [["sugar"]],
    ],
    [
      "a line that I took out of its section stays out",
      [FLOUR, ["sugar"]],
      TOPPING,
      [FLOUR, ["sugar", "Glaze"]],
      { lines: ["flour", "sugar"], groups: [] },
      [],
    ],
    [
      "a section that I renamed keeps my name when they add a line to it",
      [FLOUR, ["sugar", "temp:1:Glaze"]],
      TOPPING,
      [...TOPPING, ["cream", "Topping"]],
      { lines: ["flour", "sugar · Glaze"], groups: ["Glaze"] },
      [],
    ],
    [
      "both gave it the same name, so it is there once",
      [FLOUR, ["sugar", "temp:1:Glaze"]],
      TOPPING,
      [FLOUR, ["sugar", "g2:Glaze"]],
      { lines: ["flour", "sugar · Glaze"], groups: ["Glaze"] },
      [],
    ],
    [
      "a section that comes back is there once if they have one of that name",
      [["flour", "Topping"], TOPPING[1]],
      TOPPING,
      [FLOUR, ["sugar", "g2:Topping"]],
      { lines: ["flour · Topping", "sugar · Topping"], groups: ["Topping"] },
      [],
    ],
    [
      "sections that come back stand where my lines have them",
      [
        ["flour", "Dough"],
        ["sugar", "Topping"],
        ["jam", "Filling"],
      ],
      [
        ["flour", "Dough"],
        ["sugar", "Topping"],
        ["jam", "Filling"],
      ],
      [
        ["flour", "Dough"],
        ["jam", "Filling"],
      ],
      {
        lines: ["flour · Dough", "sugar · Topping", "jam · Filling"],
        groups: ["Dough", "Topping", "Filling"],
      },
      [],
    ],
  ])("%s", (_, draft, base, latest, wanted, named) => {
    expect(kept(draft, latest, base)).toEqual({
      ...wanted,
      words: named.length ? [says(...named.map(([line]) => line))] : [],
    });
  });

  test("without a base the draft keeps its sections", () => {
    expect(
      kept(TOPPING, [FLOUR, ["sugar", "Topping:Glaze"]], undefined),
    ).toMatchObject({
      lines: ["flour", "sugar · Topping"],
      groups: ["Topping"],
    });
  });

  test("sections that come back one after the other stay apart", () => {
    const first = cake(field, TOPPING);
    const cream: Row = ["temp:cream", "Topping"];
    // They rename the section, and take its line away once this draft was kept.
    const second = cake(field, [FLOUR, ["sugar", "Topping:Glaze"]]);
    const once = reconcileDraftWithLatest(
      cake(field, [...TOPPING, cream]),
      second,
      first,
    );
    const twice = reconcileDraftWithLatest(once, cake(field, [FLOUR]), second);
    const titles = twice[field].map(({ group }) =>
      twice[groupField]!.filter(({ id }) => id === group).map((g) => g.title),
    );
    expect(titles).toEqual([[], ["Glaze"], ["Topping"]]);
  });

  test("a saved section without lines stays", () => {
    const latest = cake(field, TOPPING, ["Later"]);
    expect(kept(TOPPING, latest, TOPPING).groups).toEqual(["Later", "Topping"]);
  });
});
