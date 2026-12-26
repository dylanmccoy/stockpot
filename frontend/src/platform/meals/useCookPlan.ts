import { pageOf } from "../cooking/cooks";
import { saidOf, stateOf } from "../cooking/planned";
import { question } from "../cooking/presses";
import { useCooking } from "../cooking/useCooking";
import { useGo } from "../pages/address";
import { say } from "../parts/Toast";
import type { Plan } from "./planWords";

const goesOn = (by: string) => say(`Already cooking, started by ${by}`);

/**
 * Cook on Meals: for a plan, or for an idea that is not planned. Then its page opens. A recipe cooks
 * as written, because that is what the week and the ideas judged. Its own page has the choices.
 */
export function useCookPlan() {
  const { start, startPlan, said, presses, sending } = useCooking();
  const go = useGo();
  return {
    /** Cooks a plan as it was planned. */
    cookPlan: async (
      plan: Plan,
      dishTitle?: (dishId: string) => string | undefined,
    ) => {
      const made = await startPlan(plan, dishTitle);
      if (!made) return;
      if (made.startedBy) goesOn(made.startedBy);
      go(
        made.onRecipe
          ? "/recipes/" + plan.recipe_id
          : pageOf({ id: made.cookId }),
        { state: stateOf(plan) },
      );
    },
    cookRecipe: async (recipeId: string) => {
      const made = await start(recipeId, "1");
      if (!made) return;
      if (made.reused) goesOn(made.cook.started_by);
      go("/recipes/" + recipeId);
    },
    /** What the last Cook of this plan or recipe came to, if that is worth saying. */
    wordsOf: (of: Plan | string) => {
      const about = typeof of === "string" ? of : saidOf(of);
      const asked = presses.find(
        ({ kind, recipe }) => kind === "start" && recipe === about,
      );
      const busy = !!asked && sending.includes(asked.name);
      return {
        busy,
        words: said[about] || (asked && !busy ? question(asked) : ""),
      };
    },
  };
}
