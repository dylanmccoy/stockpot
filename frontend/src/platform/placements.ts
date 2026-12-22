/**
 * Rules for a reader's own diagram layout: which row orders keep dependencies and
 * merges readable, and which saved placements still apply to a revision.
 * Everything here is pure. The layout never changes the recipe.
 */
import type { Document } from "./api";
import { analyzeGraph } from "./diagram";

export const MIN_WIDTH = 12;
export const MAX_WIDTH = 40;

/** Row IDs from top to bottom (empty for automatic) and rem widths by action ID. */
export type SavedLayout = { rows: string[]; widths: Record<string, number> };
export type Dropped = {
  id: string;
  kinds: Array<"row" | "width">;
  /** Null when the item is no longer in the recipe. */
  reason: string | null;
};
export type Branch = { actionId: string; label: string; rows: string[] };
export type Direction = "up" | "down";
export type Move = { rows: string[] } | { refusal: string };

const ingredientIds = (document: Document) =>
  document.ingredients.flatMap((l) => (l.id ? [l.id] : []));

function model(document: Document) {
  const graph = document.engineering ?? {
    complete: false,
    totals: [],
    actions: [],
  };
  const ids = ingredientIds(document);
  const analysis = analyzeGraph(graph, ids);
  const actions = graph.actions.map((a) => {
    const used = analysis.used.get(a.id)!;
    const needs = new Set<string>();
    const queue = [...analysis.parents.get(a.id)!];
    while (queue.length) {
      const next = queue.shift()!;
      if (next === a.id || needs.has(next)) continue;
      needs.add(next);
      queue.push(...analysis.parents.get(next)!);
    }
    return {
      id: a.id,
      label: a.label,
      stage: analysis.depth.get(a.id)!,
      /** An action that uses no ingredient has its lane's row. */
      rows: used.size ? [...used] : [analysis.laneOf.get(a.id)!],
      parents: analysis.parents.get(a.id)!,
      needs: [...needs],
    };
  });
  return {
    ingredients: ids,
    automatic: [...ids, ...analysis.lanes],
    actions,
    byId: new Map(actions.map((a) => [a.id, a])),
    /** The same actions, earliest stage first. */
    ordered: analysis.ordered.map((a) => a.id),
  };
}
type Model = ReturnType<typeof model>;

export function automaticRows(document: Document): string[] {
  return model(document).automatic;
}

/** What a row or branch is called: its ingredient line, or a lane's action. */
export function rowName(document: Document, id: string): string {
  return (
    document.ingredients.find((l) => l.id === id)?.text ??
    document.engineering?.actions.find((a) => a.id === id)?.label ??
    id
  );
}

type Break =
  | { kind: "dependency"; action: string; needed: string }
  | { kind: "split"; action: string };

/** The first rule that `order` breaks and `before`, over the same rows, did not. */
function worse(m: Model, before: string[], order: string[]): Break | null {
  const places = (list: string[]) => new Map(list.map((id, n) => [id, n]));
  const was = places(before);
  const now = places(order);
  const at = (rows: string[], place: Map<string, number>) =>
    rows.flatMap((id) => place.get(id) ?? []).sort((a, b) => a - b);
  const above = (
    action: string,
    needed: string,
    place: Map<string, number>,
  ) => {
    const mine = m.byId.get(action)!.rows;
    const theirs = m.byId.get(needed)!.rows;
    if (mine.some((id) => theirs.includes(id))) return false;
    const [first] = at(mine, place);
    const [other] = at(theirs, place);
    return first !== undefined && other !== undefined && first < other;
  };
  // A broken direct prerequisite explains itself best.
  for (const links of ["parents", "needs"] as const)
    for (const action of m.actions)
      for (const needed of action[links])
        if (above(action.id, needed, now) && !above(action.id, needed, was))
          return { kind: "dependency", action: action.id, needed };
  const runs = (rows: string[], place: Map<string, number>) =>
    at(rows, place).filter((n, i, all) => i === 0 || n !== all[i - 1] + 1)
      .length;
  const split = m.actions.find((a) => runs(a.rows, now) > runs(a.rows, was));
  return split ? { kind: "split", action: split.id } : null;
}

const label = (m: Model, id: string) => m.byId.get(id)!.label;

const reasonFor = (m: Model, found: Break) =>
  found.kind === "dependency"
    ? `${label(m, found.action)} needs ${label(m, found.needed)} first`
    : `${label(m, found.action)} must keep its ingredients together`;

const refusalFor = (m: Model, found: Break) =>
  reasonFor(m, found) +
  (found.kind === "dependency" ? ", so it must stay below it." : ".");

const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id, n) => id === b[n]);

/** The automatic order is stored as no order at all. */
function checked(m: Model, before: string[], order: string[]): Move {
  const found = worse(m, before, order);
  if (found) return { refusal: refusalFor(m, found) };
  return { rows: same(order, m.automatic) ? [] : order };
}

const atEdge = (name: string, direction: Direction) => ({
  refusal: `${name} is already the ${direction === "up" ? "first" : "last"} row.`,
});

export function moveRow(
  document: Document,
  rows: string[],
  id: string,
  direction: Direction,
): Move {
  const m = model(document);
  const before = rows.length ? rows : m.automatic;
  const from = before.indexOf(id);
  const to = from + (direction === "up" ? -1 : 1);
  if (to < 0 || to >= before.length)
    return atEdge(rowName(document, id), direction);
  const order = [...before];
  [order[from], order[to]] = [order[to], order[from]];
  return checked(m, before, order);
}

/** One entry per set of rows that an action uses, short of every ingredient. */
export function branches(document: Document, rows: string[]): Branch[] {
  const m = model(document);
  const order = rows.length ? rows : m.automatic;
  const seen = new Set<string>();
  return m.ordered.flatMap((actionId) => {
    const action = m.byId.get(actionId)!;
    const mine = order.filter((id) => action.rows.includes(id));
    const key = JSON.stringify([...action.rows].sort());
    const whole =
      m.ingredients.length > 0 &&
      m.ingredients.every((id) => action.rows.includes(id));
    if (whole || seen.has(key)) return [];
    seen.add(key);
    return [{ actionId, label: action.label, rows: mine }];
  });
}

export function moveBranch(
  document: Document,
  rows: string[],
  actionId: string,
  direction: Direction,
): Move {
  const m = model(document);
  const before = rows.length ? rows : m.automatic;
  const action = m.byId.get(actionId)!;
  const block = before.filter((id) => action.rows.includes(id));
  const next =
    direction === "up"
      ? before[before.indexOf(block[0]) - 1]
      : before[before.indexOf(block[block.length - 1]) + 1];
  if (next === undefined) return atEdge(action.label, direction);
  // Step over the whole neighbouring branch, not into the middle of it.
  const neighbour = m.actions
    .map((a) => a.rows)
    .filter(
      (set) => set.includes(next) && !set.some((id) => block.includes(id)),
    )
    .reduce(
      (widest, set) => (set.length > widest.length ? set : widest),
      [next],
    );
  const rest = before.filter((id) => !block.includes(id));
  const places = rest.flatMap((id, n) => (neighbour.includes(id) ? [n] : []));
  const at = direction === "up" ? places[0] : places[places.length - 1] + 1;
  return checked(m, before, [
    ...rest.slice(0, at),
    ...block,
    ...rest.slice(at),
  ]);
}

/** Automatic stage widths stay undefined; a stage takes its widest action's. */
export function stageWidths(
  document: Document,
  widths: Record<string, number>,
): Array<number | undefined> {
  const m = model(document);
  const stages = Math.max(0, ...m.actions.map((a) => a.stage + 1));
  return Array.from({ length: stages }, (_, stage) => {
    const set = m.actions.flatMap((a) =>
      a.stage === stage ? (widths[a.id] ?? []) : [],
    );
    return set.length ? Math.max(...set) : undefined;
  });
}

export function setStageWidth(
  document: Document,
  widths: Record<string, number>,
  stage: number,
  value: number | null,
): Record<string, number> {
  const next = { ...widths };
  for (const action of model(document).actions) {
    if (action.stage !== stage) continue;
    if (value === null) delete next[action.id];
    else next[action.id] = value;
  }
  return next;
}

function collector() {
  const dropped = new Map<string, Dropped>();
  return {
    add(id: string, kind: "row" | "width", reason: string | null = null) {
      const entry = dropped.get(id) ?? { id, kinds: [], reason };
      if (!entry.kinds.includes(kind)) entry.kinds.push(kind);
      entry.reason ??= reason;
      dropped.set(id, entry);
    },
    list: () => [...dropped.values()],
  };
}

/** Saved placements a draft no longer has, by ID only. */
export function missingPlacements(
  document: Document,
  saved: SavedLayout,
): Dropped[] {
  const actions = new Set(document.engineering?.actions.map((a) => a.id));
  const lines = new Set(ingredientIds(document));
  const dropped = collector();
  for (const id of saved.rows)
    if (!lines.has(id) && !actions.has(id)) dropped.add(id, "row");
  for (const id of Object.keys(saved.widths))
    if (!actions.has(id)) dropped.add(id, "width");
  return dropped.list();
}

/** Put each row the saved order lacks below its automatic predecessor. */
function withMissingRows(m: Model, kept: string[]): string[] {
  const order = [...kept];
  m.automatic.forEach((id, n) => {
    if (order.includes(id)) return;
    const first = n ? order.indexOf(m.automatic[n - 1]) + 1 : 0;
    const insert = (at: number) => [
      ...order.slice(0, at),
      id,
      ...order.slice(at),
    ];
    let at = first;
    for (let next = first; next <= order.length; next++) {
      const candidate = insert(next);
      const present = m.automatic.filter((x) => candidate.includes(x));
      if (!worse(m, present, candidate)) {
        at = next;
        break;
      }
    }
    order.splice(at, 0, id);
  });
  return order;
}

/** The saved layout as this revision can draw it, and what it has to leave out. */
export function fitLayout(
  document: Document,
  saved: SavedLayout,
): SavedLayout & { dropped: Dropped[] } {
  const m = model(document);
  const dropped = collector();
  const widths: Record<string, number> = {};
  for (const [id, width] of Object.entries(saved.widths))
    if (m.byId.has(id)) widths[id] = width;
    else dropped.add(id, "width");
  let kept = saved.rows.filter((id) => {
    if (m.automatic.includes(id)) return true;
    const action = m.byId.get(id);
    dropped.add(
      id,
      "row",
      action ? `${action.label} no longer has its own row` : null,
    );
    return false;
  });
  let rows: string[] = [];
  while (kept.length) {
    const order = withMissingRows(m, kept);
    const found = worse(m, m.automatic, order);
    if (!found) {
      rows = order;
      break;
    }
    const mine = m.byId.get(found.action)!.rows;
    let out = kept.filter((id) => mine.includes(id));
    if (!out.length) out = kept;
    for (const id of out) dropped.add(id, "row", reasonFor(m, found));
    kept = kept.filter((id) => !out.includes(id));
  }
  return { rows, widths, dropped: dropped.list() };
}
