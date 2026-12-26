import { expect, test } from "vitest";
import type { Document, EngineeringInput } from "./api";
import { carbonara } from "./connections.fixture";
import {
  applyConnection,
  checkConnection,
  graphProblems,
  type ConnectionEdit,
} from "./connections";

const moveReserve: ConnectionEdit = {
  source: "output",
  source_id: "water",
  target: "finish",
  replace: { action: "loosen", position: 1 },
};
const inputs = (doc: Document, id: string) =>
  doc.engineering!.actions.find((a) => a.id === id)!.inputs;
const link = (source_id: string, target: string): ConnectionEdit => ({
  source: "output",
  source_id,
  target,
});

test("moving the reserve leaves one link and changes nothing else", () => {
  const before = carbonara();
  expect(checkConnection(before, moveReserve)).toEqual({
    refusal: null,
    warnings: [],
  });
  const after = applyConnection(before, moveReserve);
  expect(inputs(after, "loosen")).toEqual([
    { source: "ingredient", source_id: "yolks", quantity: "80" },
  ]);
  // The new step has no [A], so the inline reference goes and the amount stays.
  expect(inputs(after, "finish")).toEqual([
    { source: "output", source_id: "tossed" },
    { source: "output", source_id: "water", quantity: "150" },
  ]);
  expect(after.steps).toEqual(before.steps);
  expect(after.engineering!.complete).toBe(true);
  expect(before).toEqual(carbonara());
});

test("a move keeps scaling and a marker the new step mentions", () => {
  const doc = carbonara();
  doc.steps[3].text = "Finish with [A].";
  Object.assign(inputs(doc, "loosen")[1], {
    scale_mode: "custom",
    custom_factor: "2",
  });
  expect(inputs(applyConnection(doc, moveReserve), "finish")[1]).toEqual({
    source: "output",
    source_id: "water",
    quantity: "150",
    reference: "A",
    scale_mode: "custom",
    custom_factor: "2",
  });
});

test("a cycle names the offending dependency", () => {
  expect(checkConnection(carbonara(), link("tossed", "boil")).refusal).toBe(
    "That would create a cycle: Boil spaghetti → Toss spaghetti → Boil spaghetti. Toss spaghetti already depends on Boil spaghetti.",
  );
  expect(
    checkConnection(carbonara(false), link("tossed", "boil")).refusal,
  ).toMatch(/create a cycle/);
});

test.each([
  [
    "a foreign source",
    link("elsewhere", "finish"),
    "That item is not part of this recipe.",
  ],
  [
    "a foreign target",
    link("water", "elsewhere"),
    "That item is not part of this recipe.",
  ],
  [
    "a repeated link",
    link("water", "loosen"),
    "Loosen yolks already uses Pasta water.",
  ],
  [
    "its own result",
    link("tossed", "toss"),
    "Toss spaghetti makes Tossed spaghetti, so it cannot use it.",
  ],
])("refuses %s", (_, edit, message) => {
  expect(checkConnection(carbonara(), edit).refusal).toBe(message);
  expect(checkConnection(carbonara(false), edit).refusal).toBe(message);
});

test("a target written before the producer is refused when complete and warned in a draft", () => {
  const edit = link("sauce", "boil");
  const message =
    "Boil spaghetti comes before Loosen yolks in the written steps, so it cannot use Sauce.";
  // With the reserve unlinked, Sauce no longer depends on the boil.
  const unlinked = (complete: boolean) => {
    const doc = carbonara(complete);
    inputs(doc, "loosen").pop();
    return doc;
  };
  expect(checkConnection(unlinked(true), edit)).toEqual({
    refusal: message,
    warnings: [],
  });
  expect(checkConnection(unlinked(false), edit)).toEqual({
    refusal: null,
    warnings: [
      message,
      "Sauce is already used by Toss spaghetti. Give this connection an amount or make it the remainder.",
    ],
  });
});

const flour = (complete: boolean): Document => ({
  version: 1,
  title: "Dough",
  ingredients: [{ id: "flour", text: "100 g flour" }],
  steps: [
    { id: "s1", text: "Mix." },
    { id: "s2", text: "Knead." },
  ],
  engineering: {
    complete,
    totals: [{ ingredient_id: "flour", quantity: "100", unit: "g" }],
    actions: [
      {
        id: "mix",
        step_id: "s1",
        label: "Mix",
        prerequisites: [],
        outputs: [],
        inputs: [{ source: "ingredient", source_id: "flour", quantity: "60" }],
      },
      {
        id: "knead",
        step_id: "s2",
        label: "Knead",
        prerequisites: [],
        outputs: [],
        inputs: [],
      },
    ],
  },
});
const knead = (allocation?: ConnectionEdit["allocation"]): ConnectionEdit => ({
  source: "ingredient",
  source_id: "flour",
  target: "knead",
  allocation,
});

test.each([
  [
    "110 g of 100 g",
    { quantity: "50" },
    "This assigns 110 g of 100 g flour. That is 10 g too much.",
  ],
  [
    "no amount",
    undefined,
    "100 g flour is already used by Mix. Give this connection an amount or make it the remainder.",
  ],
])("explains %s", (_, allocation, message) => {
  expect(checkConnection(flour(true), knead(allocation)).refusal).toBe(message);
  expect(checkConnection(flour(false), knead(allocation))).toEqual({
    refusal: null,
    warnings: [message],
  });
});

test("two actions share a food that the recipe gives no amount of", () => {
  const salted = (text: string, line = {}) => {
    const doc = flour(true);
    doc.ingredients.push({ id: "salt", text, ...line });
    inputs(doc, "mix").push({ source: "ingredient", source_id: "salt" });
    return checkConnection(doc, { ...knead(), source_id: "salt" }).refusal;
  };
  const reading = (value: string | null, more = {}) => ({
    interpretation: {
      requirements: [
        {
          choices: [
            {
              food: "salt",
              amount: { kind: value ? "measured" : "to_taste", value },
            },
          ],
        },
      ],
      ...more,
    },
  });
  for (const text of ["salt", "Salt and pepper, to taste", "some oil", "eggs"])
    expect(salted(text)).toBeNull();
  expect(salted("salt", reading(null))).toBeNull();
  expect(salted("salt", reading("1", { automatic: true }))).toBeNull();
  for (const text of [
    ...[
      "dozen eggs",
      "a pinch of salt",
      "flour 100g",
      "an egg",
      "tin tomatoes",
    ],
    ...["cardamom pods", "short ribs", "cupful flour", "twenty prunes"],
  ])
    expect(salted(text)).toBe(
      `${text} is already used by Mix. Give this connection an amount or make it the remainder.`,
    );
  expect(salted("salt", reading("1"))).toMatch(/^salt is already used by Mix/);
  expect(salted("salt", reading(null, { needs_review: true }))).not.toBeNull();
  expect(salted("salt", { unresolved: true })).not.toBeNull();
});

test.each(["abc", "1/0", "-1", "1.", ""])(
  "refuses the amount %j",
  (quantity) => {
    expect(checkConnection(flour(false), knead({ quantity })).refusal).toBe(
      "Use a nonnegative number or fraction.",
    );
  },
);

test("a remainder fills what is left", () => {
  expect(checkConnection(flour(true), knead({ remainder: true }))).toEqual({
    refusal: null,
    warnings: [],
  });
  const done = applyConnection(flour(true), knead({ remainder: true }));
  expect(inputs(done, "knead")).toEqual([
    { source: "ingredient", source_id: "flour", remainder: true },
  ]);
});

test("a remainder needs something left, however the other shares are stated", () => {
  const check = (
    complete: boolean,
    ...taken: Array<Partial<EngineeringInput>>
  ) => {
    const doc = flour(complete);
    const [mix, last] = doc.engineering!.actions;
    doc.engineering!.actions = [
      ...taken.map((share, n) => ({
        ...mix,
        id: "mix" + n,
        inputs: [
          { source: "ingredient" as const, source_id: "flour", ...share },
        ],
      })),
      last,
    ];
    return checkConnection(doc, knead({ remainder: true }));
  };
  const nothing = "Nothing is left of 100 g flour for a remainder.";
  for (const taken of [
    [{ quantity: "100" }],
    [{ fraction: "1" }],
    [{ fraction: "1/3" }, { fraction: "2/3" }],
    [{ fraction: "1/4" }, { quantity: "75" }],
  ]) {
    expect(check(true, ...taken).refusal).toBe(nothing);
    expect(check(false, ...taken)).toEqual({
      refusal: null,
      warnings: [nothing],
    });
  }
  for (const taken of [
    [{ fraction: "0.99" }],
    [{ fraction: "1/3" }, { fraction: "1/3" }],
    [{ fraction: "1/4" }, { quantity: "74.9" }],
  ])
    expect(check(true, ...taken)).toEqual({ refusal: null, warnings: [] });
});

test("a missing result can be replaced in place, whatever else is wrong", () => {
  const doc = carbonara(false);
  inputs(doc, "toss")[1] = {
    source: "output",
    source_id: "gone",
    quantity: "3",
  };
  inputs(doc, "boil")[0].quantity = "500";
  const edit: ConnectionEdit = {
    ...link("sauce", "toss"),
    replace: { action: "toss", position: 1 },
  };
  expect(checkConnection(doc, edit)).toEqual({ refusal: null, warnings: [] });
  expect(inputs(applyConnection(doc, edit), "toss")).toEqual([
    { source: "output", source_id: "drained" },
    { source: "output", source_id: "sauce", quantity: "3" },
  ]);
});

test("a replaced link leaves a marker that another link still uses", () => {
  const doc = carbonara(false);
  doc.engineering!.actions[0].outputs[1].id = "renamed";
  const edit: ConnectionEdit = {
    source: "output",
    source_id: "drained",
    target: "loosen",
    replace: { action: "loosen", position: 1 },
  };
  // [A] still marks the pasta water, now under another ID.
  expect(inputs(applyConnection(doc, edit), "loosen")[1]).toEqual({
    source: "output",
    source_id: "drained",
    quantity: "150",
  });
  delete doc.engineering!.actions[0].outputs[1].reference;
  expect(inputs(applyConnection(doc, edit), "loosen")[1]).toEqual({
    source: "output",
    source_id: "drained",
    quantity: "150",
    reference: "A",
  });
});

test("lists cycles, excess and missing producers", () => {
  expect(graphProblems(carbonara())).toEqual([]);
  const doc = carbonara(false);
  doc.engineering!.actions[0].prerequisites = ["toss"];
  inputs(doc, "boil")[0].quantity = "210";
  inputs(doc, "toss")[1].source_id = "gone";
  inputs(doc, "finish")[0].quantity = "abc";
  const saved = carbonara();
  saved.engineering!.actions[1].outputs[0].id = "gone";
  expect(graphProblems(doc, saved)).toEqual([
    "Toss spaghetti uses Sauce from Loosen yolks, which is no longer in this graph.",
    "These actions depend on each other in a cycle: Boil spaghetti → Toss spaghetti → Boil spaghetti.",
    "This assigns 210 g of 200 g spaghetti. That is 10 g too much.",
  ]);
  expect(graphProblems(doc)[0]).toBe(
    "Toss spaghetti uses a result that no action makes (ID gone).",
  );
});

test("the same problem is listed once", () => {
  const doc = carbonara(false);
  doc.ingredients = [];
  inputs(doc, "boil").push({ source: "ingredient", source_id: "yolks" });
  expect(
    graphProblems(doc).filter((p) => p.startsWith("Boil spaghetti")),
  ).toEqual([
    "Boil spaghetti uses an ingredient that is no longer in this recipe.",
  ]);
});
