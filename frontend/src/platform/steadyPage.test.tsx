import { act, render, screen } from "@testing-library/react";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  OPENING_LIMIT_MS,
  OpeningContext,
  pressOver,
  useOpening,
} from "./steadyPage";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

const drawn = async () => {
  let over = false;
  void Promise.resolve(pressOver()).then(() => (over = true));
  await Promise.resolve();
  await Promise.resolve();
  return over;
};
const send = (type: string) =>
  document.body.dispatchEvent(new Event(type, { bubbles: true }));

test("a reply waits from press to click", async () => {
  expect(await drawn()).toBe(true);
  send("pointerdown");
  expect(await drawn()).toBe(false);
  send("pointerup");
  expect(await drawn()).toBe(false);
  send("click");
  vi.advanceTimersByTime(0);
  expect(await drawn()).toBe(true);
});

test.each(["contextmenu", "keydown"])(
  "a press that never reports its end holds nothing for long (%s)",
  async (next) => {
    send("pointerdown");
    send(next);
    vi.advanceTimersByTime(999);
    expect(await drawn()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await drawn()).toBe(true);
  },
);

test("a cancelled press holds nothing", async () => {
  send("pointerdown");
  send("pointercancel");
  vi.advanceTimersByTime(0);
  expect(await drawn()).toBe(true);
});

function Opened({ reads }: { reads: Array<() => void> }) {
  const { opening, begin } = useOpening();
  return (
    <OpeningContext.Provider value={begin}>
      <p>{opening ? "opening" : "open"}</p>
      <Reader reads={reads} />
    </OpeningContext.Provider>
  );
}
function Reader({ reads }: { reads: Array<() => void> }) {
  const begin = useContext(OpeningContext);
  useState(() => reads.push(begin(), begin()));
  return null;
}

test("a page opens with its last answer, or at the limit", () => {
  const reads: Array<() => void> = [];
  const { unmount } = render(<Opened reads={reads} />);
  act(() => reads[0]());
  expect(screen.getByText("opening")).toBeVisible();
  act(() => reads[1]());
  expect(screen.getByText("open")).toBeVisible();
  unmount();

  render(<Opened reads={[]} />);
  act(() => void vi.advanceTimersByTime(OPENING_LIMIT_MS - 1));
  expect(screen.getByText("opening")).toBeVisible();
  act(() => void vi.advanceTimersByTime(1));
  expect(screen.getByText("open")).toBeVisible();
});

/** Its second answer comes after a commit and before that commit's effects. It then asks again. */
function Chained({ reads }: { reads: Array<() => void> }) {
  const begin = useContext(OpeningContext);
  const [step, setStep] = useState(0);
  useState(() => {
    const first = begin();
    const answer = () => {
      first();
      setStep(1);
    };
    reads.push(answer, begin());
  });
  useLayoutEffect(() => {
    if (step !== 1) return;
    reads[1]();
    setStep(2);
  }, [step, reads]);
  useEffect(() => {
    if (step === 2) reads.push(begin());
  }, [step, begin, reads]);
  return null;
}
function ChainedPage({ reads }: { reads: Array<() => void> }) {
  const { opening, begin } = useOpening();
  return (
    <OpeningContext.Provider value={begin}>
      <p>{opening ? "opening" : "open"}</p>
      <Chained reads={reads} />
    </OpeningContext.Provider>
  );
}

test("a page stays closed for what its last answer makes it ask", () => {
  const reads: Array<() => void> = [];
  render(<ChainedPage reads={reads} />);
  act(() => reads[0]());
  expect(reads).toHaveLength(3);
  expect(screen.getByText("opening")).toBeVisible();
  act(() => reads[2]());
  expect(screen.getByText("open")).toBeVisible();
});
