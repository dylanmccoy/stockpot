import { expect, test } from "vitest";
import type { Engineering } from "./api";
import { layoutGraph } from "./diagram";

const action = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  step_id: "s-" + id,
  label: id,
  prerequisites: [],
  inputs: [],
  outputs: [],
  ...extra,
});

function pancakes(): Engineering {
  return {
    complete: true,
    totals: [
      { ingredient_id: "wet", quantity: "200", unit: "ml" },
      { ingredient_id: "dry", quantity: "150", unit: "g" },
    ],
    actions: [
      action("wet", {
        inputs: [{ source: "ingredient", source_id: "wet" }],
        outputs: [{ id: "wet-out", label: "Wet" }],
        active_minutes: "2",
      }),
      action("dry", {
        inputs: [{ source: "ingredient", source_id: "dry" }],
        outputs: [{ id: "dry-out", label: "Dry" }],
        active_minutes: "2",
      }),
      action("mix", {
        prerequisites: ["wet", "dry"],
        inputs: [
          { source: "output", source_id: "wet-out" },
          { source: "output", source_id: "dry-out" },
        ],
        outputs: [{ id: "batter", label: "Batter" }],
        label: "Combine",
        active_minutes: "1",
      }),
      action("rest", {
        prerequisites: ["mix"],
        inputs: [{ source: "output", source_id: "batter" }],
        passive_minutes: "10",
        label: "Rest batter",
      }),
      action("cook", {
        prerequisites: ["rest"],
        inputs: [{ source: "output", source_id: "batter" }],
        temperature: "180 C",
        equipment: "griddle",
        active_minutes: "1",
      }),
    ],
  };
}

test("places pancake actions by longest path with parallel branches on separate rows", () => {
  const layout = layoutGraph(pancakes());
  const at = (id: string) => layout.cells.find((c) => c.actionId === id)!;
  expect(at("wet").column).toBe(0);
  expect(at("dry").column).toBe(0);
  expect(at("wet").row).not.toBe(at("dry").row);
  expect(at("mix").column).toBe(1);
  expect(at("rest").column).toBe(2);
  expect(at("cook").column).toBe(3);
  expect(layout.columns).toBe(4);
});

test("merges participating inputs once without absorbing an unrelated row", () => {
  const layout = layoutGraph(pancakes());
  const cells = layout.cells.filter((c) => c.actionId === "mix");
  expect(cells).toHaveLength(1);
  expect(cells[0].joins).toEqual(["dry"]);
  expect(layout.cells.find((c) => c.actionId === "dry")!.row).not.toBe(
    cells[0].row,
  );
});

test("classifies kinds and separates waits from explicit rests", () => {
  const layout = layoutGraph(pancakes());
  const at = (id: string) => layout.cells.find((c) => c.actionId === id)!;
  expect(at("rest").kind).toBe("rest");
  expect(at("rest").wait).toBe(false);
  expect(at("cook").kind).toBe("heat");
  expect(at("mix").kind).toBe("combine");
  expect(at("wet").kind).toBe("prep");
});

test("puts standalone actions such as preheating in their own lane", () => {
  const graph: Engineering = {
    complete: true,
    totals: [],
    actions: [
      action("preheat", {
        label: "Preheat oven",
        temperature: "200 C",
        active_minutes: "0",
        passive_minutes: "15",
      }),
      action("wet", {
        inputs: [{ source: "ingredient", source_id: "wet" }],
        outputs: [{ id: "o", label: "Wet" }],
      }),
    ],
  };
  const layout = layoutGraph(graph);
  expect(layout.standaloneRow).toBe(layout.rows - 1);
  expect(layout.cells.find((c) => c.actionId === "preheat")!.row).toBe(
    layout.standaloneRow,
  );
  expect(layout.cells.find((c) => c.actionId === "preheat")!.wait).toBe(true);
});

test("cuts cycles in draft graphs instead of recursing forever", () => {
  const graph: Engineering = {
    complete: false,
    totals: [],
    actions: [
      action("a", {
        prerequisites: ["b"],
        inputs: [{ source: "ingredient", source_id: "x" }],
      }),
      action("b", {
        prerequisites: ["a"],
        inputs: [{ source: "ingredient", source_id: "y" }],
      }),
    ],
  };
  expect(layoutGraph(graph).cells).toHaveLength(2);
});

test("a same-row action that skips a stage gets an explicit connector", () => {
  const graph: Engineering = {
    complete: true,
    totals: [],
    actions: [
      action("a", {
        inputs: [{ source: "ingredient", source_id: "x" }],
        outputs: [{ id: "ao", label: "A" }],
      }),
      action("b", {
        prerequisites: ["a"],
        inputs: [{ source: "output", source_id: "ao" }],
        outputs: [{ id: "bo", label: "B" }],
      }),
      action("c", {
        prerequisites: ["a", "b"],
        inputs: [
          { source: "output", source_id: "ao" },
          { source: "output", source_id: "bo" },
        ],
      }),
    ],
  };
  const layout = layoutGraph(graph);
  const c = layout.cells.find((x) => x.actionId === "c")!;
  expect(c.column).toBe(2);
  expect(c.skips).toEqual(["a"]);
  expect(c.joins).toEqual([]);
});
