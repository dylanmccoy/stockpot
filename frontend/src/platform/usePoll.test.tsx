import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestError } from "./api";
import { errorText } from "./usePanelRequest";
import { usePoll } from "./usePoll";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const wait = (ms = 3000) => act(() => vi.advanceTimersByTimeAsync(ms));

function polling(ask: (signal: AbortSignal) => Promise<unknown>, now = false) {
  const show = vi.fn<(value: unknown) => boolean | void>();
  const fail = vi.fn();
  const asked = vi.fn(ask);
  const view = renderHook(
    ({ watch }: { watch: string | null }) =>
      usePoll({ watch, ask: asked, show, fail, now }),
    { initialProps: { watch: "a" as string | null } },
  );
  return { ...view, asked, show, fail };
}

it("asks after each wait and shows the reply", async () => {
  const { asked, show } = polling(async () => "reply");
  expect(asked).not.toHaveBeenCalled();
  await wait();
  await wait();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(show).toHaveBeenLastCalledWith("reply");
});

it("asks at once when told to", async () => {
  const { asked } = polling(async () => "reply", true);
  await wait(0);
  expect(asked).toHaveBeenCalledOnce();
});

it("never asks again before the last reply", async () => {
  let reply!: (value: unknown) => void;
  const { asked } = polling(() => new Promise((resolve) => (reply = resolve)));
  await wait(3000 + 9999);
  expect(asked).toHaveBeenCalledOnce();
  await act(async () => reply("late"));
  await wait();
  expect(asked).toHaveBeenCalledTimes(2);
});

it("a read without an answer is cut off after 10 seconds and asked again 3 seconds later", async () => {
  const replies: Array<(value: unknown) => void> = [];
  const signals: AbortSignal[] = [];
  const { asked, show, fail } = polling(
    (signal) =>
      new Promise((resolve) => {
        signals.push(signal);
        replies.push(resolve);
      }),
  );
  await wait(3000 + 10_000);
  expect(signals[0].aborted).toBe(true);
  expect(fail).toHaveBeenCalledOnce();
  expect(errorText(fail.mock.calls[0][0])).toBe("The server gave no answer.");
  await wait(2999);
  expect(asked).toHaveBeenCalledOnce();
  await wait(1);
  expect(asked).toHaveBeenCalledTimes(2);
  await act(async () => replies[0]("late"));
  expect(show).not.toHaveBeenCalled();
  await act(async () => replies[1]("in time"));
  expect(show.mock.calls).toEqual([["in time"]]);
  await wait(3000);
  expect(fail).toHaveBeenCalledOnce();
  expect(signals[1].aborted).toBe(false);
});

it.each([401, 404])("stops after a %i", async (status) => {
  const { asked, fail } = polling(async () => {
    throw new RequestError("Gone", status);
  });
  await wait(30000);
  expect(asked).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledOnce();
});

it.each([
  ["a lost connection", new TypeError("Failed to fetch")],
  ["a 503", new RequestError("Busy", 503)],
])("keeps trying after %s", async (_, error) => {
  const { asked, show } = polling(async () => {
    throw error;
  });
  await wait();
  await wait();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(show).not.toHaveBeenCalled();
});

it("stops when the reply says nothing more will change", async () => {
  const { asked, show } = polling(async () => "done");
  show.mockReturnValue(false);
  await wait(30000);
  expect(asked).toHaveBeenCalledOnce();
});

it("keeps asking past a reply that changes nothing", async () => {
  const { asked, show } = polling(async () => null);
  await wait();
  await wait();
  expect(asked).toHaveBeenCalledTimes(2);
  expect(show).not.toHaveBeenCalled();
});

it.each(["closed", "watching something else", "done"])(
  "drops a late reply once the panel is %s",
  async (change) => {
    let reply!: (value: unknown) => void;
    const { asked, show, unmount, rerender } = polling(
      () => new Promise((resolve) => (reply = resolve)),
    );
    await wait();
    if (change === "closed") unmount();
    else rerender({ watch: change === "done" ? null : "b" });
    await act(async () => reply("late"));
    expect(show).not.toHaveBeenCalled();
    await wait();
    expect(asked).toHaveBeenCalledTimes(
      change === "watching something else" ? 2 : 1,
    );
  },
);
