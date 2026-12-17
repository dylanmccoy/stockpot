import type { RecipeRead } from "../types";

export type DiagramWidth = "compact" | "normal" | "wide";
export interface DiagramLayout {
  rows: number[];
  branches: number[][];
  widths: Record<number, DiagramWidth>;
}
export const emptyDiagramLayout = (): DiagramLayout => ({
  rows: [], branches: [], widths: {},
});

type DiagramAction = {
  id: number;
  action: RecipeRead["step_actions"][number];
  rows: Set<number>;
};

// Keep surviving identities and append new ones in the automatic order.
export function orderedRows<T extends { id: number }>(rows: T[], order: number[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...rows].sort((a, b) =>
    (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0
  );
}

export function arrangeBranches<T extends DiagramAction>(
  automatic: T[][], layout: DiagramLayout,
): T[][] {
  const stages = automatic.map((stage) => [...stage]);
  for (const saved of layout.branches) {
    for (const id of saved) {
      const stage = stages.find((group) => group.some((action) => action.id === id));
      if (stage) {
        const index = stage.findIndex((action) => action.id === id);
        stage.push(...stage.splice(index, 1));
      }
    }
  }
  // Replay adjacent stage moves only when they cannot cross a dependency or
  // an ingredient use. Changed or deleted elements fall back to automatic.
  const desired = layout.branches.map((group) => group[0]);
  const rank = new Map(desired.map((id, index) => [id, index]));
  for (let pass = 0; pass < stages.length; pass++) {
    for (let i = 0; i + 1 < stages.length; i++) {
      const left = stages[i], right = stages[i + 1];
      const stageRank = (group: T[]) => Math.min(...group.map((a) => rank.get(a.id) ?? Infinity));
      if (stageRank(left) > stageRank(right) && canSwapStages(left, right))
        [stages[i], stages[i + 1]] = [right, left];
    }
  }
  return stages;
}

export function canSwapStages<T extends DiagramAction>(left: T[], right: T[]): boolean {
  return left.every((a) => right.every((b) => {
    if (!a.action || !b.action) return false;
    if ([...a.rows].some((id) => b.rows.has(id))) return false;
    const depends = (x: T, y: T) =>
      [...(x.action?.input_step_ids ?? []), ...(x.action?.prerequisite_step_ids ?? [])].includes(y.id);
    return !depends(a, b) && !depends(b, a);
  }));
}

export function readDiagramLayout(key: string): DiagramLayout {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!value || !Array.isArray(value.rows) || !Array.isArray(value.branches) || !value.widths) return emptyDiagramLayout();
    return {
      rows: value.rows.filter((id: unknown) => Number.isInteger(id)),
      branches: value.branches.filter(Array.isArray).map((group: unknown[]) => group.filter(Number.isInteger)),
      widths: Object.fromEntries(Object.entries(value.widths).filter(([, width]) =>
        width === "compact" || width === "normal" || width === "wide"
      )) as DiagramLayout["widths"],
    };
  } catch {
    return emptyDiagramLayout();
  }
}

export function saveDiagramLayout(key: string, layout: DiagramLayout) {
  try { localStorage.setItem(key, JSON.stringify(layout)); } catch { /* Storage may be disabled. */ }
}
