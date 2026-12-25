import type { Document, EngineeringAction } from "../api";
import { minutesOf, type Part } from "../cookSessionApi";
import type { CookPart, CookTimer } from "./cooks";

/** Where a cook is in the steps of one part. */
export type Progress = Pick<CookPart, "done_step_ids" | "current_step">;
export type BarState = "done" | "now" | "later";
/** One action, from `start` to `end` of the whole, which is 1, over these rows. */
export type ActionBar = {
  id: string;
  label: string;
  minutes: number | null;
  start: number;
  end: number;
  rows: [first: number, last: number];
  state: BarState;
};
/** What waits until it is joined with the rest. */
export type Wait = { row: number; start: number; end: number };
export type Branches = {
  rows: number;
  bars: ActionBar[];
  waits: Wait[];
  /** False when an action has no minutes. Every bar is then as long as the others. */
  timed: boolean;
};

const stateOf = (stepId: string, { done_step_ids, current_step }: Progress) =>
  done_step_ids.includes(stepId)
    ? "done"
    : current_step?.step_id === stepId
      ? "now"
      : "later";

/** The actions that make what each action takes, and those that only come before it. */
function linksOf(actions: EngineeringAction[]) {
  const maker = new Map(
    actions.flatMap(({ id, outputs }) =>
      (outputs ?? []).map((output) => [output.id, id] as const),
    ),
  );
  const takes = new Map(
    actions.map(({ id, inputs }) => [
      id,
      [
        ...new Set(
          (inputs ?? []).flatMap((input) =>
            input.source === "output" ? (maker.get(input.source_id) ?? []) : [],
          ),
        ),
      ],
    ]),
  );
  const before = new Map(
    actions.map(({ id, prerequisites }) => [
      id,
      [...new Set([...takes.get(id)!, ...(prerequisites ?? [])])],
    ]),
  );
  return { takes, before };
}

const minutesIn = ({ active_minutes, passive_minutes }: EngineeringAction) =>
  active_minutes || passive_minutes
    ? minutesOf(active_minutes || "0") + minutesOf(passive_minutes || "0")
    : null;

/**
 * The branches of a complete diagram as rows of bars, or null without one. Food stays in its row
 * until it is joined. What only waits for another action, such as for its pan, has a row of its own.
 */
export function branchesOf(
  { engineering }: Pick<Document, "engineering">,
  progress: Progress,
): Branches | null {
  if (!engineering?.complete || !engineering.actions.length) return null;
  const { actions } = engineering;
  const { takes, before } = linksOf(actions);
  const found = new Map(actions.map((action) => [action.id, action]));
  const minutes = new Map(
    actions.map((action) => [action.id, minutesIn(action)]),
  );
  const timed = [...minutes.values()].every((each) => each !== null);
  // An action of 0 minutes is still there to see.
  const least = timed
    ? Math.max(1, ...[...minutes.values()].map((each) => each!)) / 20
    : 1;

  const ends = new Map<string, number>();
  const startOf = (id: string) =>
    Math.max(0, ...before.get(id)!.map((each) => endOf(each)));
  const endOf = (id: string): number => {
    if (!ends.has(id)) {
      // The server refuses a diagram that goes in circles.
      ends.set(id, 0);
      const length = timed ? Math.max(least, minutes.get(id)!) : 1;
      ends.set(id, startOf(id) + length);
    }
    return ends.get(id)!;
  };
  const total = Math.max(...actions.map(({ id }) => endOf(id)));

  /** Who takes the row of an action on. Whoever else takes some of it gets another row. */
  const follower = new Map<string, string>();
  for (const { id } of actions)
    for (const from of takes.get(id)!)
      if (!follower.has(from)) follower.set(from, id);
  const rows = new Map<string, [number, number]>();
  let count = 0;
  const place = (id: string): [number, number] => {
    const own = rows.get(id);
    if (own) return own;
    const joined = takes
      .get(id)!
      .filter((from) => follower.get(from) === id)
      .map(place);
    const at: [number, number] = joined.length
      ? [
          Math.min(...joined.map(([first]) => first)),
          Math.max(...joined.map(([, last]) => last)),
        ]
      : [count, count++];
    rows.set(id, at);
    return at;
  };
  for (const { id } of actions) if (!follower.has(id)) place(id);

  return {
    rows: count,
    timed,
    bars: actions.map(({ id, label, step_id }) => ({
      ...{ id, label, minutes: timed ? minutes.get(id)! : null },
      ...{ start: startOf(id) / total, end: endOf(id) / total },
      ...{ rows: place(id), state: stateOf(step_id, progress) },
    })),
    waits: [...follower].flatMap(([from, to]) => {
      const [first, last] = place(from);
      const start = endOf(from) / total;
      const end = startOf(to) / total;
      return found.has(to) && end > start
        ? [{ row: (first + last) / 2, start, end }]
        : [];
    }),
  };
}

/**
 * What can start while the current step cooks: every action that has all it needs and is not in
 * that step. It names nothing that waits for a timer, for a linked batch that is not made, or that
 * the cook left out.
 */
export function meanwhile({
  part,
  plan,
  uses,
  parts,
  timers,
}: {
  part: CookPart;
  /** What was pinned of this part, which says what the cook left out. */
  plan: Pick<Part["plan"], "document" | "engineering_inputs">;
  /** What it takes of its linked recipes. */
  uses: Array<Pick<Part["uses"][number], "path" | "batch_id">>;
  /** Every part of the cook, to tell which batches are made. */
  parts: CookPart[];
  timers: CookTimer[];
}): string[] {
  const { engineering, components } = plan.document;
  if (!engineering?.complete || !part.current_step) return [];
  const { actions } = engineering;
  const { before } = linksOf(actions);
  const state = (action: EngineeringAction) => stateOf(action.step_id, part);
  const timedSteps = new Set(
    timers.flatMap(({ step, status }) =>
      step?.scope_id === part.scope_id && status !== "overdue"
        ? [step.step_id]
        : [],
    ),
  );
  const leftOut = (action: EngineeringAction) => {
    const own = (plan.engineering_inputs ?? []).filter(
      (input) => input.action_id === action.id,
    );
    return !!own.length && own.every((input) => input.omitted);
  };
  const unmade = new Set(
    parts.flatMap(({ batch_id, recorded, current_step }) =>
      batch_id && !recorded && current_step ? [batch_id] : [],
    ),
  );
  const waitsForBatch = (action: EngineeringAction) =>
    (components ?? []).some(
      (component) =>
        component.action_id === action.id &&
        uses.some(
          (use) =>
            use.path[use.path.length - 1] === component.id &&
            !!use.batch_id &&
            unmade.has(use.batch_id),
        ),
    );
  const known = new Map(actions.map((action) => [action.id, action]));
  const ready = (id: string) => {
    const action = known.get(id);
    return (
      !action ||
      leftOut(action) ||
      (state(action) === "done" && !timedSteps.has(action.step_id))
    );
  };
  return actions
    .filter(
      (action) =>
        state(action) === "later" &&
        before.get(action.id)!.every(ready) &&
        !leftOut(action) &&
        !waitsForBatch(action),
    )
    .map(({ label }) => label);
}

/** “Mince the garlic” inside a sentence. “BBQ the ribs” stays. */
export const inSentence = (label: string) =>
  /^\p{Lu}\p{Lu}/u.test(label)
    ? label
    : label.charAt(0).toLowerCase() + label.slice(1);
