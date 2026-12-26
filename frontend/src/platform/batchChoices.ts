import type {
  ComponentChoice,
  PlanBatch,
  PlanSelection,
  PlanUse,
} from "./PlanBatches";

// How a change to a linked recipe ends up in the choices of a plan or of a dish in a meal.

const key = (path: string[]) => JSON.stringify(path);
const within = (path: string[], root: string[]) =>
  root.every((id, i) => path[i] === id);

export const choiceAt = (choices: ComponentChoice[], path: string[]) =>
  choices.find((c) => key(c.path) === key(path));
/** The unsaved choice wins over the last preview. */
export const isSeparate = (choices: ComponentChoice[], use: PlanUse) =>
  choiceAt(choices, use.path)?.separate ?? use.separate;

/** The version of a linked recipe that a choice is about. */
type Pin = Pick<ComponentChoice, "path" | "revision_id" | "output_id">;
export const pinOf = (use: PlanUse): Pin => ({
  path: use.path,
  revision_id: use.revision_id!,
  output_id: use.output_id!,
});

/** Every choice, with the one for this path started from `pin` and changed. */
export function withChoice(
  choices: ComponentChoice[],
  pin: Pin,
  change: (old: ComponentChoice) => Partial<ComponentChoice>,
) {
  const old = choiceAt(choices, pin.path) ?? {
    path: pin.path,
    revision_id: pin.revision_id,
    output_id: pin.output_id,
    separate: false,
    selections: {},
    measurement_context: "",
  };
  return [
    ...choices.filter((c) => key(c.path) !== key(pin.path)),
    { ...old, ...change(old) },
  ];
}

/** The choices with another version of a linked recipe. */
export function withVersion(
  choices: ComponentChoice[],
  use: PlanUse,
  revision_id: string,
) {
  // Choices made against the old revision may not exist in the new one.
  const kept = choices.filter((c) => !within(c.path, use.path));
  return withChoice(kept, { ...pinOf(use), revision_id }, () => {
    const old = choiceAt(choices, use.path);
    // The source and amount still mean the same. Extra yield belongs to the
    // old output, and only a linked food can be bought.
    const buyable = !!use.current?.output?.food_id;
    return {
      separate: isSeparate(choices, use),
      measurement_context: old?.measurement_context ?? "",
      sourcing: old?.sourcing === "buy" && !buyable ? undefined : old?.sourcing,
      stock_amount: old?.stock_amount,
    };
  });
}

/** What a batch takes of one line. It is written to every path that shares the batch. */
export const forBatch = (
  choices: ComponentChoice[],
  batch: PlanBatch,
  requirement: string,
  selection: PlanSelection,
) =>
  batch.paths.reduce(
    (list, path) =>
      withChoice(
        list,
        {
          path,
          revision_id: batch.revision_id,
          output_id: batch.output_id,
        },
        (old) => ({
          selections: { ...old.selections, [requirement]: selection },
        }),
      ),
    choices,
  );
