import { client } from "./client";
import type {
  MealCompletion,
  CompletionReview,
  PartialComponentInput,
} from "../types";

export const mealCompletionApi = {
  review: (id: number, signal?: AbortSignal) =>
    client.get<CompletionReview>(`/cooking-sessions/${id}/completion`, signal),
  record: (
    id: number,
    body: { request_key: string; revision: number; deduct: boolean },
  ) => client.post<MealCompletion>(`/cooking-sessions/${id}/completion`, body),
  partial: (
    id: number,
    body: {
      request_key: string;
      revision: number;
      deduct: boolean;
      components: PartialComponentInput[];
    },
  ) => client.post<MealCompletion>(`/cooking-sessions/${id}/partial`, body),
  history: (signal?: AbortSignal) =>
    client.get<MealCompletion[]>("/cooking-sessions/history", signal),
};
