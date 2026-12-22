import type { Engineering, EngineeringAction } from "./api";

export type Kind = "prep" | "combine" | "heat" | "rest" | "finish";

/** A merged action cell: one stage column, a run of adjacent rows. */
export type Span = {
  column: number;
  row: number;
  span: number;
  actionIds: string[];
  /** Rows under this cell that also feed an action shown elsewhere in the stage. */
  also?: Array<{ row: number; actionId: string }>;
};

export type Mark = { row: number; column: number; actionId: string };

export type Selection =
  | { kind: "ingredient"; id: string }
  | {
      kind: "reference";
      source: "ingredient" | "output";
      id: string;
      /** The specific use this selection points at. */
      actionId: string;
      position: number;
    };

export type ReferenceUse = { actionId: string; position: number };

export type ReferenceLink = {
  reference: string;
  source: "ingredient" | "output";
  sourceId: string;
  /** Producer of a referenced output; null for a referenced ingredient. */
  sourceActionId: string | null;
  uses: ReferenceUse[];
};

/** Follow food links only: an occurrence's actions, then the users of their outputs. */
export function traceIngredient(
  graph: Engineering,
  ingredientId: string,
): Set<string> {
  const producer = new Map<string, string>();
  for (const a of graph.actions)
    for (const o of a.outputs) producer.set(o.id, a.id);
  const seen = new Set<string>();
  const queue: string[] = [];
  const visit = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      queue.push(id);
    }
  };
  for (const a of graph.actions)
    if (
      a.inputs.some(
        (i) => i.source === "ingredient" && i.source_id === ingredientId,
      )
    )
      visit(a.id);
  while (queue.length) {
    const id = queue.shift()!;
    const action = graph.actions.find((a) => a.id === id)!;
    for (const output of action.outputs) {
      for (const next of graph.actions)
        if (
          next.inputs.some(
            (i) => i.source === "output" && i.source_id === output.id,
          )
        )
          visit(next.id);
    }
  }
  return seen;
}

/** Ingredient occurrences an action uses, directly or through earlier outputs. */
export function feedingIngredients(
  graph: Engineering,
  actionId: string,
  ingredientIds: string[],
): string[] {
  const producer = new Map<string, string>();
  for (const a of graph.actions)
    for (const o of a.outputs) producer.set(o.id, a.id);
  const feeds = (id: string, target: string, seen: Set<string>): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const action = graph.actions.find((a) => a.id === id);
    if (!action) return false;
    return action.inputs.some((input) =>
      input.source === "ingredient"
        ? input.source_id === target
        : feeds(producer.get(input.source_id) ?? "", target, seen),
    );
  };
  return ingredientIds.filter((id) => feeds(actionId, id, new Set()));
}

/** Pair each referenced source with the uses that carry its reference. */
export function referenceLinks(graph: Engineering): ReferenceLink[] {
  const outputs = new Map<
    string,
    { output: EngineeringAction["outputs"][number]; actionId: string }
  >();
  for (const a of graph.actions)
    for (const o of a.outputs) outputs.set(o.id, { output: o, actionId: a.id });
  const byKey = new Map<string, ReferenceLink>();
  for (const action of graph.actions) {
    action.inputs.forEach((input, position) => {
      const found =
        input.source === "output" ? outputs.get(input.source_id) : undefined;
      const reference = found?.output.reference ?? input.reference;
      if (!reference) return;
      // An output's reference covers every use; an ingredient's covers only marked ones.
      const key =
        found?.output.reference && input.source === "output"
          ? "output:" + input.source_id
          : input.source + ":" + input.source_id + ":" + reference;
      const link = byKey.get(key) ?? {
        reference,
        source: input.source,
        sourceId: input.source_id,
        sourceActionId: found?.actionId ?? null,
        uses: [] as ReferenceUse[],
      };
      if (
        !link.uses.some(
          (u) => u.actionId === action.id && u.position === position,
        )
      )
        link.uses.push({ actionId: action.id, position });
      byKey.set(key, link);
    });
  }
  return [...byKey.values()];
}

export type Layout = {
  columns: number;
  /**
   * Ingredient occurrences in saved order, then lanes for actions that use none
   * and for actions whose shared rows are all taken. A collapsed group shares
   * one row, at its first member's position, carrying `groupId`.
   */
  rows: Array<{
    ingredientId: string | null;
    shared?: boolean;
    groupId?: string;
    /** A lane for actions that use no ingredient, named after its first action. */
    laneId?: string;
  }>;
  actions: Span[];
  /** Participating rows that are not adjacent to their action's cell. */
  connectors: Mark[];
  /** Cells where a row waits for the named later action. */
  idle: Mark[];
  /** Direct prerequisites and output producers of each action. */
  parents: Map<string, string[]>;
};

const unique = <T>(values: T[]) => [...new Set(values)];

// "the rest of the butter", a stand mixer and "rest assured" are not rests.
const NOT_IDIOM = String.raw`(?!\s+(?:of|mixer|assured)\b)`;
const NOT_NOUN = String.raw`(?<!\b(?:the|any|remaining)\s)`;
const REST_PATTERNS = [
  String.raw`(?:^|[,;:]\s*|\b(?:then|and)\s+)rest\b${NOT_IDIOM}`,
  String.raw`\b(?:let|leave|allow)\b.*?${NOT_NOUN}\b(?:rest|stand)\b${NOT_IDIOM}`,
  String.raw`\bto\s+(?:rest|stand)\b${NOT_IDIOM}`,
  String.raw`${NOT_NOUN}\b(?:rest|stand)(?:s|ing)?\s+(?:for|at least|until|about)\b`,
  String.raw`\bgive\b.*?\ba\s+(?:short\s+|brief\s+)?rest\b`,
].map((source) => new RegExp(source, "i"));

/** The authored sentence that explicitly instructs a rest, if any. */
export function restInstruction(text: string): string | null {
  const sentences = text.match(/[^.!?]+[.!?]*/g) ?? [];
  const found = sentences
    .map((s) => s.trim())
    .find((s) => REST_PATTERNS.some((pattern) => pattern.test(s)));
  return found ?? null;
}

/** Name a stage only where the method identifies it. Text always accompanies the tint. */
export function classify(
  action: EngineeringAction,
  outputCount: number,
  rest: boolean,
): Kind | null {
  if (rest) return "rest";
  const words = [action.label, action.cue ?? "", action.equipment ?? ""].join(
    " ",
  );
  if (
    action.temperature ||
    /\b(preheat|oven|stove|grill|fry|boil|bake|simmer|heat|cook|sear|griddle)\w*/i.test(
      words,
    )
  )
    return "heat";
  if (
    /\b(serve|garnish|plate|finish|drizzle|decorate|sprinkle)\w*/i.test(words)
  )
    return "finish";
  if (
    outputCount > 1 ||
    /\b(mix|combine|whisk|stir|fold|beat|add|emulsify|knead|toss)\w*/i.test(
      words,
    )
  )
    return "combine";
  if (
    /\b(chop|slice|dice|sift|grate|peel|mince|measure|prep|wash|trim|melt)\w*/i.test(
      words,
    )
  )
    return "prep";
  return null;
}

/**
 * What each action depends on and uses, and the lanes for actions that use no
 * ingredient. None of it depends on the order the rows are drawn in.
 */
export function analyzeGraph(graph: Engineering, ingredientIds: string[]) {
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

  const known = new Set(ingredientIds);
  const depth = new Map<string, number>();
  /** Ingredients each action uses, directly or through earlier results. */
  const used = new Map<string, Set<string>>();
  const visiting = new Set<string>();
  const visit = (id: string) => {
    if (depth.has(id) || visiting.has(id)) return;
    visiting.add(id);
    const ps = parents.get(id)!;
    ps.forEach(visit);
    depth.set(id, Math.max(0, ...ps.map((p) => (depth.get(p) ?? -1) + 1)));
    const mine = new Set<string>();
    for (const input of actions[index.get(id)!].inputs) {
      if (input.source === "ingredient" && known.has(input.source_id))
        mine.add(input.source_id);
      if (input.source === "output") {
        const source = producer.get(input.source_id);
        if (source) used.get(source)?.forEach((r) => mine.add(r));
      }
    }
    used.set(id, mine);
    visiting.delete(id);
  };
  actions.forEach((a) => visit(a.id));

  const ordered = [...actions].sort(
    (x, y) =>
      depth.get(x.id)! - depth.get(y.id)! ||
      index.get(x.id)! - index.get(y.id)!,
  );

  // Actions that use no ingredient follow their own chain in a lane.
  const laneOf = new Map<string, string>();
  const laneEnd = new Map<string, number>();
  const lanes: string[] = [];
  for (const a of ordered) {
    if (used.get(a.id)!.size) continue;
    const column = depth.get(a.id)!;
    let lane = parents
      .get(a.id)!
      .map((p) => laneOf.get(p))
      .find((n) => n !== undefined && laneEnd.get(n)! < column);
    if (lane === undefined) {
      lane = a.id;
      lanes.push(lane);
    }
    laneOf.set(a.id, lane);
    laneEnd.set(lane, column);
  }

  return { index, parents, depth, used, ordered, lanes, laneOf };
}

/**
 * Lay out a saved graph as a classic engineering table: stage columns by longest
 * dependency path, one row per ingredient occurrence, merged cells over adjacent
 * participants only. Cycles are cut where they close. A row order rearranges
 * ingredient and lane rows before the cells are placed.
 */
export function layoutGraph(
  graph: Engineering,
  ingredientIds: string[],
  collapsedGroupOf?: Map<string, string>,
  rowOrder?: string[],
): Layout {
  const analysis = analyzeGraph(graph, ingredientIds);
  const { index, parents, depth, ordered, lanes, laneOf } = analysis;

  type Draft = { row: Layout["rows"][number]; ids: string[] };
  const drafts: Draft[] = [];
  const groups = new Map<string, Draft>();
  for (const id of ingredientIds) {
    const groupId = collapsedGroupOf?.get(id);
    const group = groupId ? groups.get(groupId) : undefined;
    if (group) group.ids.push(id);
    else {
      const draft = {
        row: groupId ? { ingredientId: id, groupId } : { ingredientId: id },
        ids: [id],
      };
      if (groupId) groups.set(groupId, draft);
      drafts.push(draft);
    }
  }
  for (const laneId of lanes)
    drafts.push({ row: { ingredientId: null, laneId }, ids: [laneId] });

  if (rowOrder?.length) {
    const place = new Map(rowOrder.map((id, n) => [id, n]));
    // A collapsed group sits where its highest member would.
    const rank = (draft: Draft) =>
      Math.min(...draft.ids.map((id) => place.get(id) ?? rowOrder.length));
    drafts.sort((a, b) => rank(a) - rank(b));
  }

  const rows: Layout["rows"] = drafts.map((d) => d.row);
  const rowIndex = new Map<string, number>();
  drafts.forEach((d, n) => d.ids.forEach((id) => rowIndex.set(id, n)));
  const used = new Map(
    [...analysis.used].map(([actionId, ids]) => [
      actionId,
      new Set([...ids].map((id) => rowIndex.get(id)!)),
    ]),
  );
  const spans: Span[] = [];
  const connectors: Mark[] = [];
  const covering = (row: number, column: number) =>
    spans.find(
      (s) => s.column === column && s.row <= row && row < s.row + s.span,
    );

  const participants = new Map<number, Array<{ id: string; rows: number[] }>>();
  for (const a of ordered) {
    const column = depth.get(a.id)!;
    const mine = [...used.get(a.id)!].sort((x, y) => x - y);
    if (mine.length) {
      const list = participants.get(column) ?? [];
      list.push({ id: a.id, rows: mine });
      participants.set(column, list);
      continue;
    }
    const row = rowIndex.get(laneOf.get(a.id)!)!;
    spans.push({ column, row, span: 1, actionIds: [a.id] });
  }

  const uses = (id: string, row: number) => used.get(id)!.has(row);
  for (const [column, list] of participants) {
    // Narrowest first, so a wide action cannot take the only row a narrow one uses.
    const home = new Map<string, Span>();
    const place = (id: string, row: number, span: number) => {
      const cell = { column, row, span, actionIds: [id] };
      spans.push(cell);
      home.set(id, cell);
    };
    for (const { id, rows: mine } of [...list].sort(
      (x, y) => x.rows.length - y.rows.length,
    )) {
      const free = mine.filter((row) => !covering(row, column));
      if (free.length) {
        const runs: number[][] = [];
        for (const row of free) {
          const run = runs[runs.length - 1];
          if (run && run[run.length - 1] === row - 1) run.push(row);
          else runs.push([row]);
        }
        const main = runs.reduce((best, run) =>
          run.length > best.length ? run : best,
        );
        place(id, main[0], main.length);
        continue;
      }
      // Share a cell only if it covers nothing this action does not use.
      const host = mine
        .map((row) => covering(row, column)!)
        .find((cell) =>
          Array.from({ length: cell.span }, (_, n) => cell.row + n).every(
            (row) => uses(id, row),
          ),
        );
      if (host) {
        host.actionIds.push(id);
        home.set(id, host);
      } else {
        rows.push({ ingredientId: null, shared: true });
        place(id, rows.length - 1, 1);
      }
    }
    // Every other used row is marked once the stage's cells are placed.
    for (const { id, rows: mine } of list)
      for (const row of mine) {
        const cell = covering(row, column);
        if (!cell) connectors.push({ row, column, actionId: id });
        else if (cell !== home.get(id))
          (cell.also ??= []).push({ row, actionId: id });
      }
  }
  for (const span of spans)
    span.actionIds.sort((x, y) => index.get(x)! - index.get(y)!);

  const columns = Math.max(0, ...ordered.map((a) => depth.get(a.id)! + 1));
  const idle: Mark[] = [];
  rows.forEach((_, row) => {
    let waiting: number[] = [];
    for (let column = 0; column < columns; column++) {
      const cell = covering(row, column);
      const next = cell
        ? (cell.actionIds.find((id) => uses(id, row)) ??
          cell.also?.find((m) => m.row === row)?.actionId ??
          cell.actionIds[0])
        : connectors.find((c) => c.row === row && c.column === column)
            ?.actionId;
      if (next === undefined) waiting.push(column);
      else {
        for (const gap of waiting)
          idle.push({ row, column: gap, actionId: next });
        waiting = [];
      }
    }
  });

  return {
    columns,
    rows,
    actions: spans.sort((x, y) => x.column - y.column || x.row - y.row),
    connectors,
    idle,
    parents,
  };
}
