import type { ReactNode } from "react";
import type { Line, StepDetails } from "../api";
import { Tag } from "../parts/Tag";
import type { planChanges } from "../planNotes";
import { stepWords, type StepTime } from "./stepWords";
import { PlanNote, Words } from "./Words";

/**
 * The words of one step for the servings on the page. U10 passes `time` to make each written time
 * a button. `changes` is what `planChanges` says, and `takes` the ingredient lines that the step
 * uses.
 */
export function StepText({
  step,
  details,
  scale,
  changes,
  takes = [],
  time,
}: {
  step: Line;
  details: StepDetails | undefined;
  scale: string;
  changes?: ReturnType<typeof planChanges>;
  takes?: string[];
  time?: (time: StepTime, words: string) => ReactNode;
}) {
  const changed = takes.filter((id) => changes?.has(id));
  return (
    <>
      <Words
        parts={stepWords(step, details, scale, (id) => !!changes?.has(id))}
        time={time}
      />
      {step.optional && (
        <>
          {" "}
          <Tag>Optional</Tag>
        </>
      )}
      {changed.flatMap((id) =>
        changes!.get(id)!.map(({ inStep }) => (
          <span key={id + inStep} className="block">
            <PlanNote>{inStep}</PlanNote>
          </span>
        )),
      )}
    </>
  );
}
