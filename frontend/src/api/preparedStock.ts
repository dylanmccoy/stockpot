import { client } from "./client";
import type { PreparedStock } from "../types";

export const preparedStockApi = {
  list: () => client.get<PreparedStock[]>("/prepared-stock"),
  record: (body: {
    request_key: string;
    recipe_id: number;
    recipe_created_at: string;
    actual: number;
    used_now: number;
    retained: number;
    unit: string;
  }) => client.post<{ event_id: number }>("/prepared-stock/yield", body),
};
