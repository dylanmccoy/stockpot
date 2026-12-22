import { mealCompletionApi } from "./mealCompletion";
import { ApiError } from "../lib/apiError";

type Full = Parameters<typeof mealCompletionApi.record>[1];
type Partial = Parameters<typeof mealCompletionApi.partial>[1];
export type PendingRecording =
  { kind: "full"; body: Full } | { kind: "partial"; body: Partial };

const memory = new Map<number, string>();
const active = new Map<
  number,
  { serialized: string; promise: ReturnType<typeof mealCompletionApi.record> }
>();
const eventName = "recording-retry-changed";
const prefix = "recording-retry:";

function read(id: number): string | null {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(prefix + id) ?? memory.get(id) ?? null;
  } catch {
    raw = memory.get(id) ?? null;
  }
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as PendingRecording;
    if (
      (value.kind === "full" || value.kind === "partial") &&
      value.body?.request_key
    )
      return raw;
  } catch {
    /* Remove malformed local data. */
  }
  memory.delete(id);
  try {
    sessionStorage.removeItem(prefix + id);
  } catch {
    /* Storage may be unavailable. */
  }
  return null;
}

function write(id: number, value: string | null) {
  if (value === null) memory.delete(id);
  else memory.set(id, value);
  try {
    if (value === null) sessionStorage.removeItem(prefix + id);
    else sessionStorage.setItem(prefix + id, value);
  } catch {
    /* Keep the in-memory copy when storage is unavailable. */
  }
  window.dispatchEvent(new Event(eventName));
}

export function pendingRecording(id: number): PendingRecording | null {
  const raw = read(id);
  return raw ? (JSON.parse(raw) as PendingRecording) : null;
}

export function pendingRecordingIds(): number[] {
  const ids = new Set(memory.keys());
  try {
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(prefix)) {
        const id = Number(key.slice(prefix.length));
        if (Number.isInteger(id) && id > 0) ids.add(id);
      }
    }
  } catch {
    /* Use the in-memory entries. */
  }
  return [...ids].filter((id) => read(id) !== null);
}

export function subscribeRecording(listener: () => void) {
  window.addEventListener(eventName, listener);
  return () => window.removeEventListener(eventName, listener);
}

export function recordingSnapshot(id: number) {
  const raw = read(id);
  return active.has(id) ? "active:" + raw : raw;
}

export function recordingInFlight(id: number) {
  return active.has(id);
}

// Retain the exact request before sending so a lost response can be retried.
export function sendRecording(id: number, recording: PendingRecording) {
  const serialized = JSON.stringify(recording);
  const running = active.get(id);
  if (running) {
    if (running.serialized === serialized) return running.promise;
    return Promise.reject(
      new ApiError(0, "Recover the pending recording first."),
    );
  }
  const existing = read(id);
  if (existing && existing !== serialized)
    return Promise.reject(
      new ApiError(0, "Recover the pending recording first."),
    );
  const promise = Promise.resolve()
    .then(async () => {
      try {
        return recording.kind === "full"
          ? await mealCompletionApi.record(id, recording.body)
          : await mealCompletionApi.partial(id, recording.body);
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408 &&
          error.status !== 429 &&
          read(id) === serialized
        )
          write(id, null);
        if (error instanceof TypeError)
          throw new ApiError(0, "Recording response interrupted");
        throw error;
      }
    })
    .then((result) => {
      if (read(id) === serialized) write(id, null);
      return result;
    })
    .finally(() => {
      active.delete(id);
      window.dispatchEvent(new Event(eventName));
    });
  active.set(id, { serialized, promise });
  write(id, serialized);
  return promise;
}
