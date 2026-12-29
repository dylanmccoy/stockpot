import { act, render, screen } from "@testing-library/react";
import { useContext, useEffect, useLayoutEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  drawInPlace,
  focusInView,
  forgetUsed,
  OPENING_LIMIT_MS,
  OpeningContext,
  pressOver,
  useOpening,
  useSteadyPage,
} from "./steadyPage";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

// Before the page below stands in for this one, because its mocks do not go away whole.
test("a page with nothing to keep in place", async () => {
  const errors: string[] = [];
  const note = ({ message }: ErrorEvent) => errors.push(message);
  window.addEventListener("error", note);
  const Page = () => {
    useSteadyPage("a page");
    return <div data-testid="empty" />;
  };
  render(<Page />);
  screen.getByTestId("empty").toggleAttribute("data-drawn");
  await Promise.resolve();
  window.removeEventListener("error", note);
  expect(errors).toEqual([]);
});

/** A page of 1000 px in a window of 400 px, read at its end, with a button at 700 px. */
function readAtTheEnd() {
  const root = document.documentElement;
  const page = { tall: 1000, button: 700, past: 0, closed: false };
  let scrolled = 600;
  const length = () =>
    Math.max(400, page.tall, parseFloat(root.style.minHeight) || 0);
  // The browser scrolls a page that got too short.
  const top = () => (scrolled = Math.min(scrolled, length() - 400)) + page.past;
  vi.spyOn(root, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(root, "scrollHeight", "get").mockImplementation(length);
  vi.spyOn(window, "scrollY", "get").mockImplementation(top);
  vi.stubGlobal("innerHeight", 400);
  // In whole pixels, as Safari does, and the event comes later.
  vi.stubGlobal("scrollBy", (by: { top: number }) => {
    scrolled = Math.max(0, Math.floor(scrolled + by.top));
    queueMicrotask(() =>
      document.dispatchEvent(new Event("scroll", { bubbles: true })),
    );
  });
  const Page = () => {
    useSteadyPage("a page");
    return <button>Trace</button>;
  };
  const { unmount } = render(<Page />);
  const button = screen.getByRole("button");
  const box = () =>
    page.closed ? new DOMRect() : new DOMRect(0, page.button - top(), 100, 44);
  vi.spyOn(button, "getBoundingClientRect").mockImplementation(box);
  vi.spyOn(button, "getClientRects").mockImplementation(
    () => (page.closed ? [] : [box()]) as unknown as DOMRectList,
  );
  button.focus();
  return {
    page,
    unmount,
    /** Draws something, after which the page is like this. */
    draw: async (next: Partial<typeof page>) => {
      Object.assign(page, next);
      button.toggleAttribute("data-drawn");
      await Promise.resolve();
      await Promise.resolve();
    },
    now: () => ({ length: length(), button: page.button - top() }),
    /** The reader scrolls. The browser says so later. */
    scroll: (by: number) => void (scrolled += by),
  };
}

test("a page that gets shorter by itself keeps the button in place", async () => {
  const { draw, now, unmount } = readAtTheEnd();
  await draw({ tall: 920 });
  expect(now()).toEqual({ length: 1000, button: 100 });
  await draw({});
  expect(now()).toEqual({ length: 1000, button: 100 });

  // The cook closes something large below the button. Only the room from before stays.
  send("click");
  await draw({ tall: 750 });
  expect(now().length).toBe(830);
  unmount();
  expect(document.documentElement.style.minHeight).toBe("");
});

test("a button that goes with what it closes leaves only the room from before", async () => {
  const { draw, now } = readAtTheEnd();
  await draw({ tall: 920 });
  send("click");
  await draw({ tall: 500, closed: true });
  expect(now().length).toBe(580);
});

test("a page that is shorter for a moment moves nothing", async () => {
  const { page, draw, now } = readAtTheEnd();
  for (const tall of [1000, 1020, 990]) {
    // Something is measured while the page is drawn, and the browser scrolls what is too short.
    page.tall = 900;
    now();
    await draw({ tall, button: 700 + tall - 1000 });
    expect(now().button).toBe(100);
  }
});

test("a page that is turned on its side starts where it did", async () => {
  const { draw, scroll, unmount } = readAtTheEnd();
  const above = () => document.body.style.paddingTop;
  scroll(-600);
  window.dispatchEvent(new Event("scroll"));
  await draw({ button: 200 });
  vi.stubGlobal("innerWidth", 800);
  window.dispatchEvent(new Event("resize"));
  await draw({ button: 150 });
  expect(above()).toBe("");

  // Later, what gets shorter above the button is a late reply again.
  vi.advanceTimersByTime(500);
  await draw({ button: 120 });
  expect(above()).toBe("30px");
  unmount();
});

test("parts of a pixel do not add up", async () => {
  const { draw, now } = readAtTheEnd();
  for (let grown = 0.75; grown <= 6; grown += 0.75) {
    await draw({ tall: 1000 + grown, button: 700 + grown });
    expect(Math.abs(now().button - 100)).toBeLessThan(1);
  }
});

test("a button that is pressed and a card that is raised count as they lie at rest", async () => {
  const { draw, now } = readAtTheEnd();
  const button = screen.getByRole("button");
  button.setAttribute("data-opens", "");
  // Its box is 44 px high and stands for one that a press made smaller, and that rose 4 px.
  const looked = window.getComputedStyle.bind(window);
  let moving = {};
  vi.stubGlobal("getComputedStyle", (node: Element) =>
    Object.assign(Object.create(looked(node)), node === button ? moving : {}),
  );
  await draw({});
  moving = { scale: "0.88", translate: "0px -4px" };
  // (44 / 0.88 - 44) / 2 = 3 px lower for its size, and 4 px higher.
  await draw({ button: 699 });
  expect(now().button).toBe(99);
  // A reply takes 50 px above it.
  await draw({ button: 749, tall: 1050 });
  expect(now().button).toBe(99);
  moving = {};
  await draw({ button: 750 });
  expect(now().button).toBe(100);
});

test("the focus scrolls at once to what is out of view, and only then", () => {
  const to = document.body.appendChild(document.createElement("button"));
  const scrolled = (to.scrollIntoView = vi.fn());
  const at = (top: number) =>
    vi.spyOn(to, "getBoundingClientRect").mockReturnValue({
      ...{ top, bottom: top + 44 },
    } as DOMRect);
  at(100);
  focusInView(to);
  expect(to).toHaveFocus();
  expect(scrolled).not.toHaveBeenCalled();
  for (const top of [-66, window.innerHeight + 1]) {
    at(top);
    focusInView(to);
  }
  expect(scrolled).toHaveBeenCalledTimes(2);
  to.remove();
});

test("a scroll by the reader wins", async () => {
  const { draw, now, scroll } = readAtTheEnd();
  scroll(-150);
  await draw({ tall: 1100, button: 800 });
  expect(now()).toEqual({ length: 1100, button: 350 });
  // Also from where the page would end, if it had got shorter.
  scroll(-50);
  await draw({ tall: 800, button: 500 });
  expect(now().button).toBe(100);
});

test("a page that the cook makes shorter gets no room", async () => {
  const { draw, now } = readAtTheEnd();
  send("click");
  await draw({ tall: 920 });
  expect(now()).toEqual({ length: 920, button: 180 });
});

test("pulling past the end of a page adds nothing to it", async () => {
  const { draw, now, page } = readAtTheEnd();
  for (let pull = 0; pull < 4; pull++) {
    page.past = 100;
    window.dispatchEvent(new Event("scroll"));
    await draw({});
    page.past = 0;
    window.dispatchEvent(new Event("scroll"));
  }
  expect(now()).toEqual({ length: 1000, button: 100 });
});

test("room that a change needed below goes as the reader scrolls up", () => {
  const root = document.documentElement;
  let above = 300;
  let below = 800;
  let scrolled = 700;
  render(
    <main>
      <div data-testid="room" />
      <button>Trace</button>
    </main>,
  );
  const main = screen.getByRole("main");
  const button = screen.getByRole("button");
  const length = () =>
    Math.max(above + below, parseFloat(main.style.minHeight) || 0);
  vi.spyOn(root, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(root, "scrollHeight", "get").mockImplementation(length);
  vi.spyOn(main, "offsetHeight", "get").mockImplementation(length);
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrolled);
  vi.stubGlobal("innerHeight", 400);
  vi.stubGlobal("scrollBy", (by: { top: number }) => {
    scrolled = Math.min(length() - 400, scrolled + by.top);
  });
  const box = () => new DOMRect(0, above + 500 - scrolled, 100, 44);
  vi.spyOn(button, "getBoundingClientRect").mockImplementation(box);
  vi.spyOn(button, "getClientRects").mockImplementation(
    () => [box()] as unknown as DOMRectList,
  );
  button.focus();

  // Something of 50 px comes above the button, and something of 80 px goes below it.
  const change = () => {
    above += 50;
    below -= 80;
  };
  drawInPlace(change, screen.getByTestId("room"));
  expect(box().top).toBe(100);
  expect(main.style.minHeight).not.toBe("");

  scrolled -= 30;
  window.dispatchEvent(new Event("scroll"));
  expect(root.scrollHeight - scrolled - 400).toBeLessThanOrEqual(0);
  scrolled = 0;
  window.dispatchEvent(new Event("scroll"));
  expect(root.scrollHeight).toBe(above + below);
});

test("a day is kept as one, unless something in view was used", () => {
  // “Curry” was the last used, in a day that a row comes into above it.
  render(
    <main>
      <div data-day>
        <h2>Thursday</h2>
        <button>Curry</button>
      </div>
    </main>,
  );
  let scrolled = 0;
  let rows = 0;
  const at = (node: Element, top: () => number) => {
    const box = () => new DOMRect(0, top() - scrolled, 100, 44);
    vi.spyOn(node, "getBoundingClientRect").mockImplementation(box);
    vi.spyOn(node, "getClientRects").mockImplementation(
      () => [box()] as unknown as DOMRectList,
    );
  };
  const heading = screen.getByRole("heading");
  const curry = screen.getByRole("button");
  at(heading.parentElement!, () => 100);
  at(heading, () => 100 + 50 * rows);
  at(curry, () => 150 + 50 * rows);
  vi.stubGlobal("scrollBy", (by: { top: number }) => (scrolled += by.top));
  const addRow = () => drawInPlace(() => rows++, null, "[data-day]");

  curry.focus();
  addRow();
  expect(scrolled).toBe(50);
  // Now the heading is on top, and it moves within its day.
  const { elementFromPoint } = document;
  document.elementFromPoint = () => heading;
  forgetUsed();
  addRow();
  expect(scrolled).toBe(50);
  document.elementFromPoint = elementFromPoint;
});
