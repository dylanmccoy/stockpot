import type { Document, EngineeringAction } from "../api";
import {
  dropUnlinkedReferences,
  putBack,
  type Conflict,
} from "../ConversionReview";
import { leavesOver } from "../connections";
import type { Review } from "./review";

/** What a new version of the recipe left out and nobody settled yet. */
export const openConflicts = ({ conflicts }: Pick<Review, "conflicts">) =>
  conflicts.filter((conflict) => !conflict.resolution);

/**
 * What the cook left out although only it took the rest of a food, or the food at all. The server
 * then refuses the diagram, so it can still come back.
 */
export const missed = (review: Review) =>
  review.conflicts.flatMap((conflict) => {
    const { document: doc } = review;
    const { kind, resolution, previous } = conflict;
    const action = previous as EngineeringAction | null;
    if (
      kind !== "action" ||
      resolution !== "discarded" ||
      !action ||
      doc.engineering?.actions.some(({ id }) => id === action.id)
    )
      return [];
    const food = action.inputs.find(
      (input) => input.source === "ingredient" && leavesOver(doc, input),
    );
    return food && settledWith(conflict, review, true)
      ? [{ conflict, food: food.source_id }]
      : [];
  });

/**
 * The document without the links to what it does not hold. A link stays while an entry of `open` can
 * still bring back what it points to.
 */
export function withoutGone(
  document: Document,
  source: Document,
  open: Conflict[],
): Document {
  const graph = document.engineering;
  if (!graph) return document;
  const expected = open
    .filter(({ kind, previous }) => kind === "action" && previous)
    .map(({ previous }) => previous as EngineeringAction);
  const all = [...graph.actions, ...expected];
  const actions = new Set(all.map(({ id }) => id));
  const outputs = new Set(
    all.flatMap((action) => action.outputs.map(({ id }) => id)),
  );
  const food = (id: string) =>
    document.ingredients.some((line) => line.id === id) ||
    open.some((conflict) => conflict.id === "allocation:" + id);
  const next = {
    ...document,
    engineering: {
      ...graph,
      totals: graph.totals.filter((total) => food(total.ingredient_id)),
      actions: graph.actions.map((action) => ({
        ...action,
        prerequisites: action.prerequisites.filter((id) => actions.has(id)),
        inputs: action.inputs.filter(({ source, source_id }) =>
          source === "output" ? outputs.has(source_id) : food(source_id),
        ),
      })),
    },
  };
  return dropUnlinkedReferences(next, source);
}

/** What “Put it back” or “Leave it out” saves, or null where the first is impossible. */
export function settledWith(conflict: Conflict, review: Review, back: boolean) {
  const { document, passages, source } = review;
  const kept = back
    ? putBack(conflict, document, passages, source)
    : { document, passages };
  if (!kept) return null;
  const others = openConflicts(review).filter(({ id }) => id !== conflict.id);
  return { ...kept, document: withoutGone(kept.document, source, others) };
}
