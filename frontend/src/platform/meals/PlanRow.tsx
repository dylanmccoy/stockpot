import { useEffect, useId } from "react";
import { Link } from "react-router-dom";
import { saidOf, stateOf } from "../cooking/planned";
import { pageOf } from "../cooking/cooks";
import { DishDrawing } from "../dish/DishDrawing";
import { Button, buttonLook } from "../parts/Button";
import { Menu, MenuItem } from "../parts/Menu";
import { Problem } from "../parts/Section";
import { useFocusLost } from "../useFocusLost";
import { typedAmount } from "./amounts";
import { daysFrom, WEEK, weekday } from "./days";
import {
  changing,
  newChoice,
  newJob,
  OFFLINE,
  type Choice,
  type Row,
} from "./jobs";
import { usePlans } from "./Plans";
import { planWords, titled, type Lacks, type Plan } from "./planWords";
import { useCookPlan } from "./useCookPlan";
import type { Dishes } from "./useWeek";
import type { WeekShopping } from "./weekShopping";

/** One plan of a day: what it is, what it lacks and what can be done with it. */
export function PlanRow({
  plan,
  undo,
  today,
  beside,
  lacks,
  dishes,
  shopping,
  off,
  onRemove,
  onGone,
}: {
  plan: Plan;
  /** An Undo about it has no answer yet, so nothing can be done with it. */
  undo: Row["undo"];
  today: string;
  /** The plans of the same meal, this one included. */
  beside: Plan[];
  lacks: Lacks | undefined;
  dishes: Dishes;
  shopping: WeekShopping;
  /** Why nothing can be saved or cooked now, for a button. */
  off: { disabled: boolean };
  onRemove: () => void;
  /** Runs once this is gone while it had the focus. */
  onGone: () => void;
}) {
  const { jobs, rooms, ask, setChoice } = usePlans();
  const { cookPlan, wordsOf } = useCookPlan();
  const box = useFocusLost<HTMLLIElement>(onGone);
  const { id, planned_on, slot, status, kind, recipe_id, meal_id } = plan;
  const recipe = dishes.recipe(recipe_id);
  const meal = dishes.meal(meal_id);
  const included = meal?.dishes.filter((dish) => dish.included);
  const drawing = (recipe ?? dishes.recipe(included?.[0]?.recipe_id ?? null))
    ?.drawing;
  const isSoon = planned_on >= today && daysFrom(today, planned_on) < WEEK;
  const servings = recipe?.servings ?? null;
  const isToCook = kind === "cook" && status === "planned";
  const goesOn = status === "cooking" && plan.cook_session_id;
  const cook = wordsOf(plan);
  const list = shopping.stateOf(saidOf(plan));
  const place = beside.indexOf(plan);
  const waits = jobs.some(
    ({ state, steps }) =>
      state !== "refused" &&
      steps.some((step) => step.kind !== "add" && step.plan.id === id),
  );
  const waiting = useId();
  const about = `${plan.title}, ${weekday(planned_on)} ${slot}`;
  // What it lacks as it was before an Undo says nothing about it as it is after.
  const known = isSoon && !undo ? lacks : undefined;
  const words = planWords(plan, {
    lacks: known,
    minutes: recipe?.total_minutes ?? null,
    dishes: meal_id && included ? included.length : null,
  });

  const dish = [
    ...[planned_on, slot, kind, recipe_id, meal_id],
    ...[plan.scale, plan.portions],
  ].join(" ");
  const room = known ? words : (rooms.current.get(dish) ?? words);
  useEffect(() => {
    if (known) rooms.current.set(dish, words);
  }, [rooms, known, dish, words]);

  const start = () =>
    void cookPlan(plan, (dishId) => {
      const dish = meal?.dishes.find((each) => each.id === dishId);
      return (dish?.current ?? dish?.reviewed)?.title;
    });
  const move = (by: 1 | -1) =>
    ask(
      newJob({
        ...{ act: "change", day: planned_on },
        said: `Moved ${plan.title} one place ${by === 1 ? "later" : "earlier"}`,
        steps: [changing(plan, { position: place + by }, place)],
      }),
    );
  const open = (mode: Choice["mode"]) =>
    setChoice(
      newChoice(planned_on, {
        ...{ mode, slot, plan },
        ...(mode === "edit" && {
          kind:
            kind === "leftovers" ? "leftovers" : recipe_id ? "recipe" : "meal",
          pick: {
            ...{ recipe_id, meal_id, title: plan.title, servings },
            from: plan.leftover_of_id ?? undefined,
          },
          amount: typedAmount(plan, servings),
        }),
      }),
    );
  return (
    <li
      ref={box}
      id={"plan-" + id}
      data-turns
      className="grid grid-cols-[1fr_auto] @list-row:grid-cols-[3.25rem_1fr_auto] items-center gap-x-3 md:grid-cols-[4rem_1fr_auto_auto]"
    >
      <div className="@max-list-row:hidden">
        <DishDrawing words={drawing} className="turns w-full" />
      </div>
      <div>
        {slot !== "dinner" && (
          <p className="text-sm font-semibold capitalize">{slot}</p>
        )}
        <p className="text-lg leading-snug font-bold wrap-anywhere">
          <Link
            to={recipe_id ? "/recipes/" + recipe_id : "/meals/" + meal_id}
            state={isToCook && !undo ? stateOf(plan) : undefined}
            className="inline-flex min-h-11 items-center hover:underline"
          >
            {titled(plan)}
          </Link>
        </p>
        {/* What it lacks is known a moment later. It has a line and that room from the start. */}
        <div className="grid min-h-[1lh] text-quiet *:col-start-1 *:row-start-1">
          {undo ? (
            <p id={waiting} role="status">
              {undo.words}
            </p>
          ) : (
            <p>{words}</p>
          )}
          {(undo || room !== words) && (
            // Drawn by the style, because the words can be out of date.
            <p
              aria-hidden="true"
              data-room={room}
              className="invisible before:content-[attr(data-room)]"
            />
          )}
        </div>
      </div>
      {((isToCook && planned_on === today) || goesOn) && (
        <div className="max-md:order-last max-md:col-span-2 @list-row:max-md:col-start-2 max-md:py-1">
          {goesOn ? (
            <Link
              to={pageOf({ id: plan.cook_session_id! })}
              aria-label={"Go on cooking " + about}
              className={buttonLook()}
            >
              Go on cooking
            </Link>
          ) : (
            <Button
              look="main"
              {...off}
              {...(undo && { disabled: true, "aria-describedby": waiting })}
              aria-label={"Cook " + about}
              busy={cook.busy && "Starting…"}
              onClick={start}
            >
              Cook
            </Button>
          )}
        </div>
      )}
      <div className="md:col-start-4">
        <Menu
          trigger={
            <Button
              look="bare"
              icon
              data-menu
              aria-label={"More for " + about}
              disabled={waits || !!undo}
              aria-describedby={undo && waiting}
              focusableWhenDisabled
            >
              …
            </Button>
          }
        >
          {off.disabled && <p className="px-3 py-2 text-sm">{OFFLINE}</p>}
          {isToCook && planned_on !== today && (
            <MenuItem disabled={off.disabled} onClick={start}>
              Cook now
            </MenuItem>
          )}
          <MenuItem onClick={() => open("edit")}>
            Change day, meal or amount
          </MenuItem>
          {place > 0 && (
            <MenuItem disabled={off.disabled} onClick={() => move(-1)}>
              One place earlier
            </MenuItem>
          )}
          {place < beside.length - 1 && (
            <MenuItem disabled={off.disabled} onClick={() => move(1)}>
              One place later
            </MenuItem>
          )}
          {status === "planned" && (
            <MenuItem onClick={() => open("swap")}>Change dish</MenuItem>
          )}
          {isToCook && planned_on >= today && (
            <MenuItem
              disabled={off.disabled || list.busy}
              onClick={() => void shopping.add(plan)}
            >
              Add to shopping list
            </MenuItem>
          )}
          <MenuItem disabled={off.disabled} onClick={onRemove}>
            Remove
          </MenuItem>
        </Menu>
      </div>
      {(cook.words || list.words || list.problem) && (
        <div className="col-span-full grid gap-1 pt-1">
          {cook.words && <Problem>{cook.words}</Problem>}
          {list.words && <p role="status">{list.words}</p>}
          {list.problem && <Problem>{list.problem}</Problem>}
        </div>
      )}
    </li>
  );
}
