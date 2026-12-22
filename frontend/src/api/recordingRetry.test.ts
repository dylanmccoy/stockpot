import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/apiError";
import { mealCompletionApi } from "./mealCompletion";
import { pendingRecording, sendRecording } from "./recordingRetry";

vi.mock("./mealCompletion", () => ({
  mealCompletionApi: { record: vi.fn(), partial: vi.fn() },
}));

const full = {
  kind: "full" as const,
  body: { request_key: "first", revision: 1, deduct: true },
};

beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
});

describe("recording retries", () => {
  it("replays the same request after a lost response", async () => {
    vi.mocked(mealCompletionApi.record)
      .mockRejectedValueOnce(new ApiError(0, "Network request failed"))
      .mockResolvedValueOnce(
        {} as Awaited<ReturnType<typeof mealCompletionApi.record>>,
      );
    await expect(sendRecording(1, full)).rejects.toThrow(
      "Network request failed",
    );
    expect(pendingRecording(1)).toEqual(full);
    await sendRecording(1, pendingRecording(1)!);
    expect(mealCompletionApi.record).toHaveBeenNthCalledWith(1, 1, full.body);
    expect(mealCompletionApi.record).toHaveBeenNthCalledWith(2, 1, full.body);
    expect(pendingRecording(1)).toBeNull();
  });

  it("shares an in-flight request and refuses a different one", async () => {
    let resolve!: (
      value: Awaited<ReturnType<typeof mealCompletionApi.record>>,
    ) => void;
    vi.mocked(mealCompletionApi.record).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const first = sendRecording(1, full);
    expect(sendRecording(1, full)).toBe(first);
    await expect(
      sendRecording(1, {
        ...full,
        body: { ...full.body, request_key: "second" },
      }),
    ).rejects.toThrow();
    await Promise.resolve();
    resolve({} as Awaited<ReturnType<typeof mealCompletionApi.record>>);
    await first;
    expect(mealCompletionApi.record).toHaveBeenCalledTimes(1);
    expect(pendingRecording(1)).toBeNull();
  });

  it("clears a definitive conflict so the user can review current state", async () => {
    vi.mocked(mealCompletionApi.record).mockRejectedValueOnce(
      new ApiError(409, "Session changed"),
    );
    await expect(sendRecording(1, full)).rejects.toThrow("Session changed");
    expect(pendingRecording(1)).toBeNull();
  });
});
