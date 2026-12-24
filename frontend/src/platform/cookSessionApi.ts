import type { Document, Line } from "./api";
import type { ScaledInput } from "./EngineeringTable";
import type { MealWarning } from "./mealApi";
import {
  pathNames,
  type PlanBatch,
  type PlanExpansion,
  type PlanSelection,
  type PlanUse,
} from "./PlanBatches";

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
export type TaskDelay = Pick<
  TaskProgress,
  "delay_minutes" | "added_active_minutes" | "added_passive_minutes"
>;
/** Exact minutes, such as 5 or 5/2, as a number. */
export function minutesOf(minutes: string) {
  const [over, under = "1"] = minutes.split("/");
  return Number(over) / Number(under);
}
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
export type EquipmentAnswer = {
  task_ids: string[];
  tool: string;
  use: "exclusive" | "shared";
  /** An oven's, for the tasks whose own is unclear. */
  temperature: string | null;
};
/** Tasks that need one tool at one moment, which no answer covers. The times are when all of them do. */
export type EquipmentConflict = {
  cause: "temperature" | "unclear_temperature" | "capacity" | "same_tool";
  task_ids: string[];
  dish_ids: string[];
  start_at: string | null;
  finish_at: string | null;
};
/** When to cook. `ready_by_at` is null to start now. */
export type ScheduleRequest = {
  mode: "start_now" | "ready_by";
  ready_by_at: string | null;
  time_zone: string;
  plating_minutes: string;
  equipment_answers: EquipmentAnswer[];
};
/** Why a task has no firm time. Times beside a reason are only the earliest. */
export type NoTime =
  | "not_worked_out"
  | "no_time"
  | "incomplete_graph"
  | "no_consuming_action"
  | "waits"
  | "after_untimed_step";
/** Hands-on first, then unattended. Minutes are exact fractions, or null when not recorded. */
export type ScheduledTask = {
  id: string;
  /** Its dish or batch. Null for plating. */
  scope_id: string | null;
  kind: "action" | "step" | "component" | "recipe" | "plating";
  line_id: string | null;
  label: string;
  cue: string | null;
  /** In the recipe's words. */
  equipment: string | null;
  temperature: string | null;
  optional: boolean;
  depends_on: string[];
  active_minutes: string | null;
  passive_minutes: string | null;
  start_at: string | null;
  finish_at: string | null;
  /** When the cook said so, to the second. `start_at` and `finish_at` have the same moments by the minute. */
  started_at: string | null;
  completed_at: string | null;
  /** How much later it ends than in the schedule the cook last saved. Null when either is not certain. */
  behind_minutes: string | null;
  reason: NoTime | null;
};
/**
 * A saved schedule. It plans what was not recorded when it was saved, around what was started or
 * done by then, and null is not known.
 */
export type Schedule = ScheduleRequest & {
  /** The cook session's version when it was saved. */
  version: number;
  saved_at: string;
  /** The earliest moment work could start, a whole minute. */
  from_at: string;
  preview_digest: string;
  /** The first actual start once there is one. Otherwise known only when every task has a time. */
  start_at: string | null;
  finish_at: string | null;
  /** Bounds for when a time is missing. */
  latest_start_at: string | null;
  earliest_finish_at: string | null;
  late_minutes: string | null;
  slack_minutes: string | null;
  /** What the target came to. `unproven` means that it may still be met. */
  outcome: "met" | "impossible" | "unproven" | null;
  /** The search stopped before it proved its order the fastest. */
  estimate: boolean;
  dishes: Array<{
    dish_id: string;
    ready_at: string | null;
    hold_minutes: string | null;
    behind_minutes: string | null;
  }>;
  tasks: ScheduledTask[];
  conflicts: EquipmentConflict[];
  /** Every oven task of the cook session whose temperature is not one clear number with its unit. */
  unclear_task_ids: string[];
};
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
  /** Tells repeated dishes and batches apart. */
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
    const dishName = `Dish ${index + 1}: ${dish.title}`;
    if (!scope.batch_id)
      return {
        scope,
        name: dishName,
        plan: dish,
        batch: null,
        uses: dish.uses.filter((use) => use.path.length === 1),
      };
    const batch = dish.batches.find((b) => b.batch_id === scope.batch_id);
    if (!batch) return [];
    const names = pathNames(dish.uses);
    const paths = batch.paths.map((path) => JSON.stringify(path));
    const used = paths.map((path) => names.get(path) ?? batch.title);
    return {
      scope,
      name: `${batch.title} batch for ${used.join(", ")} in ${dishName}`,
      plan: batch,
      batch,
      uses: dish.uses.filter((use) =>
        paths.includes(JSON.stringify(use.path.slice(0, -1))),
      ),
    };
  });
}

/** One counted balance, in its own unit. */
type OnHand = {
  unit: string;
  state: string;
  basis: string;
  value: string;
  estimated: boolean;
};
type StockChange = {
  /** Only a record has one. */
  id?: string;
  food_id: string;
  unit: string;
  state: string;
  basis: string;
  before: string;
  after: string;
  amount: string;
  estimated: boolean;
};
/** One thing a dish or batch uses, and what it takes from stock. */
type CookLine = {
  line_id: string;
  /** A portion made earlier, or an ingredient. */
  kind: "prepared" | "raw";
  original: string;
  food: string;
  unit: string | null;
  requested: string | null;
  optional: boolean;
  estimated: boolean;
  actual: string;
  changes: StockChange[];
  /** Other stock of the food, when the line comes short: another form or unit, or `stale`, which waits for a new count. */
  unused: Array<OnHand & { stale: boolean }>;
  reason: string;
};
export type ReviewLine = CookLine & {
  /** What is left for this line after those before it. Null when nothing can be taken for it. */
  available: string | null;
  on_hand: OnHand[];
  needs_approval: boolean;
};
export type RecordLine = CookLine & {
  note: string;
  estimate_accepted: boolean;
};
/** What a dish or batch uses straight from a batch of the same meal. It takes nothing from stock. */
export type FreshPortion = {
  batch_id: string;
  label: string;
  amount: string;
  unit: string;
};
/** A food that what was kept could be added to. */
export type OutputFood = {
  id: string;
  name: string;
  mode: "untracked" | "presence" | "quantity";
  /** Nothing can be added until it is counted again. */
  needs_count: boolean;
  /** The output of the recipe is linked to it, so a later use can draw on it. */
  linked: boolean;
  /** The plan was to keep some as this food. */
  planned: boolean;
  counted_in: string[];
};
/** What a batch was planned to make, and where what is left could go. */
export type BatchOutput = {
  unit: string;
  /** The unit stock counts it in. Null when stock cannot count it. */
  stock_unit: string | null;
  planned_amount: string | null;
  needed_amount: string | null;
  foods: OutputFood[];
};
type SplitAmounts = {
  actual_amount: string;
  used_amount: string;
  retained_amount: string;
  discarded_amount: string;
};
/** What a recorded batch made, and what of it was added to stock. */
export type RecordedOutput = SplitAmounts &
  Pick<BatchOutput, "unit" | "planned_amount" | "needed_amount"> & {
    credit: {
      food_id: string;
      food: string;
      new_food: boolean;
      unit: string;
      amount: string;
      before: string;
      after: string;
      stock_change_id: string;
    } | null;
  };
/** How the cook split what one batch made. The server adds nothing up. */
export type SentOutput = SplitAmounts & {
  scope_id: string;
  credit:
    | { food_id: string }
    | { new_food: { name: string; mode: "quantity" } }
    | null;
};
/** A dish or batch of a review or record, which can hold only some of the meal. */
type CookedScope<L, O> = Scope & {
  dish_title: string;
  dish_number: number;
  lines: L[];
  fresh: FreshPortion[];
  /** Null for a dish, and in a record for a batch whose output was not told. */
  output: O | null;
};
type CookedMeal<L, O> = {
  id: string;
  cook_session_id: string;
  meal_name: string | null;
  scopes: Array<CookedScope<L, O>>;
  expansion: { complete: boolean; problem: "too_many_paths" | null };
};
/** What recording some or all of a cook session would take from stock. Saving one changes nothing. */
export type CookReview = CookedMeal<ReviewLine, BatchOutput> & {
  reviewed_by: string;
  reviewed_at: string;
};
export type CookRecord = CookedMeal<RecordLine, RecordedOutput> & {
  recorded_by: string;
  created_at: string;
  deducted: boolean;
};
export type CookRecordSummary = Pick<
  CookRecord,
  "id" | "recorded_by" | "created_at" | "meal_name" | "deducted"
> & {
  /** Only what it recorded. */
  dish_titles: string[];
  batch_titles: string[];
  /** Other parts of the meal were not in it. */
  partial: boolean;
};
/** What the cook changed about one reviewed line. */
export type CookEdit = {
  scope_id: string;
  line_id: string;
  amount: string | null;
  skip: boolean;
  /** Only for a line that needs approval. Left out, an estimate is taken. */
  accept_estimate?: boolean;
  note: string;
};

/** What to call each dish and batch of one record, by scope, without the rest of the cook session. */
export function scopeNames(scopes: CookRecord["scopes"]) {
  const names: Record<string, string> = {};
  for (const scope of scopes) {
    const named = `Dish ${scope.dish_number}: ${scope.dish_title}`;
    const alike = scopes.filter(
      (s) =>
        s.batch_id && s.dish_id === scope.dish_id && s.title === scope.title,
    );
    const nth = alike.length > 1 ? ` ${alike.indexOf(scope) + 1}` : "";
    names[scope.scope_id] = scope.batch_id
      ? `${scope.title} batch${nth} in ${named}`
      : named;
  }
  return names;
}

export const startedAt = (raw: string) => new Date(raw).toLocaleString();
