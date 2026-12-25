import { useEffect, useRef, useState } from "react";
import type { Reply } from "../api";
import { leftOut } from "../recipe/shoppingWords";
import { scaleOf } from "../shopping/AddToList";
import { useShoppingList } from "../shopping/ShoppingList";
import type { Dish } from "../shopping/waiting";
import { errorText, usePanelRequest } from "../usePanelRequest";
import type { ShownRecipe } from "../recipes/words";
import { saidOf } from "../cooking/planned";
import { say } from "../parts/Toast";
import { tabToken } from "../signIn";
import type { Lacks, Plan } from "./planWords";
import { oneSummary } from "./useWeek";

/** The server takes no more in one request. */
const MOST = 50;
type Meal = Reply<"OpenedMeal">;

const isToBuy = ({ kind, status }: Plan) =>
  kind === "cook" && status === "planned";
/** The plans that the shopping list can take, and those that nobody could work out. */
export function toBuy(week: Plan[], lacks: Map<string, Lacks>) {
  const isOut = (plan: Plan) =>
    plan.archived || lacks.get(plan.id)?.status === "not_worked_out";
  const plans = week.filter(isToBuy);
  return {
    plans: plans.filter((plan) => !isOut(plan)),
    out: plans.filter(isOut),
  };
}

/**
 * Every dish that these plans cook, at the meal’s multiplier times its own times that of the plan. For
 * `only` one plan it has every other use of the same recipes too: the list keeps one amount for each
 * recipe, and adding sets it.
 */
export function dishesOf(
  plans: Plan[],
  {
    recipe,
    meal,
  }: {
    recipe: (id: string) => ShownRecipe;
    meal: (id: string) => Meal | undefined;
  },
  only?: Plan,
): Dish[] {
  const left = (id: string) => leftOut(recipe(id));
  const of = (plan: Plan): Dish[] => {
    const scale = plan.scale ?? "1";
    if (plan.recipe_id)
      return [
        {
          title: plan.title,
          left: left(plan.recipe_id),
          sent: {
            ...{ recipe_id: plan.recipe_id, scale: scaleOf(scale) },
            ...{ selections: {}, component_choices: [] },
          },
        },
      ];
    const saved = meal(plan.meal_id!);
    return (saved?.dishes ?? [])
      .filter(({ included }) => included)
      .map((dish) => ({
        title: (dish.current ?? dish.reviewed)?.title ?? plan.title,
        left: left(dish.recipe_id),
        sent: {
          recipe_id: dish.recipe_id,
          scale: scaleOf(saved!.multiplier, dish.factor, scale),
          selections: dish.selections,
          component_choices: dish.component_choices,
        } as Dish["sent"],
      }));
  };
  if (!only) return plans.flatMap(of);
  const own = of(only);
  const wanted = new Set(own.map(({ sent }) => sent.recipe_id));
  return [
    ...own,
    ...plans
      .filter(({ id }) => id !== only.id)
      .flatMap(of)
      .filter(({ sent }) => wanted.has(sent.recipe_id)),
  ];
}

export const WHOLE_WEEK = "week";

/** Puts what the seven days lack on the shopping list, or what one plan lacks, with one press. */
export function useWeekShopping(
  /** The plans that `toBuy` found in the seven days. */
  plans: Plan[],
  /** Those of the week on screen, which go along with one of them that is later than seven days. */
  seen: Plan[],
) {
  const { read } = usePanelRequest();
  const { waiting, addRecipes } = useShoppingList();
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState<{ about: string; words: string }>();
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const add = async (only?: Plan) => {
    const about = only ? saidOf(only) : WHOLE_WEEK;
    if (busy) return;
    // Once this page was left, a message has to say it.
    const refuse = (words: string) => {
      if (here.current) setProblem({ about, words });
      return here.current;
    };
    const token = tabToken();
    const left = () => {
      if (!here.current && token === tabToken())
        say(
          "Nothing was added to the shopping list, because Meals was left before it was ready.",
        );
    };
    setProblem(undefined);
    setBusy(about);
    try {
      const isLater = only && !plans.some(({ id }) => id === only.id);
      const others = isLater ? [...plans, ...seen] : plans;
      const around = [
        ...new Map(others.map((plan) => [plan.id, plan])).values(),
      ];
      const wanted = only ? [...around, only] : around;
      const ids = [...new Set(wanted.flatMap(({ meal_id }) => meal_id ?? []))];
      // As they are saved now, not as this page read them before.
      const meals = await Promise.all(
        ids.map((id) => read<Meal>("/meals/" + encodeURIComponent(id))),
      );
      const all = await read<Reply<"SummaryList">>("/recipe-summaries");
      if (!all || meals.some((meal) => !meal)) return left();
      // They have the words that nobody could read, and the message has to name them all.
      const recipes = new Map<string, ShownRecipe>(
        all.recipes.map((each) => [each.id, each]),
      );
      const cooked = [
        ...wanted.flatMap(({ recipe_id }) => recipe_id ?? []),
        ...meals.flatMap((meal) =>
          meal!.dishes.flatMap(({ included, recipe_id }) =>
            included ? [recipe_id] : [],
          ),
        ),
      ];
      for (const id of new Set(cooked)) {
        if (recipes.has(id)) continue;
        const one = await read<ShownRecipe>(oneSummary(encodeURIComponent(id)));
        if (!one) return left();
        recipes.set(id, one);
      }
      const dishes = dishesOf(
        around,
        {
          recipe: (id) => recipes.get(id)!,
          meal: (id) => meals.find((meal) => meal!.id === id)!,
        },
        only,
      );
      if (dishes.length > MOST) {
        refuse(
          `This is ${dishes.length} dishes, and at most ${MOST} can be added at once. Add them one by one from “…”.`,
        );
        return;
      }
      if (dishes.length)
        addRecipes(about, dishes, (why) => refuse(why) !== false);
    } catch (e) {
      refuse("Nothing was added. " + errorText(e));
    } finally {
      setBusy("");
    }
  };
  return {
    add,
    /** What an add is doing, or why it did not work. */
    stateOf: (about: string) => {
      const asked = waiting.find(
        (each) => each.kind === "recipes" && each.about === about,
      );
      return {
        busy: busy === about || !!asked,
        words:
          asked?.state === "unanswered"
            ? "Not saved yet. It is sent again by itself."
            : asked || busy === about
              ? "Adding to the shopping list…"
              : "",
        problem: problem?.about === about ? problem.words : "",
      };
    },
  };
}
export type WeekShopping = ReturnType<typeof useWeekShopping>;
