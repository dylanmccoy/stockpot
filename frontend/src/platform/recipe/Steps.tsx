import type { ReactNode } from "react";
import type { Recipe, StepDetails } from "../api";
import { planChanges } from "../planNotes";
import type { CookPlanView } from "./planView";
import { Grouped } from "./Grouped";
import type { StepTime } from "./stepWords";
import { StepText } from "./StepText";

/** The ingredient lines that a step takes, as the server and the diagram say. */
export function takenBy(
  { engineering }: Recipe["document"],
  stepId: string | null,
  details: StepDetails | undefined,
) {
  return [
    ...new Set([
      ...(details?.ingredients ?? []).map((each) => each.ingredient_id),
      ...(details?.written_amounts ?? []).flatMap(
        (each) => each.ingredient_id ?? [],
      ),
      ...(engineering?.actions ?? [])
        .filter((action) => action.step_id === stepId)
        .flatMap((action) => action.inputs)
        .flatMap((input) =>
          input.source === "ingredient" ? [input.source_id] : [],
        ),
    ]),
  ];
}

/** Every step, with its number in the whole recipe. */
export function Steps({
  recipe: { document },
  steps,
  plan,
  scale,
  time,
}: {
  recipe: Recipe;
  /** Where each step writes its amounts and times. Null shows the words alone. */
  steps: StepDetails[] | null;
  plan: CookPlanView | null;
  scale: string;
  time?: (time: StepTime, words: string) => ReactNode;
}) {
  const changes = plan ? planChanges(plan) : undefined;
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
            {lines.map((step) => {
              const details = steps?.find((each) => each.step_id === step.id);
              return (
                <li
                  key={step.id}
                  data-number={document.steps.indexOf(step) + 1}
                  className="flex gap-3 before:grid before:size-8 before:flex-none before:place-items-center before:rounded-round before:bg-band before:text-base before:font-bold before:content-[attr(data-number)]"
                >
                  <div className="flex-1">
                    <StepText
                      step={step}
                      details={details}
                      scale={scale}
                      changes={changes}
                      takes={takenBy(document, step.id, details)}
                      time={time}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      />
    </section>
  );
}
