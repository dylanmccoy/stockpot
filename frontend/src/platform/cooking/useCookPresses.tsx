import { useEffect, useState, type ReactNode } from "react";
import type { Line, Recipe } from "../api";
import type { CookState } from "../recipe/PageBand";
import type { PlanShown } from "../recipe/plan/choices";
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
import { NO_TIMER, useCooking } from "./useCooking";

/** How long Cook waits for the cooking plan before it asks. */
const PLAN_WAIT_MS = 5000;

/**
 * What can be pressed on the page of a recipe: Cook, a step and a time. A time starts the cook too
 * while none runs. Once one runs it only ever goes to that one, or a cook that just ended elsewhere
 * would start anew.
 */
export function useCookPresses({
  recipe,
  here: { cook, part, document, same },
  amounts: { asked, untouched, change, startAt, plan: known },
  plan,
  onOld,
}: {
  recipe: Recipe;
  here: CookHere;
  amounts: Pick<
    AmountsOnPage,
    "asked" | "untouched" | "change" | "startAt" | "plan"
  >;
  /** The cooking plan that the page shows, which a cook uses. */
  plan: PlanShown;
  /** Reads the plan or the recipe again, because it was changed since. */
  onOld: (changed: "plan" | "recipe") => void;
}) {
  const { start, startTimer, move, say, sending, presses, opened } =
    useCooking();
  const servings = recipe.document.servings ?? null;

  // After a reload the page has the servings of a Cook without an answer, so that the same press
  // asks for the same.
  const open = presses.find(
    ({ kind, recipe: of }) => kind === "start" && of === recipe.id,
  );
  const [lost] = useState(open?.body.scale as string | undefined);
  // One that was opened from its plan has the servings of that plan, unless it cooks already. After
  // a reload the answer to that can come later, and the page then follows the cook.
  const [planned] = useState(cook ? null : planFrom(opened, recipe.id)?.scale);
  useEffect(() => {
    if (lost) change(lost);
    else if (planned) startAt(planned);
  }, [lost, planned, change, startAt]);

  async function begin(timer?: NewTimer) {
    const made = await start(recipe.id, asked, { plan, onOld }, timer);
    const cooked = made && partOf(made.cook, recipe.id);
    if (!cooked) return;
    if (!made.reused) return;
    const { scale } = cooked;
    const by = `started by ${made.cook.started_by}`;
    // The servings of the page are not those of another revision.
    if (cooked.revision_id !== recipe.revision_id)
      return say(recipe.id, `Already cooking, ${by}`);
    if (!scale) return say(recipe.id, `Already cooking, ${by}`);
    if (!sameScale(scale, asked)) change(scale);
    say(
      recipe.id,
      `Already cooking for ${servingsText(scale, servings)}, ${by}`,
    );
  }

  // The buttons are there before a slow plan is. A press then waits for it, because it can be for
  // other servings than the page shows. One that does not come is no reason never to cook.
  const [early, setEarly] = useState<{ timer?: NewTimer } | null>(null);
  const [warned, setWarned] = useState(false);
  const press = (timer?: NewTimer) =>
    known.waiting && !warned ? setEarly({ timer }) : void begin(timer);
  useEffect(() => {
    if (!early) return;
    const ask = (why: string) => {
      setEarly(null);
      say(recipe.id, "Nothing started. " + why);
    };
    if (known.waiting) {
      const wait = setTimeout(() => {
        setWarned(true);
        ask(
          `Your cooking plan has not loaded yet. Press Cook again to start for ${servingsText(asked, servings)} anyway.`,
        );
      }, PLAN_WAIT_MS);
      return () => clearTimeout(wait);
    }
    if (untouched && known.cook?.version && !sameScale(known.scale, asked))
      return ask(
        `Your cooking plan is for ${servingsText(known.scale, servings)}. Choose the servings, and press Cook again.`,
      );
    setEarly(null);
    void begin(early.timer);
  }, [early, known.waiting]); // eslint-disable-line react-hooks/exhaustive-deps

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
    starting:
      !!early ||
      presses.some(
        (sent) =>
          sent.kind === "start" &&
          sent.recipe === recipe.id &&
          sending.includes(sent.name),
      ),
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
