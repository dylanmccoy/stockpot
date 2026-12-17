import { client } from "./client";
import type { IngredientSelections, MealDishIn, RecipeIngredientRead, RecipeRead } from "../types";

export interface CookingTimer {
  id: string;
  label: string;
  status: "running" | "paused";
  deadline: string | null;
  remaining_seconds: number | null;
}

export interface CookingDish {
  recipe_id: number;
  title: string;
  recipe_created_at: string;
  recipe_updated_at: string;
  multiplier: number;
  source: RecipeRead;
  ingredients: RecipeIngredientRead[];
  steps: Array<{ text: string; action: RecipeRead["step_actions"][number] }>;
}

export interface CookingSession {
  id: number;
  revision: number;
  created_at: string;
  updated_at: string;
  snapshot: { title: string; meal_id: number | null; dishes: CookingDish[] };
  progress: {
    status: "active" | "paused" | "abandoned";
    guidance: boolean;
    checks: string[];
    timers: CookingTimer[];
  };
}

export interface SessionStart {
  recipe_id?: number;
  meal_id?: number;
  dishes?: MealDishIn[];
  title?: string;
  multiplier?: number;
  selections?: IngredientSelections;
}

export interface SessionChange {
  revision: number;
  action: "check" | "uncheck" | "pause" | "resume" | "abandon" | "guidance" |
    "timer_start" | "timer_pause" | "timer_resume" | "timer_cancel";
  item?: string;
  enabled?: boolean;
  timer_id?: string;
  label?: string;
  seconds?: number;
}

export const cookingSessionsApi = {
  list: (signal?: AbortSignal) => client.get<CookingSession[]>("/cooking-sessions", signal),
  get: (id: number, signal?: AbortSignal) =>
    client.get<CookingSession>(`/cooking-sessions/${id}`, signal),
  start: (body: SessionStart) => client.post<CookingSession>("/cooking-sessions", body),
  change: (id: number, body: SessionChange) =>
    client.patch<CookingSession>(`/cooking-sessions/${id}`, body),
};
