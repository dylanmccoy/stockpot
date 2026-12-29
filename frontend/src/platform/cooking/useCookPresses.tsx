import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Line, Recipe } from "../api";
import type { CookState } from "../recipe/PageBand";
import { planShown, type Plan } from "../recipe/plan/choices";
import { besideSaved } from "../recipe/plan/cookBeside";
import { sameScale, servingsText } from "../recipe/servings";
import type { Place } from "../recipe/Steps";
import type { StepTime } from "../recipe/stepWords";
import type { AmountsOnPage } from "../recipe/useAmounts";
import { keepPressed } from "../steadyPage";
import { useTurned } from "../useTurned";
import type { StartTimer } from "./CookPanel";
import { partName, partOf, timerName } from "./cooks";
import { planFrom } from "./planned";
import type { NewTimer, Step } from "./presses";
import { TimeButton } from "./TimeButton";
import type { CookHere } from "./useCookHere";
import { noteOf, stepsBefore, withTap } from "./tappedStep";
import { NO_TIMER, NOW_SHOWN, useCooking } from "./useCooking";

/** How long Cook waits for the cooking plan. Then the server takes what is saved. */
const PLAN_WAIT_MS = 5000;
/** What was pressed while the cooking plan was on its way. One without a timer is Cook. */
type Early = { of: string; presses: Array<NewTimer | undefined> };
/** A cook that this page started while its cooking plan was not there, or had only just come. */
type Begun = {
  scale: string;
  /** Why it is for these servings. Empty if somebody picked them. */
  why: string;
  noPlan: boolean;
  /** Its ID, once the page has seen it. */
  cook?: string;
};
const AS_PLANNED = "as in your cooking plan";
const NOT_LOADED = "because your cooking plan did not load";

/**
 * What can be pressed on the page of a recipe: Cook, a step and a time. A time starts the cook too
 * while none runs. Once one runs it only ever goes to that one, or a cook that just ended elsewhere
 * would start anew.
 */
export function useCookPresses({
  recipe,
  here: { cook, part, document, same, view, unread },
  amounts: {
    asked,
    shown,
    untouched,
    change,
    startAt,
    followPlan,
    plan: known,
  },
  saved,
  onOld,
}: {
  recipe: Recipe;
  here: CookHere;
  amounts: Pick<
    AmountsOnPage,
    | "asked"
    | "shown"
    | "untouched"
    | "change"
    | "startAt"
    | "followPlan"
    | "plan"
  >;
  /** The cooking plan that the page shows, which a cook uses. Null while nobody knows it. */
  saved: Plan | null;
  /** Reads the plan or the recipe again, because it was changed since. */
  onOld: (changed: "plan" | "recipe") => void;
}) {
  const {
    start,
    startTimer,
    move,
    say,
    sending,
    presses,
    opened,
    taps,
    said,
    saidAt,
  } = useCooking();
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

  /** `quiet` is for a press beside one that says it all. */
  async function begin(scale: string, timer?: NewTimer, quiet = false) {
    const plan = planShown(recipe, saved);
    const onRefused = () => !quiet && setBegun(null);
    const page = { plan, onOld, onRefused };
    const made = await start(recipe.id, scale, page, timer);
    const cooked = made && partOf(made.cook, recipe.id);
    if (!cooked || !made.reused || quiet) return;
    setBegun(null);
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

  const [begun, setBegun] = useState<Begun | null>(null);
  // It is about that one cook, also when its answer was lost and a later read finds it.
  if (begun && cook && begun.cook !== cook.id)
    setBegun(begun.cook ? null : { ...begun, cook: cook.id });
  else if (begun?.cook && !cook) setBegun(null);

  // The buttons are there before a slow plan is. A press then waits for it, and starts the cook by
  // itself: for the servings of the plan, if nobody picked others. A page that is left starts nothing.
  const [early, setEarly] = useState<Early | null>(null);
  const press = (timer?: NewTimer) => {
    const noPlan = known.waiting || known.failed;
    // One without an answer goes out as it was, which no plan can change.
    const again = presses.some(isStart);
    if (!known.waiting || again) {
      setBegun((now) =>
        again && now
          ? now
          : noPlan
            ? { scale: asked, why: untouched ? NOT_LOADED : "", noPlan }
            : null,
      );
      return void begin(asked, timer);
    }
    const twice = (one?: NewTimer) =>
      one?.step_id === timer?.step_id &&
      one?.duration_seconds === timer?.duration_seconds;
    setEarly((now) =>
      now?.presses.some(twice)
        ? now
        : {
            of: now?.of ?? recipe.revision_id,
            presses: [...(now?.presses ?? []), timer],
          },
    );
  };
  const release = useRef((_late: boolean) => {});
  release.current = (late) => {
    if (!early) return;
    setEarly(null);
    if (early.of !== recipe.revision_id)
      return say(recipe.id, "Nothing started. " + NOW_SHOWN.recipe);
    const noPlan = late || known.failed;
    const followed =
      !noPlan &&
      untouched &&
      !known.cooking &&
      !!known.cook?.version &&
      !sameScale(known.scale, asked);
    const scale = followed ? known.scale : asked;
    if (followed) followPlan();
    // A plan that comes now changes no servings, so a press after a lost answer asks for the same.
    else if (noPlan) change(asked);
    const why = followed ? AS_PLANNED : noPlan && untouched ? NOT_LOADED : "";
    setBegun({ scale, why, noPlan });
    void (async () => {
      const [first, ...rest] = early.presses;
      await begin(scale, first);
      for (const timer of rest) await begin(scale, timer, true);
    })();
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
  const tap = part
    ? taps.find(
        ({ cookId, step }) =>
          cookId === cook?.id && step.scope_id === part.scope_id,
      )
    : undefined;
  /** The steps that are done before this one, as far as this page knows. */
  const before = ({ scope_id, step_id }: Step) => {
    const known =
      scope_id === part?.scope_id ? stepsBefore(document, step_id) : null;
    if (known) return known;
    // Everything before the current step is done, and the server names it in order.
    const own = cook?.parts.find((each) => each.scope_id === scope_id);
    if (!own) return null;
    const { current_step: now, done_step_ids: done } = own;
    const sure = done.slice(0, now ? now.step_number - 1 : done.length);
    if (now?.step_id === step_id) return sure;
    return sure.includes(step_id) ? sure.slice(0, sure.indexOf(step_id)) : null;
  };
  const toTimer =
    (inList: boolean): StartTimer =>
    (timer, step) =>
      cook &&
      void startTimer(
        ...([recipe.id, cook.id, timer, step] as const),
        ...([step && before(step), inList] as const),
      );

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
            toTimer(true)(
              timer,
              has(step) ? { scope_id: part.scope_id, step_id: step.id! } : null,
            );
          }}
        />
      );
    };
  const beside = useMemo(() => besideSaved(saved, view), [saved, view]);
  const state: CookState = {
    ...{ cooking: !!cook, unread, beside },
    scale: cook && same ? (part?.scale ?? null) : null,
    planned:
      begun?.noPlan &&
      saved?.version &&
      saved.revision_id === recipe.revision_id &&
      part?.scale &&
      !sameScale(saved.scale, part.scale)
        ? saved.scale
        : null,
    why:
      begun?.why && part?.scale && sameScale(begun.scale, part.scale)
        ? `Cooking for ${servingsText(begun.scale, servings)}, ${begun.why}.`
        : null,
    starting:
      pressed ||
      presses.some((sent) => isStart(sent) && sending.includes(sent.name)),
  };
  const tapped = useMemo(
    () => cook && withTap(cook, tap, { recipe, document, shown, same }),
    [cook, tap, recipe, document, shown, same],
  );
  const current = part?.current_step?.step_id;
  const place: Place | undefined =
    cook && part
      ? {
          part: partOf(tapped!, recipe.id)!,
          ...{ name, has },
          onGo: ({ id }) => {
            const asks = presses.some(
              ({ kind, recipe: of, body }) =>
                kind === "move" &&
                of === recipe.id &&
                (body.step as Step).step_id === id,
            );
            if (id === current && !tap?.ahead && !asks) return;
            keepPressed();
            const step = { scope_id: part.scope_id, step_id: id! };
            move(recipe.id, cook.id, step, before(step));
          },
        }
      : undefined;
  return {
    state,
    start: () => press(),
    /** For the times in the card. */
    startTimer: toTimer(false),
    time: recipe.archived && !cook ? undefined : time,
    place,
    /** The cook at the step that was tapped last. */
    cook: tapped,
    note: noteOf({
      ...{ tap, current, presses },
      ...{ said: said[recipe.id], saidAt: saidAt[recipe.id] },
    }),
  };
}
