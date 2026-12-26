import { INGREDIENTS, type DishWords } from "../../dish/words";
import type { Picture } from "./DishPicture";

/** The most ingredients that a drawing can have. The server refuses more. */
export const MOST = 6;

/** A word of a drawing as a cook reads it, such as “Stir fry”. */
export const readable = (word: string) =>
  word[0].toUpperCase() + word.slice(1).replace(/_/g, " ");

// Each group by its first word, so a new one in the list joins the group it stands in.
const GROUPS: Array<[title: string, first: string]> = [
  ["Protein", "beef"],
  ["Vegetables", "tomato"],
  ["Grains and dairy", "rice"],
  ["Fruit", "apple"],
  ["Toppings", "herbs"],
];
export const INGREDIENT_GROUPS = GROUPS.map(([title, first], i) => ({
  title,
  words: INGREDIENTS.slice(
    INGREDIENTS.indexOf(first),
    i + 1 < GROUPS.length ? INGREDIENTS.indexOf(GROUPS[i + 1][1]) : undefined,
  ),
}));

export const sameDrawing = (one: DishWords, other: DishWords | null) =>
  !!other &&
  one.dish_type === other.dish_type &&
  one.color === other.color &&
  one.ingredients.join() === other.ingredients.join();

/** The picture that a recipe has now, with the drawing that shows without a photo. */
export type Now = { picture: Picture; drawing: DishWords | null };

/** What picking a drawing starts with. */
export const startOf = ({ drawing }: Now): DishWords =>
  drawing ?? { dish_type: "plate", color: "golden", ingredients: [] };

/** Which picture it is, in words. */
export const nowWords = (picture: Picture) =>
  picture.kind === "photo"
    ? "The photo of this recipe."
    : picture.kind === "drawing"
      ? "A drawing that was picked for this recipe."
      : "A drawing that the app makes from the recipe.";
