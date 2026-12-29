import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Document, StepDetails } from "../api";
import { Button, buttonLook } from "../parts/Button";
import type { CookPlanView } from "../recipe/planView";
import { stepsAt } from "../recipe/stepsAt";
import { StepText } from "../recipe/StepText";
import { BranchBars } from "./BranchBars";
import { branchesOf, inSentence, meanwhile } from "./branches";
import {
  hasEnded,
  partName,
  partsToCook,
  timerName,
  type Cook,
  type CookPart,
  pageOf,
  scheduleOf,
} from "./cooks";
import type { NewTimer, Step } from "./presses";
import { dinnerIn } from "./time";
import { TimeButton } from "./TimeButton";
import { useKeepAwake } from "./useKeepAwake";
import type { Pinned } from "./useCookHere";
import { useCooking, useSeconds } from "./useCooking";

/** The minutes left are from the last read, so an older one tells nothing any more. */
const OLD_MS = 60_000;
/** The parts of a page are for a light card. These say the same on the dark one. */
const ON_BAR =
  "[--color-accent:var(--color-bar-accent)] [--color-quiet:var(--color-bar-accent)] [--color-edge:var(--color-on-bar)] ";

/** Starts a timer for a time that a step writes. `step` is null when the cook does not have it. */
export type StartTimer = (timer: NewTimer, step: Step | null) => void;

/** The current step of one part, with its amounts as they are cooked. */
function PartNow({
  cook,
  part,
  pinned,
  written,
  minutes,
  onTimer,
}: {
  cook: Cook;
  part: CookPart;
  pinned: Pinned | undefined;
  /** The recipe on the page if that is the one cooked, until what was pinned is known. */
  written: Document | null;
  /** When dinner is, for a cook of one part. */
  minutes?: ReactNode;
  onTimer: StartTimer;
}) {
  const { parts, timers } = cook;
  const several = parts.length > 1;
  const name = several ? partName(parts, part) : undefined;
  const now = part.current_step;
  const document = pinned?.plan.document ?? written;
  const line = document?.steps.find(({ id }) => id === now?.step_id);
  const at = useMemo(() => {
    if (!now) return null;
    const own: Pick<Document, "ingredients" | "steps"> & Partial<Document> =
      document ?? { ingredients: [], steps: [] };
    return stepsAt(own as Document, {
      scale: part.scale ?? "1",
      steps: [now as unknown as StepDetails],
      plan: (pinned?.plan ?? null) as CookPlanView | null,
    })({ ...line, id: now.step_id, text: now.text });
  }, [now, document, line, part.scale, pinned]);
  const branches = useMemo(
    () => document && branchesOf(document, part),
    [document, part],
  );
  const next =
    pinned &&
    meanwhile({ part, plan: pinned.plan, uses: pinned.uses, parts, timers });
  return (
    <div
      role={several ? "group" : undefined}
      aria-label={name}
      className="grid gap-3"
    >
      {name && <p className="font-bold text-bar-accent">{name}</p>}
      {now && !now.text ? (
        <p role="status" className="text-xl font-semibold">
          Loading the words of this step…
        </p>
      ) : now && at ? (
        <div className="flex gap-3 md:gap-4">
          <span className="grid size-9 flex-none place-items-center rounded-round bg-bar-accent font-bold text-bar">
            <span className="sr-only">Step </span>
            {now.step_number}
            <span className="sr-only"> of {now.step_count}</span>
          </span>
          <p className="flex-1 pt-1 text-xl leading-snug font-semibold">
            <StepText
              step={{ ...line, id: now.step_id, text: now.text }}
              at={at}
              time={(time, words) => (
                <TimeButton
                  time={time}
                  words={words}
                  onStart={(duration_seconds) =>
                    onTimer(
                      {
                        ...{ duration_seconds, step_id: now.step_id },
                        label: timerName({
                          engineering: document?.engineering,
                          stepId: now.step_id,
                          words,
                          times: now.times.length,
                          number: now.step_number,
                          part: name,
                        }),
                      },
                      { scope_id: part.scope_id, step_id: now.step_id },
                    )
                  }
                />
              )}
            />
          </p>
        </div>
      ) : (
        <p className="text-xl font-semibold">All steps are done</p>
      )}
      {part.batch_id && part.scale === null && (
        <p>
          This batch could not be scaled, so amounts are as the recipe wrote
          them
        </p>
      )}
      {minutes}
      {!!next?.length && (
        <p className="text-bar-accent">
          While it cooks: {next.map(inSentence).join(", ")}
        </p>
      )}
      {branches && <BranchBars branches={branches} />}
    </div>
  );
}

/** When dinner is, as long as someone has asked lately. */
function Minutes({ minutes }: { minutes: number | null }) {
  const { sinceRead } = useCooking();
  useSeconds(minutes !== null);
  const words = dinnerIn(minutes);
  return words && sinceRead() <= OLD_MS ? (
    <p className="text-lg font-bold">{words}</p>
  ) : null;
}

/**
 * What the household does now for the recipe on the page: the step of each part, when dinner is,
 * what can start meanwhile and the branches of the diagram. Nothing here has to be pressed to go on.
 */
export function CookPanel({
  cook,
  recipeId,
  pinned,
  written,
  onTimer,
  onKitchen,
}: {
  cook: Cook;
  recipeId: string;
  /** What was pinned of each part. Empty until it is known. */
  pinned: Pinned[];
  written: Document | null;
  onTimer: StartTimer;
  /** Opens kitchen view. Null in kitchen view itself. */
  onKitchen: (() => void) | null;
}) {
  const { now } = useCooking();
  // While it still asks nobody knows.
  const awake = ["held", "asking"].includes(useKeepAwake(true).status);
  const shown = partsToCook(cook, recipeId);
  const counting = cook.timers.some(
    (timer) => timer.deadline_at !== null && !hasEnded(timer, now()),
  );
  const line = <hr className="border-t border-on-bar/30" />;
  const minutes = shown.some((part) => part.current_step) && (
    <Minutes minutes={cook.remaining_minutes} />
  );
  const several = shown.length > 1;
  return (
    <section
      data-ui
      aria-label="Now cooking"
      className={
        ON_BAR +
        "grid gap-3 rounded-xl bg-bar p-4 text-on-bar md:p-5 print:hidden"
      }
    >
      <h2 className="sr-only">Now cooking</h2>
      {shown.map((part, i) => (
        <div key={part.scope_id} className="grid gap-3">
          {i > 0 && line}
          <PartNow
            cook={cook}
            part={part}
            pinned={pinned.find(
              ({ scope }) => scope.scope_id === part.scope_id,
            )}
            written={part.recipe_id === recipeId ? written : null}
            minutes={
              !several && (
                <>
                  {line}
                  {minutes}
                </>
              )
            }
            onTimer={onTimer}
          />
        </div>
      ))}
      {several && line}
      <div className="flex flex-wrap items-center gap-3">
        <div className="grow basis-60">
          {several && minutes}
          {counting && !awake && (
            <p className="text-sm">
              This device makes no sound while it sleeps
            </p>
          )}
        </div>
        {onKitchen && (
          <Button look="bar" onClick={onKitchen}>
            Kitchen view
          </Button>
        )}
        <Link to={pageOf(cook)} className={buttonLook({ look: "bar" })}>
          Checks and timers
        </Link>
        <Link to={scheduleOf(cook)} className={buttonLook({ look: "bar" })}>
          Finish together
        </Link>
      </div>
    </section>
  );
}
