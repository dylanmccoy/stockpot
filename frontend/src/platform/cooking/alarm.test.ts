import { act, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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
  delete (navigator as { audioSession?: unknown }).audioSession;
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

/** A clock that is half a millisecond behind for the first looks of each millisecond. */
function behind(early: number) {
  let at = 0;
  let looks = 0;
  return () => {
    if (Date.now() !== at) looks = 0;
    at = Date.now();
    return looks++ < early ? at - 0.5 : at;
  };
}
// A wait can end a moment early, so a turn can begin between two looks at the clock.
describe.each([0, 1, 2, 3])("with %i looks just before a turn", (early) => {
  const ring = (ask: () => Promise<Due[] | null>) => {
    const due = [ended(-3)];
    const now = behind(early);
    renderHook(() => useAlarm({ due, now, wakes: 0, ask }));
  };

  test("each of the six turns rings on time and once", async () => {
    ring(async () => null);
    await pass(2.9);
    expect(audio.tones()).toBe(0);
    for (let turn = 1; turn <= 6; turn++) {
      await pass(0.2);
      expect(audio.tones()).toBe(3 * turn);
      await pass(9.8);
      expect(audio.tones()).toBe(3 * turn);
    }
    await pass(600);
    expect(audio.tones()).toBe(18);
  });

  test("a hidden tab still asks before it rings", async () => {
    hidden(true);
    const ask = vi.fn(async () => []);
    ring(ask);
    await pass(5);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(audio.tones()).toBe(0);
  });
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

const press = () =>
  act(async () => window.dispatchEvent(new Event("pointerup")));

test("tones of a timer that was stopped do not come with the next one", async () => {
  const { rerender } = alarm([ended(0)]);
  await pass(0.1);
  rerender({ due: [] });
  await pass(5);
  rerender({ due: [ended(-15, "next")] });
  await pass(5);
  expect(audio.heard()).toBe(1);
  await pass(6);
  expect(audio.heard()).toBe(4);
});

test("of two timers, the one that was stopped is quiet and the other one rings", async () => {
  const [one, two] = [ended(0, "one"), ended(0, "two")];
  const { rerender } = alarm([one, two, ended(-5, "three")]);
  await pass(0.1);
  // They ring together.
  rerender({ due: [two, ended(-5, "three")] });
  await pass(1);
  expect(audio.heard()).toBe(3);
  await pass(4);
  expect(audio.heard()).toBe(4);
  // This one rang by itself.
  rerender({ due: [two] });
  await pass(4);
  expect(audio.heard()).toBe(4);
  await pass(2);
  expect(audio.heard()).toBe(7);
});

test("cut off while it rings, it rings anew at the first press", async () => {
  alarm([ended(0)]);
  await pass(0.1);
  act(() => audio.cutOff());
  await pass(5);
  await press();
  await pass(1);
  expect(audio.heard()).toBe(4);
  await pass(5);
  expect(audio.heard()).toBe(7);
});

test("cut off while it rings, the press that stops it plays nothing", async () => {
  const { rerender } = alarm([ended(0)]);
  await pass(0.1);
  act(() => audio.cutOff());
  await pass(5);
  await press();
  rerender({ due: [] });
  await pass(5);
  rerender({ due: [ended(-600, "next")] });
  await pass(5);
  expect(audio.heard()).toBe(1);
});

test("cut off until its minute is over, it stays quiet", async () => {
  const { rerender } = alarm([ended(0)]);
  await pass(0.1);
  act(() => audio.cutOff());
  await pass(70);
  await press();
  await pass(5);
  rerender({ due: [ended(0), ended(-600, "next")] });
  await pass(5);
  expect(audio.heard()).toBe(1);
});

test("the rest of a ring whose minute is over does not play when the sound returns by itself", async () => {
  alarm([ended(0)]);
  await pass(0.1);
  act(() => audio.cutOff());
  await pass(70);
  act(() => audio.giveBack());
  await pass(5);
  expect(audio.heard()).toBe(1);
});

test("nor when the device wakes", async () => {
  const { rerender } = alarm([ended(0)]);
  await pass(0.1);
  audio.sleep(true);
  vi.setSystemTime(NOON + 70_000);
  audio.sleep(false);
  rerender({ due: [ended(0)], wakes: 1 });
  await pass(5);
  expect(audio.heard()).toBe(1);
});

test("a clock that moves back cuts no ring", async () => {
  let offset = 0;
  const props = { ask: async () => null, now: () => Date.now() + offset };
  const { rerender } = renderHook(
    ({ due }: { due: Due[] }) => useAlarm({ ...props, due, wakes: 0 }),
    { initialProps: { due: [ended(0)] } },
  );
  await pass(0);
  offset = -300;
  rerender({ due: [ended(0), ended(-600, "far")] });
  await pass(5);
  expect(audio.heard()).toBe(3);
});

test("the sound is off once no timer is left, also when a press never got its answer", async () => {
  const { rerender } = alarm([ended(0)]);
  await pass(0.1);
  audio.block();
  act(() => audio.cutOff());
  await press();
  act(() => audio.giveBack());
  rerender({ due: [] });
  await pass(1);
  expect(audio.state()).toBe("suspended");
});

test("it rings when the sound comes on before a render shows that it was off", async () => {
  // `act` renders at once, and a browser does not.
  vi.useRealTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  audio.answerLate();
  const Alarm = ({ due }: { due: Due[] }) => {
    useAlarm({ due, wakes: 0, ask: async () => due, now: () => Date.now() });
    return null;
  };
  const root = createRoot(document.createElement("div"));
  const show = (...due: Due[]) => root.render(createElement(Alarm, { due }));
  show({ id: "one", at: Date.now() });
  await expect.poll(audio.tones).toBe(3);
  show();
  await expect.poll(audio.state).toBe("suspended");
  show({ id: "two", at: Date.now() + 50 });
  await expect.poll(audio.tones).toBe(6);
  root.unmount();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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

/** What Safari on an iPhone has. It lists each type that was set, and `none` when it is unlike that. */
function fakeSession(take = (type: string) => type) {
  let now = "auto";
  const set: string[] = [];
  Object.defineProperty(navigator, "audioSession", {
    configurable: true,
    value: {
      get type() {
        return now;
      },
      set type(type) {
        set.push(type);
        now = take(type);
      },
    },
  });
  return { now: () => now, set };
}

test("playback only while it rings", async () => {
  const session = fakeSession();
  const first = alarm([ended(-3)]);
  await pass(2.9);
  expect(session.now()).toBe("auto");
  await pass(0.1);
  expect(audio.tones()).toBe(3);
  expect(session.now()).toBe("playback");
  await pass(50.5);
  expect(audio.tones()).toBe(18);
  expect(session.now()).toBe("playback");
  await pass(1);
  expect(session.now()).toBe("auto");
  // Once for the whole ring, and never without need.
  expect(session.set).toEqual(["playback", "auto"]);
  first.unmount();
  vi.setSystemTime(NOON);

  // Stopped, cancelled or paused, here or elsewhere.
  const stopped = alarm([ended(-3, "b")]);
  await pass(13);
  stopped.rerender({ due: [] });
  expect(session.now()).toBe("auto");
  stopped.unmount();
  vi.setSystemTime(NOON);

  // The page closes, or the cook signs out.
  const left = alarm([ended(-3, "c")]);
  await pass(3);
  expect(session.now()).toBe("playback");
  left.unmount();
  expect(session.now()).toBe("auto");
  await pass(60);
  expect(session.set).toHaveLength(6);
});

test("no playback while the sound waits for a press", async () => {
  const session = fakeSession();
  audio.block();
  alarm([ended(0)]);
  await pass(12);
  expect(session.now()).toBe("auto");
  audio.allow();
  await act(async () => window.dispatchEvent(new Event("pointerup")));
  await pass(0);
  expect(audio.tones()).toBe(3);
  expect(session.now()).toBe("playback");
});

test("two timers", async () => {
  const session = fakeSession();
  const [one, two] = [ended(0, "one"), ended(-25, "two")];
  const { rerender } = alarm([one, two]);
  await pass(1);
  // Another one starts, and later leaves, while this one rings.
  const far = ended(-600, "far");
  rerender({ due: [one, two, far] });
  await pass(25);
  rerender({ due: [one, two] });
  expect(session.now()).toBe("playback");
  await pass(30);
  // The first one is over, and the second one still has some turns.
  expect(session.now()).toBe("playback");
  rerender({ due: [two] });
  expect(session.now()).toBe("playback");
  await pass(20.5);
  expect(session.now()).toBe("auto");
  expect(session.set).toEqual(["playback", "auto"]);
});

test("one that rings is stopped before the next one ends", async () => {
  const session = fakeSession();
  const [one, two] = [ended(0, "one"), ended(-25, "two")];
  const { rerender } = alarm([one, two]);
  await pass(1);
  rerender({ due: [two] });
  expect(session.now()).toBe("auto");
  await pass(24);
  expect(session.now()).toBe("playback");
});

test("a browser that refuses the type", async () => {
  for (const take of [
    () => "auto",
    () => {
      throw new TypeError("not here");
    },
  ]) {
    fakeSession(take);
    const { unmount } = alarm([ended(0)]);
    await pass(21);
    expect(audio.tones()).toBe(9);
    unmount();
    audio = fakeAudio();
    vi.setSystemTime(NOON);
  }
});
