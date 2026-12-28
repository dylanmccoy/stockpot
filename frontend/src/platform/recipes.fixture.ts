import type { Reply } from "./api";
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
  tags: [],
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
  tags: [],
  ...changes,
});

/** The same recipe as `GET /recipe-cards` lists it, which says nothing about its food. */
export const cardOf = ({
  status: _status,
  food_count: _foods,
  missing_count: _lacks,
  unsure_count: _doubts,
  missing: _missing,
  unsure: _unsure,
  ...card
}: ShownRecipe): Reply<"RecipeCard"> => card;
