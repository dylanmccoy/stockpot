// Thin typed wrapper over the HTTP client for /api/recipes.
//
// Availability and cook are math-DTO screens (R-2): keep their callers behind
// this adapter so a late backend DTO change is a one-file edit here.

import { client } from "./client";
import type {
  AvailabilityReport,
  CookLogRead,
  CookRequest,
  RecipeCreate,
  RecipeComponentPlan,
  RecipeRead,
  RecipeUpdate,
  IngredientSelections,
  ResolvedRecipe,
} from "../types";

export const recipesApi = {
  list: (signal?: AbortSignal) => client.get<RecipeRead[]>("/recipes", signal),
  get: (id: number, signal?: AbortSignal) =>
    client.get<RecipeRead>(`/recipes/${id}`, signal),
  create: (body: RecipeCreate) => client.post<RecipeRead>("/recipes", body),
  update: (id: number, body: RecipeUpdate) =>
    client.put<RecipeRead>(`/recipes/${id}`, body),
  remove: (id: number) => client.del<void>(`/recipes/${id}`),

  availability: (id: number, multiplier: number, signal?: AbortSignal) =>
    client.get<AvailabilityReport>(
      `/recipes/${id}/availability?multiplier=${encodeURIComponent(multiplier)}`,
      signal,
    ),

  resolve: (id: number, selections: IngredientSelections, multiplier = 1) =>
    client.post<ResolvedRecipe>(`/recipes/${id}/resolve`, {
      selections,
      multiplier,
    }),
  selectedAvailability: (
    id: number,
    multiplier: number,
    selections: IngredientSelections,
  ) =>
    client.post<AvailabilityReport>(`/recipes/${id}/availability`, {
      multiplier,
      selections,
    }),

  saveIngredientDefaults: (
    id: number,
    updated_at: string,
    selections: IngredientSelections,
  ) =>
    client.patch<RecipeRead>(`/recipes/${id}/ingredient-defaults`, {
      updated_at,
      selections,
    }),

  cook: (id: number, body: CookRequest) =>
    client.post<CookLogRead>(`/recipes/${id}/cook`, body),

  components: (id: number) =>
    client.get<RecipeComponentPlan>(`/recipes/${id}/components`),

  // Per-recipe cook history lives on `cookLogsApi.byRecipe` (one adapter home
  // per concern — R-2); see `api/cookLogs.ts`.
};
