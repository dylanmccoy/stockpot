// Hand-maintained mirror of ../../docs/spec.md §5 (the backend API contract) and
// docs/frontend/spec.md §5. NOT generated (R-1). When docs/spec.md changes,
// update this file and docs/frontend/spec.md §5 together, then diff both against
// the backend section that moved.
//
// Last diffed against docs/spec.md §0, §5 on 2026-09-02 (backend Phase 2 merged).
// §5.2 (Recipes CRUD) re-diffed against the merged backend on 2026-09-03
// (frontend ticket 15 / plan Phase 3 gate): request + response shapes match
// field-for-field, no drift. The one integration gap was error *shape*, not a
// type: Pydantic wraps a bad `ingredients` object element's `loc` with the
// union branch tag (`["body","ingredients",N,"RecipeIngredientIn","item"]`) —
// reconciled in lib/apiError.ts (`normalizeLoc`), not here.
// §5.3 (availability) + §5.5 (inventory) re-diffed 2026-09-03 against backend
// Phase 4 as merged (ticket 16).
// §5.4 (cook + made-history) re-diffed 2026-09-04 against backend Phase 5 as
// merged (ticket 17): `CookRequest`, `CookDeductionRead` (all five `reason`
// branches, incl. the applied/null-key shape per branch), and `CookLogRead`
// match field-for-field, no drift.
// §5.6 (grocery) re-diffed 2026-09-04 against backend Phase 6 as merged
// (ticket 18): `GroceryListCreate`, `GroceryListItemUpdate`,
// `GroceryListItemRead`, `GroceryListRead` match field-for-field, no drift.
// `GroceryListItemIn` had a real gap — `quantity`/`unit` were `?:` (omittable)
// here but the backend schema declares them required-nullable (no default),
// so a key-omitting POST 422s; fixed to non-optional `| null` above.
// Final full-file re-diff 2026-09-04 (frontend ticket 19b, DoD §12): every
// section above re-checked against docs/spec.md §0, §5 as merged. §5.1 (auth)
// had never gotten its own dated line despite shipping in ticket 14 — checked
// now: `RegisterRequest`, `LoginRequest`, `TokenResponse`, `UserRead`,
// `UserMini` match field-for-field; `ChangePasswordRequest` stays
// intentionally unmirrored (no v1 screen uses it, matching
// docs/frontend/spec.md §5). No drift found anywhere in the file.

// ── Shared ──────────────────────────────────────────────────────────────────

/** tz-aware UTC ISO 8601, e.g. "2026-09-01T12:34:56+00:00". */
export type ISODateTime = string;

export interface UserMini {
  id: number;
  username: string;
}

export interface UserRead {
  id: number;
  username: string;
  created_at: ISODateTime;
}

export interface TokenResponse {
  token: string;
  user: UserRead;
}

/** A single FastAPI validation error entry (`detail` array element). */
export interface ValidationIssue {
  loc: Array<string | number>;
  msg: string;
  type: string;
}

/**
 * The normalized error shape. `api/client.ts` throws an `ApiError` instance (an
 * `Error` subclass) that structurally satisfies this interface.
 */
export interface ApiError {
  status: number;
  detail: string | ValidationIssue[];
}

// ── Auth — /api/auth ────────────────────────────────────────────────────────

export interface RegisterRequest {
  username: string; // ^[A-Za-z0-9_.-]{3,50}$
  password: string; // 8..128
  code?: string | null; // required iff the server has a registration code set
}

export interface LoginRequest {
  username: string;
  password: string;
}

// docs/spec.md §5.1 also defines POST /api/auth/change-password
// (ChangePasswordRequest). No v1 screen surfaces it, so it is intentionally
// not mirrored here — matching docs/frontend/spec.md §5, which omits it too
// (R-1: this file and §5 stay in lockstep).

export type RecipeFormat = "traditional" | "engineering";

export interface FormatPreferences {
  default_format: RecipeFormat;
  recipe_overrides: Record<number, RecipeFormat>;
}

// ── Recipes — /api/recipes ─────────────────────────────────────────────────

export interface IngredientAlternative {
  id?: string;
  item: string;
  quantity?: number | null;
  unit?: string | null;
}

export type IngredientSelections = Record<number, string | -1 | null>;

export interface ScalingRule {
  mode: "linear" | "fixed" | "adjusted" | "batch";
  exponent?: number;
  capacity?: number;
}

export interface ActionScaling {
  output?: ScalingRule | null;
  batch_capacity?: number | null;
  active?: ScalingRule | null;
  passive?: ScalingRule | null;
  changes?: Array<{
    from_multiplier: number;
    temperature?: string | null;
    equipment?: string[] | null;
  }>;
}

export interface RecipeIngredientIn {
  scaling?: ScalingRule | null;
  id?: number; // retained ingredient occurrence; omitted for a new row
  raw_text?: string | null; // preserves an untouched pasted line during edits
  quantity?: number | null; // > 0 when set, finite; null => to-taste
  unit?: string | null; // <= 30
  item?: string | null; // 1..200; REQUIRED for an object element
  note?: string | null; // <= 200
  optional?: boolean;
  default_included?: boolean;
  default_alternative?: string | null;
  alternatives?: IngredientAlternative[];
}

/** An `ingredients` element is either a structured object or a bare pasted line. */
export type RecipeIngredientElement = RecipeIngredientIn | string;

export interface RecipeIngredientRead {
  scaling?: ScalingRule | null;
  id: number;
  position: number;
  quantity: number | null;
  unit: string | null;
  item: string;
  note: string | null;
  normalized_name: string;
  raw_text: string | null; // set only for pasted-string rows
  optional: boolean;
  default_included: boolean;
  default_alternative: string | null;
  alternatives: Array<IngredientAlternative & { id: string }>;
}

export interface RecipeAllocation {
  source: "ingredient" | "result";
  source_id?: number;
  source_position?: number;
  mode: "amount" | "proportion" | "remainder" | "to_taste";
  amount?: number | null;
  unit?: string | null;
}

export type RecipeAllocationRead = Omit<
  RecipeAllocation,
  "source_id" | "source_position" | "amount" | "unit"
> & {
  source_id: number;
  amount: number | null;
  unit: string | null;
};

export interface RecipeMention {
  source: "ingredient" | "result";
  source_id?: number;
  source_position?: number;
  start: number;
  end: number;
}

export interface RecipeActionIn {
  mentions?: RecipeMention[];
  batch_count?: number | null;
  scaling?: ActionScaling | null;
  allocations?: RecipeAllocation[];
  output_quantity?: number | null;
  output_unit?: string | null;
  label: string;
  repair_needs?: string[];
  output_name?: string | null;
  input_step_ids?: number[];
  input_step_positions?: number[];
  prerequisite_step_ids?: number[];
  prerequisite_step_positions?: number[];
  ingredient_ids?: number[];
  ingredient_positions?: number[];
  equipment?: string[];
  temperature?: string | null;
  active_minutes?: number | null;
  passive_minutes?: number | null;
}

export interface RecipeActionRead {
  mentions: Array<RecipeMention & { source_id: number }>;
  scaling?: ActionScaling | null;
  batch_count: number;
  allocations: RecipeAllocationRead[];
  output_quantity: number | null;
  output_unit: string | null;
  label: string;
  repair_needs: string[];
  output_name: string | null;
  input_step_ids: number[];
  prerequisite_step_ids: number[];
  ingredient_ids: number[];
  equipment: string[];
  temperature: string | null;
  active_minutes: number | null;
  passive_minutes: number | null;
}

export interface RecipeStepIn {
  id?: number;
  text: string;
  action?: RecipeActionIn | null;
}

export type RecipeStepElement = string | RecipeStepIn;

export interface RecipeBase {
  title: string; // 1..200
  notes: string; // default ""
  prep_time: number | null; // >= 0 minutes
  cook_time: number | null; // >= 0 minutes
  servings: number | null; // > 0 finite
  cuisine: string | null; // <= 100
  source_url: string | null; // <= 500, NOT validated
  tags: string[]; // <= 100 items, each <= 50; stored as-sent
  steps: string[]; // <= 100 items, each <= 2000; ordered
}

export interface RecipeComponent {
  recipe_id: number;
  recipe_created_at: ISODateTime;
  amount: number;
  unit: string | null;
  batch: string;
}

export interface PlannedRecipeComponent {
  parent_batch_index: number | null;
  path: string;
  recipe_id: number;
  title: string;
  steps: string[];
  yield_quantity: number;
  yield_unit: string;
  required_amount: number;
  multiplier: number;
}

export interface RecipeComponentPlan {
  batches: PlannedRecipeComponent[];
  issues: string[];
  repairs: Array<{ recipe_id: number; message: string }>;
}

export interface RecipeComposition {
  yield_quantity?: number | null;
  yield_unit?: string | null;
  components?: RecipeComponent[];
}

export type RecipeCreate = Omit<RecipeBase, "steps"> &
  RecipeComposition & {
    steps: RecipeStepElement[];
    ingredients: RecipeIngredientElement[];
  };

/** PUT fully replaces the recipe, including its ingredient rows. */
export type RecipeUpdate = RecipeCreate & {
  identity_mode?: "explicit" | null; // ID-less elements are newly inserted when explicit
  expected_updated_at?: ISODateTime;
};

export interface ResolvedRecipe {
  ingredients: RecipeIngredientRead[];
  steps: string[];
  step_ids: number[];
  step_actions: Array<RecipeActionRead | null>;
}

export type RecipeRead = RecipeBase &
  RecipeComposition & {
    allocation_issues: string[];
    allocation_balances: Array<{
      step_id: number;
      source: "ingredient" | "result";
      source_id: number;
      remaining: number;
      unit: string | null;
    }>;
    structure_complete: boolean;
    step_actions: Array<RecipeActionRead | null>; // parallel to steps
    step_ids: number[]; // positional parallel to the legacy string steps
    id: number;
    created_at: ISODateTime;
    updated_at: ISODateTime;
    photo_path: string | null; // always null in v1
    created_by: UserMini | null;
    ingredients: RecipeIngredientRead[]; // ordered by position
  };

// ── Availability — GET /api/recipes/{id}/availability?multiplier= ───────────

export type AvailabilityStatus =
  "ok" | "have_uncertain" | "short" | "missing" | "to_taste";

export interface AvailabilityLine {
  ingredient_id: number; // the recipe ingredient row this line is for
  item: string;
  need: number | null; // this row's own quantity * multiplier, canonical unit; null for to_taste
  need_unit: string; // group canonical unit; always set, even on a to_taste line
  group_key: string; // `${normalized_name}|${bucket}` — identical across group members
  group_unit: string;
  group_need: number | null;
  group_have: number | null; // null only for to_taste
  group_short: number | null; // null only for to_taste
  status: AvailabilityStatus;
  nettable: boolean;
}

export interface AvailabilityReport {
  recipe_id: number;
  multiplier: number;
  lines: AvailabilityLine[];
  components?: PreparedLine[];
  all_available: boolean; // true iff every non-to_taste line is "ok" (empty / all-to-taste also true)
}

// ── Cook + made-history — /api/recipes/{id}/cook, /api/cook-logs ────────────

export interface CookRequest {
  multiplier?: number; // > 0 finite, default 1
  deduct?: boolean; // default true
  selections?: IngredientSelections;
}

export type CookDeductionReason =
  | "ok"
  | "clamped to 0"
  | "to taste"
  | "not in inventory"
  | "have uncertain (incompatible unit)";

/** Every key present; `null` where the branch doesn't apply. `item`/`applied`/`reason` never null. */
export interface CookDeductionRead {
  item: string;
  normalized_name: string | null;
  requested: number | null; // canonical; first row of a group only, else null
  requested_unit: string | null;
  deducted: number | null;
  deducted_unit: string | null;
  inventory_unit: string | null;
  before: number | null;
  after: number | null;
  applied: boolean;
  reason: CookDeductionReason;
}

export interface CookLogRead {
  id: number;
  recipe_id: number | null; // null once the recipe is deleted
  recipe_title: string; // snapshot, survives deletion
  multiplier: number;
  deducted: boolean;
  cooked_at: ISODateTime;
  cooked_by: UserMini | null;
  deductions: CookDeductionRead[]; // [] when deduct=false
}

export interface CookLogList {
  items: CookLogRead[];
  total: number;
  limit: number;
  offset: number;
}

// ── Inventory — /api/inventory ─────────────────────────────────────────────

export interface InventoryItemCreate {
  item: string; // 1..200
  quantity: number; // >= 0 finite
  unit?: string | null; // <= 30; null => COUNT bucket
  match_name?: string | null; // <= 200; server normalizes; "" after normalize => 422
}

export interface InventoryItemUpdate {
  item?: string | null; // null => 422
  match_name?: string | null; // null => 422; stored normalized; collision => 409
  quantity?: number | null; // null => 422; requires `unit` also present => else 422
  unit?: string | null; // must keep the same bucket => else 422
}

export interface InventoryItemRead {
  id: number;
  item: string;
  normalized_name: string;
  match_name: string;
  unit_bucket: string; // "mass" | "volume" | "count" | "opaque:<token>"
  quantity_base: number; // source of truth, canonical unit
  display_unit: string | null;
  display_quantity: number; // raw float; == quantity_base when display_unit null/opaque
  updated_at: ISODateTime;
}

// ── Grocery — /api/grocery ────────────────────────────────────────────────

export interface GroceryListCreate {
  selections?: Record<number, IngredientSelections>;
  name?: string | null; // default "Groceries <UTC date>"
  recipe_ids: number[]; // non-empty, unique, all must exist => else 422
  multipliers?: Record<number, number>; // each > 0 finite; keys subset of recipe_ids => else 422
}

export interface GroceryListItemIn {
  item: string; // 1..200
  // Both keys are REQUIRED (possibly null) — unlike GroceryListItemUpdate below,
  // the backend schema has no default, so an amount-less manual line must send
  // `quantity: null, unit: null` explicitly; omitting either key is a 422
  // "field required" (backend/app/schemas/grocery.py GroceryListItemIn).
  quantity: number | null; // > 0 when set, finite
  unit: string | null; // <= 30
}

export interface GroceryListItemUpdate {
  checked?: boolean | null;
  item?: string | null;
  quantity?: number | null; // quantity & unit are an ATOMIC PAIR — send both or neither
  unit?: string | null;
}

export type GroceryLineSource = "generated" | "manual";

export interface GroceryListItemRead {
  id: number;
  item: string;
  normalized_name: string;
  quantity: number | null;
  unit: string | null;
  checked: boolean;
  checked_at: ISODateTime | null;
  submitted_at: ISODateTime | null;
  source: GroceryLineSource;
  nettable: boolean; // false => true shortfall uncertain — inform the shopper
  added_to_inventory: boolean; // freeze flag — a frozen line rejects PATCH/DELETE with 409
  applied_quantity: number | null;
  applied_unit: string | null;
}

export type GroceryListStatus = "active" | "archived";

export interface GroceryListRead {
  id: number;
  name: string;
  status: GroceryListStatus;
  source_recipe_ids: number[];
  created_at: ISODateTime;
  created_by: UserMini | null;
  items: GroceryListItemRead[]; // ordered by id
}

// ── Named meals — /api/meals ────────────────────────────────────────────────

export type MealDishStatus = "ready" | "missing" | "incompatible";

export interface MealDishIn {
  recipe_id: number;
  selections?: IngredientSelections;
  recipe_created_at: string;
  portions: number | null; // > 0 when set
  included: boolean;
  /** Explicit manual baseline used when the linked recipe no longer has a yield. */
  base_servings?: number | null;
  base_servings_manual?: boolean;
}

export interface MealDishRead {
  position: number;
  recipe_id: number;
  recipe_created_at: ISODateTime;
  reference_title: string;
  portions: number | null;
  base_servings: number | null;
  base_servings_manual: boolean;
  included: boolean;
  selections: IngredientSelections;
  choices_incompatible: boolean;
  status: MealDishStatus;
  recipe: RecipeRead | null;
}

export interface MealCreate {
  name: string;
  dishes: MealDishIn[];
}

export interface MealRead {
  id: number;
  name: string;
  dishes: MealDishRead[];
  created_at: ISODateTime;
  updated_at: ISODateTime;
  created_by: UserMini | null;
}

// Working meal requirements and grocery generation
export interface MealRequirementsRequest {
  component_sources?: Record<string, ComponentSource>;
  dishes: MealDishIn[];
}

export interface MealGroceryRequest extends MealRequirementsRequest {
  name?: string | null;
}

export interface MealRequirementSource {
  dish_position: number;
  dish_title: string;
  ingredient_id: number;
  quantity: number | null;
  unit: string | null;
}

export interface MealRequirement {
  normalized_name: string;
  item: string;
  unit: string;
  need: number | null;
  have: number | null;
  short: number | null;
  status: "ok" | "short" | "missing" | "to_taste" | "have_uncertain";
  nettable: boolean;
  display_unit: string;
  display_need: number | null;
  display_have: number | null;
  display_short: number | null;
  sources: MealRequirementSource[];
}

export interface MealRequirementsRead {
  components?: PreparedLine[];
  requirements: MealRequirement[];
}
export interface CookingTimer {
  id: string;
  label: string;
  status: "running" | "paused";
  deadline: string | null;
  remaining_seconds: number | null;
}

export interface CookingDish {
  component_parent_index: number | null;
  component_path: string | null;
  recipe_id: number;
  title: string;
  recipe_created_at: string;
  recipe_updated_at: string;
  multiplier: number;
  source: RecipeRead;
  ingredients: RecipeIngredientRead[];
  steps: Array<{
    id: number;
    text: string;
    action: RecipeRead["step_actions"][number];
  }>;
}

export interface CookingSchedule {
  mode: "start_now" | "ready_by";
  target: string | null;
  start: string | null;
  finish: string | null;
  earliest_finish: string | null;
  incomplete: boolean;
  optimal: boolean;
  delay_minutes: number;
  original_finish?: string | null;
  serve_at?: string | null;
  serving?: Array<{
    dish_index: number;
    dish: string;
    ready_at: string | null;
    hold_minutes: number | null;
  }>;
  warnings?: Array<{ equipment: string; reason: string; tasks: string[] }>;
  tasks: Array<{
    dish_index: number;
    step_id: number;
    dish: string;
    label: string;
    active_minutes: number | null;
    passive_minutes: number | null;
    start: string | null;
    active_end: string | null;
    end: string | null;
  }>;
}

export interface CompletionRequirement {
  base_factor?: number;
  ingredient_id: number;
  item: string;
  normalized_name: string;
  quantity: number | null;
  unit: string | null;
  requested_base?: number | null;
  deducted_base?: number | null;
  base_unit?: string | null;
}
export interface DishRequirements {
  position?: number | null;
  recipe_id: number;
  title: string;
  lines: CompletionRequirement[];
}
export interface RecordableComponent {
  key: string;
  label: string;
  stock_keys: string[];
  parent_key: string | null;
  title: string;
  recipe_id: number;
  recipe_created_at: string;
  yield_unit: string | null;
  expected_yield: number | null;
  lines: CompletionRequirement[];
}

export interface PartialComponentInput {
  key: string;
  quantities: Record<number, number | null>;
  actual?: number;
  used_now?: number;
  retained?: number;
}

export interface CompletionReview {
  components?: RecordableComponent[];
  session_id: number;
  revision: number;
  title: string;
  dishes: DishRequirements[];
  availability: AvailabilityLine[];
  prepared: Array<{
    dish_title?: string | null;
    key: string;
    title: string;
    unit: string;
    requested: number;
    need_base: number;
    have_base: number;
    compatible: boolean;
    base_unit: string;
    stock_id: number | null;
  }>;
}
export interface MealCompletion {
  partial?: boolean;
  yields?: Array<{
    key: string;
    title: string;
    unit: string;
    actual: number;
    used_now: number;
    retained: number;
    stock_id: number | null;
  }>;
  id: number;
  session_id: number;
  meal_id: number | null;
  title: string;
  deducted: boolean;
  created_at: string;
  dishes: DishRequirements[];
  deductions: CookDeductionRead[];
  prepared_used: string[];
  prepared: Array<{
    dish_title?: string | null;
    key: string;
    title: string;
    unit: string;
    requested: number;
    deducted: number;
    before: number | null;
    after: number | null;
    event_id: number | null;
    reason: string;
  }>;
}

export interface CookingSession {
  id: number;
  revision: number;
  created_at: string;
  updated_at: string;
  snapshot: {
    title: string;
    meal_id: number | null;
    dishes: CookingDish[];
    components?: PreparedLine[];
    recordable?: Array<{ key: string; stock_keys: string[] }>;
  };
  schedule: CookingSchedule | null;
  progress: {
    status: "active" | "paused" | "abandoned" | "completed";
    guidance: boolean;
    schedule_request: {
      mode: "start_now" | "ready_by";
      anchor: string;
      target: string | null;
      component_consumers: Record<string, number[]>;
    } | null;
    checks: string[];
    task_timings?: Record<
      string,
      { started_at: string; finished_at: string | null }
    >;
    timers: CookingTimer[];
    prepared_used?: string[];
    recorded_components?: string[];
    completion_id?: number | null;
  };
}

export interface SessionStart {
  initial_schedule?: { mode: "start_now" | "ready_by"; ready_by?: string };
  component_sources?: Record<string, ComponentSource>;
  recipe_id?: number;
  meal_id?: number;
  dishes?: MealDishIn[];
  title?: string;
  multiplier?: number;
  selections?: IngredientSelections;
}

export interface SessionChange {
  revision: number;
  action:
    | "prepared_use"
    | "check"
    | "uncheck"
    | "pause"
    | "resume"
    | "abandon"
    | "guidance"
    | "timer_start"
    | "timer_pause"
    | "timer_resume"
    | "timer_cancel"
    | "schedule"
    | "task_start"
    | "task_finish"
    | "schedule_refresh";
  item?: string;
  enabled?: boolean;
  timer_id?: string;
  label?: string;
  seconds?: number;
  dish_index?: number;
  step_id?: number;
  schedule_mode?: "off" | "start_now" | "ready_by";
  ready_by?: string;
  component_consumers?: Record<string, number[]>;
}

/** A private conversion preview, separate from the saved recipe. */
export interface ConversionDraft {
  id: number;
  revision: number;
  status: "review" | "cancelled" | "approved";
  source_recipe_id: number | null;
  source_updated_at: ISODateTime | null;
  source_text: string;
  source_url: string | null;
  attribution: string | null;
  source_snapshot: RecipeRead | null;
  conversion_metadata: {
    method: string;
    imports: number;
    source_image?: { data: string; media_type: string; filename: string };
  };
  proposal: Record<string, unknown>;
  flags: Array<{ kind: string; line: number; text: string; question: string }>;
  reviewed_flags: number[];
  recipe_id: number | null;
  validation_errors: Array<{ path: string; message: string }>;
}

export interface HostedAIPreview {
  endpoint: string;
  payload: Record<string, unknown>;
  token: string;
}

export interface HostedAIRequest extends LocalAIRequest {
  consent: true;
}

export interface LocalAIProvider {
  queued?: boolean;
  name: string;
  endpoint: string;
  model: string;
}

export interface LocalQueueStatus {
  provider: string;
  status:
    | "queued"
    | "paused"
    | "running"
    | "failed"
    | "cancelled"
    | "completed"
    | "stale"
    | "unknown"
    | "unavailable";
}

export interface LocalAIPreview {
  endpoint: string;
  model: string;
  prompt: string;
  token: string;
}

export interface LocalAIRequest {
  revision: number;
  provider: string;
  preview_token: string;
}

export interface LocalAITest {
  available: boolean;
}

export interface ComponentSource {
  mode: "stock_first" | "make_all" | "buy_balance";
  use_amount?: number;
}

export interface PreparedLine {
  key: string;
  title: string;
  recipe_id: number;
  unit: string;
  required: number;
  available: number;
  used: number;
  make: number;
  purchase: number;
  mode: ComponentSource["mode"];
  incompatible_stock: boolean;
  steps?: string[];
  stock_id: number | null;
}

export interface PreparedStock {
  id: number;
  recipe_id: number;
  recipe_created_at: string;
  title: string;
  unit: string;
  quantity: number;
}
