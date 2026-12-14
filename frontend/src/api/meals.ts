import { client } from "./client";
import type { MealCreate, MealRead } from "../types";

export const mealsApi = {
  list: (signal?: AbortSignal) => client.get<MealRead[]>("/meals", signal),
  get: (id: number, signal?: AbortSignal) =>
    client.get<MealRead>(`/meals/${id}`, signal),
  create: (body: MealCreate) => client.post<MealRead>("/meals", body),
  update: (id: number, body: MealCreate) =>
    client.put<MealRead>(`/meals/${id}`, body),
  remove: (id: number) => client.del<void>(`/meals/${id}`),
};
