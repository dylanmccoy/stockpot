import { useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { dishTone } from "../dish/colors";
import { DishDrawing } from "../dish/DishDrawing";
import { useOnline } from "../pages/useOnline";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Tick } from "../parts/Checkbox";
import { Problem } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { useTurned } from "../useTurned";
import { firstFree, nearDay } from "./days";
import { adding, newJob, whenText, type Choice } from "./jobs";
import { usePlans } from "./Plans";
import type { Plan } from "./planWords";
import { startBy } from "./startBy";
import { useCookPlan } from "./useCookPlan";
import type { Idea, useIdeas } from "./useIdeas";
import { useTurning } from "./useTurning";

export const OFFLINE = "You are offline, so this waits for a connection.";
const NOT_YET = "Not saved yet";

/** What to cook tonight: one idea at a time, with the others below it. */
export function Ideas({
  found: { ideas, problem, retry },
  now,
  today,
  dinnerAt,
  plans,
  plansFailed,
}: {
  found: ReturnType<typeof useIdeas>;
  now: Date;
  today: string;
  /** When the household eats, or null while nobody knows. */
  dinnerAt: string | null;
  /** The plans from today on. Null until they are known. */
  plans: Plan[] | null;
  plansFailed: boolean;
}) {
  const turning = useTurning(ideas?.map(({ recipe }) => recipe.id) ?? []);
  const { index, several, turns, stopped, running, show, go } = turning;
  /** Read out after a press of the cook. A turn by itself says nothing. */
  const [told, setTold] = useState("");
  const tell = (id: string) =>
    setTold(ideas?.find(({ recipe }) => recipe.id === id)?.recipe.title ?? "");
  const card = useId();
  const online = useOnline();
  if (ideas && !ideas.length) return <Heading />;
  const arrow = (by: 1 | -1) => (
    <Button
      look="turn"
      icon
      aria-label={by === 1 ? "Next idea" : "Previous idea"}
      aria-controls={card}
      className="my-auto h-24 max-md:hidden"
      onClick={() => tell(go(by))}
    >
      <svg
        viewBox="0 0 20 20"
        aria-hidden="true"
        className="size-6"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={by === 1 ? "M7 3l7 7-7 7" : "M13 3l-7 7 7 7"} />
      </svg>
    </Button>
  );
  return (
    <Heading
      side={
        turns && (
          <Button look="bare" {...turning.pause}>
            {stopped ? "Play" : "Pause"}
          </Button>
        )
      }
    >
      {!ideas && problem ? (
        <div className="min-h-96">
          <Failed
            title="The ideas for tonight could not load."
            onRetry={() => void retry()}
          >
            <p>{problem}</p>
          </Failed>
        </div>
      ) : !ideas ? (
        <Card className="min-h-120 p-5 md:min-h-96">
          {online ? (
            <Loading words="Looking for ideas for tonight…" />
          ) : (
            <p>The ideas for tonight show here once the connection is back.</p>
          )}
        </Card>
      ) : (
        <section
          aria-label="Ideas for tonight"
          onFocus={turning.stop}
          className="grid gap-4"
        >
          <p role="status" className="sr-only">
            {told}
          </p>
          <div className="flex gap-3" {...turning.hover}>
            {several && arrow(-1)}
            <div
              id={card}
              // A finger that goes up or down still scrolls the page.
              className="grid min-w-0 flex-1 touch-pan-y"
              {...turning.press(tell)}
            >
              {/* All of them lie on each other, so the card is as high as the highest one. */}
              {ideas.map((idea, i) => (
                <div
                  key={idea.recipe.id}
                  className={
                    "col-start-1 row-start-1 grid " +
                    (i === index ? "" : "invisible")
                  }
                >
                  <IdeaCard
                    {...{ idea, now, today, dinnerAt, plans, plansFailed }}
                    isTooSoon={turning.isTooSoon}
                  />
                </div>
              ))}
            </div>
            {several && arrow(1)}
          </div>
          {several && (
            <ul
              aria-label="All ideas"
              className="flex justify-center md:gap-5"
              {...turning.hover}
            >
              {ideas.map(({ recipe }, i) => (
                <li key={recipe.id} className="w-1/5 md:w-auto">
                  <button
                    type="button"
                    aria-label={recipe.title}
                    aria-current={i === index ? "true" : undefined}
                    aria-controls={card}
                    onClick={() => {
                      show(recipe.id);
                      tell(recipe.id);
                    }}
                    className="grid min-h-11 w-full grid-cols-1 justify-items-center gap-1 rounded-lg p-1 md:min-w-11"
                  >
                    <span className="flex h-14 max-w-full items-center justify-center">
                      <DishDrawing
                        words={recipe.drawing}
                        className={
                          "max-w-full " + (i === index ? "w-14" : "w-11")
                        }
                      />
                    </span>
                    <span
                      aria-hidden="true"
                      className="block h-1 w-11 max-w-full overflow-hidden rounded-round bg-shade"
                    >
                      {i === index && (
                        <span
                          key={turning.turn}
                          className={
                            "block h-full bg-ink " +
                            (running
                              ? "origin-left motion-safe:animate-turn"
                              : "")
                          }
                        />
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {problem && (
            <p className="flex flex-wrap items-center gap-x-3 text-sm">
              These may not be the latest ideas.
              <Button look="inline" onClick={() => void retry()}>
                Try again
              </Button>
            </p>
          )}
        </section>
      )}
    </Heading>
  );
}

function Heading({
  side,
  children,
}: {
  side?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="border-b border-line bg-band">
      <div className="mx-auto grid max-w-page gap-3 px-4 py-4 md:px-6">
        <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2">
          <h1 className="text-lead leading-title font-heavy tracking-title text-balance">
            What’s for dinner?
          </h1>
          {side}
        </div>
        {children}
      </div>
    </header>
  );
}

function IdeaCard({
  idea: { label, reasons, recipe },
  now,
  today,
  dinnerAt,
  plans,
  plansFailed,
  isTooSoon,
}: {
  idea: Idea;
  now: Date;
  today: string;
  dinnerAt: string | null;
  plans: Plan[] | null;
  plansFailed: boolean;
  isTooSoon: () => boolean;
}) {
  const offline = !useOnline();
  const why = useId();
  const { jobs, saved, ask, setChoice } = usePlans();
  const { cookPlan, cookRecipe, wordsOf } = useCookPlan();
  const { id, title, drawing, total_minutes } = recipe;
  const begin = startBy(total_minutes, dinnerAt, now);
  const time = useRef(begin);
  if (begin) time.current = begin;

  const tonight = plans?.find(
    (plan) =>
      plan.planned_on === today &&
      plan.slot === "dinner" &&
      plan.kind === "cook" &&
      plan.status === "planned" &&
      plan.recipe_id === id,
  );
  const cook = wordsOf(tonight ?? id);

  const job = jobs.find(
    ({ act, steps: [step], state }) =>
      act === "save" &&
      state !== "refused" &&
      step?.kind === "add" &&
      step.body.recipe_id === id,
  );
  const plan = plans?.find((each) => each.id === saved[id]);
  const taken = new Set([
    ...(plans ?? [])
      .filter(({ slot }) => slot === "dinner")
      .map(({ planned_on }) => planned_on),
    ...jobs.flatMap(({ steps, state }) =>
      steps.flatMap((step) =>
        state !== "refused" &&
        step.kind === "add" &&
        step.body.slot === "dinner"
          ? [step.body.planned_on]
          : [],
      ),
    ),
  ]);
  const day = plans && firstFree(today, taken);
  const movedOn = useTurned(day ?? "", !plans || !!plan || !!job);
  const save = () => {
    if (isTooSoon() || movedOn()) return;
    const pick = {
      ...{ recipe_id: id, meal_id: null, title },
      servings: recipe.servings,
    };
    if (!day) {
      const servings = recipe.servings ? String(recipe.servings) : "1";
      const choice: Choice = {
        ...{ id: crypto.randomUUID(), mode: "add", plan: null, pick },
        ...{ day: today, slot: "dinner", kind: "recipe", amount: servings },
      };
      return setChoice(choice);
    }
    const slot = "dinner";
    ask(
      newJob({
        ...{ act: "save", day },
        said: `Planned ${title} ${whenText({ planned_on: day, slot }, today)}`,
        steps: [
          adding(title, {
            ...{ planned_on: day, slot, kind: "cook" },
            ...{ recipe_id: id, scale: "1" },
          }),
        ],
      }),
    );
  };
  const off = offline
    ? {
        ...{ disabled: true, focusableWhenDisabled: true },
        "aria-describedby": why,
      }
    : {};
  return (
    <Card
      tone={dishTone(drawing)}
      className="grid shadow-lift max-md:grid-rows-[auto_1fr] md:grid-cols-[8fr_7fr]"
    >
      <div className="relative h-43 overflow-hidden md:h-full md:min-h-95">
        <DishDrawing
          words={drawing}
          className="mx-auto w-2/3 max-w-none max-md:-mt-4 md:absolute md:inset-x-0 md:top-0 md:w-5/6"
        />
      </div>
      <div className="grid bg-card content-center justify-items-start gap-3 p-4 md:p-8">
        <p className="rounded-round bg-notice px-3 py-1 text-sm font-bold">
          {label}
        </p>
        <h2 className="text-lead leading-title font-heavy tracking-title text-balance wrap-anywhere">
          <Link
            to={"/recipes/" + id}
            draggable={false}
            className="inline-flex min-h-11 items-center hover:underline"
          >
            {title}
          </Link>
        </h2>
        <ul className="grid gap-2">
          {reasons.map((reason) => (
            <li key={reason} className="flex gap-3">
              <Tick className="mt-1 size-4 flex-none text-accent" />
              {reason}
            </li>
          ))}
        </ul>
        {time.current && (
          // It keeps its room once the time has passed, so nothing moves up.
          <p className={"text-quiet " + (begin ? "" : "invisible")}>
            Start by <b className="font-bold text-ink">{time.current.start}</b>{" "}
            to eat at {time.current.dinner}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <Button
            look="main"
            aria-label={"Cook " + title}
            busy={cook.busy && "Starting…"}
            {...off}
            onClick={() => {
              if (isTooSoon()) return;
              void (tonight ? cookPlan(tonight) : cookRecipe(id));
            }}
          >
            Cook
          </Button>
          <Button
            busy={
              plan
                ? "On " + nearDay(plan.planned_on, today)
                : job
                  ? job.state === "unanswered"
                    ? NOT_YET
                    : "Saving…"
                  : !plans && !plansFailed && "Save for…"
            }
            {...off}
            onClick={save}
          >
            {day ? "Save for " + nearDay(day, today) : "Save for a day"}
            <span className="sr-only">: {title}</span>
          </Button>
        </div>
        {offline && (
          <p id={why} className="text-sm text-quiet">
            {OFFLINE}
          </p>
        )}
        {cook.words && <Problem>{cook.words}</Problem>}
      </div>
    </Card>
  );
}
