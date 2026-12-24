import { DISHES, EMPTY, type Area } from "./dishes";
import { PIECES } from "./pieces";
import { around } from "./shapes";
import type { DishWords } from "./words";

export type Piece = {
  word: string;
  x: number;
  y: number;
  size: number;
  turn: number;
};

/** The same text always gives the same row of numbers from 0 to 1. */
function numbers(text: string) {
  let state = 2166136261;
  for (const letter of text)
    state = Math.imul(state ^ letter.charCodeAt(0), 16777619);
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822519) + 1;
    return ((state ^ (state >>> 13)) >>> 0) / 4294967296;
  };
}

/** Evenly over an area, from its middle outward, as seeds lie in a sunflower. */
const spread = ([x, y, rx, ry = rx]: Area, count: number, start: number) =>
  Array.from({ length: count }, (_, i): [number, number] => {
    const distance = Math.sqrt((i + 0.5) / count);
    const angle = start + i * 2.4;
    return [
      x + rx * distance * Math.cos(angle),
      y + ry * distance * Math.sin(angle),
    ];
  });

const ROOM = 20;
/** With syrup, which has a single pool, so few pieces lie on a dish that it still shows. */
const OVER_SYRUP = 8;
const MOST_WORDS = 6;
const FEWEST = 3;

/** The word of each piece. They take turns, so each one is there before the room is full. */
function deal(words: string[], room: number) {
  const many = words.map((word) => {
    const most = PIECES.get(word)?.many ?? 0;
    return most === 1 ? 1 : Math.max(FEWEST, most - words.length + 1);
  });
  const row: string[] = [];
  for (let turn = 0; turn < Math.max(0, ...many); turn++)
    words.forEach((word, i) => {
      if (turn < many[i] && row.length < room) row.push(word);
    });
  return row;
}

type Place = readonly [x: number, y: number];

/** Gives each place the word that lies farthest from it so far, so that they mix. */
function mix(row: string[], at: readonly Place[]) {
  const left = [...row];
  const mixed: string[] = [];
  while (left.length) {
    const [x, y] = at[mixed.length];
    const room = (word: string) =>
      Math.min(
        ...mixed.map((other, i) =>
          other === word ? Math.hypot(at[i][0] - x, at[i][1] - y) : Infinity,
        ),
      );
    const best = left.reduce((a, b) => (room(b) > room(a) ? b : a));
    mixed.push(...left.splice(left.indexOf(best), 1));
  }
  return mixed;
}

/** One area for each ingredient, around the middle of a bowl. */
const sectors = (count: number) =>
  around(count, 54, 150, 150, 3.6).map(([x, y]): Area => [
    x,
    y,
    Math.min(38, 50 * Math.sin(Math.PI / count)),
  ]);

/** A place for each piece of the row. The areas take turns. */
function places(areas: readonly Area[], count: number, next: () => number) {
  const left = areas.map((area, at) =>
    spread(area, Math.ceil((count - at) / areas.length), next() * 2 * Math.PI),
  );
  return Array.from({ length: count }, (_, i) =>
    left[i % areas.length].shift()!,
  );
}

/** What lies on the dish, and where. Words we do not know are left out. */
export function arrange(words: DishWords | null | undefined) {
  const look = DISHES.get(words?.dish_type ?? "") ?? EMPTY;
  const known = (look === EMPTY ? [] : (words?.ingredients ?? []))
    .filter((word) => PIECES.has(word))
    .slice(0, MOST_WORDS);
  const swirl = !!look.swirl && known.includes("cream");
  // Syrup lies under everything, and butter in the middle.
  const first = ["syrup", "butter"].filter((word) => known.includes(word));
  const lying = [
    ...first,
    ...known.filter(
      (word) => !first.includes(word) && !(swirl && word === "cream"),
    ),
  ];
  const next = numbers([words?.dish_type, words?.color, ...known].join(" "));
  const room = look.spots?.length ?? look.room ?? ROOM;
  const row = deal(
    lying,
    known.includes("syrup") ? Math.min(room, OVER_SYRUP) : room,
  );
  let order: string[];
  let at: readonly Place[];
  if (look.sorted && lying.length > 1) {
    order = lying.flatMap((word) => row.filter((other) => other === word));
    at = sectors(lying.length).flatMap((sector, i) =>
      spread(sector, row.filter((word) => word === lying[i]).length, next()),
    );
  } else {
    at = look.spots ?? places(look.areas ?? [], row.length, next);
    order = mix(row, at);
  }
  const pieces = order.map((word, i): Piece => ({
    word,
    x: Math.round(at[i][0] + next() * 4 - 2),
    y: Math.round(at[i][1] + next() * 4 - 2),
    size: look.size ?? 1,
    turn: Math.round(next() * 360),
  }));
  return { look, swirl, pieces };
}
