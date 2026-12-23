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
  state: "active" | "abandoned";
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

export const startedAt = (raw: string) => new Date(raw).toLocaleString();
