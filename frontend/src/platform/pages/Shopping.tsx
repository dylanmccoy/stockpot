import { Link, useLocation } from "react-router-dom";
import type { RecipeSummary } from "../api";
import type { GrocerySummary } from "../GroceryDraftPanel";
import { dinnerName } from "../GroceryMeal";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { Card, CardLink } from "../parts/Card";
import { Empty, Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useLinkTo, usePageTitle } from "./address";
import { useLoad } from "./useLoad";

type Listed = GrocerySummary & { recipe_id: string | null };
type Named = { id: string; name: string; made: string };

const when = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** The shopping lists made from recipes and meals, newest first. U14 replaces them with one list. */
export function Shopping() {
  useDeviceTheme();
  usePageTitle("Shopping");
  const { key } = useLocation();
  const { state, data, error, again } = useLoad<Named[]>(
    async (read) => {
      // Only the recipes know the name of a recipe's list. An archived one keeps its lists.
      const [lists, recipes] = await Promise.all([
        read<{ grocery_lists: Listed[] }>("/groceries"),
        read<{ recipes: RecipeSummary[] }>("/recipes?include_archived=true"),
      ]);
      if (!lists || !recipes) return null;
      const titles = new Map(recipes.recipes.map((r) => [r.id, r.title]));
      return lists.grocery_lists.map(({ id, meal, recipe_id, created_at }) => ({
        id,
        name:
          (meal
            ? dinnerName(meal.name, meal.dish_titles)
            : titles.get(recipe_id ?? "")) || "Shopping list",
        made: when.format(new Date(created_at)),
      }));
    },
    { key },
  );
  return (
    <main data-ui>
      <Band title="Shopping" />
      <div className="mx-auto grid max-w-text gap-4 px-4 py-5">
        {state === "loading" && (
          <Loading words="Loading your shopping lists…" />
        )}
        {error && (
          <Failed
            title="Your shopping lists could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {data?.length === 0 && (
          <Empty title="You have no shopping lists yet">
            <p>
              Make one from the totals of a meal, or from the cooking plan of a
              recipe.
            </p>
            <Link to="/meals" className={buttonLook({ look: "main" })}>
              Open Meals
            </Link>
          </Empty>
        )}
        {!!data?.length && (
          <ul className="grid gap-3">
            {data.map((list) => (
              <li key={list.id}>
                <ListCard {...list} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}

function ListCard({ id, name, made }: Named) {
  const link = useLinkTo("/shopping/" + id);
  return (
    <Card opens className="grid gap-1 p-4">
      <h2>
        <CardLink {...link}>{name}</CardLink>
      </h2>
      <p className="text-sm text-quiet">Made {made}</p>
    </Card>
  );
}
