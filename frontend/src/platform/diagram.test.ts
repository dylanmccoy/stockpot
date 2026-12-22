import { describe, expect, test } from "vitest";
import type { Engineering, EngineeringAction, EngineeringInput } from "./api";
import {
  classify,
  feedingIngredients,
  layoutGraph,
  referenceLinks,
  restInstruction,
  traceIngredient,
} from "./diagram";
import { pancakes as fixture } from "./placements.fixture";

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
    expect(layout.connectors).toEqual([{ row: 2, column: 1, actionId: "mix" }]);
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
      graph([
        action("second", [ing("flour")]),
        action("first", [ing("flour")]),
      ]),
      ["flour"],
    );
    expect(layout.actions).toEqual([
      { column: 0, row: 0, span: 1, actionIds: ["second", "first"] },
    ]);
  });

  test("waits for the latest of two prerequisites at different depths", () => {
    const layout = layoutGraph(
      graph([
        action("a", [ing("milk")]),
        action("b", [out("a-out")]),
        action("c", [ing("flour")]),
        action("d", [out("b-out"), out("c-out")]),
      ]),
      ["milk", "flour"],
    );
    expect(layout.actions.find((s) => s.actionIds[0] === "d")!.column).toBe(2);
  });

  test("orders timing-only prerequisites without merging their ingredients", () => {
    const layout = layoutGraph(
      graph([
        action("chop", [ing("onion")]),
        action("chill", [ing("cream")], { prerequisites: ["chop"] }),
        action("boil", [ing("potatoes")], { prerequisites: ["chop", "chill"] }),
        action("preheat", [], { prerequisites: ["chop"], outputs: [] }),
      ]),
      ["onion", "cream", "potatoes"],
    );
    expect(layout.parents.get("boil")).toEqual(["chop", "chill"]);
    expect(layout.actions).toContainEqual({
      column: 2,
      row: 2,
      span: 1,
      actionIds: ["boil"],
    });
    expect(layout.actions).toContainEqual({
      column: 1,
      row: 1,
      span: 1,
      actionIds: ["chill"],
    });
    expect(layout.actions).toContainEqual({
      column: 1,
      row: 3,
      span: 1,
      actionIds: ["preheat"],
    });
    expect(layout.connectors).toEqual([]);
  });

  // Every action's cell may cover only rows it uses, and each used row shows it.
  test.each([
    { a: ["flour", "milk", "egg"], c: ["milk"] },
    { a: ["milk"], c: ["milk", "egg"] },
    { a: ["flour", "milk"], c: ["milk", "egg"], d: ["egg", "sugar"] },
  ] as Array<Record<string, string[]>>)(
    "neither invents nor hides a join when rows are shared: %o",
    (uses) => {
      const rows = ["flour", "milk", "egg", "sugar"];
      const layout = layoutGraph(
        graph(
          Object.entries(uses).map(([id, ids]) => action(id, ids.map(ing))),
        ),
        rows,
      );
      for (const [id, ids] of Object.entries(uses)) {
        const cell = layout.actions.filter((s) => s.actionIds.includes(id));
        expect(cell).toHaveLength(1);
        const { row, span } = cell[0];
        const covered = rows.slice(row, row + span);
        expect(covered.filter((r) => !ids.includes(r))).toEqual([]);
        for (const name of ids) {
          const at = rows.indexOf(name);
          const shown =
            covered.includes(name) ||
            layout.connectors.some((m) => m.row === at && m.actionId === id) ||
            layout.actions.some((s) =>
              s.also?.some((m) => m.row === at && m.actionId === id),
            );
          expect([id, name, shown]).toEqual([id, name, true]);
        }
      }
    },
  );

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

describe("traceIngredient", () => {
  const carbonara = graph([
    action("crisp", [ing("pancetta")], {
      outputs: [
        { id: "bits", label: "Bits" },
        { id: "fat", label: "Fat", quantity: "30", unit: "g", reference: "B" },
      ],
    }),
    action("boil", [ing("spaghetti")], {
      outputs: [
        { id: "drained", label: "Drained" },
        {
          id: "water",
          label: "Pasta water",
          quantity: "150",
          unit: "ml",
          reference: "A",
        },
      ],
    }),
    action("toss", [
      out("drained"),
      out("bits"),
      { ...out("fat"), quantity: "30", reference: "B" },
    ]),
    action("whisk", [ing("yolks"), ing("parm1")]),
    action("emulsify", [
      out("toss-out"),
      out("whisk-out"),
      { ...out("water"), quantity: "150", reference: "A" },
    ]),
    action("bake", [ing("parm2")], { prerequisites: ["whisk"], outputs: [] }),
  ]);

  test("follows food links through intermediate outputs", () => {
    expect([...traceIngredient(carbonara, "parm1")].sort()).toEqual([
      "emulsify",
      "whisk",
    ]);
    expect([...traceIngredient(carbonara, "spaghetti")].sort()).toEqual([
      "boil",
      "emulsify",
      "toss",
    ]);
    expect([...traceIngredient(carbonara, "pancetta")].sort()).toEqual([
      "crisp",
      "emulsify",
      "toss",
    ]);
  });

  test("keeps identically named occurrences apart", () => {
    expect([...traceIngredient(carbonara, "parm2")]).toEqual(["bake"]);
  });

  test("a timing-only prerequisite never carries a trace", () => {
    expect(traceIngredient(carbonara, "parm1").has("bake")).toBe(false);
    expect(traceIngredient(carbonara, "parm2").has("whisk")).toBe(false);
  });
});

describe("referenceLinks", () => {
  test("pairs an output reference with every use", () => {
    const links = referenceLinks(
      graph([
        action("boil", [ing("spaghetti")], {
          outputs: [
            {
              id: "water",
              label: "Pasta water",
              quantity: "150",
              unit: "ml",
              reference: "A",
            },
          ],
        }),
        action("toss", [out("water")]),
        action("emulsify", [
          { ...out("water"), quantity: "150", reference: "A" },
        ]),
      ]),
    );
    expect(links).toEqual([
      {
        reference: "A",
        source: "output",
        sourceId: "water",
        sourceActionId: "boil",
        uses: [
          { actionId: "toss", position: 0 },
          { actionId: "emulsify", position: 0 },
        ],
      },
    ]);
  });

  test("an ingredient reference covers only the marked uses", () => {
    const links = referenceLinks(
      graph([
        action("whisk", [ing("parm1")]),
        action("emulsify", [
          { ...ing("parm1"), quantity: "20", reference: "C" },
        ]),
      ]),
    );
    expect(links).toEqual([
      {
        reference: "C",
        source: "ingredient",
        sourceId: "parm1",
        sourceActionId: null,
        uses: [{ actionId: "emulsify", position: 0 }],
      },
    ]);
  });
});

describe("collapsed groups", () => {
  test("collapses a group into one row at its first member", () => {
    const layout = layoutGraph(
      graph([
        action("whisk", [ing("yolks"), ing("parm1")]),
        action("bake", [ing("parm2")]),
      ]),
      ["pancetta", "yolks", "parm1", "parm2"],
      new Map([
        ["yolks", "sauce"],
        ["parm1", "sauce"],
      ]),
    );
    expect(layout.rows.map((r) => [r.ingredientId, r.groupId])).toEqual([
      ["pancetta", undefined],
      ["yolks", "sauce"],
      ["parm2", undefined],
    ]);
    // Both members still feed whisk, now on the shared row.
    expect(
      layout.actions.find((s) => s.actionIds.includes("whisk")),
    ).toMatchObject({ row: 1 });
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
    "Set a stand mixer to medium.",
    "Let the stand mixer run.",
    "Rest assured it works.",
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

describe("feedingIngredients", () => {
  test("follows outputs to the original occurrences and names every feeder", () => {
    const g = graph([
      action("whisk", [ing("yolks"), ing("parm1")]),
      action("grate", [ing("parm2")]),
      action("custard", [out("whisk-out")]),
      action("toss", [out("grate-out"), ing("spaghetti")]),
    ]);
    expect(
      feedingIngredients(g, "custard", ["yolks", "parm1", "parm2"]),
    ).toEqual(["yolks", "parm1"]);
    expect(
      feedingIngredients(g, "toss", ["yolks", "parm1", "parm2", "spaghetti"]),
    ).toEqual(["parm2", "spaghetti"]);
    expect(feedingIngredients(g, "whisk", ["yolks", "parm2"])).toEqual([
      "yolks",
    ]);
  });
});

describe("layoutGraph with a row order", () => {
  const doc = fixture();
  const graph = doc.engineering!;
  const ids = doc.ingredients.map((l) => l.id!);
  const orders = (items: string[]): string[][] =>
    items.length < 2
      ? [items]
      : items.flatMap((first) =>
          orders(items.filter((id) => id !== first)).map((rest) => [
            first,
            ...rest,
          ]),
        );
  const uses: Record<string, string[]> = {
    wet: ["egg", "milk"],
    dry: ["flour", "sugar"],
    mix: ["egg", "milk", "flour", "sugar"],
    zest: ["lemon"],
    heat: ["heat"],
    cook: ["egg", "milk", "flour", "sugar"],
  };

  test("the automatic order changes nothing", () => {
    expect(layoutGraph(graph, ids, undefined, [...ids, "heat"])).toEqual(
      layoutGraph(graph, ids),
    );
    expect(layoutGraph(graph, ids, undefined, [])).toEqual(
      layoutGraph(graph, ids),
    );
  });

  test("no order lets a cell cover a row its action does not use", () => {
    for (const order of orders([...ids, "heat"])) {
      const layout = layoutGraph(graph, ids, undefined, order);
      const name = (row: number) =>
        layout.rows[row].ingredientId ?? layout.rows[row].laneId;
      expect(
        layout.rows
          .filter((r) => !r.shared)
          .map((r) => r.ingredientId ?? r.laneId),
      ).toEqual(order);
      for (const cell of layout.actions)
        for (const action of cell.actionIds)
          for (let row = cell.row; row < cell.row + cell.span; row++)
            if (!layout.rows[row].shared)
              expect(uses[action]).toContain(name(row));
    }
  });

  test("a collapsed group sits where its highest member would", () => {
    const groups = new Map([
      ["flour", "dry"],
      ["sugar", "dry"],
    ]);
    const layout = layoutGraph(graph, ids, groups, [
      "sugar",
      "egg",
      "milk",
      "flour",
      "lemon",
      "heat",
    ]);
    expect(
      layout.rows.map((r) => r.groupId ?? r.ingredientId ?? r.laneId),
    ).toEqual(["dry", "egg", "milk", "lemon", "heat"]);
  });
});
