/** The words for what stock says of a food without an amount. */
import { readable } from "./readableAmount";

/** What was recorded, least first. The server words a change without a reason in the same way. */
export const LEVELS: Record<string, string> = {
  out: "Out",
  low: "A little",
  half: "Half",
  available: "Plenty",
  full: "Full",
  unknown: "Unknown",
};

/** What a recipe's stock check says. It does not tell Half from Full, so it never names a level. */
const STATUSES: Record<string, string> = {
  available: "On hand",
  low: "Running low",
  out: "Out",
};
export const statusWord = (status: string) => STATUSES[status] ?? status;

/** A recorded balance: its level, or its amount and unit. */
export const recorded = (value: string, unit: string) =>
  unit === "presence"
    ? (LEVELS[value] ?? value)
    : readable(value, unit) + " " + unit;

/** Each is half of moving stock between two foods. Its reason names the other food. */
const MOVES: Record<string, string> = {
  transfer: "moved by a food merge",
  transfer_back: "moved back by undoing a food merge",
  split: "moved by splitting a food merge",
};
/** What a line of stock history did. */
export const stockAction = (action: string) => MOVES[action] ?? action;
