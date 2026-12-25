import type { ReactNode } from "react";
import type { Line } from "../api";
import { Tag } from "../parts/Tag";
import type { StepAt } from "./stepsAt";
import type { StepTime } from "./stepWords";
import { PlanNote, Words } from "./Words";

/**
 * The words of one step for the servings on the page. `at` comes from `stepsAt`. U10 passes `time`
 * to make each written time a button.
 */
export function StepText({
  step,
  at: { parts, notes },
  time,
}: {
  step: Line;
  at: StepAt;
  time?: (time: StepTime, words: string) => ReactNode;
}) {
  return (
    <>
      <Words parts={parts} time={time} />
      {step.optional && (
        <>
          {" "}
          <Tag>Optional</Tag>
        </>
      )}
      {notes.map((note, i) => (
        // Two lines of salt can have the same note.
        <span key={i} className="block">
          <PlanNote>{note}</PlanNote>
        </span>
      ))}
    </>
  );
}
