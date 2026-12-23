import type { Contribution, MealDish } from "./mealApi";
import { shareText } from "./MealTotals";

/** The dinner a grocery list was made for, as it was planned then. */
export type GroceryMeal = {
  /** The saved meal it came from, or null for a one-off. */
  id: string | null;
  version: number | null;
  name: string | null;
  multiplier: string;
  /** Only the dishes it included. `position` is where each stood in the plan, from 1. */
  dishes: Array<MealDish & { position: number }>;
  /** Every recipe revision it used, linked recipes too. */
  recipes: Array<{ recipe_id: string; revision_id: string; title: string }>;
};

/** What to call a dinner. A one-off without a name goes by its dishes. */
export const dinnerName = (name: string | null, dishes: string[]) =>
  name || dishes.join(", ");

const titles = (meal: GroceryMeal) =>
  new Map(meal.recipes.map((r) => [r.revision_id, r.title]));

/** What the list calls its dinner. */
export function dinnerOf(meal: GroceryMeal) {
  const title = titles(meal);
  return dinnerName(
    meal.name,
    meal.dishes.map((d) => title.get(d.revision_id) ?? "Recipe"),
  );
}

export function GroceryDishes({ meal }: { meal: GroceryMeal }) {
  const title = titles(meal);
  return (
    <p>
      Planned for{" "}
      {meal.dishes
        .map((d) => `${title.get(d.revision_id) ?? "Recipe"} × ${d.factor}`)
        .join(", ")}{" "}
      · meal × {meal.multiplier}
    </p>
  );
}

/** The dishes that use what one line buys, also those stock covered. */
export function GroceryUses({
  meal,
  food,
  unit,
  uses,
}: {
  meal: GroceryMeal;
  food: string;
  unit: string | null;
  uses: Contribution[];
}) {
  const title = titles(meal);
  const from = (use: Contribution) => {
    const dish = meal.dishes.find((d) => d.id === use.dish_id);
    const name = `dish ${dish?.position}: ${title.get(dish?.revision_id ?? "") ?? "Recipe"}`;
    return use.paths.length
      ? `${name}, for its ${title.get(use.revision_id) ?? "linked recipe"}`
      : name;
  };
  return (
    <>
      <p>Used in</p>
      <ul aria-label={"Dishes using " + food}>
        {uses.map((use, i) => (
          <li key={i}>
            {from(use)} · {shareText(use, unit)}
          </li>
        ))}
      </ul>
    </>
  );
}
