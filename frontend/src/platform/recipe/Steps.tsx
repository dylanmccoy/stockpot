import type { ReactNode } from "react";
import type { Recipe } from "../api";
import { Grouped } from "./Grouped";
import { stepsAt, type StepAmounts } from "./stepsAt";
import type { StepTime } from "./stepWords";
import { StepText } from "./StepText";

/** Every step, with its number in the whole recipe. */
export function Steps({
  recipe: { document },
  amounts,
  time,
}: {
  recipe: Recipe;
  amounts: StepAmounts;
  time?: (time: StepTime, words: string) => ReactNode;
}) {
  const at = stepsAt(document, amounts);
  return (
    <section aria-label="Steps">
      <h2 className="pb-2 text-xl font-bold">Steps</h2>
      {!document.steps.length && (
        <p role="status">Incomplete recipe · Steps are missing.</p>
      )}
      <Grouped
        lines={document.steps}
        groups={document.instruction_groups}
        list={(lines) => (
          <ol className="grid gap-3 text-lg">
            {lines.map((step) => (
              <li
                key={step.id}
                data-number={document.steps.indexOf(step) + 1}
                className="flex gap-3 before:grid before:size-8 before:flex-none before:place-items-center before:rounded-round before:bg-band before:text-base before:font-bold before:content-[attr(data-number)]"
              >
                <div className="flex-1">
                  <StepText step={step} at={at(step)} time={time} />
                </div>
              </li>
            ))}
          </ol>
        )}
      />
    </section>
  );
}
