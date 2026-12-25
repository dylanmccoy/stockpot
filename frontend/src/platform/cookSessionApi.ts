import type { Body, Document, Line, Reply } from "./api";
import type { ScaledInput } from "./EngineeringTable";
import type { MealWarning } from "./mealApi";
import { partName } from "./cooking/cooks";
import type {
  PlanBatch,
  PlanExpansion,
  PlanSelection,
  PlanUse,
} from "./PlanBatches";
import { savedOn } from "./recipe/savedOn";

export type CheckKind = "ingredient" | "step";
/** One checked line of one dish or batch. Every other line is unchecked. */
export type Checked = { scope_id: string; kind: CheckKind; line_id: string };
export const keyOf = (scope: string, kind: CheckKind, line: string) =>
  JSON.stringify([scope, kind, line]);
export const keysOf = (checks: Checked[]) =>
  new Set(checks.map((c) => keyOf(c.scope_id, c.kind, c.line_id)));
export type CookSessionSummary = {
  id: string;
  version: number;
  started_at: string;
  started_by: string;
  meal_name: string | null;
  dish_titles: string[];
};
/** One step of one dish or batch. */
export type ScopedStep = { scope_id: string; step_id: string };
/** One action of one dish or batch. */
export type ScopedAction = { scope_id: string; action_id: string };
/** A timer that has not ended. It has a deadline while it runs and the seconds left while paused. */
export type Timer = {
  id: string;
  label: string;
  /** What it times: a step, an action or neither. Never both. */
  step: ScopedStep | null;
  action: ScopedAction | null;
  duration_seconds: number;
  state: "running" | "paused";
  deadline_at: string | null;
  remaining_seconds: number | null;
};
export type TimerStatus =
  Timer["state"] | "overdue" | "cancelled" | "acknowledged";
/** One saved cook record and the dishes and batches it holds. */
export type RecordedParts = { id: string; scope_ids: string[] };
/** What the cook reported about one task of a schedule. The minutes are added up over all reports. */
export type TaskProgress = {
  task_id: string;
  started_at: string | null;
  completed_at: string | null;
  delay_minutes: string;
  added_active_minutes: string;
  added_passive_minutes: string;
};
/** Added to what was reported before. "0" where nothing changes. */
export type TaskDelay = Omit<Body<"Delay">, "version">;
/** Exact minutes, such as 5 or 5/2, as a number. */
export function minutesOf(minutes: string) {
  const [over, under = "1"] = minutes.split("/");
  return Number(over) / Number(under);
}
/** Whether two amounts of minutes are one. The server writes 5.0 as 5. */
export const sameMinutes = (one: string, other: string) =>
  one === other || minutesOf(one) === minutesOf(other);
export type Guidance = "self_paced" | "guided";
/** What every write returns. It never tells the time, because a retry gets an old reply. */
export type Progress = {
  id: string;
  /** Every write raises it. */
  version: number;
  state: "active" | "abandoned" | "completed";
  checks: Checked[];
  /** The version that last changed a check. */
  checks_version: number;
  /** When guidance was paused, or null while it goes on. */
  paused_at: string | null;
  timers: Timer[];
  /** Oldest first. A dish or batch is in one of them at most. */
  cook_records: RecordedParts[];
  /** The version that last saved a schedule, or null before the first. A task action saves one too. */
  schedule_version: number | null;
  /** Whether the cook wants to be led through the schedule. */
  guidance: Guidance;
  /** Only the tasks that anything was reported about, also of recorded parts. */
  task_progress: TaskProgress[];
};
/** What the cook said about one tool that these tasks need: one at a time, or room for all at once. */
export type EquipmentAnswer = Reply<"SavedToolAnswer">;
/** Tasks that need one tool at one moment, which no answer covers. The times are when all of them do. */
export type EquipmentConflict = Reply<"ToolOverlap">;
/** When to cook. `ready_by_at` is null to start now. */
export type ScheduleRequest = Omit<Body<"Schedule">, "version">;
/**
 * One task of a schedule. `start_at` and `finish_at` are actual moments by the minute once it started or is
 * done. With a `reason` they are only the earliest.
 */
export type ScheduledTask = Reply<"ScheduledTask">;
/** Why a task has no firm time. */
export type NoTime = NonNullable<ScheduledTask["reason"]>;
/**
 * A saved schedule. It plans what was not recorded when it was saved, around what was started or
 * done by then, and null is not known. `outcome` “unproven” means that the target may still be met.
 */
export type Schedule = Reply<"SavedSchedule">;
export type PlannedRequirement = {
  id: string;
  ingredient_id: string;
  food: string;
  display: string;
  estimated: boolean;
  included: boolean;
  explicit: boolean;
  scale_factor: string;
  selection: PlanSelection;
  choices: Array<{ id: string; food: string }>;
};
/** The recipe text and amounts of one dish or one linked batch. */
export type PlannedPart = {
  title: string;
  document: Document;
  /** Null for a batch that could not be worked out. */
  scale: string | null;
  requirements?: PlannedRequirement[];
  engineering_inputs?: ScaledInput[];
  /** The outputs of actions whose amounts nobody can tell in this plan. */
  changed_results?: string[];
  steps?: Array<Line & { adjustments?: string[] }>;
};
export type PinnedBatch = PlannedPart & PlanBatch;
export type PinnedDish = PlannedPart &
  Pick<PlanExpansion, "expansion"> & {
    dish_id: string;
    uses: PlanUse[];
    batches: PinnedBatch[];
  };
export type Scope = {
  scope_id: string;
  dish_id: string;
  batch_id: string | null;
  recipe_id: string;
  title: string;
};
export type StoredCookSession = Omit<Progress, "timers"> & {
  /** With what each has come to at `read_at`. */
  timers: Array<Timer & { status?: TimerStatus }>;
  started_at: string;
  started_by: string;
  /** The record that completed it. */
  cook_record_id: string | null;
  /** Who took it back after it was recorded, and the open copy that goes on. */
  undone?: Reply<"UndoneCook"> | null;
  /** Older than `schedule_version` until the newer one is read. */
  schedule: Schedule | null;
  /** The server's clock when it was read. */
  read_at: string;
  /** Copied from the reviewed plan when cooking started. Never read the current recipe. */
  snapshot: {
    meal: { id: string; version: number; name: string } | null;
    scopes: Scope[];
    dishes: PinnedDish[];
    warnings: MealWarning[];
    expansion: { complete: boolean; problem: "too_many_paths" | null };
  };
};

/** One dish or batch to cook from, with the uses it is made of. */
export type Part = {
  scope: Scope;
  /** As the cooking panel says it. It tells repeated dishes and batches apart. */
  name: string;
  plan: PlannedPart;
  batch: PinnedBatch | null;
  uses: PlanUse[];
};

/** Every dish and batch of a cook session, in the order it was planned. */
export function partsOf({ snapshot }: StoredCookSession): Part[] {
  const order = new Map(snapshot.dishes.map((dish, i) => [dish.dish_id, i]));
  return snapshot.scopes.flatMap((scope) => {
    const index = order.get(scope.dish_id);
    if (index === undefined) return [];
    const dish = snapshot.dishes[index];
    const name = partName(snapshot.scopes, scope);
    if (!scope.batch_id)
      return {
        scope,
        name,
        plan: dish,
        batch: null,
        uses: dish.uses.filter((use) => use.path.length === 1),
      };
    const batch = dish.batches.find((b) => b.batch_id === scope.batch_id);
    if (!batch) return [];
    const paths = batch.paths.map((path) => JSON.stringify(path));
    return {
      scope,
      name,
      plan: batch,
      batch,
      uses: dish.uses.filter((use) =>
        paths.includes(JSON.stringify(use.path.slice(0, -1))),
      ),
    };
  });
}

/** One change of a check as the cook reads it, such as “Check “Let it rest.” in Mash”. */
export function checkInWords(parts: Part[], key: string, checked: boolean) {
  const [scope, kind, id] = JSON.parse(key) as [string, CheckKind, string];
  const at = parts.find((part) => part.scope.scope_id === scope);
  const lines =
    at?.plan.document[kind === "step" ? "steps" : "ingredients"] ?? [];
  const text = lines.find((line) => line.id === id)?.text;
  return `${checked ? "Check" : "Uncheck"} “${text}” in ${at?.name}`;
}

/** When a cook or a pause began, written as everywhere else. */
export const startedAt = savedOn;
