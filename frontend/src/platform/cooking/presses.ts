import type { Body } from "../api";
import { cookOf, partOf, type Cook } from "./cooks";

/** A step of the cook that a press is for. */
export type Step = Body<"Move">["step"];
/** A timer to start. Its step is the one that writes the time, also when the cook lacks it. */
export type NewTimer = {
  label: string;
  duration_seconds: number;
  step_id: string;
};
/**
 * A press whose request may not have arrived. It waits in this tab, also after a reload, with the
 * whole request. The same press then sends it again, and the server answers both with one cook.
 */
export type Press = {
  /** Two presses with the same name ask for the same. */
  name: string;
  /**
   * The recipe on whose page it was made, the plan of the week (`saidOf`) or the saved meal
   * (`saidOfMeal`).
   */
  recipe: string;
  kind: "start" | "timer" | "move";
  path: string;
  body: Record<string, unknown> & { operation_id: string };
  /** The timers there were, so that a new one like it settles this. */
  before: string[];
  /** The label of the timer that it starts, if any. */
  timer?: string;
  /** When it was pressed last, by the clock of this device. An older build kept none. */
  pressedAt?: number;
  /** The server has answered it. It goes with the next read, whatever that shows. */
  arrived?: boolean;
};

export const START = "/cook-sessions";
export const urlOf = (cookId: string) =>
  START + "/" + encodeURIComponent(cookId);

/** The planned meal that a press cooks, or undefined. */
export const planOfPress = ({ body }: Pick<Press, "body">) =>
  body.planned_meal_id as string | undefined;

const MEAL = "meal:";
/** Where a press on a saved meal is kept, and what it came to. No recipe has such an ID. */
export const saidOfMeal = (mealId: string) => MEAL + mealId;
/** The same for the cook's own page, which says how it was opened. */
export const saidOfCook = (cookId: string) => "cook:" + cookId;

/**
 * Whether what the household cooks now answers the question that a press left. Someone else may
 * have done the same meanwhile. That settles it too, or the next press would do it twice. A cook
 * without the timer that the press should have started with is of someone else: “no timer”.
 *
 * Cook on a planned meal is settled only by that plan, because the same recipe can be cooked for
 * another one. `planned` is the cook that the plan has by now, empty once the plan is gone, and
 * undefined while it has none.
 *
 * The start of a saved meal is never settled here, because the list names meals without their ID
 * and two can have one name. Only the same press can tell.
 */
export function settled(
  press: Press,
  cooks: Cook[],
  planned?: string,
): boolean | "no timer" {
  const { kind, path, body, before, recipe } = press;
  if (kind === "start") {
    const timer = body.timer as { label: string } | undefined;
    if (planOfPress(press) && planned === undefined) return false;
    const cook = planOfPress(press)
      ? cooks.find(({ id }) => id === planned)
      : cookOf(cooks, recipe);
    // It was cooked, or its plan was removed, and the same press would be refused.
    if (!cook && planOfPress(press)) return true;
    if (!cook || !timer) return !!cook;
    return (
      cook.timers.some(
        ({ id, label }) => label === timer.label && !before.includes(id),
      ) || "no timer"
    );
  }
  const cook = cooks.find(({ id }) => path.startsWith(urlOf(id) + "/"));
  if (!cook) return true;
  if (kind === "timer")
    return cook.timers.some(
      (timer) =>
        !before.includes(timer.id) &&
        timer.label === body.label &&
        timer.duration_seconds === body.duration_seconds,
    );
  // Its page can only press again for the part that it follows, and that can be another one by now.
  const { scope_id, step_id } = body.step as Step;
  const part = cookOf(cooks, recipe) === cook ? partOf(cook, recipe) : null;
  return (
    part?.scope_id !== scope_id ||
    // At the same version nothing was saved yet, and an earlier tap can still move it.
    (part.current_step?.step_id === step_id &&
      cook.version > Number(body.version))
  );
}

/** Whether the timer of a press would have ended by now, so that nobody needs it any more. */
export function timerIsOver({ kind, body, pressedAt }: Press) {
  const timer = (kind === "timer" ? body : body.timer) as
    Pick<NewTimer, "duration_seconds"> | undefined;
  return (
    !!timer &&
    pressedAt !== undefined &&
    Date.now() - pressedAt > timer.duration_seconds * 1000
  );
}

/** What was pressed, for “Press it again to make sure”. */
const PRESSED = { start: "Cook", timer: "the time", move: "the step" };
export const question = ({ kind, timer, arrived, recipe }: Press) =>
  arrived
    ? "Your press arrived, but this page could not load what came of it."
    : `No answer came, so your last press may not have arrived. Press ${
        recipe.startsWith(MEAL)
          ? "“Finish together”"
          : timer
            ? PRESSED.timer
            : PRESSED[kind]
      } again to make sure.`;
