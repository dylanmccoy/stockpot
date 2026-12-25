import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeAudio, type FakeAudio } from "./audio.fixture";
import { useAlarm, type Due } from "./alarm";

const NOON = Date.parse("2026-12-25T12:00:00Z");
let audio: FakeAudio;
beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  audio = fakeAudio();
});
afterEach(() => {
  vi.useRealTimers();
  hidden(false);
});
const hidden = (yes: boolean) =>
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: yes ? "hidden" : "visible",
  });
const pass = (seconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

/** A timer that ended this many seconds ago, or that ends in as many below 0. */
const ended = (ago: number, id = "t"): Due => ({ id, at: NOON - ago * 1000 });
type Props = { due: Due[]; wakes?: number };
const alarm = (due: Due[], ask = vi.fn(async () => due as Due[] | null)) => ({
  ask,
  ...renderHook(
    ({ due, wakes = 0 }: Props) =>
      useAlarm({ due, wakes, ask, now: () => Date.now() }),
    { initialProps: { due } as Props },
  ),
});

test("three tones at the end and every 10 seconds after it, six times in a minute", async () => {
  alarm([ended(-3)]);
  await pass(2.9);
  expect(audio.tones()).toBe(0);
  await pass(0.1);
  expect(audio.tones()).toBe(3);
  await pass(9.9);
  expect(audio.tones()).toBe(3);
  await pass(0.1);
  expect(audio.tones()).toBe(6);
  await pass(40);
  expect(audio.tones()).toBe(18);
  await pass(600);
  expect(audio.tones()).toBe(18);
});

test("late by 25 seconds it joins for the rest of the minute, and later than that it is quiet", async () => {
  alarm([ended(25)]);
  await pass(0);
  expect(audio.tones()).toBe(3);
  await pass(5);
  expect(audio.tones()).toBe(6);
  await pass(300);
  expect(audio.tones()).toBe(12);
  alarm([ended(60)]);
  await pass(300);
  expect(audio.tones()).toBe(12);
});

test("a timer that is gone is quiet at once, and one beside it still rings", async () => {
  const { rerender } = alarm([ended(0), ended(-15, "other")]);
  await pass(1);
  expect(audio.tones()).toBe(3);
  rerender({ due: [ended(-15, "other")] });
  await pass(13);
  expect(audio.tones()).toBe(3);
  await pass(1);
  expect(audio.tones()).toBe(6);
  // The same timer does not get a turn twice when the list changes.
  rerender({ due: [ended(-15, "other"), ended(-300, "third")] });
  await pass(5);
  expect(audio.tones()).toBe(6);
});

test("a hidden tab asks first and stays quiet for what was stopped elsewhere", async () => {
  hidden(true);
  const { ask } = alarm(
    [ended(-1)],
    vi.fn(async () => []),
  );
  await pass(5);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(audio.tones()).toBe(0);
});

test("a hidden tab without an answer rings after 5 seconds", async () => {
  hidden(true);
  alarm(
    [ended(-1)],
    vi.fn(() => new Promise<null>(() => undefined)),
  );
  await pass(5.9);
  expect(audio.tones()).toBe(0);
  await pass(0.1);
  expect(audio.tones()).toBe(3);
});

test("blocked until a press, and then it rings if the minute is not over", async () => {
  audio.block();
  const { result } = alarm([ended(0)]);
  await pass(12);
  expect(result.current).toBe("blocked");
  expect(audio.tones()).toBe(0);
  audio.allow();
  await act(async () => window.dispatchEvent(new Event("pointerup")));
  expect(result.current).toBe("on");
  await pass(0);
  expect(audio.tones()).toBe(3);
});

test("a device that slept rings for the minute it wakes in", async () => {
  const { rerender } = alarm([ended(-480)]);
  // Its waits stood still, and only its clock went on.
  vi.setSystemTime(NOON + 500_000);
  rerender({ due: [ended(-480)], wakes: 1 });
  await pass(0);
  expect(audio.tones()).toBe(3);
});

test("no Web Audio says that this browser cannot make a sound", async () => {
  vi.stubGlobal("AudioContext", undefined);
  const { result } = alarm([ended(0)]);
  await pass(1);
  expect(result.current).toBe("none");
});

test("leaving stops the sound, and without a timer there is none to open", async () => {
  const { unmount } = alarm([ended(0)]);
  await pass(1);
  unmount();
  await pass(60);
  expect(audio.tones()).toBe(3);
  expect(audio.closed()).toBe(1);
  alarm([]);
  expect(audio.opened()).toBe(1);
});
