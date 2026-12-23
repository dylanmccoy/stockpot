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
/** One action of one dish or batch. */
export type ScopedAction = { scope_id: string; action_id: string };
/** A timer that has not ended. It has a deadline while it runs and the seconds left while paused. */
export type Timer = {
  id: string;
  label: string;
  action: ScopedAction | null;
  duration_seconds: number;
  state: "running" | "paused";
  deadline_at: string | null;
  remaining_seconds: number | null;
};
export type TimerStatus =
  Timer["state"] | "overdue" | "cancelled" | "acknowledged";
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
  title: string;
};
export type StoredCookSession = Omit<Progress, "timers"> & {
  /** With what each has come to at `read_at`. */
  timers: Array<Timer & { status?: TimerStatus }>;
  started_at: string;
  started_by: string;
  /** The record of a completed one. */
  cook_record_id: string | null;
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
type CookedMeal<L> = {
  id: string;
  cook_session_id: string;
  meal_name: string | null;
  scopes: Array<Scope & { lines: L[] }>;
  expansion: { complete: boolean; problem: "too_many_paths" | null };
};
/** What recording a cook session would take from stock. Saving one changes nothing. */
export type CookReview = CookedMeal<ReviewLine> & {
  reviewed_by: string;
  reviewed_at: string;
};
export type CookRecord = CookedMeal<RecordLine> & {
  recorded_by: string;
  created_at: string;
  deducted: boolean;
};
export type CookRecordSummary = Pick<
  CookRecord,
  "id" | "recorded_by" | "created_at" | "meal_name" | "deducted"
> & { dish_titles: string[] };
/** What the cook changed about one reviewed line. */
export type CookEdit = {
  scope_id: string;
  line_id: string;
  amount: string | null;
  skip: boolean;
  accept_estimate: boolean;
  note: string;
};

/** What to call each dish and batch, by scope, without the rest of the cook session. */
export function scopeNames(scopes: Scope[]): Record<string, string> {
  const dishes = scopes.filter((scope) => !scope.batch_id);
  const names: Record<string, string> = {};
  for (const scope of scopes) {
    const dish = dishes.findIndex((d) => d.dish_id === scope.dish_id);
    const named = `Dish ${dish + 1}: ${dishes[dish]?.title}`;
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
