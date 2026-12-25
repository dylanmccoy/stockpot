/** One connection edit, shared by drag and by the keyboard selectors, and its checks. */
import type { Document, EngineeringAction, EngineeringInput } from "./api";
import { formatAmount } from "./EngineeringTable";
import { typedAmount } from "./readableAmount";

export type ConnectionEdit = {
  source: "ingredient" | "output";
  source_id: string;
  target: string;
  /** The link a move or repair removes. */
  replace?: { action: string; position: number };
  /** New links only. A move or repair keeps the amount it replaces. */
  allocation?: { quantity?: string; fraction?: string; remainder?: true };
};

type Source = Pick<EngineeringInput, "source" | "source_id">;
type Exact = [bigint, bigint];

const same = (a: Source, b: Source) =>
  a.source === b.source && a.source_id === b.source_id;
const actionsOf = (doc: Document) => doc.engineering?.actions ?? [];
const producerOf = (doc: Document, outputId: string) =>
  actionsOf(doc).find((a) => a.outputs.some((o) => o.id === outputId));
const outputOf = (doc: Document, outputId: string) =>
  producerOf(doc, outputId)?.outputs.find((o) => o.id === outputId);
const stepNumber = (doc: Document, action: EngineeringAction) =>
  doc.steps.findIndex((s) => s.id === action.step_id);

/** Repeated wording gets its position, so every name picks out one thing. */
function unique(labels: string[], index: number, noun: string) {
  const label = labels[index];
  return labels.indexOf(label) === labels.lastIndexOf(label)
    ? label
    : `${label} (${noun} ${index + 1})`;
}

export function actionName(doc: Document, id: string): string {
  const actions = actionsOf(doc);
  const n = actions.findIndex((a) => a.id === id);
  return n < 0
    ? "a missing action"
    : unique(
        actions.map((a) => a.label),
        n,
        "action",
      );
}

export function sourceName(doc: Document, source: Source): string {
  if (source.source === "ingredient") {
    const n = doc.ingredients.findIndex((l) => l.id === source.source_id);
    return n < 0
      ? "a missing ingredient"
      : unique(
          doc.ingredients.map((l) => l.text),
          n,
          "line",
        );
  }
  const outputs = actionsOf(doc).flatMap((a) => a.outputs);
  const n = outputs.findIndex((o) => o.id === source.source_id);
  return n < 0
    ? "a missing result"
    : unique(
        outputs.map((o) => o.label),
        n,
        "result",
      );
}

export const exists = (doc: Document, source: Source) =>
  source.source === "ingredient"
    ? doc.ingredients.some((l) => l.id === source.source_id)
    : !!producerOf(doc, source.source_id);

/** The server's amount syntax. Anything else is unreadable. */
export function read(raw: string | undefined): Exact | null {
  if (raw === undefined || raw.length > 32 || !/^\d+(\.\d+|\/\d+)?$/.test(raw))
    return null;
  const [value, over] = raw.split("/");
  const [whole, decimal = ""] = value.split(".");
  const denominator = over ? BigInt(over) : 10n ** BigInt(decimal.length);
  return denominator ? [BigInt(whole + decimal), denominator] : null;
}
const add = ([a, b]: Exact, [c, d]: Exact): Exact => [a * d + c * b, b * d];
const more = ([a, b]: Exact, [c, d]: Exact) => a * d > c * b;

function totalOf(doc: Document, source: Source) {
  const found =
    source.source === "ingredient"
      ? doc.engineering?.totals.find(
          (t) => t.ingredient_id === source.source_id,
        )
      : outputOf(doc, source.source_id);
  const amount = read(found?.quantity);
  return amount ? { amount, unit: found?.unit ?? "" } : null;
}

export function amountText(doc: Document, input: EngineeringInput): string {
  if (input.remainder) return "remainder";
  if (input.fraction) return typedAmount(input.fraction) + " of total";
  if (!input.quantity) return "";
  const unit = totalOf(doc, input)?.unit;
  const quantity = typedAmount(input.quantity, unit);
  return unit ? quantity + " " + unit : quantity;
}

/**
 * Words that count or measure, also vaguely, as in "dozen eggs" and "a pinch of salt". They are those
 * of `measure_words` in `engineering.py`, and a test there compares them.
 */
const MEASURES =
  "bag block both bottle bowlful box branch bulb bunch c can capful carton cc centiliter centilitre cl clove container couple cube cup cupful dab dash deciliter decilitre dessertspoon dessertspoonful dl dollop doz dozen drizzle drop ear eight eighteen eighty eleven envelope few fifteen fifty fillet fistful five forty four fourteen g gal gallon glassful glug gm gr gram grm half handful head hundred inch jar kg kilo kilogram knob l ladle lb liter litre loaf loaves lt ltr mg milligram milliliter millilitre ml mugful nine nineteen ninety of one ounce oz pack package packet pair part pat piece pinch pint pkg pkt pod pouch pound pt punnet qt quart quarter rasher rib sachet scoop seven seventeen seventy several sheet single six sixteen sixty slice smidgen splash spoon spoonful sprig sprinkle squeeze stalk stem stick strip t tablespoon tablespoonful tb tbl tblsp tbsp tbspn teasp teaspoon teaspoonful ten thirteen thirty three thumb tin trio tsp tub tube twelve twenty two unit wedge wineglass";
const STATES_AMOUNT = new RegExp(
  String.raw`\p{N}|^an?\b|(?<![\w'’])(?!t-)(?:${MEASURES.split(" ").join("|")})(?:e?s)?(?!\w)|\[unreadable\]`,
  "iu",
);

/**
 * Whether steps can share this without saying how much each takes: a food that the recipe gives no
 * amount of, such as "salt". The server decides on a save. In doubt this asks for an amount.
 */
function hasNoAmount(doc: Document, source: Source): boolean {
  const line =
    source.source === "ingredient" &&
    doc.ingredients.find((each) => each.id === source.source_id);
  if (!line || line.unresolved || STATES_AMOUNT.test(line.text)) return false;
  if (doc.engineering?.totals.some((t) => t.ingredient_id === line.id))
    return false;
  const reading = line.interpretation;
  if (!reading || reading.automatic) return true;
  return (
    !reading.needs_review &&
    (!reading.source_text || reading.source_text === line.text) &&
    reading.requirements.every(({ choices }) =>
      choices.every(({ amount }) => amount.kind !== "measured"),
    )
  );
}

const uses = (doc: Document, source: Source) =>
  actionsOf(doc).flatMap((a) =>
    a.inputs
      .filter((i) => same(i, source))
      .map((input) => ({ action: a, input })),
  );

/** What the uses of this source state that they take. */
function assigned(doc: Document, source: Source, total: Exact): Exact {
  let sum: Exact = [0n, 1n];
  for (const { input } of uses(doc, source)) {
    const part = read(input.fraction);
    const amount = part
      ? ([part[0] * total[0], part[1] * total[1]] as Exact)
      : read(input.quantity);
    if (amount) sum = add(sum, amount);
  }
  return sum;
}

function excess(doc: Document, source: Source): string | null {
  const total = totalOf(doc, source);
  if (!total) return null;
  const sum = assigned(doc, source, total.amount);
  if (!more(sum, total.amount)) return null;
  const text = ([n, d]: Exact) =>
    formatAmount(n + "/" + d, total.unit || undefined);
  const name =
    source.source === "ingredient"
      ? sourceName(doc, source)
      : text(total.amount) + " " + sourceName(doc, source);
  return `This assigns ${text(sum)} of ${name}. That is ${text(add(sum, [-total.amount[0], total.amount[1]]))} too much.`;
}

/** Whether the uses of this source state all they take, and that is less than there is. */
export function leavesOver(doc: Document, source: Source): boolean {
  const total = totalOf(doc, source);
  const parts = uses(doc, source).map(({ input }) => input);
  if (!total || parts.some((input) => !input.quantity && !input.fraction))
    return false;
  const sum = assigned(doc, source, total.amount);
  return more(total.amount, sum);
}

/** Direct producers and prerequisites of each action. */
function dependencies(doc: Document) {
  return new Map(
    actionsOf(doc).map((a) => [
      a.id,
      [
        ...a.prerequisites,
        ...a.inputs
          .filter((i) => i.source === "output")
          .map((i) => producerOf(doc, i.source_id)?.id ?? ""),
      ].filter((id) => actionsOf(doc).some((other) => other.id === id)),
    ]),
  );
}

/** The chain from `from` back through its dependencies to `to`, ordered `to` first. */
function chain(
  parents: Map<string, string[]>,
  from: string,
  to: string,
  seen = new Set<string>(),
): string[] | null {
  if (from === to) return [to];
  if (seen.has(from)) return null;
  seen.add(from);
  for (const parent of parents.get(from) ?? []) {
    const rest = chain(parents, parent, to, seen);
    if (rest) return [...rest, from];
  }
  return null;
}

function replaced(doc: Document, edit: ConnectionEdit) {
  return (
    edit.replace &&
    actionsOf(doc).find((a) => a.id === edit.replace!.action)?.inputs[
      edit.replace.position
    ]
  );
}

/**
 * Whether the server would let `reference` mark `source`. A reference marks one source, and
 * a source has one reference. `replacing` is the link that is about to change.
 */
export function canMark(
  doc: Document,
  source: Source,
  reference: string,
  replacing: EngineeringInput,
): boolean {
  return actionsOf(doc)
    .flatMap((a) => [
      ...a.outputs.map((o) => ({
        source: "output" as const,
        source_id: o.id,
        reference: o.reference,
      })),
      ...a.inputs.filter((i) => i !== replacing),
    ])
    .every(
      (other) =>
        !other.reference ||
        same(other, source) === (other.reference === reference),
    );
}

function newInput(doc: Document, edit: ConnectionEdit): EngineeringInput {
  const old = replaced(doc, edit);
  const source = { source: edit.source, source_id: edit.source_id };
  if (!old) return { ...source, ...edit.allocation };
  const { reference, ...kept } = old;
  const step = doc.steps.find(
    (s) => s.id === actionsOf(doc).find((a) => a.id === edit.target)?.step_id,
  );
  const keep =
    reference &&
    step?.text.includes("[" + reference + "]") &&
    canMark(doc, source, reference, old);
  return { ...kept, ...source, ...(keep ? { reference } : {}) };
}

/** Change only the affected actions' inputs. */
export function applyConnection(doc: Document, edit: ConnectionEdit): Document {
  const input = newInput(doc, edit);
  const actions = actionsOf(doc).map((a) => {
    let inputs = a.inputs;
    if (edit.replace?.action === a.id) {
      const inPlace = a.id === edit.target;
      inputs = inputs.flatMap((v, n) =>
        n !== edit.replace!.position ? [v] : inPlace ? [input] : [],
      );
      if (inPlace) return { ...a, inputs };
    }
    if (a.id === edit.target) inputs = [...inputs, input];
    return inputs === a.inputs ? a : { ...a, inputs };
  });
  return { ...doc, engineering: { ...doc.engineering!, actions } };
}

/** What the server would refuse about this source's shares once the link is added. */
function allocationProblems(doc: Document, edit: ConnectionEdit): string[] {
  const after = applyConnection(doc, edit);
  const input = newInput(doc, edit);
  const name = sourceName(doc, input);
  const all = uses(after, input);
  const others = all.filter((u) => u.action.id !== edit.target);
  const names = (list: typeof others) =>
    list.map((u) => actionName(doc, u.action.id)).join(", ");
  const measured = (i: EngineeringInput) =>
    !!(i.remainder || i.quantity !== undefined || i.fraction !== undefined);
  const total = totalOf(doc, input);
  const found: string[] = [];
  const over = excess(after, input);
  if (over) found.push(over);
  const unstated = hasNoAmount(doc, input);
  if (others.length && !measured(input) && !unstated)
    found.push(
      `${name} is already used by ${names(others)}. Give this connection an amount or make it the remainder.`,
    );
  const open = others.filter((u) => !measured(u.input));
  if (open.length && measured(input) && !unstated)
    found.push(
      `${names(open)} uses ${name} without an amount. Give that connection an amount first.`,
    );
  if (
    !total &&
    (input.remainder ||
      input.fraction !== undefined ||
      (input.source === "ingredient" && input.quantity !== undefined))
  )
    found.push(`Declare a total for ${name} before giving a share of it.`);
  if (input.remainder && others.some((u) => u.input.remainder))
    found.push(`${name} already has a remainder.`);
  if (input.remainder && total && !over) {
    const probe = applyConnection(doc, {
      ...edit,
      replace: undefined,
      allocation: { quantity: "0" },
    });
    let sum: Exact = [0n, 1n];
    for (const { input: use } of uses(probe, input)) {
      const amount = read(use.quantity);
      if (amount) sum = add(sum, amount);
    }
    if (total.amount[0] * sum[1] === sum[0] * total.amount[1])
      found.push(`Nothing is left of ${name} for a remainder.`);
  }
  return found;
}

export function checkConnection(
  doc: Document,
  edit: ConnectionEdit,
): { refusal: string | null; warnings: string[] } {
  const refuse = (refusal: string) => ({ refusal, warnings: [] });
  const target = actionsOf(doc).find((a) => a.id === edit.target);
  const old = replaced(doc, edit);
  if (!target || !exists(doc, edit) || (edit.replace && !old))
    return refuse("That item is not part of this recipe.");
  const moving = !!old && same(old, edit);
  const repeated = target.inputs.some(
    (input, n) =>
      same(input, edit) &&
      !(
        !moving &&
        edit.replace?.action === target.id &&
        edit.replace.position === n
      ),
  );
  if (repeated)
    return refuse(
      `${actionName(doc, target.id)} already uses ${sourceName(doc, edit)}.`,
    );
  if (
    edit.source === "output" &&
    target.outputs.some((o) => o.id === edit.source_id)
  )
    return refuse(
      `${actionName(doc, target.id)} makes ${sourceName(doc, edit)}, so it cannot use it.`,
    );
  const producer =
    edit.source === "output" ? producerOf(doc, edit.source_id) : undefined;
  if (producer) {
    // Judge the graph without the removed link, which may be what closed the loop.
    const without = old ? applyConnection(doc, edit) : doc;
    const parents = dependencies(without);
    parents.set(
      target.id,
      (parents.get(target.id) ?? []).filter((id) => id !== producer.id),
    );
    const path = chain(parents, producer.id, target.id);
    if (path) {
      const [to, from] = [
        actionName(doc, producer.id),
        actionName(doc, target.id),
      ];
      return refuse(
        `That would create a cycle: ${[...path, target.id].map((id) => actionName(doc, id)).join(" → ")}. ${to} already depends on ${from}.`,
      );
    }
  }
  if (
    !old &&
    edit.allocation &&
    !edit.allocation.remainder &&
    ["quantity", "fraction"].some(
      (key) =>
        key in edit.allocation! &&
        !read(edit.allocation![key as "quantity" | "fraction"]),
    )
  )
    return refuse("Use a nonnegative number or fraction.");
  const warnings: string[] = [];
  if (producer) {
    const actions = actionsOf(doc);
    const [a, b] = [stepNumber(doc, producer), stepNumber(doc, target)];
    if (
      a >= 0 &&
      b >= 0 &&
      (a > b ||
        (a === b && actions.indexOf(producer) > actions.indexOf(target)))
    )
      warnings.push(
        `${actionName(doc, target.id)} comes before ${actionName(doc, producer.id)} in the written steps, so it cannot use ${sourceName(doc, edit)}.`,
      );
  }
  // A move leaves every share as it was, so older problems never block it.
  if (!moving) warnings.push(...allocationProblems(doc, edit));
  return doc.engineering!.complete && warnings.length
    ? refuse(warnings[0])
    : { refusal: null, warnings };
}

/** Problems already in the draft, however they were made. */
export function graphProblems(doc: Document, saved?: Document): string[] {
  const problems: string[] = [];
  for (const action of actionsOf(doc))
    for (const input of action.inputs) {
      if (exists(doc, input)) continue;
      const user = actionName(doc, action.id);
      if (input.source === "ingredient")
        problems.push(
          `${user} uses an ingredient that is no longer in this recipe.`,
        );
      else if (saved && producerOf(saved, input.source_id))
        problems.push(
          `${user} uses ${sourceName(saved, input)} from ${actionName(saved, producerOf(saved, input.source_id)!.id)}, which is no longer in this graph.`,
        );
      else
        problems.push(
          `${user} uses a result that no action makes (ID ${input.source_id}).`,
        );
    }
  const parents = dependencies(doc);
  const reported = new Set<string>();
  for (const [id, direct] of parents) {
    if (reported.has(id)) continue;
    for (const parent of direct) {
      const path = chain(parents, parent, id);
      if (!path) continue;
      path.forEach((member) => reported.add(member));
      problems.push(
        `These actions depend on each other in a cycle: ${[...path, id].map((v) => actionName(doc, v)).join(" → ")}.`,
      );
      break;
    }
  }
  const sources = actionsOf(doc).flatMap((a) => a.inputs);
  sources
    .filter((s, n) => sources.findIndex((other) => same(other, s)) === n)
    .forEach((source) => {
      const over = excess(doc, source);
      if (over) problems.push(over);
    });
  // Two links can be broken the same way. Say it once.
  return [...new Set(problems)];
}
