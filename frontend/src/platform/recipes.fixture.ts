import type { ShownRecipe } from "./recipes/words";

/** A recipe as `GET /recipes` lists it. */
export const listed = ({
  document,
  ...recipe
}: {
  id?: string;
  archived?: boolean;
  document: { title?: unknown; outputs?: unknown };
}) => ({
  archived: false,
  ...recipe,
  title: document.title,
  outputs: document.outputs ?? [],
  family_id: recipe.id,
  family_title: document.title,
});

/** A recipe as `GET /recipe-summaries` lists it. Unless told otherwise the household has everything for it. */
export const summarized = (
  recipe: { id?: string; revision_id?: string; document: { title?: unknown } },
  changes: Partial<ShownRecipe> = {},
): ShownRecipe => ({
  id: recipe.id ?? "r1",
  revision_id: recipe.revision_id ?? "rev1",
  title: String(recipe.document.title),
  servings: null,
  total_minutes: null,
  picture: {
    kind: null,
    version: 0,
    updated_at: null,
    photo: null,
    drawing: null,
  },
  drawing: null,
  cooked_count: 0,
  last_cooked_at: null,
  last_rating: null,
  clean_plates_count: 0,
  status: "ready",
  food_count: 1,
  missing_count: 0,
  unsure_count: 0,
  missing: [],
  unsure: [],
  ...changes,
});
