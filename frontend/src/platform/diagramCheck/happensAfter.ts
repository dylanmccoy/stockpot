import type { Document, EngineeringAction } from "../api";

/** A step that another one waits for. `takes` holds the results that it needs from there. */
export type Earlier = {
  step: string;
  takes: Array<{ id: string; label: string }>;
};

const actionsOf = (doc: Document) => doc.engineering?.actions ?? [];
const actionsIn = (doc: Document, step: string) =>
  actionsOf(doc).filter((action) => action.step_id === step);

/** The action that makes each result. */
const makersOf = (doc: Document) =>
  new Map(
    actionsOf(doc).flatMap((action) =>
      action.outputs.map((output) => [output.id, action] as const),
    ),
  );

/** The actions that one needs, in either way. What is gone is left out. */
function neededBy(doc: Document, action: EngineeringAction) {
  const makers = makersOf(doc);
  return [
    ...actionsOf(doc).filter(({ id }) => action.prerequisites.includes(id)),
    ...action.inputs.flatMap((input) => {
      const maker =
        input.source === "output" ? makers.get(input.source_id) : undefined;
      return maker ? [maker] : [];
    }),
  ];
}

/** The steps that the diagram has something for, in the order of the recipe. */
export const drawnSteps = (doc: Document) =>
  doc.steps
    .map((step) => step.id!)
    .filter((id) => actionsIn(doc, id).length > 0);

/** Every other step from which an action of this one needs something, in the order of the recipe. */
export function happensAfter(doc: Document, step: string): Earlier[] {
  const own = actionsIn(doc, step);
  const needed = new Set(
    own.flatMap((action) => neededBy(doc, action)).map((each) => each.step_id),
  );
  const taken = new Set(
    own
      .flatMap((action) => action.inputs)
      .filter((input) => input.source === "output")
      .map((input) => input.source_id),
  );
  return doc.steps
    .map((line) => line.id!)
    .filter((id) => id !== step && needed.has(id))
    .map((id) => ({
      step: id,
      takes: actionsIn(doc, id)
        .flatMap((action) => action.outputs)
        .filter((output) => taken.has(output.id))
        .map(({ id: output, label }) => ({ id: output, label })),
    }));
}

/** The steps that can be added: earlier ones, because the server refuses a later one in the end. */
export function canFollow(doc: Document, step: string) {
  const known = new Set(happensAfter(doc, step).map((each) => each.step));
  const drawn = drawnSteps(doc);
  return drawn
    .slice(0, Math.max(drawn.indexOf(step), 0))
    .filter((id) => !known.has(id));
}

const withActions = (
  doc: Document,
  change: (action: EngineeringAction) => EngineeringAction,
): Document =>
  doc.engineering
    ? {
        ...doc,
        engineering: {
          ...doc.engineering,
          actions: doc.engineering.actions.map(change),
        },
      }
    : doc;

/** What comes first in `step` waits for what comes last in `earlier`. It takes no food from there. */
export function follow(doc: Document, step: string, earlier: string): Document {
  const own = actionsIn(doc, step);
  const other = actionsIn(doc, earlier);
  const first = new Set(
    own
      .filter((action) =>
        neededBy(doc, action).every((each) => each.step_id !== step),
      )
      .map((action) => action.id),
  );
  const used = new Set(
    other.flatMap((action) => neededBy(doc, action)).map((each) => each.id),
  );
  const last = other.map((action) => action.id).filter((id) => !used.has(id));
  return withActions(doc, (action) =>
    first.has(action.id)
      ? {
          ...action,
          prerequisites: [...new Set([...action.prerequisites, ...last])],
        }
      : action,
  );
}

/** Takes out all that `step` needs from `earlier`: the order and the results. */
export function unfollow(
  doc: Document,
  step: string,
  earlier: string,
): Document {
  const gone = actionsIn(doc, earlier);
  const ids = new Set(gone.map((action) => action.id));
  const results = new Set(
    gone.flatMap((action) => action.outputs.map((output) => output.id)),
  );
  return withActions(doc, (action) =>
    action.step_id === step
      ? {
          ...action,
          prerequisites: action.prerequisites.filter((id) => !ids.has(id)),
          inputs: action.inputs.filter(
            (input) =>
              input.source !== "output" || !results.has(input.source_id),
          ),
        }
      : action,
  );
}

/** Whether a step waits for itself, by way of any number of other steps. */
export function waitsForItself(doc: Document, step: string) {
  const seen = new Set<string>();
  const next = [step];
  for (let at = next.pop(); at !== undefined; at = next.pop())
    for (const { step: earlier } of happensAfter(doc, at)) {
      if (earlier === step) return true;
      if (seen.has(earlier)) continue;
      seen.add(earlier);
      next.push(earlier);
    }
  return false;
}

/** Makes the change that `mine` made to one step of `base` in `latest`, which someone else saved. */
export function moveChange(
  step: string,
  base: Document,
  mine: Document,
  latest: Document,
): Document {
  const before = happensAfter(base, step);
  const after = happensAfter(mine, step);
  const takes = (all: Earlier[], id: string) =>
    all.find((each) => each.step === id)?.takes.map((each) => each.id) ?? [];
  let result = latest;
  for (const { step: id } of before) {
    const kept = after.some((each) => each.step === id);
    // Taken out and added again, it takes no food from there any more.
    const less = takes(before, id).some(
      (each) => !takes(after, id).includes(each),
    );
    if (!kept || less) result = unfollow(result, step, id);
  }
  const has = () => happensAfter(result, step).map((each) => each.step);
  const drawn = drawnSteps(result);
  for (const { step: id } of after) {
    const mineToAdd =
      !before.some((each) => each.step === id) ||
      takes(before, id).some((each) => !takes(after, id).includes(each));
    if (mineToAdd && drawn.includes(id) && !has().includes(id))
      result = follow(result, step, id);
  }
  return result;
}
