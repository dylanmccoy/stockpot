import { readableText, toNumber } from "./readableAmount";
import type {
  ComponentUse,
  Document,
  EngineeringAction,
  RecipeOutput,
} from "./api";
import {
  formatAmount,
  plannedInput,
  sumAmounts,
  unitIn,
  UNRESOLVED,
  type PlanNote,
} from "./EngineeringTable";
import type { PlannedLine } from "./mealApi";
import { amountNeeded } from "./PlanBatches";
import type { CookPlanView } from "./RecipeFormat";

type Requirement = NonNullable<CookPlanView["requirements"]>[number];

/** What a line takes beside its own amount, which the server lists apart from it. */
const besides = (details: string[] = []) =>
  details.flatMap((detail) => {
    const [, check, amount] =
      /^(Original additional use, verify:|Additional) (.*)$/.exec(detail) ?? [];
    return amount
      ? [
          (check === "Additional" ? "plus " : "check the original's ") +
            readableText(amount),
        ]
      : [];
  });

/** The food a plan takes for a requirement instead of the first one written, if any. */
const foodOf = ({ food, choices, selection }: Requirement) =>
  selection.substitute
    ? food + " (substitute)"
    : selection.choice_id !== choices[0]?.id
      ? food
      : undefined;

/** Whether the chosen alternative has another amount than the one the steps share out. */
function hasOwnAmount(req: Requirement, document: Document) {
  const choices =
    document.ingredients
      .find((l) => l.id === req.ingredient_id)
      ?.interpretation?.requirements.find((r) => r.id === req.id)?.choices ??
    [];
  const chosen = choices.find((c) => c.id === req.selection.choice_id);
  const [first] = choices;
  return (
    !!chosen &&
    chosen !== first &&
    (["value", "min", "max", "unit"] as const).some(
      (part) => (chosen.amount[part] ?? null) !== (first.amount[part] ?? null),
    )
  );
}

/**
 * What a plan makes of one included food, or null when nothing it shows has changed. Lines
 * and steps both ask here, so they never disagree.
 */
function changeOf(req: Requirement, document: Document) {
  const original = req.choices[0];
  const { substitute, choice_id } = req.selection;
  const kept = toNumber(req.scale_factor) === 1;
  // Part of the line that nobody read, such as “plus 1 tbsp for greasing”.
  const unread = kept
    ? []
    : (
        document.ingredients.find((l) => l.id === req.ingredient_id)
          ?.interpretation?.unresolved ?? []
      ).filter((fragment) => /^plus\b/i.test(fragment));
  // “To taste” is the same at every scale.
  const scales =
    !kept &&
    (unread.length > 0 ||
      [req.display, ...(req.details ?? [])].some((text) => /\d/.test(text)));
  if (
    !substitute &&
    choice_id === original?.id &&
    (!original?.food || req.food === original.food) &&
    !scales
  )
    return null;
  return [
    (req.estimated ? "Approximately " : "") +
      readableText(req.display) +
      " " +
      req.food +
      (substitute ? " (substitute)" : ""),
    ...besides(req.details),
    ...unread.map((fragment) => `“${fragment}” is not scaled`),
  ].join(", ");
}

/** What the reader's plan changes, by ingredient line. Unchanged lines have no entry. */
export function planNotes(
  { document }: { document: Document },
  plan: Omit<CookPlanView, "revision_id">,
) {
  const notes = new Map<string, PlanNote[]>();
  const add = (line: string, note: PlanNote) =>
    notes.set(line, [...(notes.get(line) ?? []), note]);
  const requirements = plan.requirements ?? [];
  const count = (line: string) =>
    requirements.filter((r) => r.ingredient_id === line).length;
  for (const req of requirements) {
    if (!req.included)
      add(req.ingredient_id, {
        text: count(req.ingredient_id) > 1 ? "Omitted " + req.food : "Omitted",
        omitted: true,
        factor: "1",
      });
    else {
      const text = changeOf(req, document);
      const { substitute, substitution_factor } = req.selection;
      if (text)
        add(req.ingredient_id, {
          text,
          factor: substitute ? substitution_factor : "1",
          food: foodOf(req),
          ownAmount: hasOwnAmount(req, document),
        });
    }
  }
  const scale = plan.scale ?? "1";
  const totals = document.engineering?.totals ?? [];
  for (const line of document.ingredients) {
    if (!line.id || count(line.id)) continue;
    const total = totals.find((t) => t.ingredient_id === line.id);
    const parts = (plan.engineering_inputs ?? []).filter(
      (i) => i.source === "ingredient" && i.source_id === line.id,
    );
    if (
      total &&
      parts.length &&
      parts.every((i) => i.resolved_quantity !== null)
    ) {
      const sum = sumAmounts(parts.map((i) => i.resolved_quantity!));
      const amount = formatAmount(sum, total.unit);
      if (toNumber(scale) !== 1 || sum !== sumAmounts([total.quantity])) {
        add(line.id, { text: amount, factor: "1" });
      }
    } else if (toNumber(scale) !== 1) {
      add(line.id, {
        text:
          total && !parts.length
            ? formatAmount(total.quantity, total.unit, scale)
            : "Not scaled, amount not recognised",
        factor: "1",
      });
    }
  }
  return notes;
}

/**
 * How much of a linked recipe the reader's plan needs, or null when it keeps the amount as
 * written. The server works it out for every link, whatever its revision or source.
 */
export function linkNote(
  use: ComponentUse,
  { scale = "1", uses = [] }: Pick<CookPlanView, "scale" | "uses">,
) {
  if (toNumber(scale) === 1) return null;
  const planned = uses.find((u) => u.path.length === 1 && u.path[0] === use.id);
  return planned ? `${amountNeeded(planned)} of ${use.label}` : UNRESOLVED;
}

/**
 * What the reader's plan gives one input of an action, or null when it keeps the amount as
 * written. The number is the one the engineering table shows.
 */
export function inputNote(
  document: Document,
  plan: Pick<CookPlanView, "scale" | "engineering_inputs">,
  notes: Map<string, PlanNote[]>,
  action: EngineeringAction,
  position: number,
) {
  const input = action.inputs[position];
  const planned = plannedInput(
    document,
    plan.engineering_inputs ?? [],
    notes,
    action,
    position,
  );
  if (planned === "omitted") return "Omitted";
  const changes = notes.get(input.source_id) ?? [];
  const changed = toNumber(plan.scale ?? "1") !== 1 || changes.length > 0;
  // Using a whole result, or a share of an unmeasured one, is not an unknown amount.
  if (!planned && (input.source === "output" || !changed)) return null;
  const amount = planned ?? "amount unknown";
  const foods = changes.flatMap((note) => note.food ?? []);
  const line = document.ingredients.find((l) => l.id === input.source_id);
  if (foods.length && (line?.interpretation?.requirements.length ?? 0) > 1)
    return `${amount}, with ${foods.join(" and ")}`;
  if (foods.length)
    return planned ? `${amount} ${foods[0]}` : `${foods[0]}, ${amount}`;
  const same =
    input.quantity !== undefined
      ? formatAmount(input.quantity, unitIn(document.engineering!, input)) ===
        planned
      : !changed;
  return same ? null : amount;
}

/**
 * What the reader's plan makes of an output's yield, or null when it keeps it as written. A
 * yield belongs to the recipe's own proportions, so it scales only while every amount does.
 */
export function yieldNote(
  output: RecipeOutput,
  document: Document,
  { scale = "1", requirements = [] }: CookPlanView,
) {
  if (!output.yield) return null;
  const follows = (factor = "1") => toNumber(factor) === toNumber(scale);
  const read = new Set(requirements.map((req) => req.ingredient_id));
  const alike =
    requirements.every(
      (req) =>
        req.included &&
        follows(req.scale_factor) &&
        toNumber(req.selection.substitution_factor) === 1 &&
        !hasOwnAmount(req, document),
    ) &&
    // The factor of a line's requirement already counts what the steps hold of it.
    (document.engineering?.actions ?? [])
      .flatMap((action) => action.inputs)
      .every(
        ({ scale_mode = "proportional", custom_factor, source_id }) =>
          scale_mode === "proportional" ||
          read.has(source_id) ||
          follows(scale_mode === "custom" ? custom_factor : "1"),
      );
  if (!alike)
    return "Not worked out, because its amounts do not all change alike";
  return follows("1")
    ? null
    : formatAmount(output.yield.amount, output.yield.unit, scale);
}

export const WAITING = "waits for you to confirm its amount";

/** A word without its plural, so that “potato” finds “potatoes”. */
const stem = (word: string) =>
  word
    .toLowerCase()
    .replace(/(ies|ie|y)$/, "i")
    .replace(/(es|s|e)$/, "");
const stems = (text: string) =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => /\p{L}/u.test(word))
    .map(stem);
/** The word that names the food itself, such as “butter” in “cold butter, diced”. */
const lastWord = (food: string) => stems(food.split(/[,(]/)[0]).slice(-1)[0];

/**
 * What the plan changes in the foods each step names, since its words stay as written.
 * Nobody knows how much of a line one written step takes, or which lines hold the same food.
 * So each note quotes one ingredient line and gives that line's total, which is true at any
 * step. A scaled or changed recipe has an entry for every step, also for those that name no
 * food, since its linked portions change too.
 */
export function stepNotes({
  document,
  requirements = [],
  notes,
  waiting,
  scale,
}: {
  document: Document;
  requirements?: PlannedLine[];
  /** What `planNotes` says of the ingredient lines. */
  notes: Map<string, PlanNote[]>;
  /** Lines whose own scaling the cook has not confirmed. */
  waiting: Set<string>;
  scale: string;
}) {
  if (!notes.size && toNumber(scale) === 1) return new Map<string, string[]>();
  const foods = requirements.map((req) => {
    const { included, ingredient_id, choices, selection, food } = req;
    const source = document.ingredients.find((l) => l.id === ingredient_id);
    const line = `“${source?.text}”`;
    // Any part that nobody read may hold more of the food.
    const read = source?.interpretation?.unresolved.length
      ? " as far as the line was read"
      : "";
    const shared =
      requirements.filter((r) => r.ingredient_id === ingredient_id).length > 1;
    const quoted = shared ? `${choices[0]?.food} in ${line}` : line;
    const change = changeOf(req, document);
    return {
      changed: !included || waiting.has(ingredient_id) || !!change,
      words: new Set(
        [
          choices[0]?.food,
          choices.find((c) => c.id === selection.choice_id)?.food,
          food,
        ].map((name) => lastWord(name ?? "")),
      ),
      text: !included
        ? `Omit ${choices[0]?.food}, ${line}`
        : waiting.has(ingredient_id)
          ? `${quoted} ${WAITING}`
          : change
            ? `${quoted}, in total for this recipe${read}: ${change}`
            : toNumber(req.scale_factor) === 1
              ? `${quoted}: as written`
              : null,
    };
  });
  return new Map(
    document.steps.flatMap((step) => {
      if (!step.id) return [];
      const named = new Set(stems(step.text));
      const found = foods.filter(({ words }) =>
        [...words].some((word) => word && named.has(word)),
      );
      const told = found.some((f) => f.changed) ? found : [];
      return [[step.id, told.flatMap((f) => f.text ?? [])] as const];
    }),
  );
}
