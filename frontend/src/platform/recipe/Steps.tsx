import type { ReactNode } from "react";
import type { Line, Recipe } from "../api";
import type { CookPart } from "../cooking/cooks";
import type { StepNote } from "../cooking/tappedStep";
import { Grouped } from "./Grouped";
import { stepsAt, type StepAmounts } from "./stepsAt";
import type { StepTime } from "./stepWords";
import { StepText } from "./StepText";

/** Where the cook of this page is. */
export type Place = {
  part: Pick<CookPart, "done_step_ids" | "current_step">;
  /** Which part of the cook these steps follow, if that is not clear by itself. */
  name?: string;
  onGo: (step: Line) => void;
  /** Whether what is cooked has this step. An earlier recipe can lack it. */
  has: (step: Line) => boolean;
};
const CIRCLE =
  "grid size-8 flex-none place-items-center rounded-round text-base font-bold before:relative before:z-1 before:content-[attr(data-number)] ";
/** The whole step takes the press, but not a time in it, which lies above. */
const WHOLE =
  "after:absolute after:inset-0 after:rounded-xl hover:after:bg-hover";

/** Every step, with its number in the whole recipe. While it cooks, a press on one goes there. */
export function Steps({
  recipe: { document },
  amounts,
  time,
  place,
  note,
}: {
  recipe: Recipe;
  amounts: StepAmounts;
  /** Draws each time that a step writes. */
  time?: (step: Line) => (time: StepTime, words: string) => ReactNode;
  /** Without it nothing cooks, and a step is no control. */
  place?: Place;
  /** What to say beside a step that was tapped. */
  note?: StepNote | null;
}) {
  const at = stepsAt(document, amounts);
  const row = (step: Line) => {
    const number = document.steps.indexOf(step) + 1;
    const now = place?.part.current_step?.step_id === step.id;
    const done = !!place?.part.done_step_ids.includes(step.id!);
    const goes = !!place?.has(step);
    const circle = CIRCLE + (now ? "bg-accent text-on-accent" : "bg-band");
    return (
      <li
        key={step.id}
        aria-current={now ? "step" : undefined}
        className={
          "relative isolate -mx-3 flex gap-3 rounded-xl px-3 py-1.5 " +
          (now ? "bg-notice text-xl" : "")
        }
      >
        {place && goes ? (
          <button
            type="button"
            aria-label={"Go to step " + number}
            onClick={() => place.onGo(step)}
            className={"flex-none self-start rounded-round " + WHOLE}
          >
            <span
              data-number={number}
              className={"presses-inside motion-safe:transition " + circle}
            />
          </button>
        ) : (
          <span data-number={number} className={circle} />
        )}
        <p
          className={
            "relative flex-1 " +
            // A press on the words is one on the step.
            (goes ? "pointer-events-none [&_button]:pointer-events-auto" : "")
          }
        >
          {/* Beside the button that was pressed, so it is in sight. It is there before its words
              are, so that a screen reader hears them. */}
          {note?.step === step.id && (
            <span
              role="status"
              className="block pb-1 text-base font-semibold empty:hidden"
            >
              {note?.words}
            </span>
          )}
          {now && <span className="sr-only">Current step. </span>}
          <StepText step={step} at={at(step)} time={time?.(step)} />
          {done && (
            <span className="text-sm whitespace-nowrap text-quiet">
              {" "}
              ✓ Done
            </span>
          )}
          {place && !goes && (
            <span className="block text-sm text-quiet">
              The recipe that you are cooking does not have this step.
            </span>
          )}
        </p>
      </li>
    );
  };
  return (
    <section aria-label="Steps">
      <h2 className="pb-2 text-xl font-bold">Steps</h2>
      {place?.name && <p className="pb-2 text-quiet">For {place.name}</p>}
      {!document.steps.length && (
        <p role="status">Incomplete recipe · Steps are missing.</p>
      )}
      <Grouped
        lines={document.steps}
        groups={document.instruction_groups}
        list={(lines) => <ol className="grid text-lg">{lines.map(row)}</ol>}
      />
    </section>
  );
}
