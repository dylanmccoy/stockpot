import { client } from "./client";
import type { MealCompletion, CompletionReview } from "../types";

export const mealCompletionApi = {
  review: (id: number, signal?: AbortSignal) => client.get<CompletionReview>(`/cooking-sessions/${id}/completion`, signal),
  record: (id: number, body: { request_key: string; revision: number; deduct: boolean }) =>
    client.post<MealCompletion>(`/cooking-sessions/${id}/completion`, body),
  history: (signal?: AbortSignal) => client.get<MealCompletion[]>("/cooking-sessions/history", signal),
};
