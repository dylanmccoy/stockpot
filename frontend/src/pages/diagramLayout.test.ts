import { describe, expect, it } from "vitest";
import type { RecipeActionRead } from "../types";
import {
  arrangeBranches,
  canSwapStages,
  emptyDiagramLayout,
  orderedRows,
  readDiagramLayout,
  saveDiagramLayout,
} from "./diagramLayout";

const action = (id: number, rows: number[], dependencies: number[] = []) => ({
  id,
  rows: new Set(rows),
  action: {
    input_step_ids: dependencies,
    prerequisite_step_ids: [],
    ingredient_ids: rows,
    allocations: [],
    mentions: [],
  } as unknown as RecipeActionRead,
});

describe("diagram refinements", () => {
  it("replays independent branches and retains dependency order after changes", () => {
    const a = action(10, [1]),
      b = action(20, [2]),
      c = action(30, [1], [10]);
    const layout = { ...emptyDiagramLayout(), branches: [[20], [30], [10]] };
    const stages = arrangeBranches([[a], [b], [c]], layout);
    expect(stages.flat().map((x) => x.id)).toEqual([20, 10, 30]);
    expect(canSwapStages([a], [c])).toBe(false);
    expect(canSwapStages([a], [action(40, [1])])).toBe(false);
  });

  it("drops deleted identities and keeps new rows in automatic order", () => {
    expect(
      orderedRows([{ id: 1 }, { id: 2 }, { id: 3 }], [9, 2]).map((r) => r.id),
    ).toEqual([2, 1, 3]);
    const stages = arrangeBranches([[action(2, [2]), action(3, [3])]], {
      ...emptyDiagramLayout(),
      branches: [[9, 3, 2]],
    });
    expect(stages[0].map((a) => a.id)).toEqual([3, 2]);
  });

  it("retains surviving stage positions after deletion and moves independent branches", () => {
    const a = action(10, [1]),
      b = action(20, [2]),
      c = action(30, [3], [10]);
    const moved = arrangeBranches([[a, b], [c]], {
      ...emptyDiagramLayout(),
      branches: [[10], [30], [20]],
    });
    expect(moved.map((group) => group.map((item) => item.id))).toEqual([
      [10],
      [30],
      [20],
    ]);
    const deleted = arrangeBranches([[b], [c]], {
      ...emptyDiagramLayout(),
      branches: [[20, 99], [10], [30]],
    });
    expect(deleted.flat().map((item) => item.id)).toEqual([20, 30]);
    const invalid = arrangeBranches([[a], [c]], {
      ...emptyDiagramLayout(),
      branches: [[30], [10]],
    });
    expect(invalid.flat().map((item) => item.id)).toEqual([10, 30]);
  });

  it("persists widths and order and recovers from invalid stored data", () => {
    const key = "diagram-test";
    const layout = {
      rows: [2, 1],
      branches: [[4, 5]],
      widths: { 4: "wide" as const },
    };
    saveDiagramLayout(key, layout);
    expect(readDiagramLayout(key)).toEqual(layout);
    localStorage.setItem(key, "{broken");
    expect(readDiagramLayout(key)).toEqual(emptyDiagramLayout());
    localStorage.removeItem(key);
  });
});
