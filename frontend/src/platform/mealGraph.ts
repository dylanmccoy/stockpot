/** Turns the dishes and batches of a meal preview into one graph to read. */
import type { Document, EngineeringAction, Line } from "./api";
import { FLAGS } from "./ComponentLinks";
import { traceIngredient, type Selection } from "./diagram";
import type { PlanNote, ReadingScope, ScaledInput } from "./EngineeringTable";
import { resultScale } from "./planAmounts";
import type { PlannedBatch, PlannedDish, Totals } from "./mealApi";
import { batchProblem, type PlanUse } from "./PlanBatches";
import { planNotes, stepNotes, WAITING } from "./planNotes";
import { readable, typedAmount } from "./readableAmount";

/** What stock or a shop supplies for a linked use, or why nobody can say. */
export type Portion = { text: string; bought?: boolean };

/** One dish, or one batch of a recipe it links to. */
export type Part = {
  key: string;
  dish: PlannedDish;
  batch: PlannedBatch | null;
  title: string;
  /** Names the dish, and the linked recipe if this is one. No two parts share it. */
  owner: string;
  document: Document;
  notes: Map<string, PlanNote[]>;
  /** What the plan changes in the foods its steps name, by step. */
  stepNotes: Map<string, string[]>;
  /** Its server amounts, or null as its author wrote it. One that waits for the cook has none. */
  scaled: ScaledInput[] | null;
  /** Whether its actions are in the diagram. Otherwise its prose is shown beside it. */
  drawn: boolean;
  /** Why its amounts could not be worked out. */
  problem: string | null;
  /** The linked portions it takes, in words, for a part shown as prose. */
  uses: Portion[];
  /** Where a batch goes, in words. */
  gives: Portion[];
};

export type CombinedMeal = {
  /** Every drawn part as one document. Its IDs start with the key of their part. */
  document: Document;
  scaled: ScaledInput[];
  notes: Map<string, PlanNote[]>;
  scope: Omit<ReadingScope, "remarks" | "stock">;
  /** Linked portions to name under an action, by action. */
  portions: Map<string, Portion[]>;
  parts: Part[];
  /** Which group each line and action belongs to, by ID. */
  groupOf: Map<string, string>;
};

// A dish that is replaced keeps its ID, and two recipes can name an action alike.
const dishKey = (dish: PlannedDish) => dish.dish_id + "/" + dish.recipe_id;
const partKey = (dish: PlannedDish, batch: PlannedBatch | null) =>
  dishKey(dish) + "/" + (batch?.batch_id ?? "dish");
export const idIn = (key: string, id: string) => key + "/" + id;
/** An ID for something no recipe wrote. No dish ID starts this way, so it matches none of theirs. */
const added = (...ids: string[]) => ["+", ...ids].join("/");

const SERVING = added("serving");
export const amount = (value: string, unit: string) =>
  readable(value, unit) + (unit === "unit" ? "" : " " + unit);

/** Tells apart batches that share a title with each other or with their dish. */
function batchTitles(dish: PlannedDish, batches: PlannedBatch[]) {
  const seen = new Map<string, number>();
  return batches.map(({ title }) => {
    const nth = (seen.get(title) ?? 0) + 1;
    seen.set(title, nth);
    return title === dish.title ||
      batches.filter((other) => other.title === title).length > 1
      ? `${title} #${nth}`
      : title;
  });
}

function partsOf(plan: Totals, names: Record<string, string>): Part[] {
  return plan.dishes.flatMap((dish) => {
    const batches = dish.batches ?? [];
    const titles = batchTitles(dish, batches);
    const name = names[dish.dish_id] ?? dish.title;
    const make = (batch: PlannedBatch | null, title: string): Part => {
      const { document, requirements, engineering_inputs } = batch ?? dish;
      const problem = batch?.problem ? batchProblem(batch) : null;
      const graph = document.engineering;
      const notes: Part["notes"] = problem
        ? new Map()
        : planNotes(batch ?? dish, {
            scale: (batch ?? dish).scale ?? "1",
            requirements,
            engineering_inputs,
          });
      const waiting = waitingLines(batch);
      for (const id of waiting) notes.set(id, [{ text: WAITING, factor: "1" }]);
      return {
        key: partKey(dish, batch),
        dish,
        batch,
        title,
        owner: batch ? `${title} for ${name}` : name,
        document,
        notes,
        // A batch that was not worked out says so for all its amounts.
        stepNotes: problem
          ? new Map()
          : stepNotes({
              document,
              requirements,
              notes,
              waiting,
              scale: (batch ?? dish).scale ?? "1",
            }),
        scaled: problem
          ? null
          : (engineering_inputs ?? []).map((input) => ({
              ...input,
              ...(waiting.has(input.source_id) && { resolved_quantity: null }),
            })),
        drawn: !problem && !!graph?.complete && graph.actions.length > 0,
        problem,
        uses: [],
        gives: [],
      };
    };
    // A recipe is read after what it takes, so its row merges sit beside theirs.
    return [
      ...batches.map((batch, i) => make(batch, titles[i])),
      make(null, dish.title),
    ];
  });
}

/** Lines of a batch whose own scaling the cook has not confirmed. */
function waitingLines(batch: PlannedBatch | null) {
  const waiting = new Set(
    batch?.inputs.filter((i) => i.pending).map((i) => i.requirement_id),
  );
  return new Set(
    batch?.requirements
      ?.filter((r) => waiting.has(r.id))
      .map((r) => r.ingredient_id),
  );
}

/** Why a linked use has a portion that nobody can work out. */
function unresolved(use: PlanUse, batch?: PlannedBatch) {
  const why = use.flags.map((flag) => FLAGS[flag] ?? flag);
  if (!why.length && batch?.problem)
    why.push(
      batch.problem === "incompatible"
        ? "Another use in its batch is blocked."
        : batchProblem(batch),
    );
  return why.join(". ").replace(/\.$/, "") || "Check it under linked recipes";
}

/**
 * One document for the whole preview. Each part keeps its own graph, a batch hands its
 * output to every action that uses it, and with `serve` each dish ends at one point.
 * It copies the server's amounts and adds none up.
 */
export function combineMeal(
  plan: Totals,
  names: Record<string, string>,
  { by, serve }: { by: "dish" | "component"; serve: boolean },
): CombinedMeal {
  const parts = partsOf(plan, names);
  const actions = new Map<string, EngineeringAction>();
  const ingredients: Line[] = [];
  const steps: Line[] = [];
  const totals: NonNullable<Document["engineering"]>["totals"] = [];
  const scaled: ScaledInput[] = [];
  const notes: CombinedMeal["notes"] = new Map();
  const owners = new Map<string, string>();
  const scales = new Map<string, string | null>();
  const adjusted = new Map<string, string[]>();
  const points = new Set<string>();
  const before = new Map<string, number>();
  const portions: CombinedMeal["portions"] = new Map();
  const groupOf = new Map<string, string>();
  const group = (part: Part) => (by === "dish" ? dishKey(part.dish) : part.key);

  for (const part of parts) {
    before.set(added(part.key, "written"), steps.length);
    if (!part.drawn) continue;
    const at = (id: string) => idIn(part.key, id);
    const graph = part.document.engineering!;
    for (const line of part.document.ingredients) {
      if (!line.id) continue;
      const id = at(line.id);
      ingredients.push({ ...line, id, group: group(part) });
      owners.set(id, part.owner);
      groupOf.set(id, group(part));
      const said = part.notes.get(line.id);
      if (said) notes.set(id, said);
    }
    for (const step of part.document.steps) {
      if (!step.id) continue;
      steps.push({ ...step, id: at(step.id) });
      owners.set(at(step.id), part.owner);
      const said = part.stepNotes.get(step.id);
      if (said) adjusted.set(at(step.id), said);
    }
    for (const total of graph.totals)
      totals.push({ ...total, ingredient_id: at(total.ingredient_id) });
    for (const action of graph.actions) {
      const id = at(action.id);
      owners.set(id, part.owner);
      groupOf.set(id, group(part));
      actions.set(id, {
        ...action,
        id,
        step_id: at(action.step_id),
        prerequisites: action.prerequisites.map(at),
        inputs: action.inputs.map((input) => ({
          ...input,
          source_id: at(input.source_id),
        })),
        outputs: action.outputs.map((output) => {
          scales.set(
            at(output.id),
            resultScale(part.batch ?? part.dish, output.id),
          );
          return { ...output, id: at(output.id) };
        }),
      });
    }
    for (const input of part.scaled ?? [])
      scaled.push({
        ...input,
        action_id: at(input.action_id),
        source_id: at(input.source_id),
      });
  }

  /** An action no recipe wrote. It names where work meets and claims no time. */
  function point(id: string, label: string, part?: Part) {
    if (!actions.has(id)) {
      points.add(id);
      if (part) {
        owners.set(id, part.owner);
        groupOf.set(id, group(part));
      }
      actions.set(id, {
        id,
        step_id: "",
        label,
        prerequisites: [],
        inputs: [],
        outputs: [],
      });
    }
    return id;
  }
  /** The actions that nothing later in the part uses. */
  const lastActions = (part: Part) => {
    const mine = part.document.engineering!.actions.map((a) =>
      actions.get(idIn(part.key, a.id))!,
    );
    const used = new Set(
      mine.flatMap((a) => [
        ...a.prerequisites,
        ...a.inputs.map((input) => input.source_id),
      ]),
    );
    return mine
      .filter((a) => !used.has(a.id) && !a.outputs.some((o) => used.has(o.id)))
      .map((a) => a.id);
  };
  /** Passes a result on. Only the last action of several carries the amount and reference. */
  function hand(
    from: string[],
    to: string,
    id: string,
    label: string,
    made?: { quantity: string; unit: string; reference: string },
  ) {
    from.forEach((source, i) => {
      const last = i === from.length - 1;
      const output = last ? id : id + "/" + i;
      actions.get(source)!.outputs.push({
        id: output,
        label,
        ...(last && made),
      });
      scales.set(output, "1");
      actions.get(to)!.inputs.push({ source: "output", source_id: output });
      if (last && made)
        scaled.push({
          action_id: to,
          source: "output",
          source_id: output,
          resolved_quantity: made.quantity,
        });
    });
  }
  const say = (to: string, portion: Portion) =>
    portions.set(to, [...(portions.get(to) ?? []), portion]);

  const ends = new Map<string, string[]>();
  for (const part of parts)
    if (part.drawn) ends.set(part.key, lastActions(part));
    else if (!part.problem)
      ends.set(part.key, [
        point(added(part.key, "written"), "Follow the written method", part),
      ]);

  /** One point after all the last actions of a recipe. */
  function endOf(part: Part) {
    const id = added(part.key, "end");
    if (!actions.has(id)) {
      point(id, "End of " + part.title, part);
      hand(ends.get(part.key)!, id, added(part.key, "ended"), "Result");
      ends.set(part.key, [id]);
    }
    return id;
  }

  // Nothing says which of several last steps makes the portion, so none of them claims it.
  for (const part of parts)
    if (part.batch && (ends.get(part.key)?.length ?? 0) > 1) endOf(part);

  // Settle where every use goes first, since that can move the end of a recipe.
  const uses = plan.dishes.flatMap((dish) =>
    (dish.uses ?? []).flatMap((use) => {
      const above = use.path.slice(0, -1).join("/");
      const parent = parts.find(
        (part) =>
          part.dish === dish &&
          (above
            ? part.batch?.paths.some((path) => path.join("/") === above)
            : !part.batch),
      );
      const supply = use.supply;
      if (!parent || !supply || supply.needed === "0") return [];
      const written = parent.document.components?.find(
        (c) => c.id === use.path[use.path.length - 1],
      )?.action_id;
      const action = written && idIn(parent.key, written);
      const named = !!action && actions.has(action);
      const to = !parent.drawn
        ? ends.get(parent.key)?.[0]
        : named
          ? action
          : endOf(parent);
      if (to && parent.drawn && !named)
        say(to, { text: `The recipe names no step for ${use.label}.` });
      const batch = parts.find(
        (part) => part.dish === dish && part.batch?.batch_id === use.batch_id,
      );
      // Prose names the step, since nothing else ties the portion to it.
      const step = parent.document.engineering?.actions.find(
        (a) => a.id === written,
      )?.label;
      return [{ use, supply, parent, to, batch, step }];
    }),
  );

  for (const { use, supply, parent, to, batch, step } of uses) {
    const told: Portion[] = [];
    const at = step ? " · for " + step : "";
    if (supply.stored !== "0")
      told.push({
        text:
          `${use.label}: ${amount(supply.stored, supply.unit)} ` +
          (supply.coverage === "always" ? "always on hand" : "from stock"),
      });
    if (supply.bought !== "0")
      told.push({
        text: `${use.label}: ${amount(supply.bought, supply.unit)} to buy`,
        bought: true,
      });
    if (supply.unresolved !== "0")
      told.push({
        text: `${use.label}: not worked out. ${unresolved(use, batch?.batch ?? undefined)}.`,
      });
    if (to) told.forEach((portion) => say(to, portion));
    parent.uses.push(
      ...told.map((portion) => ({ ...portion, text: portion.text + at })),
    );
    if (supply.made === "0" || !batch?.batch) continue;
    const made = amount(supply.made, supply.unit);
    parent.uses.push({
      text: `${use.label}: ${made} from ${batch.owner}${at}`,
    });
    batch.gives.push({
      text: `${made} to ${parent.owner}, as its ${use.label}${at}`,
    });
    const from = ends.get(batch.key);
    if (!to || !from) continue;
    const label = batch.batch.output_label;
    const together = uses.filter(
      (u) => u.batch === batch && u.to === to && u.supply.made !== "0",
    );
    const nth = together.findIndex((u) => u.use === use) + 1;
    hand(from, to, added(batch.key, "to", ...use.path), label, {
      quantity: supply.made,
      unit: supply.unit === "unit" ? "" : supply.unit,
      reference: together.length > 1 ? `${label} ${nth}` : label,
    });
  }
  for (const part of parts) {
    const { batch } = part;
    const last = ends.get(part.key)?.slice(-1)[0];
    if (batch?.extra && batch.extra !== "0") {
      const extra = {
        text: `Planned extra: ${amount(batch.extra, batch.unit)}`,
      };
      if (last) say(last, extra);
      part.gives.push(extra);
    }
    // Nothing below a batch or meal that was not worked out says what it takes.
    for (const c of part.document.components ?? []) {
      const known = part.dish.uses?.some((use) =>
        (batch?.paths ?? [[]]).some(
          (path) => [...path, c.id].join("/") === use.path.join("/"),
        ),
      );
      if (known) continue;
      const portion = {
        text:
          `${c.label}: not worked out.` +
          (c.amount
            ? ` As written it takes ${typedAmount(c.amount)} ${c.unit}.`
            : ""),
      };
      part.uses.push(portion);
      if (!part.drawn) continue;
      const action = c.action_id && idIn(part.key, c.action_id);
      say(action && actions.has(action) ? action : endOf(part), portion);
    }
  }
  if (serve) {
    point(SERVING, "Serving point");
    for (const part of parts)
      if (!part.batch)
        hand(
          ends.get(part.key)!,
          SERVING,
          added(part.key, "served"),
          part.owner,
        );
  }

  const groups = new Map(
    parts
      .filter((part) => part.drawn)
      .map((part) => [
        group(part),
        by === "component" ? part.title : (names[part.dish.dish_id] ?? ""),
      ]),
  );
  return {
    document: {
      version: 1,
      title: "",
      ingredient_groups: [...groups].map(([id, title]) => ({ id, title })),
      ingredients,
      steps,
      engineering: { complete: true, totals, actions: [...actions.values()] },
    },
    scaled,
    notes,
    scope: { owners, scales, points, before, stepNotes: adjusted },
    portions,
    parts,
    groupOf,
  };
}

/** The groups a trace passes through, so none of it stays inside a collapsed one. */
export function groupsReached(meal: CombinedMeal, selection: Selection) {
  const graph = meal.document.engineering!;
  const reached =
    selection.kind === "ingredient"
      ? [selection.id, ...traceIngredient(graph, selection.id)]
      : [
          selection.id,
          selection.actionId,
          ...graph.actions
            .filter((a) => a.outputs.some((o) => o.id === selection.id))
            .map((a) => a.id),
        ];
  return [...new Set(reached.flatMap((id) => meal.groupOf.get(id) ?? []))];
}
