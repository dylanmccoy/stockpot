import type { Summary } from "./useAmounts";

export const NOT_SURE = "Not sure";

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
  add(NOT_SURE, summary?.unsure ?? []);
  return (path: string[], ingredientId: string | null) =>
    marks.get(at(path, ingredientId)) ?? [];
}
export type Marks = ReturnType<typeof marksOf>;

type Unsure = Summary["unsure"][number];
/** One reason why something says “Not sure”, with what it says it about. */
export type Reason = Unsure["causes"][number] &
  Pick<Unsure, "text" | "remarks">;

/** Why “Not sure” stands beside a line, or a whole linked recipe. The places are those of `marksOf`. */
export function reasonsOf(summary: Summary | null) {
  const reasons = new Map<string, Reason[]>();
  for (const { text, remarks, lines, causes } of summary?.unsure ?? [])
    for (const { path, ingredient_id } of lines) {
      const place = at(path, ingredient_id);
      reasons.set(place, [
        ...(reasons.get(place) ?? []),
        ...causes.map((each) => ({ ...each, text, remarks })),
      ]);
    }
  return (path: string[], ingredientId: string | null) =>
    reasons.get(at(path, ingredientId)) ?? [];
}
export type Reasons = ReturnType<typeof reasonsOf>;
