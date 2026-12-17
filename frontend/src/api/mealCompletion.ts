import { client } from "./client";

export interface Requirement {
  ingredient_id: number;
  item: string;
  normalized_name: string;
  quantity: number | null;
  unit: string | null;
}
export interface DishRequirements {
  recipe_id: number;
  title: string;
  lines: Requirement[];
}
export interface Availability {
  ingredient_id: number;
  item: string;
  group_key: string;
  group_unit: string;
  group_need: number | null;
  group_have: number | null;
  group_short: number | null;
  status: string;
}
export interface CompletionReview {
  session_id: number;
  revision: number;
  title: string;
  dishes: DishRequirements[];
  availability: Availability[];
  prepared: Array<{ key: string; title: string; unit: string; requested: number; need_base: number;
    have_base: number; compatible: boolean; base_unit: string }>;
}
export interface MealCompletion {
  id: number;
  session_id: number;
  title: string;
  deducted: boolean;
  created_at: string;
  dishes: DishRequirements[];
  deductions: Array<{ item: string; requested: number | null; requested_unit: string | null;
    deducted: number | null; deducted_unit: string | null; before: number | null;
    after: number | null; reason: string }>;
  prepared: Array<{ title: string; unit: string; requested: number; deducted: number; before: number | null; after: number | null }>;
}
export const mealCompletionApi = {
  review: (id: number, signal?: AbortSignal) => client.get<CompletionReview>(`/cooking-sessions/${id}/completion`, signal),
  record: (id: number, body: { request_key: string; revision: number; deduct: boolean }) =>
    client.post<MealCompletion>(`/cooking-sessions/${id}/completion`, body),
  history: (signal?: AbortSignal) => client.get<MealCompletion[]>("/cooking-sessions/history", signal),
};
