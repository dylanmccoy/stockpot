import type { DishWords } from "../dish/words";

const say = (
  dish_type: string,
  color: string,
  ...ingredients: string[]
): DishWords => ({ dish_type, color, ingredients });

/** The eight dishes of the design, in the words a recipe has. */
export const CURRY = say("curry", "orange", "chicken", "herbs", "cream");
export const SPAGHETTI = say("pasta", "yellow", "lemon", "herbs");
export const SOUP = say("soup", "red", "bread", "herbs", "cream");
export const PANCAKES = say("pancakes", "golden", "blueberry", "butter");
export const SALAD = say(
  "salad",
  "green",
  "tomato",
  "cucumber",
  "cheese",
  "olives",
);
export const RISOTTO = say("rice", "cream", "mushroom", "herbs", "peas");
export const CAKE = say("cake", "dark_brown", "raspberry");
export const FRIED_RICE = say("stir_fry", "cream", "egg", "peas", "carrot");
