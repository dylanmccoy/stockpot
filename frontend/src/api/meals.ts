import type { GroceryListRead } from "../types";
import type {
  MealRequirementsRequest,
  MealGroceryRequest,
  MealRequirementsRead,
} from "../types";
import { client } from "./client";
import type { MealCreate, MealRead } from "../types";

export const mealsApi = {
  requirements: (body: MealRequirementsRequest) =>
    client.post<MealRequirementsRead>("/meals/requirements", body),
  createGrocery: (body: MealGroceryRequest) =>
    client.post<GroceryListRead>("/meals/grocery", body),
  list: (signal?: AbortSignal) => client.get<MealRead[]>("/meals", signal),
  get: (id: number, signal?: AbortSignal) =>
    client.get<MealRead>(`/meals/${id}`, signal),
  create: (body: MealCreate) => client.post<MealRead>("/meals", body),
  update: (id: number, body: MealCreate) =>
    client.put<MealRead>(`/meals/${id}`, body),
  remove: (id: number) => client.del<void>(`/meals/${id}`),
};
