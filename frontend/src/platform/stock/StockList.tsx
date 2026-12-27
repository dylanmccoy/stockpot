import { memo, useMemo, useRef, type ReactNode } from "react";
import { Level } from "../parts/Bar";
import { foodTitle } from "../Catalog";
import {
  byName,
  byNeed,
  hasPlenty,
  isListed,
  isTracked,
  lookOf,
  LOW,
  modeWords,
  type StockedFood,
} from "./words";

type Order = {
  /** Shown at once, in this order. */
  front: string[];
  /** Behind the button that names their number. */
  plenty: string[];
  /** Known, but not in stock when this order was made. */
  others: string[];
};

/**
 * Where each food stands. The order is made anew when `view` changes. Until then a food keeps its
 * place, whatever happens to its stock, so nothing moves under a finger. One that is new to the
 * list goes to the end of what shows.
 */
export function useOrder(
  foods: StockedFood[] | null,
  {
    view,
    fits,
    search,
    split,
    all,
    open,
  }: {
    view: string;
    fits: (food: StockedFood) => boolean;
    /** The others show too. */
    search: boolean;
    /** Leaves foods with plenty of stock behind a button. */
    split: boolean;
    /** That button was pressed, so they show too and keep their places as well. */
    all: boolean;
    open: string | null;
  },
): Order {
  const sorted = useMemo(
    () => ({
      listed: byNeed((foods ?? []).filter(isListed)),
      others: (foods ?? []).filter((food) => !isListed(food)).sort(byName),
    }),
    [foods],
  );
  const kept = useRef<{ view: string; order: Order } | null>(null);
  const last = kept.current?.view === view ? kept.current.order : null;
  const ids = (list: StockedFood[]) => list.map(({ id }) => id);
  const shows = (food: StockedFood) =>
    !split || !hasPlenty(food) || food.id === open;
  let order: Order;
  if (!last) {
    const listed = sorted.listed.filter(fits);
    order = {
      front: ids(listed.filter(shows)),
      plenty: ids(listed.filter((food) => !shows(food))),
      others: ids(sorted.others.filter(fits)),
    };
  } else {
    const now = new Map(foods?.map((food) => [food.id, food]));
    const listed = (id: string) => now.has(id) && isListed(now.get(id)!);
    const front = last.front.filter((id) => listed(id) || id === open);
    const plenty = last.plenty.filter(
      (id) => listed(id) && (all || !shows(now.get(id)!)),
    );
    const before = last.others.filter((id) => now.has(id));
    const there = new Set([...front, ...before]);
    const others = [
      ...before,
      ...ids(sorted.others.filter((food) => !there.has(food.id) && fits(food))),
    ];
    const placed = new Set([...front, ...plenty, ...(search ? others : [])]);
    const added = sorted.listed.filter(
      (food) => !placed.has(food.id) && fits(food),
    );
    order = {
      front: all ? front : [...front, ...ids(added.filter(shows))],
      plenty: [
        ...plenty,
        ...ids(all ? added : added.filter((food) => !shows(food))),
      ],
      others,
    };
  }
  // The open food shows, also where the view would leave it out.
  const seen = [
    ...order.front,
    ...(all || !split ? order.plenty : []),
    ...(search ? order.others : []),
  ];
  if (open && !seen.includes(open)) order.front = [...order.front, open];
  if (foods) kept.current = { view, order };
  return order;
}

export type CellNotes = Record<string, string>;

/**
 * Foods in as many columns as fit. A food opens in place, across all of them. Those that are not
 * `shown` stay on the page and are hidden, so typing in the search makes nothing anew.
 */
export function FoodGrid({
  label,
  foods,
  shown,
  open,
  notes,
  onOpen,
  children,
}: {
  label: string;
  foods: StockedFood[];
  shown?: ReadonlySet<string>;
  open: string | null;
  /** What a cook has to know first, such as “Not certain”, by food. */
  notes: CellNotes;
  onOpen: (id: string) => void;
  /** Inside the open food. */
  children: ReactNode;
}) {
  return (
    <ul
      aria-label={label}
      className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,9.5rem),1fr))] items-start gap-x-4 md:grid-cols-[repeat(auto-fill,minmax(min(100%,max(12rem,22%)),1fr))] md:gap-x-6"
    >
      {foods.map((food) => {
        const isOpen = food.id === open;
        return (
          <li
            key={food.id}
            id={"stock-" + food.id}
            hidden={shown && !shown.has(food.id)}
            className={
              isOpen
                ? "col-span-full my-1 rounded-lg bg-soft px-3 pb-3 not-[[hidden]]:grid"
                : "not-[[hidden]]:grid [contain-intrinsic-height:auto_4rem] [content-visibility:auto] has-focus-visible:[content-visibility:visible]"
            }
          >
            <Cell
              food={food}
              open={isOpen}
              note={notes[food.id] ?? ""}
              onOpen={onOpen}
            />
            {isOpen && children}
          </li>
        );
      })}
    </ul>
  );
}

const Cell = memo(OneCell);
function OneCell({
  food,
  open,
  note,
  onOpen,
}: {
  food: StockedFood;
  open: boolean;
  note: string;
  onOpen: (id: string) => void;
}) {
  const known = isListed(food);
  const { words, part } = known
    ? lookOf(food)
    : { words: modeWords(food.mode), part: null };
  const low = part !== null && part <= LOW;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => onOpen(food.id)}
      className="presses grid min-h-11 w-full content-start gap-x-3 gap-y-0.5 py-2 text-left motion-safe:transition md:grid-cols-[1fr_auto] md:items-baseline"
    >
      <span className="font-semibold wrap-anywhere">{foodTitle(food)}</span>{" "}
      <span
        className={"text-xs " + (low ? "font-bold text-bad" : "text-quiet")}
      >
        {words}
        {note && " · " + note}
      </span>
      {part !== null && isTracked(food) && (
        <span aria-hidden="true" className="mt-1 block md:col-span-full">
          <Level thin label={food.name} words={words} part={part} low={low} />
        </span>
      )}
    </button>
  );
}
