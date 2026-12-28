import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

/** Cards that come and go together. They fill whole rows, so a missing block shifts no card. */
const BLOCK = 4;
/** How high a row is until one was seen. */
const ROW_PX = 224;

type Look = {
  columns: number;
  /** What the height of a card depends on. */
  like: string;
  /** Between two rows. */
  space: number;
  /** The blocks that are on the page, by number. */
  near: number[];
};
/** A block of cards on the page, or the height to leave free for blocks that are not on it. */
type Part<T> = {
  key: string;
  /** The number of its first block. */
  block: number;
  /** The place of its first card in the list. */
  start: number;
  cards: T[];
  height: number;
};

/**
 * Splits a long list in blocks, of which only those within a screen of the reader have their cards on
 * the page. With all of 2,500 cards a slow phone needs a fifth of a second for each frame of a scroll.
 * `grid` holds these parts and nothing else, each element with its number in `data-block`.
 * `first` is the id of a card that has to be there from the start, because the page goes to it.
 *
 * A block that was never seen has a guessed height. What the reader sees stays where it is when the
 * real one is known, so the browser's own anchoring has to be off in `grid`. Safari has none.
 */
export function useNearCards<T extends { id: string }>(
  cards: readonly T[],
  grid: RefObject<HTMLElement | null>,
  first?: string,
): Array<Part<T>> {
  const [look, setLook] = useState<Look>({
    columns: 1,
    like: "",
    space: 0,
    near: [],
  });
  /** The heights that were seen, and of the first row among them. All are for one `like`. */
  const seen = useRef({ like: "", row: 0, heights: new Map<string, number>() });
  const goal = useRef(first);

  const { columns, like, space, near } = look;
  const size = columns * Math.ceil(BLOCK / columns);
  const blocks = useMemo(() => {
    const blocks = [];
    for (let start = 0; start < cards.length; start += size) {
      const some = cards.slice(start, start + size);
      const key = [some[0].id, some[some.length - 1].id].join(" ");
      const rows = Math.ceil(some.length / columns);
      blocks.push({ key, start, cards: some, rows });
    }
    return blocks;
  }, [cards, size, columns]);
  const heightOf = useCallback(
    ({ key, rows }: { key: string; rows: number }) => {
      const { heights, row } = seen.current;
      return heights.get(key) ?? rows * (row || ROW_PX) + (rows - 1) * space;
    },
    [space],
  );

  /** Looks where the reader is now. */
  const lookAgain = useRef(() => undefined as void);
  useLayoutEffect(() => {
    const node = grid.current;
    if (!node) return;
    let frame = 0;
    /** Where each block starts and ends on the screen. */
    const places = () => {
      const found = new Map<number, { top: number; bottom: number }>();
      const children = [...node.children] as HTMLElement[];
      children.forEach((child, i) => {
        let number = Number(child.dataset.block);
        const { top, bottom } = child.getBoundingClientRect();
        const place = found.get(number);
        if (place) place.bottom = Math.max(place.bottom, bottom);
        else if (child.id) found.set(number, { top, bottom });
        else {
          const end = Number(children[i + 1]?.dataset.block ?? blocks.length);
          for (let at = top; number < end; number++) {
            const height = heightOf(blocks[number]);
            found.set(number, { top: at, bottom: at + height });
            at += height + space;
          }
        }
      });
      return found;
    };
    const learn = (like: string, found: ReturnType<typeof places>) => {
      if (seen.current.like !== like) {
        seen.current = { like, row: 0, heights: new Map() };
        return;
      }
      for (const number of near) {
        const { top, bottom } = found.get(number) ?? { top: 0, bottom: 0 };
        if (!blocks[number] || bottom <= top) continue;
        const { key, rows } = blocks[number];
        seen.current.row ||= (bottom - top - (rows - 1) * space) / rows;
        seen.current.heights.set(key, bottom - top);
      }
    };
    /** What is in view, what else is still near, and if `more` the nearest block around it. */
    const next = (more: boolean): Look & { waiting: boolean } => {
      const { gridTemplateColumns, rowGap } = getComputedStyle(node);
      const tracks = gridTemplateColumns.split(" ").filter(parseFloat);
      const { fontSize } = getComputedStyle(document.documentElement);
      const like = [tracks[0], fontSize].join(" ");
      const found = places();
      learn(like, found);
      const focus =
        document.activeElement?.closest<HTMLElement>("[data-block]");
      const screen = window.innerHeight;
      const stays = (number: number) =>
        (focus?.parentElement === node &&
          number === Number(focus.dataset.block)) ||
        blocks[number]?.cards.some(({ id }) => id === goal.current);
      const around = [...found]
        .map(([number, { top, bottom }]) => ({
          number,
          away: stays(number) ? 0 : Math.max(0, top - screen, -bottom),
        }))
        .filter(({ away }) => away <= screen)
        .sort((a, b) => a.away - b.away);
      const there = new Set(near);
      const missing = around.filter(({ number }) => !there.has(number));
      // A block at a time, so that no frame has much to draw. One in view cannot wait.
      const inView = missing.filter(({ away }) => !away).length;
      const later = new Set(missing.slice(inView || !more ? inView : 1));
      return {
        columns: tracks.length || 1,
        like,
        space: parseFloat(rowGap) || 0,
        near: around
          .filter((each) => !later.has(each))
          .map(({ number }) => number)
          .sort((a, b) => a - b),
        waiting: later.size > 0,
      };
    };
    const change = (more: boolean, draw: (change: () => void) => void) => {
      const { waiting, ...now } = next(more);
      if (waiting) {
        cancelAnimationFrame(frame);
        // The first one can belong to this same frame.
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => lookAgain.current());
        });
      }
      if (
        now.columns !== columns ||
        now.like !== like ||
        now.space !== space ||
        now.near.join() !== near.join()
      )
        draw(() => setLook(now));
    };
    // In this same drawing, so nobody sees an empty place.
    change(false, (draw) => draw());
    lookAgain.current = () =>
      change(true, (draw) => {
        const top = [...node.children].find(
          (child) => child.id && child.getBoundingClientRect().bottom > 0,
        );
        const before = top?.getBoundingClientRect().top ?? Infinity;
        flushSync(draw);
        if (!top?.isConnected || before >= window.innerHeight) return;
        const moved = top.getBoundingClientRect().top - before;
        if (Math.abs(moved) >= 1)
          window.scrollBy({ top: moved, behavior: "instant" });
      });
    return () => cancelAnimationFrame(frame);
  }, [grid, blocks, columns, like, space, near, heightOf]);

  useLayoutEffect(() => {
    const node = grid.current;
    if (!node) return;
    const scrolled = () => {
      lookAgain.current();
      // The page went there by now.
      goal.current = undefined;
    };
    window.addEventListener("scroll", scrolled, { passive: true });
    let width = 0;
    const resized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (node.offsetWidth !== width) lookAgain.current();
            width = node.offsetWidth;
          });
    resized?.observe(node);
    // The screen can get higher only, and the letters larger.
    const turned = () => lookAgain.current();
    window.addEventListener("resize", turned, { passive: true });
    return () => {
      window.removeEventListener("scroll", scrolled);
      window.removeEventListener("resize", turned);
      resized?.disconnect();
    };
  }, [grid]);

  const parts: Array<Part<T>> = [];
  blocks.forEach((block, number) => {
    const isNear =
      near.includes(number) ||
      // The first drawing, before anything was measured.
      (!like && (!number || block.cards.some(({ id }) => id === goal.current)));
    const last = parts[parts.length - 1];
    if (isNear) parts.push({ ...block, block: number, height: 0 });
    else if (last && !last.cards.length) last.height += space + heightOf(block);
    else
      parts.push({
        ...block,
        block: number,
        cards: [],
        height: heightOf(block),
      });
  });
  return parts;
}
