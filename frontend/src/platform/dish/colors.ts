import type { Tone } from "../parts/Card";
import type { DishWords } from "./words";

/** The recipe colors of a Card. Each has a rim, `--color-dish-rim-…`. */
export type DishTone = Exclude<Tone, "plain" | "notice" | "good" | "bad">;

/** The card of each color word. */
export const COLOR_TONES = new Map<string, DishTone>([
  ["white", "blue"],
  ["cream", "sand"],
  ["yellow", "yellow"],
  ["golden", "amber"],
  ["orange", "peach"],
  ["red", "rose"],
  ["pink", "pink"],
  ["purple", "blue"],
  ["green", "green"],
  ["brown", "peach"],
  ["dark_brown", "sand"],
  ["black", "sand"],
]);

/** The card of each fruit, on a sweet dish. */
export const FRUIT_TONES = new Map<string, DishTone>([
  ["apple", "rose"],
  ["banana", "yellow"],
  ["orange", "peach"],
  ["lemon", "yellow"],
  ["lime", "green"],
  ["strawberry", "rose"],
  ["blueberry", "blue"],
  ["raspberry", "pink"],
  ["cherry", "rose"],
  ["peach", "peach"],
  ["pear", "green"],
  ["pineapple", "yellow"],
  ["mango", "amber"],
  ["grapes", "blue"],
  ["coconut", "sand"],
  ["raisins", "sand"],
]);

export const SWEET = [
  ...["pie", "pancakes", "muffins", "cake", "cookies", "bars", "pudding"],
  ...["ice_cream", "porridge"],
];

/** The tone for the Card around a drawing. The rim of its plate or bowl has the same one. */
export function dishTone(words: DishWords | null | undefined): DishTone {
  const fruit =
    words && SWEET.includes(words.dish_type)
      ? words.ingredients.find((word) => FRUIT_TONES.has(word))
      : "";
  return (
    FRUIT_TONES.get(fruit ?? "") ??
    COLOR_TONES.get(words?.color ?? "") ??
    "sand"
  );
}
