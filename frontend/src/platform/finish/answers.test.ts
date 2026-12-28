import { expect, test } from "vitest";
import {
  doneWith,
  follow,
  NOTHING,
  stockLine,
  takingOf,
  takingWords,
  keyOf,
  movedAmounts,
  wrongIn,
  type Review,
  type ReviewLine,
} from "./answers";
import { lineOf } from "./finish.fixture";
import { planned, problemOf } from "./split";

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

/** What each line of the same food takes with these changes to the first one. */
const twoLines = (
  one: Partial<ReviewLine>,
  two: Partial<ReviewLine>,
  change: object,
) => {
  const review = reviewOf(
    lineOf("Peas", "50", { line_id: "1", ...one }),
    lineOf("Peas", "50", { line_id: "2", ...two }),
  );
  const lines = { [at("1")]: answer(change) };
  const found = takingOf(review, { ...NOTHING, lines });
  return [found[at("1")], found[at("2")]];
};

test("two foods of one name do not share their stock", () => {
  // As the server says it for canned and fresh ones.
  const one = { food: "Tomatoes", food_id: "canned", available: "60" };
  const two = {
    ...{ food: "Tomatoes", food_id: "fresh", requested: "80" },
    ...{ available: "50", taken: "50", actual: "50" },
  };
  const left = (first: object, second: object) =>
    twoLines(first, second, { skip: true })[1].amount;
  expect(left(one, two)).toBe("50");
  // One food can have the name it was planned with on one line, and its own on another.
  expect(left({ ...one, food: "Tinned" }, { ...two, food_id: "canned" })).toBe(
    "80",
  );
  // A line without a food takes nothing, whatever its name is.
  const none = {
    ...{ food: "canned", food_id: null, available: null, on_hand: [] },
    ...{ taken: "0", actual: "0" },
  };
  expect(left(one, none)).toBe("0");
});

test("two estimates that nobody approved yet share the same stock", () => {
  // Neither takes anything before Done, so the server says 60 g for both.
  const guess = { available: "60", actual: "0", estimated: true };
  const taken = (change: object) =>
    twoLines(guess, { ...guess, taken: "10" }, change);
  expect(taken({ note: "n" })).toEqual([
    { amount: "50" },
    { amount: "10", about: true },
  ]);
  expect(taken({ skip: true })).toEqual([{ amount: "0" }, { amount: "50" }]);
  expect(taken({ amount: "60" })).toEqual([{ amount: "60" }, { amount: "0" }]);
});

test("a line that can use only some of the stock says at most", () => {
  // The second one, which came first, can use no frozen peas.
  const some = { available: "100", on_hand: [held("", "100")] };
  const all = {
    available: "150",
    on_hand: [held("frozen", "100"), held("", "50")],
  };
  expect(twoLines(all, some, { amount: "200" })).toEqual([
    { amount: "150" },
    { amount: "50", upTo: true, orNone: true },
  ]);
  // The first one emptied the frozen ones. Nobody can tell whether the second one can use them.
  expect(
    twoLines(
      { available: "50", on_hand: [held("frozen", "50")] },
      { ...{ available: "0", taken: "0", actual: "0" }, on_hand: [] },
      { skip: true },
    ),
  ).toEqual([{ amount: "0" }, { amount: "50", upTo: true, orNone: true }]);
});

/** What each amount of butter takes, in the order of the page. */
const allTake = (
  lines: Array<Partial<ReviewLine> & { requested: string }>,
  change: object,
  changed = 0,
) => {
  const review = reviewOf(
    ...lines.map((over, i) =>
      lineOf("Butter", over.requested, { line_id: "l" + i, ...over }),
    ),
  );
  const answers = { [at("l" + changed)]: answer(change) };
  const found = takingOf(review, { ...NOTHING, lines: answers });
  return lines.map((_, i) => found[at("l" + i)]);
};
const left = (available: string, taken: string) => ({
  ...{ available, taken, actual: taken },
});
const held = (state: string, value: string) => ({
  ...{ unit: "g", state, basis: "", value, estimated: false },
});

test("an optional line comes after the others", () => {
  // The other one is an estimate, so the server says 50 g for both. Done takes that one first.
  expect(
    allTake(
      [
        { requested: "50", optional: true, ...left("50", "50"), taken: "0" },
        { requested: "60", estimated: true, ...left("50", "50"), actual: "0" },
      ],
      { amount: "70" },
      1,
    ),
  ).toEqual([{ amount: "0" }, { amount: "50" }]);
  const none = { ...left("0", "0"), on_hand: [] };
  expect(
    allTake(
      [
        { requested: "50", ...left("20", "20") },
        { requested: "100", optional: true, ...none },
        { requested: "60", ...none },
      ],
      { skip: true },
    ),
  ).toEqual([
    { amount: "0" },
    { amount: "20", upTo: true, orNone: true },
    { amount: "20", upTo: true, orNone: true },
  ]);
  // Also when it can use more kinds of stock, and so has more left.
  expect(
    allTake(
      [
        {
          ...{ requested: "100", optional: true, ...left("40", "40") },
          on_hand: [held("frozen", "10"), held("", "30")],
        },
        { requested: "5", ...left("35", "5"), on_hand: [held("", "35")] },
      ],
      { amount: "70" },
      1,
    ),
  ).toEqual([{ amount: "40", upTo: true }, { amount: "35" }]);
});

test("what was made earlier comes before the others", () => {
  // Portions made earlier use up the fresh ones, though they had less to choose from.
  expect(
    allTake(
      [
        {
          ...{ requested: "100", ...left("80", "80") },
          on_hand: [held("frozen", "80")],
        },
        {
          ...{ requested: "25", kind: "prepared", ...left("25", "25") },
          on_hand: [held("", "25")],
        },
      ],
      { skip: true },
      1,
    ),
  ).toEqual([{ amount: "100", upTo: true }, { amount: "0" }]);
});

test("a change to one line is never more certain on another than it is", () => {
  const both = [held("frozen", "50"), held("", "50")];
  const fresh = [held("", "40")];
  // The second one can get what the first one leaves, or nothing of it.
  expect(
    allTake(
      [
        { requested: "10", ...left("100", "10"), on_hand: both },
        { requested: "80", ...left("40", "40"), on_hand: fresh },
      ],
      { skip: true },
    ),
  ).toEqual([{ amount: "0" }, { amount: "50", upTo: true }]);
  // One that has enough either way takes what it asks for.
  expect(
    allTake(
      [
        { requested: "10", ...left("100", "10"), on_hand: both },
        { requested: "30", ...left("40", "30"), on_hand: fresh },
      ],
      { skip: true },
    ),
  ).toEqual([{ amount: "0" }, { amount: "30" }]);
  // Nobody can tell what a change in another unit comes to.
  const cups = { requested: "1", unit: "cup", ...left("2", "1") };
  const grams = { requested: "80", ...left("1", "40") };
  expect(allTake([cups, grams], { skip: true })).toEqual([
    { amount: "0" },
    { amount: "80", upTo: true },
  ]);
});

test("the line above Done is as uncertain as the amounts", () => {
  const review = reviewOf(
    lineOf("Butter", "50", { line_id: "one", ...left("50", "50") }),
    lineOf("Butter", "60", {
      ...{ line_id: "two", ...left("0", "0"), on_hand: [] },
    }),
    lineOf("Oil", "5"),
  );
  const said = (change: object) =>
    stockLine(review, { ...NOTHING, lines: { [at("one")]: answer(change) } });
  expect(said({ note: "n" })).toBe("2 amounts leave stock");
  expect(said({ skip: true })).toBe("Up to 2 amounts leave stock");
  // The second one surely takes some, and only how much is not known.
  const some = reviewOf(
    lineOf("Butter", "50", {
      ...{ line_id: "one", ...left("90", "50") },
      on_hand: [held("frozen", "50"), held("", "40")],
    }),
    lineOf("Butter", "60", {
      ...{ line_id: "two", ...left("40", "40"), on_hand: [held("", "40")] },
    }),
  );
  const lineOne = { [at("one")]: answer({ skip: true }) };
  expect(takingOf(some, { ...NOTHING, lines: lineOne })[at("two")].upTo).toBe(
    true,
  );
  expect(stockLine(some, { ...NOTHING, lines: lineOne })).toBe(
    "1 amount leaves stock",
  );
  // Also after stock has changed meanwhile, here from none.
  const none = reviewOf(
    ...review.scopes[0].lines.map((line) => ({
      ...{ ...line, ...left("0", "0"), on_hand: [] },
    })),
  );
  const lines = { [at("one")]: answer({ skip: true }) };
  expect(movedAmounts(none, review, { ...NOTHING, lines }, String)).toEqual([
    "Butter: up to 50 g, was 0 g",
    "Oil: 5 g, was 0 g",
  ]);
});

test("an estimated amount says about until the cook types one", () => {
  const flour = lineOf("Flour", "250", { amount_estimated: true });
  const review = reviewOf(flour);
  const said = (lines: object) =>
    takingWords(
      takingOf(review, { ...NOTHING, lines } as never)[at("flour")],
      "g",
    );
  expect(said({})).toBe("about 250 g");
  expect(said({ [at("flour")]: answer({ amount: "240" }) })).toBe("240 g");
  const before = reviewOf({ ...flour, ...left("0", "0"), requested: "473" });
  expect(movedAmounts(before, review, NOTHING, String)).toEqual([
    "Flour: about 250 g, was 0 g",
  ]);
});

/** What 2 cups and 300 g of flour take of `home` grams, as the server tells it to a household that trusts estimates or not. */
const besideCups = (
  home: number,
  trusted: boolean,
  change: object,
  guessed = false,
) => {
  const held = (value: number, estimated: boolean) => ({
    ...{ unit: "g", state: "", basis: "", value: String(value), estimated },
  });
  const [cups, left] = [Math.min(250, home), Math.max(0, home - 250)];
  const whole = {
    ...{ food_id: "f", available: String(home) },
    on_hand: [held(home, guessed)],
  };
  const lines = [
    lineOf("Flour", "250", {
      ...{ ...whole, line_id: "1", amount_estimated: true, estimated: true },
      ...{ needs_approval: !trusted, taken: String(cups) },
      actual: trusted ? String(cups) : "0",
    }),
    lineOf("Flour", "300", {
      ...{ ...whole, line_id: "2", taken: String(Math.min(left, 300)) },
      actual: String(Math.min(trusted ? left : home, 300)),
      // An estimate that needs no approval is taken already, so stock is what it leaves.
      ...(trusted && {
        ...{ available: String(left), estimated: left > 0 },
        on_hand: left ? [held(left, true)] : [],
      }),
    }),
  ];
  const review = {
    ...reviewOf(...lines),
    foods: [{ id: "f", name: "Flour", stock: [held(home, guessed)] }],
  } as unknown as Review;
  const taking = takingOf(review, {
    ...NOTHING,
    lines: { [at("1")]: answer(change) },
  } as never);
  return ["1", "2"].map((line) => takingWords(taking[at(line)], "g"));
};

test.each([
  ["both take", 400, {}, false, ["about 250 g", "about 150 g"]],
  ["the cups are left out", 260, { skip: true }, false, ["0 g", "260 g"]],
  ["the cups are declined", 260, { decline: true }, false, ["0 g", "260 g"]],
  ["the rest is all it asks", 400, { skip: true }, false, ["0 g", "300 g"]],
  ["stock was one", 260, { skip: true }, true, ["0 g", "about 260 g"]],
  ["the cups empty it", 200, {}, false, ["200 g", "0 g"]],
] as const)(
  "what an estimate leaves says about · %s",
  (_, home, change, guessed, said) => {
    expect(besideCups(home, false, change, guessed)).toEqual(said);
    expect(besideCups(home, true, change, guessed)).toEqual(said);
  },
);

test("what a volume gives a line in grams says about", () => {
  // 100 g and 200 ml, which count as 106 g.
  const both = (requested: string, taken: string) => {
    const place = { state: "", basis: "", estimated: false };
    const line = lineOf("Flour", requested, {
      ...{ available: "206", taken, actual: "0", estimated: true },
      on_hand: [
        { ...place, unit: "g", value: "100" },
        { ...place, unit: "ml", value: "200", measure_estimated: true },
      ],
    });
    const review = reviewOf(line);
    return takingWords(takingOf(review, NOTHING)[at("flour")], "g");
  };
  expect(both("300", "206")).toBe("about 206 g");
  expect(both("150", "150")).toBe("150 g");
  // An exact bag, used up by a line in cups.
  const bag = lineOf("Flour", "500", {
    ...{ available: "200", taken: "200", actual: "0" },
    ...{ estimated: true, amount_estimated: true },
    on_hand: [
      { unit: "bag", state: "", basis: "200 g", value: "1", estimated: false },
    ],
  });
  const bagged = takingOf(reviewOf(bag), NOTHING)[at("flour")];
  expect(takingWords(bagged, "g")).toBe("200 g");
});

test("exact amounts of the server can be of any length", () => {
  // As the review gives it for one pile and three packages with 12 decimals.
  const long =
    "682098761481145061924515870368692509/249999999977250000000619749999995602750000000000";
  const least = { available: long, taken: long, actual: long };
  const none = { available: "0", taken: "0", actual: "0" };
  expect(twoLines(least, none, { skip: true })).toEqual([
    { amount: "0" },
    { amount: long },
  ]);
  expect(twoLines(least, none, { amount: "2" })).toEqual([
    { amount: long },
    { amount: "0" },
  ]);
});

test("a box takes what the server can take back", () => {
  const review = reviewOf(lineOf("Butter", "50"));
  const wrong = (amount: string) =>
    wrongIn(
      review,
      { ...NOTHING, lines: { [at("butter")]: answer({ amount }) } },
      String,
    );
  expect(wrong(" 1/2 ")).toBe("");
  expect(wrong("3".repeat(201))).toContain("needs an amount");
  // The planned amounts go in the boxes as the server wrote them.
  const planned_amount = `1${"0".repeat(40)}/${"3".repeat(40)}`;
  const output = { planned_amount, needed_amount: "1", stock_unit: null };
  const split = planned({ ...output, unit: "g", foods: [] }, []);
  expect(problemOf(split, "g")).toBe("");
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
