import { expect, test } from "vitest";
import {
  doneWith,
  follow,
  NOTHING,
  takingOf,
  keyOf,
  type Review,
} from "./answers";
import { lineOf } from "./finish.fixture";

const reviewOf = (...lines: Array<ReturnType<typeof lineOf>>) =>
  ({
    ...{ id: "rev", foods: [] },
    scopes: [{ scope_id: "a", batch_id: null, lines, output: null }],
  }) as unknown as Review;
const at = (line: string) => keyOf("a", line);
const answer = (over: object) => ({
  ...{ food: "Butter", unit: "g", requested: "50" },
  ...over,
});

test("a line leaves more or less for the next one of the same food", () => {
  // 60 g of butter for two lines of 50 g.
  const review = reviewOf(
    lineOf("Butter", "50", { line_id: "1", available: "60" }),
    lineOf("Butter", "50", { line_id: "2", available: "10", taken: "10" }),
  );
  const taken = (lines: object) => {
    const found = takingOf(review, { ...NOTHING, lines } as never);
    return [found[at("1")].amount, found[at("2")].amount];
  };
  expect(taken({})).toEqual(["50", "10"]);
  expect(taken({ [at("1")]: answer({ skip: true }) })).toEqual(["0", "50"]);
  expect(taken({ [at("1")]: answer({ amount: "60" }) })).toEqual(["60", "0"]);
  expect(taken({ [at("1")]: answer({ amount: "25/2" }) })).toEqual([
    "25/2",
    "95/2",
  ]);
});

test("answers about what is not in the review stay for later and are not sent", () => {
  const review = reviewOf(lineOf("Butter", "50"));
  const answers = {
    ...NOTHING,
    faces: { a: 5 as const, b: 1 as const },
    lines: { [keyOf("b", "x")]: answer({ skip: true }) },
  };
  expect(follow(answers, review)).toEqual({ answers, said: [] });
  expect(doneWith(review, answers, false)).toMatchObject({
    ...{ edits: [], dishes: [{ scope_id: "a", rating: 5, note: null }] },
  });
});

test("a line that can take nothing any more takes the change back", () => {
  const { answers, said } = follow(
    {
      ...NOTHING,
      lines: { [at("butter")]: answer({ amount: "20", note: "n" }) },
    },
    reviewOf(
      lineOf("Butter", "50", { available: null, reason: "Not tracked" }),
    ),
  );
  expect(said).toEqual([
    "Your change to Butter no longer applies. Not tracked.",
  ]);
  expect(answers.lines[at("butter")]).toMatchObject({ note: "n" });
  expect(answers.lines[at("butter")].amount).toBeUndefined();
});
