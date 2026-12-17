import { client } from "./client";
import type { FormatPreferences, RecipeFormat } from "../types";

export const preferencesApi = {
  formats: () => client.get<FormatPreferences>("/preferences/formats"),
  setDefault: (format: RecipeFormat) =>
    client.put<FormatPreferences>("/preferences/formats", {
      default_format: format,
    }),
  setRecipe: (id: number, format: RecipeFormat) =>
    client.put<FormatPreferences>(`/preferences/formats/recipes/${id}`, {
      format,
    }),
  clearRecipe: (id: number) =>
    client.del<FormatPreferences>(`/preferences/formats/recipes/${id}`),
};
