import type { Summary } from "./useAmounts";

const at = (path: string[], ingredientId: string | null) =>
  JSON.stringify([path, ingredientId]);

/**
 * The words beside each line: “Missing”, “Not sure” or both. `path` holds the IDs of the links that
 * lead to the line, and is empty for the recipe's own. A whole linked recipe has no ingredient.
 */
export function marksOf(summary: Summary | null) {
  const marks = new Map<string, string[]>();
  const add = (word: string, found: Summary["unsure"] | Summary["missing"]) => {
    for (const { lines } of found)
      for (const { path, ingredient_id } of lines) {
        const place = at(path, ingredient_id);
        const words = marks.get(place) ?? [];
        if (!words.includes(word)) marks.set(place, [...words, word]);
      }
  };
  add("Missing", summary?.missing ?? []);
  add("Not sure", summary?.unsure ?? []);
  return (path: string[], ingredientId: string | null) =>
    marks.get(at(path, ingredientId)) ?? [];
}
export type Marks = ReturnType<typeof marksOf>;
