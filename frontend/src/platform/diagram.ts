import type { Engineering, EngineeringAction } from "./api";

export type Kind = "prep" | "combine" | "heat" | "rest" | "finish";

export type LayoutCell = {
  actionId: string;
  column: number;
  row: number;
  kind: Kind;
  /** Passive time that is a wait, not an explicit rest. */
  wait: boolean;
  /** Parents that join this action from another row. */
  joins: string[];
  /** Parents in the same row that skip one or more stages (explicit connectors). */
  skips: string[];
};

export type Layout = {
  columns: number;
  rows: number;
  cells: LayoutCell[];
  /** Standalone actions (for example preheating) sit in the last row, column 0. */
  standaloneRow: number | null;
};

const unique = <T>(values: T[]) => [...new Set(values)];

/** Classify an action from its text and attributes. Text is always shown with the tint. */
export function classify(
  action: EngineeringAction,
  parentCount: number,
  hasChildren: boolean,
): Kind {
  const words = [action.label, action.cue ?? "", action.equipment ?? ""].join(
    " ",
  );
  if (/\b(rest|cool|stand|hold|chill)\w*/i.test(words)) return "rest";
  if (
    action.temperature ||
    /\b(oven|stove|grill|fry|boil|bake|simmer|heat|cook|sear|griddle)\w*/i.test(
      words,
    )
  )
    return "heat";
  if (
    parentCount > 1 ||
    /\b(mix|combine|whisk|stir|fold|beat|add|emulsify)\w*/i.test(words)
  )
    return "combine";
  if (!hasChildren && parentCount > 0) return "finish";
  return "prep";
}

/**
 * Lay out a saved engineering graph: stage columns by longest dependency path,
 * one row per continuing chain, standalone actions in their own lane.
 * Works on drafts too; cycles are cut where they close.
 */
export function layoutGraph(graph: Engineering): Layout {
  const actions = graph.actions;
  const index = new Map(actions.map((a, n) => [a.id, n]));
  const producer = new Map<string, string>();
  for (const a of actions) for (const o of a.outputs) producer.set(o.id, a.id);

  const parents = new Map<string, string[]>();
  for (const a of actions) {
    const ids = [
      ...a.prerequisites,
      ...a.inputs
        .filter((i) => i.source === "output")
        .map((i) => producer.get(i.source_id) ?? ""),
    ];
    parents.set(
      a.id,
      unique(ids.filter((p) => p && p !== a.id && index.has(p))).sort(
        (x, y) => index.get(x)! - index.get(y)!,
      ),
    );
  }
  const children = new Map<string, string[]>(actions.map((a) => [a.id, []]));
  for (const [child, ps] of parents)
    for (const p of ps) children.get(p)!.push(child);

  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const ps = parents.get(id)!;
    const value = ps.length ? 1 + Math.max(...ps.map(depthOf)) : 0;
    visiting.delete(id);
    depth.set(id, value);
    return value;
  };
  actions.forEach((a) => depthOf(a.id));

  const standalone = (a: EngineeringAction) =>
    parents.get(a.id)!.length === 0 &&
    children.get(a.id)!.length === 0 &&
    a.inputs.every((i) => i.source !== "ingredient") &&
    a.outputs.length === 0;

  const order = actions
    .filter((a) => !standalone(a))
    .sort(
      (x, y) =>
        depth.get(x.id)! - depth.get(y.id)! ||
        index.get(x.id)! - index.get(y.id)!,
    );
  const lanes: number[] = []; // last column used by each lane
  const laneOf = new Map<string, number>();
  for (const a of order) {
    const d = depth.get(a.id)!;
    const first = parents.get(a.id)![0];
    let lane =
      first !== undefined && laneOf.has(first) && lanes[laneOf.get(first)!] < d
        ? laneOf.get(first)!
        : -1;
    if (lane < 0) lane = lanes.findIndex((last) => last < d);
    if (lane < 0) {
      lane = lanes.length;
      lanes.push(-1);
    }
    lanes[lane] = d;
    laneOf.set(a.id, lane);
  }

  const cells: LayoutCell[] = order.map((a) => {
    const ps = parents.get(a.id)!;
    const row = laneOf.get(a.id)!;
    return {
      actionId: a.id,
      column: depth.get(a.id)!,
      row,
      kind: classify(a, ps.length, children.get(a.id)!.length > 0),
      wait:
        a.passive_minutes !== undefined &&
        Number(a.passive_minutes) > 0 &&
        classify(a, ps.length, children.get(a.id)!.length > 0) !== "rest",
      joins: ps.filter((p) => laneOf.get(p) !== laneOf.get(a.id)),
      skips: ps.filter(
        (p) => laneOf.get(p) === row && depth.get(p)! < depth.get(a.id)! - 1,
      ),
    };
  });
  const standaloneActions = actions.filter(standalone);
  const standaloneRow = standaloneActions.length ? lanes.length : null;
  standaloneActions.forEach((a) =>
    cells.push({
      actionId: a.id,
      column: 0,
      row: standaloneRow!,
      kind: classify(a, 0, false),
      wait:
        a.passive_minutes !== undefined &&
        Number(a.passive_minutes) > 0 &&
        classify(a, 0, false) !== "rest",
      joins: [],
      skips: [],
    }),
  );
  const maxDepth = Math.max(-1, ...order.map((a) => depth.get(a.id)!));
  return {
    columns: maxDepth + 1,
    rows: lanes.length + (standaloneRow === null ? 0 : 1),
    cells: cells.sort((x, y) => x.row - y.row || x.column - y.column),
    standaloneRow,
  };
}
