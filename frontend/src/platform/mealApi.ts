import type { Body, Document } from "./api";
import type { ScaledInput } from "./EngineeringTable";
import type { ComponentChoice, PlanBatch, PlanExpansion } from "./PlanBatches";
import type { PreparedBalance } from "./PreparedStock";

export type MealSelection = {
  choice_id: string;
  explicit?: boolean;
  included?: boolean;
  inclusion_explicit?: boolean;
  [field: string]: unknown;
};
export type MealDish = {
  /** `temp:…` until the server has named it. */
  id: string;
  recipe_id: string;
  revision_id: string;
  included: boolean;
  factor: string;
  selections: Record<string, MealSelection>;
  /** What the cook chose for the recipes this dish links to. */
  component_choices: ComponentChoice[];
};
export type MealPlan = { name: string; multiplier: string; dishes: MealDish[] };
export type SavedMeal = MealPlan & { id: string; version: number };
export type MealSummary = {
  id: string;
  version: number;
  name: string;
  dish_count: number;
};
/** What to call a dinner. A one-off without a name goes by its dishes. */
export const dinnerName = (name: string | null, dishes: string[]) =>
  name || dishes.join(", ");
type Revision = { revision_id: string; number: number; title: string };
export type Requirement = {
  id: string;
  original: string;
  optional: boolean;
  /** What applies now: this meal's choice, or what the reader usually does. */
  included: boolean;
  choices: Array<{ id: string; food: string }>;
};
export type ReviewedDish = MealDish & {
  effective_factor: string;
  flags: string[];
  reviewed: Revision | null;
  current: Revision | null;
  requirements: Requirement[];
  incompatible: string[];
  /** The paths whose linked choice no longer fits this revision. */
  incompatible_components: string[][];
};
export type Review = {
  multiplier: string;
  ready: boolean;
  dishes: ReviewedDish[];
};
/** What one line, or one portion to buy, adds to the dinner. */
export type Contribution = {
  dish_id: string;
  /** The revision whose line this is, a linked recipe's when `paths` has any. */
  revision_id: string;
  paths: string[][];
  batch_id: string | null;
  requirement_id: string | null;
  original: string;
  optional: boolean;
  /** What its amounts are in. Shopping has no unit for a food nobody counts. */
  unit: string | null;
  /** The lowest and highest amount, or null without a measured one. */
  needed: [string, string] | null;
  /** That amount is an estimate, as from what a cup typically weighs. */
  amount_estimated?: true;
  /** What is missing is an estimate, because its stock is one or another line takes an estimated amount of it. */
  shortfall_estimated?: true;
  /** All that might be missing, or null when nobody can tell. */
  shortfall: string | null;
  /** What is certainly missing. */
  shortfall_min: string;
  /** The stock check's own word for it. */
  status: string;
};
type Amounts = {
  unit: string | null;
  needed: [string, string] | null;
  allocated: string | null;
  /** All that might be missing, or null when nobody can tell. */
  shortfall: string | null;
  /** What is certainly missing. */
  shortfall_min: string | null;
  estimated: boolean;
};
export type Need = Amounts & {
  /** What is missing is an estimate, though what is needed can be exact. */
  shortfall_estimated?: true;
  /** What stock gives is an estimate. Lines that share it can take one exact amount together. */
  allocated_estimated?: true;
  food_id: string | null;
  food: string;
  state: string;
  basis: string;
  status: "sufficient" | "available" | "low" | "short" | "unknown";
  accounting: Amounts | null;
  contributions: Contribution[];
};
export type MealWarning = {
  code:
    | "unresolved_line"
    | "unread_part"
    | "unverified_substitute"
    | "pending_scale"
    | "not_expanded";
  dish_id: string;
  batch_id: string | null;
  ingredient_id?: string;
  /** The words of a line that were not read, though the rest was. */
  fragments?: string[];
  text?: string;
  path?: string[];
};
export type PlannedLine = {
  id: string;
  ingredient_id: string;
  food: string;
  display: string;
  /** What else the plan says about the line, such as “Additional 40 g for dusting”. */
  details?: string[];
  estimated: boolean;
  included: boolean;
  scale_factor: string;
  explicit: boolean;
  selection: {
    choice_id: string;
    substitute: string | null;
    substitution_factor: string;
    /** The only food in stock that the cook lets this line use. */
    stock_food_id?: string | null;
  };
  choices: Array<{ id: string; food: string }>;
  choice: { id: string };
};
/** A fresh batch with its recipe. One with a `problem` has no planned lines. */
export type PlannedBatch = PlanBatch & {
  document: Document;
  requirements?: PlannedLine[];
  engineering_inputs?: ScaledInput[];
  /** The outputs of actions whose amounts nobody can tell in this plan. */
  changed_results?: string[];
};
export type PlannedDish = Omit<PlanExpansion, "batches"> & {
  dish_id: string;
  recipe_id: string;
  revision_id: string;
  title: string;
  document: Document;
  scale: string;
  adjustments: string[];
  requirements: PlannedLine[];
  engineering_inputs?: ScaledInput[];
  /** As in a batch. */
  changed_results?: string[];
  batches?: PlannedBatch[];
};
/** What the one allocation says about one line of a dish or batch. */
export type StockRow = {
  dish_id: string;
  batch_id: string | null;
  requirement_id: string;
  ingredient_id: string;
  food: string;
  /** The food and alternative this line settled on. */
  food_id: string | null;
  choice_id: string;
  /** Every food that would do for the line, for each of its alternatives. */
  options: Array<{ choice_id: string; food_id: string | null }>;
  included: boolean;
  optional: boolean;
  status: string;
  /** Stock or a conversion is an estimate. A covered range is not one. */
  approximate: boolean;
  stock_detail: Array<{ value: string }>;
};
export type Totals = {
  required: "ready" | "short" | "uncertain";
  optional: "ready" | "short" | "uncertain";
  search_limited: boolean;
  expansion: { complete: boolean; problem: "too_many_paths" | null };
  dishes: PlannedDish[];
  rows: StockRow[];
  needs: Need[];
  suggestions: Array<{
    food: string;
    original: string;
    requirements: string[];
    contributions: Contribution[];
  }>;
  prepared_stock: PreparedBalance[];
  warnings: MealWarning[];
};
/** The plan `/meals/preview` works out. Starting a cook session sends it again. */
export type PreviewBody = Body<"platform_app__meal_plan__Preview">;
export type MealPreview = Review & {
  /** Null until the plan is ready. */
  plan: Totals | null;
  preview_digest: string | null;
};
export type StoredMeal = Review & { id: string; version: number; name: string };

export const newDishId = () => "temp:" + crypto.randomUUID();

export const planOf = ({ name, multiplier, dishes }: MealPlan): MealPlan => ({
  name,
  multiplier,
  dishes: dishes.map(
    ({
      id,
      recipe_id,
      revision_id,
      included,
      factor,
      selections,
      component_choices,
    }) => ({
      id,
      recipe_id,
      revision_id,
      included,
      factor,
      selections,
      component_choices,
    }),
  ),
});
