import { expect, type Page } from "@playwright/test";

/** Where each thing on the page was in every frame, by its name. */
export type Places = Record<string, number[]>;

/**
 * Notes in each frame, once it is drawn, where things stand on the screen.
 *
 * - `week` · Each day by its date, and each plan by date and title. Only those in view when it began.
 * - `page` · Everything with words or to press, from the moment it is drawn.
 */
export async function watchPlaces(page: Page, what: "week" | "page") {
  await page.evaluate((what) => {
    const seen: Record<string, number[]> = {};
    const names = new WeakMap<Element, string>();
    const inView = new Set<string>();
    let first = true;
    let last = 0;
    const week = () => {
      const found = new Map<string, Element>();
      for (const heading of document.querySelectorAll("[id^='day-']")) {
        const day = heading.id.slice(4);
        const row = heading.closest("li")!;
        found.set(day, row);
        for (const plan of row.querySelectorAll("ul > li")) {
          const name = `${day} ${plan.querySelector("a")!.textContent}`;
          found.set(found.has(name) ? name + " again" : name, plan);
        }
      }
      return found;
    };
    const everything = () => {
      const found = new Map<string, Element>();
      const all = "main :is(h1, h2, h3, p, button, summary, input, a, output)";
      for (const node of document.querySelectorAll(all)) {
        if (!names.has(node))
          names.set(node, `${++last} ${node.tagName} ${node.textContent}`);
        found.set(names.get(node)!, node);
      }
      return found;
    };
    const look = () => {
      for (const [name, node] of what === "week" ? week() : everything()) {
        const { top, bottom, height } = node.getBoundingClientRect();
        if (!height) continue;
        // The menu at the bottom covers what lies behind it.
        if (what === "page" || (first && bottom > 0 && top < innerHeight - 56))
          inView.add(name);
        const tops = (seen[name] ??= []);
        if (!tops.length || Math.abs(tops[tops.length - 1] - top) > 0.5)
          tops.push(top);
      }
      first = false;
    };
    const drawn = new MessageChannel();
    let on = true;
    drawn.port1.onmessage = () => {
      look();
      if (on) requestAnimationFrame(() => drawn.port2.postMessage(0));
    };
    look();
    requestAnimationFrame(() => drawn.port2.postMessage(0));
    Object.assign(window, {
      placesSeen: () => {
        on = false;
        look();
        return Object.fromEntries(
          [...inView].map((name) => [name, seen[name]]),
        );
      },
    });
  }, what);
}

/** Ends that, and gives what was seen. */
export const placesSeen = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { placesSeen: () => Places }).placesSeen(),
  );

const isAway = (a: number, b: number) => Math.abs(a - b) > 1;
/** None of these moved by more than 1 px in any frame. */
export function expectStill(places: Places, names = Object.keys(places)) {
  expect(names).not.toEqual([]);
  const moved = names.filter((name) =>
    places[name].some((top) => isAway(top, places[name][0])),
  );
  expect(moved.map((name) => [name, places[name]])).toEqual([]);
}
/** Each of these moved once, all by the same. Says by how much. */
export function expectOneStep(places: Places, names: string[]) {
  expect(names).not.toEqual([]);
  const steps = names.map((name) => {
    const tops = places[name];
    const moves = tops.filter((top, i) => i && isAway(top, tops[i - 1]));
    expect(moves.length, `${name}: ${tops.join(", ")}`).toBe(1);
    return tops[tops.length - 1] - tops[0];
  });
  for (const step of steps) expect(isAway(step, steps[0])).toBe(false);
  return steps[0];
}
