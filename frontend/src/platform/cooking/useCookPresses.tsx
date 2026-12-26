import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Line, Recipe } from "../api";
import type { CookState } from "../recipe/PageBand";
import { planShown, type Plan } from "../recipe/plan/choices";
import { sameScale, servingsText } from "../recipe/servings";
import type { Place } from "../recipe/Steps";
import type { StepTime } from "../recipe/stepWords";
import type { AmountsOnPage } from "../recipe/useAmounts";
import { useTurned } from "../useTurned";
import type { StartTimer } from "./CookPanel";
import { partName, partOf, timerName } from "./cooks";
import { planFrom } from "./planned";
import type { NewTimer } from "./presses";
import { TimeButton } from "./TimeButton";
import type { CookHere } from "./useCookHere";
import { NO_TIMER, NOW_SHOWN, useCooking } from "./useCooking";

/** How long Cook waits for the cooking plan. Then the server takes what is saved. */
const PLAN_WAIT_MS = 5000;
/** What was pressed while the cooking plan was on its way. One without a timer is Cook. */
type Early = { of: string; presses: Array<NewTimer | undefined> };

/**
 * What can be pressed on the page of a recipe: Cook, a step and a time. A time starts the cook too
 * while none runs. Once one runs it only ever goes to that one, or a cook that just ended elsewhere
 * would start anew.
 */
export function useCookPresses({
  recipe,
  here: { cook, part, document, same },
  amounts: { asked, untouched, change, startAt, followPlan, plan: known },
  saved,
  onOld,
}: {
  recipe: Recipe;
  here: CookHere;
  amounts: Pick<
    AmountsOnPage,
    "asked" | "untouched" | "change" | "startAt" | "followPlan" | "plan"
  >;
  /** The cooking plan that the page shows, which a cook uses. Null while nobody knows it. */
  saved: Plan | null;
  /** Reads the plan or the recipe again, because it was changed since. */
  onOld: (changed: "plan" | "recipe") => void;
}) {
  const { start, startTimer, move, say, sending, presses, opened } =
    useCooking();
  const servings = recipe.document.servings ?? null;

  // After a reload the page has the servings of a Cook without an answer, so that the same press
  // asks for the same.
  const isStart = (press: (typeof presses)[number]) =>
    press.kind === "start" && press.recipe === recipe.id;
  const open = presses.find(isStart);
  const [lost] = useState(open?.body.scale as string | undefined);
  // One that was opened from its plan has the servings of that plan, unless it cooks already. After
  // a reload the answer to that can come later, and the page then follows the cook.
  const [planned] = useState(cook ? null : planFrom(opened, recipe.id)?.scale);
  useEffect(() => {
    if (lost) change(lost);
    else if (planned) startAt(planned);
  }, [lost, planned, change, startAt]);

  /** `why` it is cooked for these servings, if nobody picked them on the page. */
  async function begin(scale: string, timer?: NewTimer, why = "") {
    const plan = planShown(recipe, saved);
    const made = await start(recipe.id, scale, { plan, onOld }, timer);
    const cooked = made && partOf(made.cook, recipe.id);
    if (!cooked) return;
    if (!made.reused)
      return why
        ? say(
            recipe.id,
            `Cooking for ${servingsText(scale, servings)}, ${why}.`,
          )
        : undefined;
    const theirs = cooked.scale;
    const by = `started by ${made.cook.started_by}`;
    // The servings of the page are not those of another revision.
    if (cooked.revision_id !== recipe.revision_id)
      return say(recipe.id, `Already cooking, ${by}`);
    if (!theirs) return say(recipe.id, `Already cooking, ${by}`);
    if (!sameScale(theirs, scale)) change(theirs);
    say(
      recipe.id,
      `Already cooking for ${servingsText(theirs, servings)}, ${by}`,
    );
  }

  // The buttons are there before a slow plan is. A press then waits for it, and starts the cook by
  // itself: for the servings of the plan, if nobody picked others. A page that is left starts nothing.
  const [early, setEarly] = useState<Early | null>(null);
  const press = (timer?: NewTimer) => {
    // One without an answer goes out as it was, which no plan can change.
    if (!known.waiting || presses.some(isStart))
      return void begin(asked, timer);
    const again = (one?: NewTimer) =>
      one?.step_id === timer?.step_id &&
      one?.duration_seconds === timer?.duration_seconds;
    setEarly((now) =>
      now?.presses.some(again)
        ? now
        : {
            of: now?.of ?? recipe.revision_id,
            presses: [...(now?.presses ?? []), timer],
          },
    );
  };
  /** A cook was started before the plan was there. */
  const [without, setWithout] = useState(false);
  const release = useRef((_late: boolean) => {});
  release.current = (late) => {
    if (!early) return;
    setEarly(null);
    if (early.of !== recipe.revision_id)
      return say(recipe.id, "Nothing started. " + NOW_SHOWN.recipe);
    const missing = late || known.failed;
    setWithout(missing);
    const followed =
      !missing &&
      untouched &&
      !known.cooking &&
      !!known.cook?.version &&
      !sameScale(known.scale, asked);
    if (followed) followPlan();
    // A plan that comes now changes no servings, so a press after a lost answer asks for the same.
    else if (missing) change(asked);
    for (const timer of early.presses)
      void begin(
        followed ? known.scale : asked,
        timer,
        followed
          ? "as in your cooking plan"
          : missing && untouched
            ? "because your cooking plan did not load"
            : "",
      );
  };
  const pressed = !!early;
  useEffect(() => {
    if (!pressed) return;
    if (!known.waiting) return release.current(false);
    const wait = setTimeout(() => release.current(true), PLAN_WAIT_MS);
    return () => clearTimeout(wait);
  }, [pressed, known.waiting]);

  // Linked recipes become parts of the cook that a time starts.
  const links = recipe.document.components?.some((use) => use.recipe_id);
  const name =
    cook && part
      ? cook.parts.length > 1
        ? partName(cook.parts, part)
        : undefined
      : links
        ? recipe.document.title
        : undefined;
  // A time then starts a cook instead of going to one.
  const justEnded = useTurned(cook ? "cooking" : "none");
  const has = ({ id }: Line) =>
    document
      ? document.steps.some((step) => step.id === id)
      : !!part?.done_step_ids.includes(id!) ||
        part?.current_step?.step_id === id;
  const toTimer: StartTimer = (timer, step) =>
    cook && void startTimer(recipe.id, cook.id, timer, step);

  /** Draws a time of a step as a button, unless an archived recipe would refuse it. */
  const time =
    (step: Line) =>
    (written: StepTime, words: string): ReactNode => {
      const details = recipe.step_details?.find(
        ({ step_id }) => step_id === step.id,
      );
      const label = timerName({
        engineering: recipe.document.engineering,
        ...{ stepId: step.id!, words, part: name },
        number: recipe.document.steps.indexOf(step) + 1,
        times: details?.times.length ?? 1,
      });
      return (
        <TimeButton
          time={written}
          words={words}
          onStart={(duration_seconds) => {
            if (!cook && justEnded()) return say(recipe.id, NO_TIMER);
            const timer = { label, duration_seconds, step_id: step.id! };
            if (!cook || !part) return press(timer);
            toTimer(
              timer,
              has(step) ? { scope_id: part.scope_id, step_id: step.id! } : null,
            );
          }}
        />
      );
    };
  const state: CookState = {
    cooking: !!cook,
    scale: cook && same ? (part?.scale ?? null) : null,
    planned:
      without &&
      saved?.version &&
      saved.revision_id === recipe.revision_id &&
      part?.scale &&
      !sameScale(saved.scale, part.scale)
        ? saved.scale
        : null,
    starting:
      pressed ||
      presses.some((sent) => isStart(sent) && sending.includes(sent.name)),
  };
  const place: Place | undefined =
    cook && part
      ? {
          ...{ part, name, has },
          onGo: (step) =>
            void move(recipe.id, cook.id, {
              scope_id: part.scope_id,
              step_id: step.id!,
            }),
        }
      : undefined;
  return {
    state,
    start: () => press(),
    startTimer: toTimer,
    time: recipe.archived && !cook ? undefined : time,
    place,
  };
}
