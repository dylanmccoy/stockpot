import type { Reply } from "../api";

export type Plan = Reply<"PlannedMeal">;
/** The plan that the page of a recipe was opened from. It stays with that address, also after Back or a reload. */
export type OpenedFrom = Pick<Plan, "id" | "scale"> & { recipe_id: string };
export const stateOf = ({ id, recipe_id, scale }: Plan) =>
  recipe_id ? { plan: { id, recipe_id, scale } satisfies OpenedFrom } : null;

/** The plan that Cook on the page of this recipe is for, or null. */
export function planFrom(state: unknown, recipeId: string): OpenedFrom | null {
  const plan = (state as { plan?: OpenedFrom } | null)?.plan;
  return plan?.recipe_id === recipeId ? plan : null;
}

/** Under what name the words about a plan's Cook are kept. Two plans can cook one recipe. */
export const saidOf = ({ id }: Pick<Plan, "id">) => "plan:" + id;
