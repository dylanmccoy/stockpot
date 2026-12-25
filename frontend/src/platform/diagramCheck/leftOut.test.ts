import { expect, test } from "vitest";
import type { EngineeringAction } from "../api";
import type { Conflict } from "../ConversionReview";
import { doubtsOf } from "./doubts";
import { missed, settledWith } from "./leftOut";
import {
  ACTIONS,
  conflictOf,
  drawnBy,
  NEVER,
  reviewOf,
} from "./review.fixture";
import type { Review } from "./review";

const [MELT, STIR, REST] = ACTIONS;
const butter = { source: "ingredient" as const, source_id: "butter" };
/** Stir makes a sauce that Rest takes, and Rest waits for Stir. */
const stir: EngineeringAction = {
  ...STIR,
  outputs: [{ id: "sauce", label: "Sauce" }],
};
const rest: EngineeringAction = {
  ...REST,
  inputs: [{ source: "output", source_id: "sauce" }],
};
const conflictWith = (action: EngineeringAction) =>
  conflictOf({
    ...{ id: "action:" + action.id, label: action.label, previous: action },
  });
const carried = (there: EngineeringAction[], ...gone: EngineeringAction[]) =>
  reviewOf({ document: drawnBy(there), conflicts: gone.map(conflictWith) });
/** The review after an answer, as the server gives it back. */
function settle(review: Review, id: string, back: boolean): Review {
  const conflict = review.conflicts.find((each) => each.id === "action:" + id)!;
  return {
    ...review,
    ...settledWith(conflict, review, back)!,
    conflicts: review.conflicts.map((each): Conflict =>
      each === conflict
        ? { ...each, resolution: back ? "repaired" : "discarded" }
        : each,
    ),
  };
}
const actionOf = (review: Review, id: string) =>
  review.document.engineering!.actions.find((action) => action.id === id);
const offered = (review: Review) =>
  missed(review).map(({ conflict }) => conflict.label);

test("what comes back after all finds the links that pointed to it", () => {
  const before = carried([MELT, rest], stir);
  const away = settle(before, "stir", false);
  expect(offered(away)).toEqual(["Stir"]);
  expect(actionOf(away, "rest")).toEqual(rest);
  const again = settle(away, "stir", true);
  expect(again.document).toEqual(settle(before, "stir", true).document);
  expect(actionOf(again, "stir")).toEqual(stir);
  expect(actionOf(again, "rest")).toEqual(rest);
});

test("the links to what stays away go", () => {
  // Nothing misses it, since the other one still takes the rest of the butter.
  const whisk = { ...STIR, id: "whisk", label: "Whisk" };
  const some = { ...stir, inputs: [{ ...butter, quantity: "10" }] };
  const away = settle(carried([MELT, whisk, rest], some), "stir", false);
  expect(offered(away)).toEqual([]);
  expect(actionOf(away, "rest")).toMatchObject({
    prerequisites: [],
    inputs: [],
  });
});

test("one that is missed only once another is left out too keeps its links", () => {
  const whisk = { ...STIR, id: "whisk", label: "Whisk" };
  const some = { ...stir, inputs: [{ ...butter, quantity: "10" }] };
  const before = carried([MELT, rest], some, whisk);
  const both = settle(settle(before, "stir", false), "whisk", false);
  expect(offered(both)).toEqual(["Stir", "Whisk"]);
  expect(actionOf(both, "rest")).toEqual(rest);
  // With the rest taken again, the other one stays away for good, and so do its links.
  const back = settle(both, "whisk", true);
  expect(offered(back)).toEqual([]);
  expect(actionOf(back, "rest")).toMatchObject({
    prerequisites: [],
    inputs: [],
  });
});

test("what is missed holds Accept back, whatever the server names first", () => {
  const away = settle(carried([MELT, rest], stir), "stir", false);
  const doubts = doubtsOf({
    ...away,
    blockers: [NEVER, "Unknown prerequisite"],
    warnings: [
      {
        ...{ kind: "dependency", field: "actions.rest.prerequisites" },
        ...{ subject: "Rest", message: "An earlier action is missing." },
      },
    ],
  });
  expect(doubts.map(({ words, blocks }) => [words, blocks])).toEqual([
    ["It needs something that is gone.", true],
    [
      "Nothing takes the rest of 100 g butter now, because this was left out: Stir",
      true,
    ],
  ]);
});
