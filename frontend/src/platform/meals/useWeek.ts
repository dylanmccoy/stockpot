import { useMemo, useRef, useState, type RefObject } from "react";
import { RequestError, type Reply } from "../api";
import { useLoad } from "../pages/useLoad";
import { useHere } from "../pages/useOnline";
import { useVisit } from "../pages/visit";
import { useCooking } from "../cooking/useCooking";
import { keepEqual } from "../recipes/useImports";
import type { CardRecipe, ShownRecipe } from "../recipes/words";
import { PartlyRead, useSteadyLoad } from "../recipes/useSteadyLoad";
import { drawInPlace } from "../steadyPage";
import { errorText, usePanelRequest } from "../usePanelRequest";
import { usePoll } from "../usePoll";
import { addDays, AHEAD, WEEK } from "./days";
import { withKnown, withUndo } from "./jobs";
import { usePlans } from "./Plans";
import type { Plan } from "./planWords";

type Range = [first: string, last: string];
type Read = { ranges: Range[]; plans: Plan[] };
const inside = (day: string, [first, last]: Range) =>
  day >= first && day <= last;
const covers = (ranges: Range[], [first, last]: Range) =>
  ranges.some((range) => inside(first, range) && inside(last, range));
const idOf = ({ id }: Plan) => id;

/**
 * The plans of the seven days from `from`, and of two weeks from today for the ideas. It asks at once
 * and then every few seconds while the page is seen, because someone else can plan and cook too. What
 * this tab planned meanwhile stands on top until a read that began later has it.
 */
export function useWeek(
  from: string,
  today: string,
  room: RefObject<HTMLElement | null>,
) {
  const { read } = usePanelRequest();
  const { looks } = useVisit();
  const { settlePlans } = useCooking();
  const { jobs, known, keyOf, readBegins, readEnded } = usePlans();
  const here = useHere();
  const [found, setFound] = useState<Read | null>(null);
  const [problem, setProblem] = useState("");
  const [tries, setTries] = useState(0);
  const newest = useRef(found);

  const ahead: Range = [today, addDays(today, AHEAD)];
  const week: Range = [from, addDays(from, WEEK - 1)];
  const ranges = covers([ahead], week) ? [ahead] : [ahead, week];
  const watch = [...ranges, looks, tries].join(" ");
  usePoll<{ read: Read; turn: number }>({
    watch: here ? watch : null,
    now: true,
    ask: async (signal) => {
      const turn = readBegins();
      const replies = await Promise.all(
        ranges.map(([start_on, end_on]) =>
          read<Reply<"PlannedMeals">>(
            "/planned-meals?" + new URLSearchParams({ start_on, end_on }),
            undefined,
            signal,
          ),
        ),
      );
      const plans = new Map<string, Plan>();
      for (const reply of replies) {
        if (!reply) return null;
        for (const plan of reply.planned_meals) plans.set(plan.id, plan);
      }
      return { read: { ranges, plans: [...plans.values()] }, turn };
    },
    show: ({ read, turn }) => {
      const before = newest.current;
      const plans = keepEqual(before?.plans ?? null, read.plans, idOf);
      const same = before?.ranges.join() === read.ranges.join();
      newest.current =
        before && same && plans === before.plans ? before : { ...read, plans };
      drawInPlace(() => {
        setFound(newest.current);
        setProblem("");
        readEnded(turn, read.plans);
      }, room.current);
      settlePlans(read.plans);
    },
    fail: (e) => drawInPlace(() => setProblem(errorText(e)), room.current),
  });

  return useMemo(() => {
    const plans = withKnown(found?.plans ?? [], known);
    const rows = withUndo(plans, jobs, keyOf);
    const isRead = (range: Range) => !!found && covers(found.ranges, range);
    const of = (range: Range) =>
      isRead(range)
        ? plans.filter(({ planned_on }) => inside(planned_on, range))
        : null;
    const week: Range = [from, addDays(from, WEEK - 1)];
    return {
      /** What the server has. Null until these seven days were read. */
      shown: of(week),
      /** The same, with what an Undo without an answer brings back. */
      rows: isRead(week)
        ? rows.filter(({ plan }) => inside(plan.planned_on, week))
        : null,
      /** From today to as far as “Save for …” looks. */
      ahead: of([today, addDays(today, AHEAD)]),
      problem,
      retry: () => {
        setProblem("");
        setTries((n) => n + 1);
      },
    };
  }, [found, known, jobs, keyOf, from, today, problem]);
}

/** Where one recipe is, also an archived one, which is in no list. The ID is encoded already. */
export const oneSummary = (id: string) => `/recipe-summaries/${id}?scale=1`;

/**
 * Reads each of these. One that was deleted meanwhile leaves with its plans. One that fails hides no
 * other, and what was known of it stays.
 */
async function readAll<T extends { id: string }>(
  ids: string[],
  one: (id: string) => Promise<T | null>,
  before: T[] | null,
): Promise<T[]> {
  const failures: unknown[] = [];
  const found = await Promise.all(
    ids.map((id) =>
      one(encodeURIComponent(id)).catch((e) => {
        if (e instanceof RequestError && e.status === 404) return null;
        failures.push(e);
        return before?.find((each) => each.id === id) ?? null;
      }),
    ),
  );
  const all = found.flatMap((each) => each ?? []);
  if (failures.length) throw new PartlyRead(all, failures[0]);
  return all;
}

/**
 * What the plans say nothing about: the drawing, the minutes and the servings of each recipe, and
 * the dishes of each saved meal. An archived recipe is in no list, so it is read by itself.
 */
export function useDishes(
  plans: Plan[] | null,
  room: RefObject<HTMLElement | null>,
) {
  const { library } = useVisit();
  const here = useHere();
  const list = useSteadyLoad<CardRecipe[]>(
    async (read, shown) => {
      if (!here) return null;
      const found = await read<Reply<"CardList">>("/recipe-cards");
      return found && keepEqual(shown, found.recipes, ({ id }) => id);
    },
    { key: String(here), room, initial: library.current.recipes },
  );
  const mealIds = [
    ...new Set(plans?.flatMap(({ meal_id }) => meal_id ?? [])),
  ].sort();
  const meals = useSteadyLoad<Array<Reply<"OpenedMeal">>>(
    async (read, shown) =>
      here
        ? readAll(
            mealIds,
            (id) => read<Reply<"OpenedMeal">>("/meals/" + id),
            shown,
          )
        : null,
    { key: [here, ...mealIds].join(" "), room },
  );
  const { data: recipes } = list;
  const listed = useMemo(
    () => new Map(recipes?.map((recipe) => [recipe.id, recipe])),
    [recipes],
  );
  const missing = recipes
    ? [
        ...new Set(
          plans?.flatMap(({ recipe_id }) =>
            recipe_id && !listed.has(recipe_id) ? [recipe_id] : [],
          ),
        ),
      ].sort()
    : [];
  const others = useSteadyLoad<ShownRecipe[]>(
    async (read, shown) =>
      here
        ? readAll(missing, (id) => read<ShownRecipe>(oneSummary(id)), shown)
        : null,
    { key: [here, ...missing].join(" "), room },
  );
  const { problem: mealProblem, retry: retryMeals } = meals;
  const { problem: otherProblem, retry: retryOthers } = others;
  return useMemo(
    () => ({
      /** Why something that a plan shows could not be read. */
      problem: mealProblem || otherProblem,
      retry: () => {
        if (mealProblem) void retryMeals();
        if (otherProblem) void retryOthers();
      },
      /** Every recipe that can be planned. Null until they are known. */
      list: recipes,
      listProblem: list.problem,
      retryList: list.retry,
      recipe: (id: string | null) =>
        id === null
          ? undefined
          : (listed.get(id) ?? others.data?.find((each) => each.id === id)),
      meal: (id: string | null) => meals.data?.find((each) => each.id === id),
    }),
    [
      recipes,
      list.problem,
      list.retry,
      listed,
      others.data,
      meals.data,
      mealProblem,
      otherProblem,
      retryMeals,
      retryOthers,
    ],
  );
}
export type Dishes = ReturnType<typeof useDishes>;

/** When the household eats, such as "18:30", or null while nobody knows. */
export function useDinnerTime() {
  const { data } = useLoad((read) =>
    read<Reply<"HouseholdSettings">>("/preferences/household"),
  );
  return data?.dinner_at ?? null;
}
