import type { Document, Line, Reply } from "../api";
import type { Amount, Interpretation } from "../IngredientReview";
import { typedAmount } from "../readableAmount";
import { CONVENTIONS } from "./line/HowWorkedOut";

export type Change = Reply<"RecipeChange">;
type Measure = { amount: string; unit: string };
type Named = {
  label?: string;
  title?: string;
  yield?: Measure;
  revision_id?: string;
} & Partial<Measure>;

const PARTS: Record<string, string> = {
  ingredients: "ingredient",
  steps: "step",
  ingredient_groups: "group of ingredients",
  instruction_groups: "group of steps",
};
const NUMBERS: Record<string, [name: string, unit: string]> = {
  servings: ["Servings", ""],
  total_minutes: ["Total time", " min"],
};
/** What someone wrote. The marks show where it starts and ends. */
const quoted = (words: string) => `“${words}”`;
const became = (before: string, after: string) =>
  `${quoted(before)} became ${quoted(after)}`;

type Counted = Partial<
  Pick<Amount, "value" | "min" | "max" | "unit" | "kind">
> & { sum?: Counted[] | null };
function amountOf(amount: Counted): string {
  if (amount.sum) return amount.sum.map(amountOf).join(" + ");
  const { value, min, max, unit } = amount;
  const count = value
    ? typedAmount(value, unit ?? "")
    : min &&
      typedAmount(min, unit ?? "") + "–" + typedAmount(max ?? "", unit ?? "");
  const kind = amount.kind === "unspecified" ? null : amount.kind;
  // A counted food, such as 2 eggs, has no unit that a cook would say.
  return [count || kind?.replace(/_/g, " "), unit === "unit" ? null : unit]
    .filter(Boolean)
    .join(" ");
}

/** The foods of a line, and the amounts that the app read in it. */
function readAs(read: Interpretation | null | undefined) {
  const choices = (read?.requirements ?? []).map((each) => each.choices);
  const say = (word: (choice: (typeof choices)[number][number]) => string) =>
    choices.map((all) => all.map(word).join(" or ")).join(" and ");
  return {
    foods: say((choice) => choice.food),
    all: say((choice) =>
      [amountOf(choice.amount as Counted), choice.food]
        .filter(Boolean)
        .join(" "),
    ),
  };
}

/** What changed about one line, whose words may be the same. */
function lineWords(before: Line, after: Line, part: string): string[] {
  const now = quoted(after.text);
  const found: string[] = [];
  if (before.text !== after.text) found.push(became(before.text, after.text));
  if ((before.group ?? "") !== (after.group ?? ""))
    found.push(
      after.group
        ? `${now} is now under ${quoted(after.group)}`
        : `${now} is no longer under ${quoted(before.group!)}`,
    );
  if (!!before.optional !== !!after.optional)
    found.push(`${now} is ${after.optional ? "now" : "no longer"} optional`);
  const [was, is] = [
    readAs(before.interpretation),
    readAs(after.interpretation),
  ];
  // New words about a new food say so themselves.
  if (
    is.foods &&
    was.foods !== is.foods &&
    (before.text === after.text ||
      !after.text.toLowerCase().includes(is.foods.toLowerCase()))
  )
    found.push(`${now} now counts as ${is.foods}`);
  else if (before.text === after.text && is.all !== was.all)
    found.push(
      is.all
        ? `${now} is now read as ${is.all}`
        : `${now} no longer counts as a food`,
    );
  if (!!before.unresolved !== !!after.unresolved)
    found.push(
      after.unresolved
        ? `${now} now has an open question`
        : `The question about ${now} is settled`,
    );
  return found.length ? found : [`The details of the ${part} ${now} changed`];
}

/** An output or a linked recipe, with its amount. */
const namedWords = ({ label = "", amount, unit, yield: made }: Named) => {
  const measure = made ?? (amount ? { amount, unit: unit ?? "" } : null);
  if (!measure) return quoted(label);
  const count = typedAmount(measure.amount, measure.unit);
  return measure.unit === "unit"
    ? `${count} ${quoted(label)}`
    : `${count} ${measure.unit} of ${quoted(label)}`;
};

function changeWords(change: Change): string[] {
  const { kind, field = "" } = change;
  if (kind === "title")
    return ["The name " + became(String(change.before), String(change.after))];
  if (field in NUMBERS) {
    const [name, unit] = NUMBERS[field];
    const { before, after } = change as Record<string, unknown>;
    if (before === undefined) return [`${name}: ${after}${unit}, new`];
    if (after === undefined) return [`${name}: no longer given`];
    return [`${name}: from ${before} to ${after}${unit}`];
  }
  if (field === "engineering")
    return [
      !change.before
        ? "The diagram is new"
        : !change.after
          ? "The diagram is gone"
          : "The diagram changed",
    ];
  if (field === "outputs" || field === "components") {
    const [before, after] = [change.before, change.after] as Named[];
    const uses = field === "components";
    if (!before)
      return [`${uses ? "Now uses" : "Now makes"} ${namedWords(after)}`];
    if (!after)
      return [
        `No longer ${uses ? "uses" : "makes"} ${quoted(before.label ?? "")}`,
      ];
    const [was, is] = [namedWords(before), namedWords(after)];
    if (was !== is) return [`${was} became ${is}`];
    return [
      uses && before.revision_id !== after.revision_id
        ? `${is} comes from another version of that recipe`
        : `The details of ${is} changed`,
    ];
  }
  const part = PARTS[field] ?? "part";
  if (field.endsWith("_groups")) {
    const [before, after] = [change.before, change.after] as Named[];
    const name = quoted((after ?? before)?.title ?? "");
    if (kind === "added") return [`New ${part}: ${name}`];
    if (kind === "removed") return [`The ${part} ${name} is gone`];
    if (kind === "moved") return [`The ${part} ${name} moved`];
    return [`The ${part} ${became(before?.title ?? "", after?.title ?? "")}`];
  }
  const [before, after] = [change.before, change.after] as Line[];
  if (kind === "added") return [`New ${part}: ${quoted(after.text)}`];
  if (kind === "removed") return [`The ${part} ${quoted(before.text)} is gone`];
  if (kind === "moved")
    return [
      `The ${part} ${quoted(before.text)} moved from place ${change.from! + 1} to ${change.to! + 1}`,
    ];
  return lineWords(before, after, part);
}

/**
 * What differs between two versions, in plain words. The server leaves out what the recipe
 * measures in, so that comes from the documents.
 */
export function changesInWords(
  changes: Change[],
  before: Document,
  after: Document,
): string[] {
  const measures = ({ convention }: Document) =>
    convention ? CONVENTIONS[convention] : "not given";
  return [
    ...changes.flatMap(changeWords),
    ...(measures(before) === measures(after)
      ? []
      : [`Measurements: from ${measures(before)} to ${measures(after)}`]),
  ];
}
