/**
 * The branches of a diagram that runs downward: their steps, their names and where each stands.
 * Everything here is pure, and nothing here knows the width of the screen.
 */
import type { Document, EngineeringAction } from "./api";
import { analyzeGraph } from "./diagram";

/** A run of steps up to the one where it meets another branch. */
export type Lane = {
  /** The IDs of its actions, first to last. */
  steps: string[];
  /** The branches that meet at its first step, from left to right. None for a fresh start. */
  from: Lane[];
  /** The branch that begins where this one ends, if any. */
  into: Lane | null;
};

export type Side = "all" | "left" | "right";
export type Place = {
  row: number;
  rows: number;
  side: Side;
  /** How many lines run down at its side. */
  depth: number;
  /** Something else ends right above it, so it starts lower. */
  apart: "below" | "beside" | null;
};
/** A line between branches. `turn` leads into the lane on that side and ends there. */
export type Join = {
  kind: "across" | "side" | "turn";
  row: number;
  rows: number;
  side: Side;
  depth: number;
  /** It leads into the step below it. One that does not is joined to the next at the side. */
  ends: boolean;
};

export type Lanes = ReturnType<typeof lanesOf>;

/** The order to read the steps in: as the recipe has them, and never before what they need. */
function readingOrder(
  { steps, engineering }: Document,
  parents: Map<string, string[]>,
  before: Map<string, number> | undefined,
): string[] {
  const place = new Map(steps.map((step, i) => [step.id, i]));
  const left = [...engineering!.actions];
  /** An action that no recipe wrote stands right after what it needs. */
  const key = (action: EngineeringAction): number =>
    place.get(action.step_id) ??
    Math.max(
      (before?.get(action.id) ?? 0) - 1,
      ...parents
        .get(action.id)!
        .map((id) => engineering!.actions.find((a) => a.id === id)!)
        .map((a) => place.get(a.step_id) ?? -1),
    );
  const keys = new Map(left.map((action) => [action.id, key(action)]));
  const first = (actions: EngineeringAction[]) =>
    actions.reduce<EngineeringAction | undefined>(
      (best, next) =>
        best && keys.get(best.id)! <= keys.get(next.id)! ? best : next,
      undefined,
    );
  const order: string[] = [];
  while (left.length) {
    // In a loop nothing is ready. Then the first one goes ahead, so that every step is drawn.
    const next = (first(
      left.filter((action) =>
        parents.get(action.id)!.every((id) => order.includes(id)),
      ),
    ) ?? first(left))!;
    order.push(next.id);
    left.splice(left.indexOf(next), 1);
  }
  return order;
}

/** Whether `later` uses a result of `earlier`, and does not only wait for it. */
const takes = (later: EngineeringAction, earlier: EngineeringAction) =>
  later.inputs.some(
    (input) =>
      input.source === "output" &&
      earlier.outputs.some((output) => output.id === input.source_id),
  );

/**
 * The branches of a finished diagram. `rowOrder` is the reader's own order of the rows, and `before`
 * says how many steps come before an action that has no step of its own.
 */
export function lanesOf(
  document: Document,
  rowOrder: string[] = [],
  before?: Map<string, number>,
) {
  const graph = document.engineering!;
  const byId = new Map(graph.actions.map((action) => [action.id, action]));
  const analysis = analyzeGraph(
    graph,
    document.ingredients.flatMap(({ id }) => id ?? []),
  );
  const order = readingOrder(document, analysis.parents, before);
  const at = new Map(order.map((id, i) => [id, i]));
  /** What a step needs, apart from what would close a loop. */
  const needs = new Map(
    order.map((id) => [
      id,
      analysis.parents.get(id)!.filter((need) => at.get(need)! < at.get(id)!),
    ]),
  );
  /** Everything a step needs, also through others. */
  const earlier = new Map<string, Set<string>>();
  for (const id of order)
    earlier.set(
      id,
      new Set(needs.get(id)!.flatMap((need) => [need, ...earlier.get(need)!])),
    );
  /** The step where the branch of each step goes on. */
  const next = new Map<string, string>();
  for (const id of order) {
    const later = order.filter((other) => needs.get(other)!.includes(id));
    const direct = later.filter(
      (other) => !later.some((each) => earlier.get(other)!.has(each)),
    );
    const to =
      direct.find((other) => takes(byId.get(other)!, byId.get(id)!)) ??
      direct[0];
    if (to) next.set(id, to);
  }
  const above = (id: string) => order.filter((other) => next.get(other) === id);

  const laneOf = new Map<string, Lane>();
  const lanes: Lane[] = [];
  for (const id of order) {
    const ends = above(id);
    const lane = ends.length === 1 ? laneOf.get(ends[0])! : null;
    if (lane) lane.steps.push(id);
    else lanes.push({ steps: [id], from: [], into: null });
    laneOf.set(id, lane ?? lanes[lanes.length - 1]);
    if (ends.length > 1)
      for (const end of ends) {
        laneOf.get(end)!.into = laneOf.get(id)!;
        laneOf.get(id)!.from.push(laneOf.get(end)!);
      }
  }

  /** The rows of a branch, topmost first. */
  const rowsOf = (lane: Lane): number[] => {
    const last = lane.steps[lane.steps.length - 1];
    const rows = [
      ...analysis.used.get(last)!,
      ...[last, ...earlier.get(last)!].flatMap(
        (id) => analysis.laneOf.get(id) ?? [],
      ),
    ].map((id) => rowOrder.indexOf(id));
    return [...new Set(rows)]
      .map((row) => (row < 0 ? rowOrder.length : row))
      .sort((a, b) => a - b);
  };
  /** By the topmost row, or by the first one that differs when they share an ingredient. */
  const byRow = (a: Lane, b: Lane) => {
    const [left, right] = [rowsOf(a), rowsOf(b)];
    const i = left.findIndex((row, n) => row !== right[n]);
    return i < 0 ? left.length - right.length : left[i] - (right[i] ?? -1);
  };
  const start = (lane: Lane): number =>
    Math.min(at.get(lane.steps[0])!, ...lane.from.map(start));
  const arrange = (some: Lane[]) =>
    some.sort(
      (a, b) => (rowOrder.length ? byRow(a, b) : 0) || start(a) - start(b),
    );
  for (const lane of lanes) arrange(lane.from);
  const ends = arrange(lanes.filter((lane) => !lane.into));

  return {
    /** Every action once, in the order to read them. */
    order,
    lanes,
    /** The branches that meet no other. */
    ends,
    laneOf,
    needs,
    /** The step that the line under a step leads to. */
    next: (id: string) => next.get(id),
    /** The result of a branch waits while other steps go on. */
    waits(lane: Lane) {
      const last = lane.steps[lane.steps.length - 1];
      const to = lane.into?.steps[0];
      return (
        !!to &&
        !!byId.get(to)!.step_id &&
        at.get(to)! > at.get(last)! + 1 &&
        takes(byId.get(to)!, byId.get(last)!)
      );
    },
  };
}

/** The branches two by two. More than two never stand side by side (U09A-D1). */
function groupsOf(lanes: Lane[]): Lane[][] {
  // What meets in a lane needs the whole width above it, and only one group fits there.
  const joined = (lane: Lane) => lane.from.length > 0;
  const fits = (lane: Lane) => !joined(lane) || groupsOf(lane.from).length < 2;
  const groups: Lane[][] = [];
  for (const lane of lanes) {
    const last = groups[groups.length - 1];
    if (
      last &&
      last.length < 2 &&
      [...last, lane].every(fits) &&
      !(joined(lane) && last.some(joined))
    )
      last.push(lane);
    else groups.push([lane]);
  }
  return groups;
}

/** Where each step and each line stands when two branches fit beside each other. */
export function placesOf({ ends }: Pick<Lanes, "ends">) {
  const places = new Map<string, Place>();
  const joins: Join[] = [];
  let row = 1;
  let deepest = 0;

  function meet(
    lanes: Lane[],
    depth: number,
    /** The side of the lane they lead into. Null when they do not meet. */
    into: Side | null,
    below: boolean,
  ) {
    const groups = groupsOf(lanes);
    const beside = into && groups.length > 1;
    const inner = depth + (beside ? 1 : 0);
    deepest = Math.max(deepest, inner);
    let from = 0;
    groups.forEach((group, n) => {
      const sideOf = (lane: Lane): Side =>
        group.length < 2 ? "all" : lane === group[0] ? "left" : "right";
      const head = group.find((lane) => lane.from.length);
      const lower = n > 0 || below;
      if (head) meet(head.from, inner, sideOf(head), lower);
      const rows = Math.max(...group.map((lane) => lane.steps.length));
      for (const lane of group)
        lane.steps.forEach((id, i) => {
          const last = i === lane.steps.length - 1;
          places.set(id, {
            row: row + i,
            rows: last ? rows - i : 1,
            side: sideOf(lane),
            depth: inner,
            apart: i
              ? null
              : head
                ? lane === head
                  ? null
                  : "beside"
                : lower
                  ? "below"
                  : null,
          });
        });
      row += rows;
      if (!into) return;
      from ||= row;
      joins.push({
        kind: into === "all" || beside ? "across" : "turn",
        row: row++,
        rows: 1,
        side: into,
        depth,
        ends: n === groups.length - 1,
      });
    });
    if (beside)
      joins.push({
        ...{ kind: "side", row: from, rows: row - from },
        ...{ side: into, depth, ends: false },
      });
  }
  meet(ends, 0, null, false);
  return { places, joins, deepest };
}

/**
 * The name of each branch that stands beside another: its ingredient group, or what it makes, or
 * its first step. `owners` names the recipe of each line and action when there are several.
 */
export function laneNames(
  document: Document,
  { lanes, ends, next }: Pick<Lanes, "lanes" | "ends" | "next">,
  numberOf: (action: EngineeringAction) => number | null,
  owners?: Map<string, string>,
): Map<Lane, string> {
  const byId = new Map(
    document.engineering!.actions.map((action) => [action.id, action]),
  );
  const groupTitle = (actions: EngineeringAction[]) => {
    const lines = actions
      .flatMap((action) => action.inputs)
      .filter((input) => input.source === "ingredient")
      .map((input) =>
        document.ingredients.find((line) => line.id === input.source_id),
      );
    const [group] = lines.map((line) => line?.group);
    return group && lines.every((line) => line?.group === group)
      ? document.ingredient_groups?.find((each) => each.id === group)?.title
      : undefined;
  };
  const own = (lane: Lane, owner?: string) => {
    const actions = lane.steps.map((id) => byId.get(id)!);
    const last = actions[actions.length - 1];
    const to = lane.into && byId.get(lane.into.steps[0])!;
    // What `mealGraph` hands on is named after the recipe, which the name has already.
    const made = last.outputs.filter(
      ({ label }) => !owner || (label !== owner && label !== "Result"),
    );
    const handed = made.find(
      (output) =>
        to &&
        next(last.id) === to.id &&
        to.inputs.some((input) => input.source_id === output.id),
    );
    return (
      (!owner && groupTitle(actions)) ||
      (handed ?? made.find((output) => !output.reference) ?? made[0])?.label ||
      actions[0].label
    );
  };
  const named = lanes.filter((lane) =>
    lane.into ? lane.into.from.length > 1 : ends.length > 1,
  );
  const ownerOf = (lane: Lane) => owners?.get(lane.steps[0]);
  const names = new Map(
    named.map((lane) => {
      const owner = ownerOf(lane);
      if (!owner) return [lane, own(lane)] as const;
      const alone = named.filter((each) => ownerOf(each) === owner).length < 2;
      return [lane, alone ? owner : `${owner} · ${own(lane, owner)}`] as const;
    }),
  );
  const all = [...names.values()];
  for (const [lane, name] of names) {
    const number = numberOf(byId.get(lane.steps[0])!);
    if (number && all.filter((each) => each === name).length > 1)
      names.set(lane, `${name}, from step ${number}`);
  }
  return names;
}
