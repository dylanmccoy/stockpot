/** A butter sauce of three steps and a diagram of it, as the server replies them. */
import type { Document, EngineeringAction, Recipe } from "../api";
import type { Conflict } from "../ConversionReview";
import type { Listed, Review, ReviewList } from "./review";

export const NEVER = "Tick Complete graph when every link is reviewed.";
export const SHARED =
  "Shared allocations require quantities or an explicit remainder";
export const ORDER = "Prose order violates an action dependency";

const written: Document = {
  version: 1,
  title: "Butter sauce",
  servings: null,
  total_minutes: null,
  ingredient_groups: [],
  ingredients: [
    { id: "butter", text: "100 g butter" },
    { id: "salt", text: "salt" },
  ],
  instruction_groups: [],
  steps: [
    { id: "s1", text: "Melt 60 g butter with salt." },
    { id: "s2", text: "Stir in the rest." },
    { id: "s3", text: "Rest the sauce for 10 minutes." },
  ],
};
export const sauce = (over: Partial<Recipe> = {}): Recipe => ({
  ...{ id: "r1", revision_id: "rev1", number: 1, document: written },
  ...over,
});

const act = (
  id: string,
  step_id: string,
  label: string,
  more: Partial<EngineeringAction> = {},
): EngineeringAction => ({
  ...{ id, step_id, label, prerequisites: [], inputs: [], outputs: [] },
  ...more,
});
const butter = { source: "ingredient" as const, source_id: "butter" };
/** Melt makes a base that Stir takes. Rest waits for Stir. */
export const ACTIONS = [
  act("melt", "s1", "Melt", {
    active_minutes: "5",
    inputs: [
      { ...butter, quantity: "60" },
      { source: "ingredient", source_id: "salt" },
    ],
    outputs: [{ id: "base", label: "Base" }],
  }),
  act("stir", "s2", "Stir", {
    prerequisites: ["melt"],
    inputs: [
      { ...butter, remainder: true },
      { source: "output", source_id: "base" },
    ],
  }),
  act("rest", "s3", "Rest", { prerequisites: ["stir"], passive_minutes: "10" }),
];
export const drawnBy = (actions = ACTIONS): Document => ({
  ...written,
  engineering: {
    complete: false,
    totals: [{ ingredient_id: "butter", quantity: "100", unit: "g" }],
    actions,
  },
});
/** Rest takes the base too, and nothing says how much. */
export const sharedBase = () =>
  ACTIONS.map((action) =>
    action.id === "rest"
      ? {
          ...action,
          inputs: [{ source: "output" as const, source_id: "base" }],
        }
      : action,
  );

export const conflictOf = (over: Partial<Conflict> = {}): Conflict => ({
  ...{ id: "action:rest", kind: "action", label: "Rest" },
  reason: "Its step changed or was removed.",
  ...{ previous: ACTIONS[2], current: null, resolution: null },
  ...over,
});

export const reviewOf = (over: Partial<Review> = {}): Review => ({
  ...{ id: "d1", recipe_id: "r1", state: "review", version: 2 },
  ...{ base_revision: "rev1", current_revision: "rev1", stale: false },
  source: written,
  provenance: {
    ...{ method: "automatic", automatic: true },
    ...{ source_revision_id: "rev1", revision_number: 1 },
  },
  ...{ document: drawnBy(), passages: [], warnings: [], blockers: [NEVER] },
  ...{ answer_ready: true, doubt_count: 0, allocations: [] },
  ...{ applied_revision: null, exchange_id: null, conflicts: [] },
  ...{ origin_engineering_conversion_id: null, unlinked_components: [] },
  ...{ generated: null, generation: null },
  local: {
    ...{ configured: true, destination: null, reason: null },
    ...{ can_generate: true, worker: { alive: true } },
  },
  ...over,
});

/** The draft as the list of its recipe has it. */
export const listedOf = (review: Review): Listed => ({
  ...{ id: review.id, recipe_id: review.recipe_id, state: review.state },
  ...{ version: review.version, base_revision: review.base_revision },
  origin_engineering_conversion_id: review.origin_engineering_conversion_id,
  ...{ stale: review.stale, provenance: review.provenance },
  ...{ answer_ready: review.answer_ready, doubt_count: review.doubt_count },
});
export const listOf = (
  reviews: Review[] = [],
  local: Partial<ReviewList["local"]> = {},
): ReviewList => ({
  engineering_conversions: reviews.map(listedOf),
  local: {
    ...{ configured: true, reason: null, worker: { alive: true } },
    ...local,
  },
});

type Generation = NonNullable<Review["generation"]>;
export const generationOf = (over: Partial<Generation> = {}): Generation => ({
  ...{ job_id: "j", state: "submitted", done: false, cancelling: false },
  ...{ problem: null, reason: null, attempt: 1, input_version: 1 },
  ...{ source_digest: "x", versions: {}, outcome: null },
  ...{ provider_status: null, requested: null, execution: null },
  ...{ retries_left: 3 },
  ...over,
});
