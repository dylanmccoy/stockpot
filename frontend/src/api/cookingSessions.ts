import { client } from "./client";
import type { CookingSession, SessionChange, SessionStart } from "../types";

export const cookingSessionsApi = {
  list: (signal?: AbortSignal) =>
    client.get<CookingSession[]>("/cooking-sessions", signal),
  get: (id: number, signal?: AbortSignal) =>
    client.get<CookingSession>(`/cooking-sessions/${id}`, signal),
  start: (body: SessionStart) =>
    client.post<CookingSession>("/cooking-sessions", body),
  change: (id: number, body: SessionChange) =>
    client.patch<CookingSession>(`/cooking-sessions/${id}`, body),
};
