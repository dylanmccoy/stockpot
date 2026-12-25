import {
  minutesOf,
  type EquipmentAnswer,
  type Schedule,
  type ScheduledTask,
} from "../cookSessionApi";

const MINUTE = 60_000;
type Span = { from: number; to: number };

/** Both of its times are known. */
export const isSure = (task: ScheduledTask) =>
  !task.reason && !!task.start_at && !!task.finish_at;
/** What a change to the recipe would settle. The other reasons follow from these. */
export const lacksTime = (task: ScheduledTask) =>
  !!task.reason && !["waits", "after_untimed_step"].includes(task.reason);
/** Its minutes are not all written in the recipe. What lacks a time can have them, and lack its place in the order. */
export const lacksSomeMinutes = (task: ScheduledTask) =>
  task.active_minutes === null || task.passive_minutes === null;
/** Nothing of it is written in the recipe. */
const lacksAllMinutes = (task: ScheduledTask) =>
  task.active_minutes === null && task.passive_minutes === null;

/** A recipe without steps is one task, called as the recipe, so the name of its dish says it all. */
export const isWhole = (task: ScheduledTask) => task.kind === "recipe";

/** The recipe of this task has no diagram. A step that a diagram leaves out stands beside its actions. */
export const hasOnlySteps = (task: ScheduledTask, tasks: ScheduledTask[]) =>
  !!task.scope_id &&
  tasks.every(
    ({ scope_id, kind }) => scope_id !== task.scope_id || kind === "step",
  );

const spanOf = (task: ScheduledTask): Span | null =>
  isSure(task)
    ? { from: Date.parse(task.start_at!), to: Date.parse(task.finish_at!) }
    : null;
/** While it needs hands, which comes first. */
function handsOf(task: ScheduledTask): Span | null {
  const span = spanOf(task);
  if (!span || task.active_minutes === null) return null;
  const { from, to } = span;
  return {
    from,
    to: Math.min(to, from + minutesOf(task.active_minutes) * MINUTE),
  };
}
/** When both go on, or null. One that ends as the other starts does not count. */
function both(one: Span | null, other: Span | null): Span | null {
  if (!one || !other) return null;
  const from = Math.max(one.from, other.from);
  const to = Math.min(one.to, other.to);
  return from < to ? { from, to } : null;
}

export type Beside = {
  task: ScheduledTask;
  /** In milliseconds. */
  from: number;
  to: number;
};
const beside = (
  task: ScheduledTask,
  tasks: ScheduledTask[],
  span: (task: ScheduledTask) => Span | null,
): Beside[] =>
  tasks.flatMap((other) => {
    const shared = other !== task && both(span(task), span(other));
    return shared ? [{ task: other, ...shared }] : [];
  });

/** How a task gets along with another one that needs the same tool. */
export type ToolBeside = {
  task: ScheduledTask;
  /**
   * `open`: at once, and nobody has said whether that fits. `room`: at once, and the cook said that it
   * fits. `turns`: the cook said one at a time. `heat`: the temperatures keep them apart.
   */
  how: "open" | "room" | "turns" | "heat";
  from?: number;
  to?: number;
};
function toolsBeside(
  task: ScheduledTask,
  { tasks, conflicts, takes_turns, equipment_answers }: Schedule,
): ToolBeside[] {
  const together = (ids: string[], other: ScheduledTask) =>
    ids.includes(task.id) && ids.includes(other.id);
  return tasks.flatMap((other): ToolBeside[] => {
    if (other === task || task.completed_at || other.completed_at) return [];
    const at: Partial<Span> = both(spanOf(task), spanOf(other)) ?? {};
    if (conflicts.some(({ task_ids }) => together(task_ids, other)))
      return [{ task: other, how: "open", ...at }];
    const apart = takes_turns.find(({ task_ids }) => together(task_ids, other));
    if (apart) {
      // Both were started all the same, or one has no certain time.
      if ("from" in at || !isSure(task) || !isSure(other)) return [];
      return [
        { task: other, how: apart.because === "answer" ? "turns" : "heat" },
      ];
    }
    const said = (each: EquipmentAnswer) =>
      each.use === "shared" && together(each.task_ids, other);
    return "from" in at && equipment_answers.some(said)
      ? [{ task: other, how: "room", ...at }]
      : [];
  });
}

/** What goes on around one task, for the words beside it. */
export type Around = {
  /** What goes on at the same time, or null while its own times are not sure. One that is done has had its time. */
  meanwhile: Beside[] | null;
  /** What needs hands at the same moment. The plan never does this, but two tasks can be started so. */
  hands: Beside[];
  tools: ToolBeside[];
};
export function aroundEach(schedule: Schedule): Map<string, Around> {
  const { tasks } = schedule;
  return new Map(
    tasks.map((task) => [
      task.id,
      {
        meanwhile:
          isSure(task) || task.completed_at
            ? beside(task, tasks, spanOf)
            : null,
        hands: beside(task, tasks, handsOf),
        tools: toolsBeside(task, schedule),
      },
    ]),
  );
}

/** What is neither marked as done nor in a finished dish. */
export const leftOf = (
  { tasks }: Pick<Schedule, "tasks">,
  recorded: Set<string>,
) =>
  tasks.filter(
    (task) => !task.completed_at && !recorded.has(task.scope_id ?? ""),
  );

/** Where a plan stands by the server's clock, and what of it can still be promised. */
export type Standing = {
  left: ScheduledTask[];
  /** Something was marked as started or done. */
  begun: boolean;
  /** When the first task that is left starts. `start_at` can be of a dish recorded since. */
  first: string | null;
  /** No recipe says how long anything takes. */
  timeless: boolean;
  /** The time that this plan was for has passed with work left. */
  over: boolean;
  /** Nothing is marked as started, and the first start has passed. */
  unstarted: boolean;
  /** There is no finish, nothing is marked as started, and the first start has passed. */
  unsureStart: boolean;
  /** Something is marked, and something else should have started or ended by now. */
  behind: boolean;
  /** Only a latest start is known, and that has passed. */
  tooLate: boolean;
  /** The dishes and batches that were finished since it was saved. */
  finished: string[];
};
export function standingOf(
  schedule: Schedule,
  {
    now,
    paused,
    recorded,
  }: { now: number; paused: boolean; recorded: Set<string> },
): Standing {
  const { tasks, finish_at, latest_start_at } = schedule;
  const left = leftOf(schedule, recorded);
  const begun = tasks.some((task) => task.started_at || task.completed_at);
  const first = tasks.length
    ? left.reduce<string | null>(
        (found, { start_at: at }) =>
          at && (!found || Date.parse(at) < Date.parse(found)) ? at : found,
        null,
      )
    : schedule.start_at;
  // A time counts as passed once its minute is over. Nobody follows a paused plan.
  const passed = (at: string | null) =>
    !!at && !paused && !!left.length && now >= Date.parse(at) + MINUTE;
  const over = passed(finish_at);
  const overdue = (task: ScheduledTask) =>
    isSure(task) && passed(task.started_at ? task.finish_at : task.start_at);
  return {
    left,
    begun,
    first,
    timeless:
      left.some(lacksTime) &&
      left.every((task) => task.kind === "plating" || lacksAllMinutes(task)),
    over,
    unstarted: !!finish_at && !over && !begun && passed(first),
    unsureStart: !finish_at && !begun && passed(first),
    behind: !!finish_at && !over && begun && left.some(overdue),
    tooLate: !finish_at && !begun && passed(latest_start_at),
    finished: [
      ...new Set(
        tasks.flatMap(({ scope_id }) =>
          scope_id && recorded.has(scope_id) ? [scope_id] : [],
        ),
      ),
    ],
  };
}
