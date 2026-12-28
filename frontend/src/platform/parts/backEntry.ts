import { flushSync } from "react-dom";

/** On the entry that stands for what is open over the page. Its other fields are the page's own. */
const MARK = "over";
/** By when a step through the history has surely arrived. A browser may drop one. */
const LOST_MS = 3000;

type State = Record<string, unknown> | null;
const state = () => window.history.state as State;
const marked = () => !!state()?.[MARK];
/** The page of an entry, which the router names in its state, and whether it is the one above it. */
const here = () => ({
  page: [window.location.href, state()?.idx, state()?.key].join(" "),
  over: marked(),
});

/**
 * After a step the browser scrolls to where the page was when it left that entry. The page may have
 * moved what the reader sees since, so on the same page the scroll stays as it is.
 */
function keepScroll() {
  const top = window.scrollY;
  let kept = false;
  const keep = () => {
    if (!kept && window.scrollY !== top)
      window.scrollTo({ top, behavior: "instant" });
    kept = true;
  };
  // Whichever comes first, so that no other place is ever drawn.
  requestAnimationFrame(keep);
  window.setTimeout(keep);
}

/**
 * Makes the browser's Back close what is open over a page. While anything is open, one entry in the
 * history lies above that of the page, however many popups there are. It goes as the last one
 * closes. A step through the history arrives later, so what the router wants meanwhile waits.
 *
 * `router` stands in for the `window` of the router, which hears only of steps to another page.
 */
export function backEntry(newest: () => { close: () => void } | undefined) {
  let tell: ((event: PopStateEvent) => void) | null = null;
  let last = here();
  /** Set while a step of our own is on its way, and until the task after it. */
  let stepping: number | undefined;
  /** Whether that step goes to the entry, or anywhere, until it arrives. */
  let aim: boolean | "anywhere" | null = null;
  const waiting: Array<() => void> = [];
  /** Where the router is by now, while what it did waits. */
  let ahead: { state: State; location: URL } | null = null;

  function step(by: number, to: typeof aim) {
    window.clearTimeout(stepping);
    stepping = window.setTimeout(resume, LOST_MS);
    aim = to;
    window.history.go(by);
  }
  /** The step has arrived, or never will. */
  function resume() {
    stepping = undefined;
    aim = null;
    while (waiting.length && stepping === undefined) waiting.shift()!();
  }
  /** After the event of a step, because Safari then scrolls to where the newest entry says. */
  function land() {
    window.clearTimeout(stepping);
    stepping = window.setTimeout(() => {
      resume();
      settle();
    });
  }
  /** At once, or after the step that is on its way. */
  const inTurn = (act: () => void) => {
    if (stepping === undefined) act();
    else waiting.push(act);
  };

  /** Adds the entry, or takes it away, as what is open wants it. */
  function settle() {
    if (!tell || stepping !== undefined || !!newest() === marked()) return;
    if (marked()) return step(-1, false);
    window.history.pushState({ ...state(), [MARK]: true }, "");
    last = here();
  }

  function onPop(event: PopStateEvent) {
    const { page, over } = last;
    last = here();
    const same = last.page === page;
    if (same) keepScroll();
    // One that arrives elsewhere was overtaken by a step of the cook, who may press Back any time.
    const own = aim === "anywhere" || aim === last.over;
    const above = over || aim === true;
    if (aim !== null) {
      aim = null;
      land();
      if (own && same) return;
    }
    if (!same) return ahead ? undefined : tell?.(event);
    // Forward, to the entry of something that has closed.
    if (last.over) return settle();
    if (!above) return tell?.(event);
    // Back from an entry that a reload left. Nobody meant this page.
    if (!newest()) return window.history.back();
    flushSync(() => newest()?.close());
    // It may stay, for a question, or have lain over something else. The entry is still there, one
    // forward. A new one would come from no press, and an iPhone skips such a one on the next swipe.
    if (newest() && aim === null) step(1, true);
  }

  /** The router moves at once, and the history as soon as it can. */
  function move(next: State, url: string | undefined, act: () => void) {
    if (stepping !== undefined)
      ahead = {
        state: next,
        location: new URL(url ?? "", window.location.href),
      };
    inTurn(() => {
      act();
      last = here();
      if (!waiting.length) ahead = null;
    });
  }

  /** In the entry of the page, also while that of a popup lies over it. */
  function replace(next: State, url?: string, then?: () => void) {
    if (tell && marked() && stepping === undefined) step(-1, false);
    move(next, url, () => {
      window.history.replaceState(next, "", url);
      then?.();
    });
  }

  const router = {
    get location() {
      return ahead?.location ?? window.location;
    },
    history: {
      get state() {
        return ahead ? ahead.state : state();
      },
      /** A page opened from a sheet takes the place of the entry, so Back returns to the page below. */
      pushState: (next: State, _: string, url?: string) =>
        move(next, url, () => {
          if (marked()) window.history.replaceState(next, "", url);
          else window.history.pushState(next, "", url);
        }),
      replaceState: (next: State, _: string, url?: string) =>
        replace(next, url),
      go: (by: number) =>
        inTurn(() => step(by < 0 && marked() ? by - 1 : by, "anywhere")),
    },
    addEventListener(_: "popstate", listener: typeof tell) {
      tell = listener;
      last = here();
      window.addEventListener("popstate", onPop);
    },
    removeEventListener() {
      tell = null;
      window.removeEventListener("popstate", onPop);
    },
  };
  return {
    settle,
    router: router as unknown as Window,
    /** Gives the page another address. For the router it stays the same visit, as after a step to where it is. */
    rename(address: string) {
      const { pathname, search } = router.location;
      if (pathname + search === address) return;
      const { [MARK]: _over, ...own } = router.history.state ?? {};
      replace(own, address, () => tell?.(new PopStateEvent("popstate")));
    },
  };
}
