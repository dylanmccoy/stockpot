import { describe, expect, test } from "vitest";
import type { Document, Line } from "./api";
import type { Amount, Choice, Interpretation } from "./IngredientReview";
import { withFood } from "./lineFood";
import {
  amountLabel,
  decidedWords,
  mergeReading,
  readingOf,
  reread,
} from "./lineReading";

const measured = (value: string, unit: string | null = null): Amount => ({
  kind: "measured",
  value,
  min: null,
  max: null,
  unit,
  approximate: false,
});
const choice = (
  food: string,
  food_id: string | null,
  amount: Amount,
  more: Partial<Choice> = {},
): Choice => ({
  id: null,
  food,
  food_id,
  amount,
  package: null,
  size: null,
  preparation: [],
  form_constraint: null,
  purpose: null,
  notes: null,
  ...more,
});
type Need = Interpretation["requirements"][number];
const reading = (
  choices: Choice[],
  more: Partial<Interpretation> = {},
  need: Partial<Need> = {},
): Interpretation => ({
  parser_version: "1",
  needs_review: false,
  requirements: [
    { id: null, choices, optional: false, divided: false, ...need },
  ],
  unresolved: [],
  ...more,
});

const g100 = measured("100", "g");
const g200 = measured("200", "g");
const cup = measured("1", "cup");
const g120 = { amount: measured("120", "g") };
/** What the server reads in each line, with its foods. */
const READ: Record<string, Interpretation> = {
  "200 g flour": reading([choice("Flour", "food:flour", g200)]),
  "250 g flour": reading([choice("Flour", "food:flour", measured("250", "g"))]),
  "1 onion": reading([choice("Onion", "food:onion", measured("1"))]),
  "2 onions": reading([choice("Onion", "food:onion", measured("2"))]),
  "1 cup flour": reading([choice("Flour", "food:flour", cup)]),
  "1 cup flour, sifted": reading([
    choice("Flour", "food:flour", cup, { preparation: ["sifted"] }),
  ]),
  "2 cups flour": reading([
    choice("Flour", "food:flour", measured("2", "cup")),
  ]),
  "1 cup rice": reading([choice("Rice", "food:rice", cup)]),
  "100 g butter": reading([
    choice("Butter", "food:butter", measured("100", "g")),
  ]),
  "200 g butter": reading([choice("Butter", "food:butter", g200)]),
  "2 cups butter": reading([
    choice("Butter", "food:butter", measured("2", "cup")),
  ]),
  "1 cup milk": reading([choice("Milk", "food:milk", cup)]),
  "2 cups milk": reading([choice("Milk", "food:milk", measured("2", "cup"))]),
  "1 cup milk or cream": reading([
    choice("Milk", "food:milk", cup),
    choice("Cream", "food:cream", cup),
  ]),
  "a handful of something": reading([], { requirements: [] }),
  "1 cup flour, optional": reading(
    [choice("Flour", "food:flour", cup)],
    {},
    { optional: true },
  ),
};
const read = (words: string) => Promise.resolve(structuredClone(READ[words]));

/** The reading of these words after a cook changed its first food. IDs are those of a saved line. */
function byHand(
  words: string,
  change: (choice: Choice) => Choice,
  more: Partial<Interpretation> = {},
  need: Partial<Need> = {},
): Interpretation {
  const { requirements } = structuredClone(READ[words]);
  return {
    ...READ[words],
    ...more,
    requirements: requirements.map((each) => ({
      ...each,
      ...need,
      id: "r1",
      choices: each.choices.map((one, i) => ({
        ...(i ? one : change(one)),
        id: "c" + (i + 1),
      })),
    })),
  };
}
const pick =
  (name: string, id: string, form = "") =>
  (old: Choice) =>
    withFood(old, {
      food: {
        id,
        name,
        form,
        state: "curated",
        category_id: null,
        household_id: null,
        selection_evidence: { suggestion: id, alternatives: [] },
      },
    }).choice;
const bread = pick("Bread flour", "food:bread-flour");
const substitute = (old: Choice) =>
  withFood(old, {
    food: {
      id: "food:oil",
      name: "Oil",
      form: "",
      state: "curated",
      category_id: null,
      household_id: null,
      relationship: {
        id: "rel",
        source_id: "food:oil",
        target_id: "food:butter",
        kind: "substitute",
        note: "",
        target_name: "Butter",
      } as never,
    },
    factor: "3/4",
    unit: "g",
  }).choice;

const merge = (hand: Interpretation, from: string, to: string) =>
  mergeReading(read, hand, from, to);
const only = (result: { reading: Interpretation | null }) =>
  result.reading!.requirements[0].choices[0];

describe("other words on a line with values set by hand", () => {
  test("another amount keeps the food", async () => {
    const hand = byHand("200 g flour", bread);
    const result = await merge(hand, "200 g flour", "250 g flour");
    expect(only(result)).toMatchObject({
      id: "c1",
      food: "Bread flour",
      food_id: "food:bread-flour",
      amount: { value: "250", unit: "g" },
      selection_evidence: { suggestion: "food:bread-flour" },
    });
    expect(result.reading).toMatchObject({
      source_text: "250 g flour",
      needs_review: false,
      requirements: [{ id: "r1" }],
    });
    expect(result.reading).not.toHaveProperty("automatic");
    expect([result.lost, result.unmatched]).toEqual([[], false]);
  });

  test("a reading by older rules never hides an amount", async () => {
    // The app read this line as 100 g once, and a cook called that right.
    const sum = { ...measured("0"), value: null, sum: [g100, g200] };
    const said = "100 g butter, plus 200 g butter";
    READ[said] = READ[said + ", cold"] = reading(
      [choice("Butter", "food:butter", sum)],
      { parser_version: "ingredient-rules-10+x" },
    );
    const older = { parser_version: "ingredient-rules-9+x" };
    const hand = byHand(said, (old) => ({ ...old, amount: g100 }), older);
    const result = await merge(hand, said, said + ", cold");
    // It still belongs to the old words, so it counts for nothing until a cook checks it.
    expect(result.reading?.source_text).not.toBe(said + ", cold");
    expect(result.unmatched).toBe(true);

    // The same amount under both rules stays the cook's.
    const plain = byHand("200 g flour", bread, older);
    const kept = await merge(plain, "200 g flour", "250 g flour");
    expect(only(kept)).toMatchObject({
      food: "Bread flour",
      amount: { value: "250" },
    });

    // An amount that a cook typed over the rules of now is the cook's too.
    const now = { parser_version: "1" };
    const typed = byHand(
      "200 g flour",
      (old) => ({ ...old, amount: g100 }),
      now,
    );
    const mine = await merge(typed, "200 g flour", "200 g flour");
    expect(only(mine)).toMatchObject({ amount: { value: "100" } });
  });

  test("the plural of the same food is the same food", async () => {
    const hand = byHand("1 onion", pick("Yellow onion", "food:yellow-onion"));
    const result = await merge(hand, "1 onion", "2 onions");
    expect(only(result)).toMatchObject({
      food_id: "food:yellow-onion",
      amount: { value: "2" },
    });
  });

  test("a weight stays with its amount, and goes when that changes", async () => {
    const hand = byHand("1 cup flour", (old) => ({
      ...old,
      equivalents: [g120],
    }));
    const sifted = await merge(hand, "1 cup flour", "1 cup flour, sifted");
    expect(only(sifted)).toMatchObject({
      equivalents: [g120],
      preparation: ["sifted"],
    });
    expect(sifted.lost).toEqual([]);
    const doubled = await merge(hand, "1 cup flour", "2 cups flour");
    // Nothing by hand is left, so the server reads the line.
    expect(doubled).toMatchObject({ reading: null, lost: ["120 g"] });
  });

  test("another food clears what belongs to the old one, and keeps the note", async () => {
    const hand = byHand("1 cup flour", (old) => ({
      ...bread(old),
      equivalents: [g120],
      notes: "The good one",
    }));
    const result = await merge(hand, "1 cup flour", "1 cup rice");
    expect(only(result)).toMatchObject({
      food: "Rice",
      food_id: "food:rice",
      amount: { value: "1", unit: "cup" },
      notes: "The good one",
      // The app found it, so nobody chose it.
      selection_evidence: null,
    });
    expect(only(result).equivalents ?? []).toEqual([]);
    expect(result.lost).toEqual(["Bread flour", "120 g"]);
  });

  test("a food that was removed stays away", async () => {
    const hand = byHand("200 g flour", (old) => ({ ...old, food_id: null }));
    const result = await merge(hand, "200 g flour", "250 g flour");
    expect(only(result)).toMatchObject({
      food_id: null,
      amount: { value: "250" },
    });
    const other = await merge(hand, "200 g flour", "1 cup rice");
    expect(other).toMatchObject({
      reading: null,
      lost: ["that it has no food"],
    });
  });

  test("a substitute follows the amount in the same unit only", async () => {
    const hand = byHand("100 g butter", substitute);
    expect(hand.requirements[0].choices[0].amount.value).toBe("75");
    const result = await merge(hand, "100 g butter", "200 g butter");
    expect(only(result)).toMatchObject({
      food: "Oil",
      amount: { value: "150", unit: "g" },
      substitution: { requested_amount: { value: "200", unit: "g" } },
    });
    const cups = await merge(hand, "100 g butter", "2 cups butter");
    expect(cups).toMatchObject({ unmatched: true, lost: [] });
    expect(cups.reading).toEqual({ ...hand, source_text: "100 g butter" });
  });

  test.each(["2 cups milk", "1 cup milk or cream", "a handful of something"])(
    "nothing is guessed when the parts do not match · %s",
    async (words) => {
      const hand = byHand("1 cup milk", (old) => old);
      hand.requirements[0].choices.push(
        choice("Whole milk", "food:whole-milk", cup),
      );
      const result = await merge(hand, "1 cup milk", words);
      expect(result.unmatched).toBe(true);
      expect(result.reading).toEqual({ ...hand, source_text: "1 cup milk" });
    },
  );

  test("optional and unread words are groups of their own", async () => {
    const hand = byHand(
      "1 cup flour",
      (old) => old,
      { unresolved: ["the red bag"] },
      { optional: true },
    );
    const result = await merge(hand, "1 cup flour", "2 cups flour");
    expect(result.reading).toMatchObject({
      unresolved: ["the red bag"],
      requirements: [{ optional: true, divided: false }],
    });
    expect(only(result).amount.value).toBe("2");
    const not = byHand(
      "1 cup flour, optional",
      (old) => old,
      {},
      { optional: false, divided: true },
    );
    const plain = await merge(not, "1 cup flour, optional", "2 cups flour");
    expect(plain.lost).toEqual([]);
    expect(plain.reading!.requirements[0]).toMatchObject({
      optional: false,
      divided: true,
    });
  });

  test("a reading that a cook only confirmed is read anew", async () => {
    const hand = byHand("200 g flour", (old) => ({ ...old, food: "flour" }));
    expect(await merge(hand, "200 g flour", "1 cup rice")).toMatchObject({
      reading: null,
      lost: [],
      unmatched: false,
    });
  });

  test("each other field that goes is named", () => {
    const old = READ["1 cup flour"];
    const hand = byHand("1 cup flour", (one) => ({
      ...one,
      amount: measured("3", "cup"),
      size: "large",
      preparation: ["warm"],
      package: { ...measured("400", "g") },
      basis: "purchase",
      additional: [{ ...measured("1", "tbsp"), purpose: "dusting" }],
    }));
    const now = reading([
      choice("Flour", "food:flour", measured("2", "cup"), {
        size: "small",
        preparation: ["sifted"],
      }),
    ]);
    expect(reread(hand, old, now, "x").lost).toEqual([
      "3 cup",
      "400 g",
      "what the amount is measured of",
      "1 tbsp for dusting",
      "warm",
      "large",
    ]);
  });
});

describe("what a save does about a reading", () => {
  const line = (
    text: string,
    interpretation?: Interpretation | null,
  ): Line => ({ id: "l", text, interpretation });
  const chosen = byHand("200 g flour", bread);

  test.each<[string, Line, Line | undefined, string]>([
    ["untouched", line("a", chosen), line("a", chosen), "keep"],
    [
      "out of date before it was opened",
      line("a", { ...chosen, source_text: "b" }),
      line("a", { ...chosen, source_text: "b" }),
      "keep",
    ],
    [
      "out of date and corrected",
      line("a", { ...chosen, source_text: "b", needs_review: true }),
      line("a", {
        ...byHand("1 cup flour", bread),
        source_text: "b",
        needs_review: true,
      }),
      "keep",
    ],
    [
      "out of date, other words",
      line("c", { ...chosen, source_text: "b", needs_review: true }),
      line("a", { ...chosen, source_text: "b", needs_review: true }),
      "merge",
    ],
    ["new", line("a"), undefined, "server"],
    ["never read, other words", line("b"), line("a"), "server"],
    ["never read, same words", line("a"), line("a"), "keep"],
    [
      "found by the app, other words",
      line("b", { ...chosen, automatic: true, source_text: "a" }),
      line("a", { ...chosen, automatic: true, source_text: "a" }),
      "server",
    ],
    [
      "set by hand, other words",
      line("b", { ...chosen, source_text: "a" }),
      line("a", { ...chosen, source_text: "a" }),
      "merge",
    ],
    [
      "set by hand from the words now",
      line("b", { ...chosen, source_text: "b" }),
      line("a"),
      "keep",
    ],
    [
      "set by hand in other words, and the old words are back",
      line("a", { ...chosen, source_text: "b" }),
      line("a"),
      "merge",
    ],
  ])("%s", (_, now, saved, does) => {
    expect(readingOf(now, now.text, saved).does).toBe(does);
  });

  test("a reading without its words was read from those of the saved line", () => {
    const saved = line("200 g flour", chosen);
    expect(readingOf({ ...saved, text: "x" }, "x", saved)).toMatchObject({
      does: "merge",
      words: "200 g flour",
    });
  });

  test("words with a food that nobody may match again", () => {
    const document = {
      ingredients: [
        line("200 g flour", chosen),
        line("2 eggs", { ...chosen, automatic: true }),
        line("salt"),
      ],
    } as Document;
    expect([...decidedWords(document)]).toEqual(["200 g flour", "salt"]);
    expect(decidedWords(null).size).toBe(0);
  });
});

test("an amount in words", () => {
  expect(
    amountLabel({
      ...measured("1"),
      value: null,
      min: "1",
      max: "2",
      source_unit: "cups",
      unit: "cup",
      approximate: true,
    }),
  ).toBe("about 1–2 cups");
  expect(amountLabel({ ...measured("1"), sum: [cup, g200] })).toBe(
    "1 cup + 200 g",
  );
});
