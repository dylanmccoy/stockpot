import { describe, expect, test } from "vitest";
import type { Engineering, EngineeringAction, EngineeringInput } from "./api";
import { classify, layoutGraph, restInstruction } from "./diagram";

const ing = (id: string): EngineeringInput => ({
  source: "ingredient",
  source_id: id,
});
const out = (id: string): EngineeringInput => ({
  source: "output",
  source_id: id,
});
function action(
  id: string,
  inputs: EngineeringInput[] = [],
  extra: Partial<EngineeringAction> = {},
): EngineeringAction {
  return {
    id,
    step_id: "s-" + id,
    label: id,
    prerequisites: [],
    inputs,
    outputs: [{ id: id + "-out", label: id + " result" }],
    ...extra,
  };
}
const graph = (actions: EngineeringAction[]): Engineering => ({
  complete: true,
  totals: [],
  actions,
});

describe("layoutGraph", () => {
  const pancakes = graph([
    action("wet", [ing("milk")]),
    action("dry", [ing("flour")]),
    action("mix", [out("wet-out"), out("dry-out")]),
  ]);

  test("gives each ingredient occurrence its own row in saved order", () => {
    const rows = layoutGraph(pancakes, ["flour-a", "milk", "flour"]).rows;
    expect(rows.map((r) => r.ingredientId)).toEqual([
      "flour-a",
      "milk",
      "flour",
    ]);
  });

  test("places consumers one stage after the latest producer", () => {
    const layout = layoutGraph(pancakes, ["milk", "flour"]);
    expect(layout.columns).toBe(2);
    expect(layout.actions).toEqual([
      { column: 0, row: 0, span: 1, actionIds: ["wet"] },
      { column: 0, row: 1, span: 1, actionIds: ["dry"] },
      { column: 1, row: 0, span: 2, actionIds: ["mix"] },
    ]);
  });

  test("keeps an unrelated row outside the merge and connects the far input", () => {
    const layout = layoutGraph(pancakes, ["milk", "sugar", "flour"]);
    const mix = layout.actions.find((s) => s.actionIds.includes("mix"))!;
    expect([mix.row, mix.span]).toEqual([0, 1]);
    expect(layout.connectors).toEqual([
      { row: 2, column: 1, actionId: "mix" },
    ]);
  });

  test("marks a row idle while it waits for a later stage", () => {
    const layout = layoutGraph(
      graph([
        action("a", [ing("milk")]),
        action("b", [out("a-out")]),
        action("c", [out("b-out"), ing("butter")]),
      ]),
      ["milk", "butter"],
    );
    expect(layout.idle).toEqual([
      { row: 1, column: 0, actionId: "c" },
      { row: 1, column: 1, actionId: "c" },
    ]);
  });

  test("stacks equal-stage actions on one row in authored order", () => {
    const layout = layoutGraph(
      graph([action("second", [ing("flour")]), action("first", [ing("flour")])]),
      ["flour"],
    );
    expect(layout.actions).toEqual([
      { column: 0, row: 0, span: 1, actionIds: ["second", "first"] },
    ]);
  });

  test("puts standalone preheating in its own lane", () => {
    const layout = layoutGraph(
      graph([
        action("preheat", [], { outputs: [] }),
        action("mix", [ing("milk")]),
      ]),
      ["milk"],
    );
    expect(layout.rows.map((r) => r.ingredientId)).toEqual(["milk", null]);
    expect(layout.actions).toContainEqual({
      column: 0,
      row: 1,
      span: 1,
      actionIds: ["preheat"],
    });
  });

  test("an unlinked ingredient takes part in no action", () => {
    const layout = layoutGraph(graph([action("wet", [ing("milk")])]), [
      "milk",
      "flour",
    ]);
    expect(layout.actions.every((s) => s.row === 0 && s.span === 1)).toBe(true);
    expect(layout.connectors).toEqual([]);
    expect(layout.idle).toEqual([]);
  });
});

describe("rest instructions", () => {
  test.each([
    "Rest batter 5 minutes",
    "Let the dough rest.",
    "Cover and rest for 1 hour.",
    "Leave to stand until cool.",
    "Set the roast aside to rest.",
  ])("treats %s as a rest", (text) => {
    expect(restInstruction(text)).not.toBeNull();
  });

  test.each([
    "Add the rest of the butter.",
    "Add the rest.",
    "Use the rest for topping.",
    "Let the butter melt and add the rest of the sugar.",
    "Stir in the remaining flour.",
  ])("treats %s as no rest", (text) => {
    expect(restInstruction(text)).toBeNull();
  });

  test("returns the authored sentence", () => {
    expect(restInstruction("Knead well. Let the dough rest. Shape.")).toBe(
      "Let the dough rest.",
    );
  });
});

describe("classify", () => {
  const kind = (
    label: string,
    extra: Partial<EngineeringAction> = {},
    parents = 0,
    rest = false,
  ) => classify(action("x", [], { label, ...extra }), parents, rest);

  test("labels only the stages the method identifies", () => {
    expect(kind("Chop onion")).toBe("prep");
    expect(kind("Add butter")).toBe("combine");
    expect(kind("Cook", { temperature: "180 C" })).toBe("heat");
    expect(kind("Dough", {}, 0, true)).toBe("rest");
    expect(kind("Serve")).toBe("finish");
    expect(kind("Dough")).toBeNull();
  });
});
