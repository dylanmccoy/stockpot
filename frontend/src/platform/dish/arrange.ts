import { DISHES, EMPTY, type Look } from "./dishes";
import { PIECES } from "./pieces";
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

/** Evenly over a circle, from its middle outward, as seeds lie in a sunflower. */
const spread = (
  [x, y, r]: NonNullable<Look["spread"]>,
  count: number,
  start: number,
) =>
  Array.from({ length: count }, (_, i): [number, number] => {
    const distance = r * Math.sqrt((i + 0.6) / count);
    const angle = start + i * 2.4;
    return [x + distance * Math.cos(angle), y + distance * Math.sin(angle)];
  });

const MOST_PIECES = 12;
const MOST_ALIKE = 5;
const MOST_WORDS = 6;
/** One pat or bottle is enough. */
const SINGLE = ["butter", "syrup"];

/** What lies on the dish, and where. Words we do not know are left out. */
export function arrange(words: DishWords | null | undefined) {
  const look = DISHES.get(words?.dish_type ?? "") ?? EMPTY;
  const known = (look === EMPTY ? [] : (words?.ingredients ?? []))
    .filter((word) => PIECES.has(word))
    .slice(0, MOST_WORDS);
  const swirl = !!look.swirl && known.includes("cream");
  const lying = swirl ? known.filter((word) => word !== "cream") : known;
  const next = numbers([words?.dish_type, words?.color, ...known].join(" "));

  const room = Math.min(look.spots?.length ?? MOST_PIECES, MOST_PIECES);
  const many = lying.filter((word) => !SINGLE.includes(word));
  const row = [...lying];
  for (let alike = 1; alike < MOST_ALIKE; alike++)
    if (row.length + many.length <= room) row.push(...many);
  if (look.sorted) row.sort((a, b) => lying.indexOf(a) - lying.indexOf(b));
  const spots = look.spots ?? spread(look.spread!, row.length, next() * 6.28);
  const pieces = row.map((word, i): Piece => ({
    word,
    x: Math.round(spots[i][0] + next() * 6 - 3),
    y: Math.round(spots[i][1] + next() * 6 - 3),
    size: look.size ?? 1,
    turn: Math.round(next() * 60 - 30),
  }));
  return { look, swirl, pieces };
}
