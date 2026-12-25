import type { ReactNode } from "react";
import type { Line, Recipe, StepDetails } from "../api";
import { Tag } from "../parts/Tag";
import { planChanges } from "../planNotes";
import type { CookPlanView } from "./planView";
import { Grouped } from "./Grouped";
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

/** Every step, numbered. */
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
            {lines.map((step, i) => {
              const details = steps?.find((each) => each.step_id === step.id);
              return (
                <li key={step.id} className="flex gap-3">
                  <span
                    aria-hidden="true"
                    className="grid size-8 flex-none place-items-center rounded-round bg-band text-base font-bold"
                  >
                    {i + 1}
                  </span>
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
