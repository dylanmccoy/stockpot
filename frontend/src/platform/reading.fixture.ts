import type { Line } from "./api";
import type { Amount, Choice, Interpretation } from "./IngredientReview";

const FOODS: Record<string, [name: string, id: string]> = {
  flour: ["Flour", "food:flour"],
  rice: ["Rice", "food:rice"],
  milk: ["Milk", "food:milk"],
  onion: ["Onion", "food:onion"],
  onions: ["Onion", "food:onion"],
  egg: ["Egg", "food:egg"],
  eggs: ["Egg", "food:egg"],
};
const UNITS: Record<string, string> = { cups: "cup" };

/** Stands in for the reader of the server, for lines such as "2 cups flour, sifted". */
export function readLine({
  text,
  match,
}: {
  text: string;
  match?: boolean;
}): Interpretation {
  const [, value, unit, words = text, after] =
    /^(\d+) (?:(g|cups?) )?([^,]+)(?:, (.*))?$/.exec(text) ?? [];
  const [name, id] = (match && FOODS[words]) || [words, null];
  const amount: Amount = {
    kind: value ? "measured" : "unspecified",
    value: value ?? null,
    min: null,
    max: null,
    unit: unit ? (UNITS[unit] ?? unit) : null,
    approximate: false,
  };
  return {
    parser_version: "test-1",
    needs_review: false,
    source_text: text,
    ...(id ? { automatic: true } : {}),
    requirements: [
      {
        id: null,
        optional: false,
        divided: false,
        choices: [
          {
            id: null,
            food: name,
            food_id: id,
            amount,
            package: null,
            size: null,
            preparation: after ? [after] : [],
            form_constraint: null,
            purpose: null,
            notes: null,
          },
        ],
      },
    ],
    unresolved: [],
  };
}

/** A saved line that the app read by itself. */
export function readBefore(id: string, text: string): Line {
  const reading = readLine({ text, match: true });
  return {
    id,
    text,
    interpretation: {
      ...reading,
      requirements: reading.requirements.map((need, r) => ({
        ...need,
        id: `${id}-r${r}`,
        choices: need.choices.map((choice, c) => ({
          ...choice,
          id: `${id}-c${c}`,
        })),
      })),
    },
  };
}

/** A saved line whose first food a cook changed. */
export function setByHand(
  id: string,
  text: string,
  change: Partial<Choice>,
): Line {
  const line = readBefore(id, text);
  const { automatic: _mark, ...reading } = line.interpretation!;
  const [need, ...others] = reading.requirements;
  const [choice, ...more] = need.choices;
  return {
    ...line,
    interpretation: {
      ...reading,
      requirements: [
        { ...need, choices: [{ ...choice, ...change }, ...more] },
        ...others,
      ],
    },
  };
}
export const BREAD = { food: "Bread flour", food_id: "food:bread-flour" };
