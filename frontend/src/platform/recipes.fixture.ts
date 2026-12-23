import type { Recipe } from "./api";

/** A recipe as `GET /recipes` lists it. */
export const listed = ({ document, ...recipe }: Partial<Recipe>) => ({
  archived: false,
  ...recipe,
  title: document?.title,
  outputs: document?.outputs ?? [],
  family_id: recipe.id,
  family_title: document?.title,
});
