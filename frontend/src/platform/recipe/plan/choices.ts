import type { Recipe, Reply } from "../../api";
import { mergeChecks, mergeValue, sameValue } from "../../draftMerge";
import {
  pathNames,
  type ComponentChoice,
  type PlanExpansion,
  type PlanSelection,
} from "../../PlanBatches";
import { typedChoices } from "../../PreparedStock";
import { readableFraction } from "../../readableAmount";
import { AMOUNT } from "../../shopping/lines";
import { exact, written } from "../exact";
import { planOf } from "../planView";

/** What stock has for one line, and the foods in it that would do. */
export type StockRow = {
  requirement_id: string;
  food_id: string | null;
  food: string;
  unit: string | null;
  food_preference?: { value: string; reason: string };
  needed: string[] | null;
  allocated: string | null;
  shortfall: string | null;
  /** Stock or a conversion is an estimate. A covered range is not one. */
  approximate: boolean;
  quantity_unverified?: boolean;
  stock_detail: Array<{
    unit: string;
    state: string;
    basis: string;
    value: string;
    estimated: number;
    stale: number;
  }>;
  options: Array<{
    choice_id: string;
    food_id: string | null;
    food: string;
    status: string;
    /** Some of it is there. */
    available: boolean;
  }>;
};
type Loose =
  | "batches"
  | "uses"
  | "component_choices"
  | "prepared_stock"
  | "expansion"
  | "stock_check"
  | "steps"
  | "unresolved"
  | "checklist"
  | "requirements";
export type PlannedNeed = Reply<"CookingPlan">["requirements"][number] & {
  optional_preference?: { origin: string; reason: string };
};
/**
 * The cooking plan of one person for one recipe, as the server returned it. Only the reply to a save
 * can lack its `summary`, when the plan was saved and the rest could not be worked out.
 */
export type Plan = Omit<Reply<"SavedCookingPlan">, Loose> &
  PlanExpansion & {
    requirements: PlannedNeed[];
    stock_check?: { rows: StockRow[]; search_limited: boolean };
    checklist?: Record<
      "ingredients" | "steps",
      Array<{ id: string; text: string }>
    >;
    steps: Array<{
      id: string;
      text: string;
      planned_text: string;
      adjustments: string[];
    }>;
    unresolved: Array<{ text: string; fragments?: string[] }>;
  };
export const readPlan = (reply: Reply<"SavedCookingPlan">) =>
  planOf(reply) as unknown as Plan;

/** What a cook chose for a recipe. The servings are those of the last save. */
export type Work = {
  scale: string;
  selections: Record<string, PlanSelection>;
  checked: string[];
  choices: ComponentChoice[];
};
export const chosen = (plan: Plan): Work => ({
  scale: plan.scale,
  selections: plan.selections,
  checked: plan.checked,
  choices: typedChoices(plan.component_choices),
});
/** The same recipe before anybody chose anything for it. */
export const asWritten = (plan: Plan): Plan => ({
  ...plan,
  ...{ version: 0, checked: [], component_choices: [] },
  selections: Object.fromEntries(
    plan.requirements.map(({ id, choices }) => [
      id,
      {
        ...{ choice_id: choices[0].id, explicit: false, stock_food_id: null },
        ...{ included: true, inclusion_explicit: false },
        ...{ substitute: null, substitution_factor: "1" },
        ...{ scale_mode: "normal", custom_factor: "1" },
        measurement_context: "",
      } satisfies PlanSelection,
    ]),
  ),
});
/** The plan was made for an earlier recipe, so nothing uses it. */
export const isOld = (plan: Plan) =>
  plan.version > 0 && plan.revision_id !== plan.current_revision;

/** Names a saved plan. The edits of a draft belong to one of these. */
export const revisionOf = (plan: Plan) => plan.revision_id + ":" + plan.version;
/** The request for these choices, to work out or to save, against the plan they were made on. */
export function requestOf(work: Work, revision: string, scale = work.scale) {
  const [base_revision, version] = revision.split(":");
  return {
    ...{ base_revision, version: Number(version), scale },
    ...{ selections: work.selections, checked: work.checked },
    component_choices: work.choices,
  };
}

/** Which food it is, apart from the one that stock picked by itself. */
const foodOf = (s: PlanSelection) => ({
  explicit: s.explicit,
  choice_id: s.explicit ? s.choice_id : null,
  stock_food_id: s.explicit ? (s.stock_food_id ?? null) : null,
  substitute: s.substitute,
  substitution_factor: s.substitution_factor,
});
/** “50.0” and “50” are one amount. What is not a number yet stays as it was typed. */
const amountOf = (text: string | undefined) =>
  text && AMOUNT.test(text) ? written(exact(text)) : text || undefined;
/** An amount that follows the servings again can still hold its old factor, which does nothing. */
const factorOf = (s: PlanSelection) =>
  s.scale_mode === "custom" ? amountOf(s.custom_factor) : undefined;
const plainLines = (selections: Work["selections"]) =>
  Object.fromEntries(
    Object.entries(selections).map(([id, s]) => [
      id,
      {
        ...{ ...s, ...foodOf(s) },
        substitution_factor: amountOf(s.substitution_factor),
        custom_factor: factorOf(s),
      },
    ]),
  );
export const plainLink = (choice: ComponentChoice) => ({
  ...choice,
  selections: plainLines(choice.selections),
  sourcing: choice.sourcing ?? "make",
  stock_amount: amountOf(choice.stock_amount),
  extra_amount: amountOf(choice.extra_amount),
});
/**
 * Whether two sets of choices use the same foods and amounts, however the server writes an amount
 * and in whatever order it lists linked recipes. Ticks and servings do not count.
 */
export function sameFoods(a: Work, b: Work) {
  const plain = ({ selections, choices }: Work) => [
    plainLines(selections),
    Object.fromEntries(
      choices.map((choice) => [at(choice.path), plainLink(choice)]),
    ),
  ];
  return sameValue(plain(a), plain(b));
}
/** The same foods, amounts and ticks. */
export const sameChoices = (a: Work, b: Work) =>
  sameFoods(a, b) && sameValue([...a.checked].sort(), [...b.checked].sort());

/** What one line takes, in words that tell two choices apart. */
function saysOf(s: PlanSelection, need: PlannedNeed, plan: Plan) {
  if (!s.included) return "left out";
  const stock =
    s.stock_food_id &&
    plan.stock_check?.rows
      .find(({ requirement_id }) => requirement_id === need.id)
      ?.options.find(({ food_id }) => food_id === s.stock_food_id)?.food;
  const factor = s.substitution_factor;
  return [
    s.substitute
      ? s.substitute + (factor === "1" ? "" : ` at ${factor} of the amount`)
      : s.explicit
        ? stock || need.choices.find(({ id }) => id === s.choice_id)?.food
        : "picked for you",
    s.scale_mode === "fixed" && "the original amount",
    s.scale_mode === "custom" && s.custom_factor + " times the amount",
    s.measurement_context && `measured “${s.measurement_context}”`,
  ]
    .filter(Boolean)
    .join(", ");
}
const SOURCES = {
  make: "make what is missing",
  buy: "buy what is missing",
  make_all: "make all of it",
};
/** A choice for a linked recipe in words. Amounts stay exact, so that two sides rarely look alike. */
const linkSays = (choice: ComponentChoice | null | undefined) =>
  !choice
    ? "nothing chosen"
    : [
        SOURCES[choice.sourcing ?? "make"],
        choice.stock_amount && choice.stock_amount + " from stock",
        choice.extra_amount && choice.extra_amount + " extra",
        choice.retained_food_id && "keep the extra",
        choice.separate && "a separate batch",
        choice.measurement_context &&
          `measured “${choice.measurement_context}”`,
        Object.keys(choice.selections).length > 0 &&
          "amounts of its own: " +
            Object.values(choice.selections)
              .map((s) =>
                s.scale_mode === "custom" ? s.custom_factor : s.scale_mode,
              )
              .join(", "),
      ]
        .filter(Boolean)
        .join(", ");

const at = (path: string[]) => JSON.stringify(path);
const byPath = (list: ComponentChoice[]) =>
  new Map(list.map((choice) => [at(choice.path), choice]));

/** One food that two devices chose differently. */
export type Difference = { food: string; there: string; here: string };
/**
 * Both sides in words. They can read the same and still differ, such as in the version of a linked
 * recipe, or in which of its lines has an amount of its own.
 */
const apart = (there: string, here: string) => ({
  there: there === here ? "chosen differently" : there,
  here,
});
function lineApart(
  theirs: PlanSelection,
  mine: PlanSelection,
  need: PlannedNeed,
  plan: Plan,
) {
  const [there, here] = [theirs, mine].map((s) => saysOf(s, need, plan));
  if (there !== here || !theirs.substitute === !mine.substitute)
    return apart(there, here);
  // A typed food takes nothing from stock, also when the recipe names one like it.
  return theirs.substitute
    ? { there: there + " (typed in)", here }
    : { there, here: here + " (typed in)" };
}
/** How much a line takes, whatever the food is. */
export const amountsOf = (s: PlanSelection) => ({
  substitution_factor: amountOf(s.substitution_factor),
  ...{ scale_mode: s.scale_mode, factor: factorOf(s) },
  measured: s.measurement_context ?? "",
});
/** What a line does in the kitchen. A line that was left out once and is back does nothing new. */
const effectOf = (s: PlanSelection) =>
  s.included && { ...foodOf(s), ...amountsOf(s) };

function mergeLine(
  bases: PlanSelection[],
  mine: PlanSelection,
  theirs: PlanSelection,
): { line: PlanSelection; both: boolean } {
  const parts = [
    (s: PlanSelection) => ({
      ...foodOf(s),
      substitution_factor: amountOf(s.substitution_factor),
    }),
    (s: PlanSelection) => ({
      included: s.included,
      inclusion_explicit: s.inclusion_explicit,
    }),
    (s: PlanSelection) => ({
      scale_mode: s.scale_mode,
      custom_factor: factorOf(s),
    }),
    (s: PlanSelection) => ({
      measurement_context: s.measurement_context ?? "",
    }),
  ] as Array<
    (s: PlanSelection) => Partial<Record<keyof PlanSelection, unknown>>
  >;
  const line: PlanSelection = { ...theirs };
  let named = false;
  for (const part of parts) {
    const { value: from, both } = mergeValue(bases, mine, theirs, part);
    named ||= both;
    // Every field of the side that counts, with the food that stock picked there.
    for (const name of Object.keys(part(from)) as Array<keyof PlanSelection>)
      Object.assign(line, { [name]: from[name] });
  }
  return { line, both: named };
}

/**
 * The choices made since `bases`, moved onto those of another device, `theirs`. What only one of the
 * two changed is kept. Where both did, mine counts, and `differs` names it. `lost` names what I
 * changed and the recipe no longer has. After a save without an answer there is more than one base:
 * what was saved before it, and what it sent. A choice that differs from any of them is mine.
 */
export function rebase(
  mine: Work,
  theirs: Work,
  bases: Work[],
  latest?: Plan,
): { work: Work; differs: Difference[]; lost: string[] } {
  const differs: Difference[] = [];
  const lost: string[] = [];
  const plain = ({ selections }: Work, id: string) =>
    selections[id] && { ...selections[id], ...foodOf(selections[id]) };
  const edited = (id: string) =>
    !!mine.selections[id] &&
    bases.some((base) => !sameValue(plain(base, id), plain(mine, id)));
  for (const id of Object.keys(mine.selections))
    if (!theirs.selections[id] && edited(id))
      lost.push("an ingredient that the recipe no longer has");
  const selections = { ...theirs.selections };
  for (const [id, there] of Object.entries(theirs.selections)) {
    const was = bases.flatMap(({ selections: { [id]: s } }) => s ?? []);
    const here = mine.selections[id];
    if (!was.length || !here) continue;
    const need = latest?.requirements.find((each) => each.id === id);
    const { line: merged, both } = mergeLine(was, here, there);
    // The recipe itself can have changed meanwhile, and lost the food.
    const gone =
      merged.explicit &&
      need?.choices.every((each) => each.id !== merged.choice_id);
    if (gone) {
      if (edited(id)) lost.push(`“${need!.original}”`);
      continue;
    }
    selections[id] = merged;
    if (both && latest && need && !sameValue(effectOf(there), effectOf(merged)))
      differs.push({
        food: need.choices[0]?.food ?? need.food,
        ...lineApart(there, merged, need, latest),
      });
  }
  const [here, there, ...was] = [mine, theirs, ...bases].map((w) =>
    byPath(w.choices),
  );
  const names = pathNames(latest?.uses ?? []);
  const choices = [
    ...new Set([here, there, ...was].flatMap((each) => [...each.keys()])),
  ].flatMap((path) => {
    if (latest && !names.has(path)) {
      if (was.some((each) => !sameValue(each.get(path), here.get(path))))
        lost.push("a linked recipe");
      return [];
    }
    const { value: kept, both } = mergeValue(
      was.map((each) => each.get(path)),
      here.get(path),
      there.get(path),
      (choice) => choice && plainLink(choice),
    );
    if (both)
      differs.push({
        food: names.get(path) ?? "A linked recipe",
        ...apart(linkSays(there.get(path)), linkSays(kept)),
      });
    return kept ? [kept] : [];
  });
  return {
    work: {
      ...{ scale: mine.scale, selections, choices },
      checked: mergeChecks(
        bases.map((base) => base.checked),
        mine.checked,
        theirs.checked,
      ),
    },
    differs,
    lost: [...new Set(lost)],
  };
}

/** Whether somebody chose anything for a line. What stock picked is no choice. */
export const deliberate = (s: PlanSelection) =>
  s.explicit ||
  s.inclusion_explicit ||
  s.scale_mode !== "normal" ||
  !!s.measurement_context;

/**
 * Choices for an earlier recipe, as edits to the plan for the recipe as it is now. `lost` names the
 * foods and linked recipes whose choice no longer fits.
 */
export function carryOver(work: Work, old: Plan, now: Plan) {
  const lost: string[] = [];
  const fresh = chosen(now);
  const selections = { ...fresh.selections };
  const nameOf = (id: string) => {
    const need = old.requirements.find((each) => each.id === id);
    return need?.choices[0]?.food ?? need?.food;
  };
  for (const [id, s] of Object.entries(work.selections)) {
    if (!deliberate(s)) continue;
    const need = now.requirements.find((each) => each.id === id);
    const here = selections[id];
    const known = need?.choices.some((each) => each.id === s.choice_id);
    if (!need || !here || (s.explicit && !known)) {
      const name = nameOf(id);
      if (name) lost.push(name);
      continue;
    }
    selections[id] = {
      ...s,
      ...(!s.explicit && {
        choice_id: here.choice_id,
        stock_food_id: here.stock_food_id,
      }),
      ...(!need.optional && { included: here.included }),
    };
  }
  const names = pathNames(old.uses ?? []);
  const uses = new Map((now.uses ?? []).map((use) => [at(use.path), use]));
  const choices = [
    ...fresh.choices.filter((c) => !byPath(work.choices).has(at(c.path))),
    ...work.choices.filter((choice) => {
      const use = uses.get(at(choice.path));
      const fits =
        use?.revision_id === choice.revision_id &&
        use.output_id === choice.output_id;
      if (!fits) lost.push(names.get(at(choice.path)) ?? "a linked recipe");
      return fits;
    }),
  ];
  const lines = new Set([
    ...(now.checklist?.ingredients ?? []).map(({ id }) => "ingredient:" + id),
    ...(now.checklist?.steps ?? []).map(({ id }) => "step:" + id),
  ]);
  return {
    work: {
      ...{ scale: work.scale, selections, choices },
      checked: work.checked.filter((id) => lines.has(id)),
    } satisfies Work,
    lost: [...new Set(lost)],
  };
}

/** What Cook tells the server about the plan on the page, which it uses only if that is still so. */
export type PlanShown =
  { version: number; base_revision: string } | { version: null };
export const planShown = (recipe: Recipe, saved: Plan | null): PlanShown =>
  saved
    ? { version: saved.version, base_revision: recipe.revision_id }
    : { version: null };

/** What a substitute comes to, such as “¾”, or as it was typed. */
export const shareText = (factor: string) => readableFraction(factor);
