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
  if (!layout.branches.length) return automatic;
  const preferred = new Map<number, { stage: number; position: number }>();
  layout.branches.forEach((group, stage) => group.forEach((id, position) => {
    if (!preferred.has(id)) preferred.set(id, { stage, position });
  }));
  const placed: Array<{ action: T; originalStage: number; stage: number; position: number }> = [];
  // The automatic stages are already in dependency order. Preserve constraints
  // between stages while applying the saved position to each surviving action.
  automatic.forEach((group, originalStage) => {
    group.forEach((action, originalPosition) => {
      const saved = preferred.get(action.id);
      let stage = saved?.stage ?? originalStage;
      for (const prior of placed) {
        if (prior.originalStage < originalStage && !canSwapStages([prior.action], [action]))
          stage = Math.max(stage, prior.stage + 1);
      }
      placed.push({ action, originalStage, stage, position: saved?.position ?? originalPosition });
    });
  });
  const groups = new Map<number, typeof placed>();
  for (const item of placed) {
    const group = groups.get(item.stage) ?? [];
    group.push(item);
    groups.set(item.stage, group);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) =>
    group.sort((a, b) => a.position - b.position).map((item) => item.action)
  );
}

export function canSwapStages<T extends DiagramAction>(left: T[], right: T[]): boolean {
  return left.every((a) => right.every((b) => {
    if (!a.action || !b.action) return false;
    const depends = (x: T, y: T) =>
      [...(x.action?.input_step_ids ?? []), ...(x.action?.prerequisite_step_ids ?? []),
       ...(x.action?.allocations ?? []).filter((link) => link.source === "result").map((link) => link.source_id),
       ...(x.action?.mentions ?? []).filter((link) => link.source === "result").map((link) => link.source_id)].includes(y.id);
    if (depends(a, b) || depends(b, a)) return false;
    const ingredients = (x: T) => new Set([
      ...(x.action?.ingredient_ids ?? []),
      ...(x.action?.allocations ?? []).filter((link) => link.source === "ingredient").map((link) => link.source_id),
      ...(x.action?.mentions ?? []).filter((link) => link.source === "ingredient").map((link) => link.source_id),
    ]);
    const allocated = (x: T, id: number) =>
      (x.action?.allocations ?? []).some((link) => link.source === "ingredient" && link.source_id === id);
    const other = ingredients(b);
    return ![...ingredients(a)].some((id) => other.has(id) && !(allocated(a, id) && allocated(b, id)));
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
