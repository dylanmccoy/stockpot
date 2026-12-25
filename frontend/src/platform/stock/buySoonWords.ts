import type { Reply } from "../api";
import { measured, toNumber } from "../readableAmount";
import { listed } from "../shopping/lines";
import { LEVELS } from "../stockLevels";
import { balanceWords, PARTS } from "./words";

export type Soon = Reply<"BuySoon">;

const NONE_LEFT = "None left";
const capital = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);

/** All that is left, the fullest first, such as “500 g dry and 200 g cooked left”. */
function leftWords({ presence, left }: Soon) {
  if (presence !== null) return LEVELS[presence] ?? presence;
  if (!left.length) return "No stock recorded";
  const counted = left.filter(({ amount }) => amount !== null);
  if (!counted.length) return "Needs a count";
  if (left.every(({ amount }) => amount !== null && !toNumber(amount)))
    return NONE_LEFT;
  const each = counted.map((row) => {
    const words = balanceWords({ ...row, value: row.amount! });
    return row.estimated ? words.replace(/^About/, "about") : words;
  });
  const rest = left.length - counted.length;
  return (
    capital(listed(each)) +
    " left" +
    (rest ? `, ${rest} more ${rest > 1 ? "need" : "needs"} a count` : "")
  );
}

/** Why to buy it, what there is and what the week needs. */
export function soonWords(row: Soon) {
  const left = leftWords(row);
  const needed = listed(
    row.needed.map(
      ({ amount, unit, estimated }) =>
        (estimated ? "about " : "") + measured(amount, unit),
    ),
  );
  const need = needed && needed + " needed this week";
  // Out says the same as this reason.
  const twice =
    row.reason === NONE_LEFT && [NONE_LEFT, LEVELS.out].includes(left);
  return twice
    ? [NONE_LEFT, need].filter(Boolean).join(", ")
    : row.reason + ". " + [left, need].filter(Boolean).join(", ");
}

/**
 * How full the bar is and where the line for the need stands, from 0 to 1. Null when nobody can
 * tell how much there is. The line shows only for a need that can be compared with that balance.
 */
export function soonBar({
  presence,
  left,
  needed,
}: Soon): { part: number; need?: number } | null {
  if (presence !== null)
    return presence in PARTS ? { part: PARTS[presence] } : null;
  const [first] = left;
  const [only] = needed;
  const comparable =
    needed.length === 1 &&
    (!first ||
      (first.unit === only.unit &&
        left.filter(({ unit }) => unit === only.unit).length === 1));
  const need = comparable ? toNumber(only.amount) : 0;
  if (!first) return need ? { part: 0, need: 1 } : null;
  if (first.amount === null || first.level === null) return null;
  const amount = toNumber(first.amount);
  const full = Math.max(first.level > 0 ? amount / first.level : 0, need);
  const part = full ? amount / full : 0;
  return need ? { part, need: need / full } : { part };
}
