import type { RecipeActionRead } from "../types";

export function foodSources(
  action: RecipeActionRead | null | undefined,
  source: "ingredient" | "result",
): number[] {
  if (!action) return [];
  return [
    ...new Set([
      ...(source === "ingredient"
        ? action.ingredient_ids
        : action.input_step_ids),
      ...(action.allocations ?? [])
        .filter((link) => link.source === source)
        .map((link) => link.source_id),
      ...(action.mentions ?? [])
        .filter((link) => link.source === source)
        .map((link) => link.source_id),
    ]),
  ];
}
