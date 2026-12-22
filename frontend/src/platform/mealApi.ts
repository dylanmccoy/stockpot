import { request } from "./api";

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
};
export type MealPlan = { name: string; multiplier: string; dishes: MealDish[] };
export type SavedMeal = MealPlan & { id: string; version: number };
export type MealSummary = {
  id: string;
  version: number;
  name: string;
  dish_count: number;
};
type Revision = { revision_id: string; number: number; title: string };
export type Requirement = {
  id: string;
  original: string;
  optional: boolean;
  choices: Array<{ id: string; food: string }>;
};
export type ReviewedDish = MealDish & {
  effective_factor: string;
  flags: string[];
  reviewed: Revision | null;
  current: Revision | null;
  requirements: Requirement[];
  incompatible: string[];
};
export type Review = {
  multiplier: string;
  ready: boolean;
  dishes: ReviewedDish[];
};
export type StoredMeal = Review & { id: string; version: number; name: string };

export const newDishId = () => "temp:" + crypto.randomUUID();

export const planOf = ({ name, multiplier, dishes }: MealPlan): MealPlan => ({
  name,
  multiplier,
  dishes: dishes.map(
    ({ id, recipe_id, revision_id, included, factor, selections }) => ({
      id,
      recipe_id,
      revision_id,
      included,
      factor,
      selections,
    }),
  ),
});

export const reviewPlan = (multiplier: string, dishes: MealDish[]) =>
  request<Review>("/meals/review", "POST", { multiplier, dishes });
