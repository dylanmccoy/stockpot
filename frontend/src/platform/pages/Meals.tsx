import { useEffect, useMemo, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { dayOf, daysOn, isWeek, useMinute } from "../meals/days";
import { Ideas } from "../meals/Ideas";
import { headingOf, usePlans } from "../meals/Plans";
import { PlanSheet } from "../meals/PlanSheet";
import type { Plan } from "../meals/planWords";
import { UnsavedMeals } from "../meals/UnsavedMeals";
import { useIdeas } from "../meals/useIdeas";
import { useDinnerTime, useDishes, useWeek } from "../meals/useWeek";
import { menuOf, Week } from "../meals/Week";
import { toBuy, useWeekShopping } from "../meals/weekShopping";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { useShoppingList } from "../shopping/ShoppingList";
import { useOffers } from "../shopping/useOffers";
import { usePageTitle } from "./address";

/** What of a plan decides what it lacks. */
const readFor = ({ id, version, status, archived }: Plan) =>
  [id, version, status, archived].join();

/** What to cook tonight, and what is planned for the days after it. */
export function Meals() {
  useDeviceTheme();
  usePageTitle("Meals");
  const room = useRef<HTMLDivElement>(null);
  const now = useMinute();
  const today = dayOf(now);
  const asked = useSearchParams()[0].get("from");
  const from = isWeek(asked) ? asked : today;

  const { follow } = usePlans();
  useEffect(() => follow(room), [follow]);
  const week = useWeek(from, today, room);
  const { shown, rows, ahead } = week;
  const drawn = useMemo(
    () => rows && [...(shown ?? []), ...rows.map(({ plan }) => plan)],
    [shown, rows],
  );
  const dishes = useDishes(drawn, room);
  const ideas = useIdeas(today, room);
  const dinnerAt = useDinnerTime();

  const soon = useMemo(() => {
    const days = new Set(daysOn(today));
    return ahead?.filter(({ planned_on }) => days.has(planned_on)) ?? null;
  }, [ahead, today]);
  const { items, bought, problem: listProblem } = useShoppingList();
  const offers = useOffers({
    visit: "meals",
    changed: [
      today,
      ...(soon ?? []).map(readFor),
      ...(items ?? []).map(({ id, food }) => id + food?.id),
      ...bought.map(({ id }) => id),
    ].join(" "),
    wait: !soon || (!items && !listProblem),
    room,
  });
  const { data: offered, error: offersError, of } = offers;
  // Only what was worked out for a plan as it is now, or it could promise food for another amount.
  const lacks = useMemo(() => {
    const read = new Set(of.split(" "));
    const now = new Set(
      soon?.filter((plan) => read.has(readFor(plan))).map(({ id }) => id),
    );
    return new Map(
      (offersError ? [] : (offered?.week ?? []))
        .filter(({ planned_meal_id }) => now.has(planned_meal_id))
        .map((each) => [each.planned_meal_id, each]),
    );
  }, [offered, offersError, of, soon]);
  // What the list leaves out goes by the last answer, also while no words about food can show. One
  // plan that nobody can work out would have the whole week refused.
  const answered = useMemo(
    () => new Map(offered?.week.map((each) => [each.planned_meal_id, each])),
    [offered],
  );
  const { plans: buying, out } = toBuy(soon ?? [], answered);
  const seen = shown?.filter(({ planned_on }) => planned_on >= today) ?? [];
  const back = (rows ?? []).flatMap(({ plan, undo }) =>
    undo && !undo.leaves && plan.planned_on >= today ? [plan] : [],
  );
  const canShopSoon = !!toBuy(back, answered).plans.length;
  const shopping = useWeekShopping(buying, toBuy(seen, answered).plans);
  const everyPlan = useMemo(() => {
    const plans = [...(shown ?? []), ...(ahead ?? [])];
    return [...new Map(plans.map((plan) => [plan.id, plan])).values()];
  }, [shown, ahead]);

  const none = ideas.ideas?.length === 0;
  return (
    <main data-ui>
      <Ideas
        found={ideas}
        {...{ now, today, dinnerAt }}
        plans={ahead}
        plansFailed={!!week.problem}
      />
      <div ref={room} />
      <div className="mx-auto grid max-w-list gap-5 px-4 py-5">
        <Week
          {...{ from, today, lacks, dishes, shopping, out }}
          plans={shown}
          rows={rows}
          problem={week.problem}
          onRetry={week.retry}
          canShop={!!buying.length || (canShopSoon && "soon")}
        />
        {none && (
          <p className="text-quiet">
            There are no ideas for tonight. They come from your recipes that
            were not cooked, planned or turned down lately.
          </p>
        )}
        <UnsavedMeals />
        <Link
          to="/meals/saved"
          className="inline-flex min-h-11 items-center justify-self-start font-semibold underline underline-offset-4"
        >
          Saved meals
        </Link>
      </div>
      <PlanSheet
        {...{ dishes, today }}
        plans={everyPlan}
        returnTo={({ plan, day }) =>
          (plan && menuOf(plan)) ??
          headingOf(day)
            ?.closest("li")
            ?.querySelector<HTMLElement>("[data-add]") ??
          headingOf(day)
        }
      />
    </main>
  );
}
