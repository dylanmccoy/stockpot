import { type RefObject } from "react";
import { useLocation } from "react-router-dom";
import type { Reply } from "../api";
import { sameValue } from "../draftMerge";
import { useOnline, useVisible } from "../pages/useOnline";
import { useSteadyLoad } from "../recipes/useSteadyLoad";

export type Offers = Reply<"ShoppingOffers">;

/** The day here, such as "2026-12-24". */
function dayOf(now: Date) {
  const two = (part: number) => String(part).padStart(2, "0");
  return [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join(
    "-",
  );
}

type Shown =
  | { state: "loading"; data: null; error: "" }
  | { state: "failed"; data: null; error: string }
  | { state: "ready"; data: Offers; error: string };

/**
 * What the household could buy and why: `buy_soon`, `usual`, `buy_too` and what each plan of the
 * `week` lacks. A food on the shopping list is in none but `week`. `error` says why the last read
 * failed. Once there is something, it stays beside it.
 *
 * It asks when the page opens, on return to the tab, when the connection is back and when
 * `changed` changes, each time for the day it is then. `again` asks once more and is settled once
 * that is drawn, also if it failed. The server works out every recipe for this, so leave it out
 * of a poll.
 */
export function useOffers({
  changed = "",
  wait = false,
  room,
}: {
  /** Says what the list or the stock on screen holds, such as its IDs and versions. */
  changed?: string;
  /** Asks nothing yet, for a page that does not know `changed` before its first answer. */
  wait?: boolean;
  /** Stands above what the offers can move. See `drawInPlace`. */
  room: RefObject<HTMLElement | null>;
}): Shown & { again: () => Promise<void> } {
  const { key } = useLocation();
  const online = useOnline();
  const visible = useVisible();
  const here = online && visible && !wait;
  const {
    data,
    problem: error,
    retry: again,
  } = useSteadyLoad<Offers>(
    async (read, shown) => {
      if (!here) return null;
      const asked = new URLSearchParams({
        today: dayOf(new Date()),
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      const found = await read<Offers>("/shopping-offers?" + asked);
      return found && shown && sameValue(shown, found) ? shown : found;
    },
    { key: [key, here, changed].join(" "), room },
  );
  if (data) return { state: "ready", data, error, again };
  return error
    ? { state: "failed", data, error, again }
    : { state: "loading", data, error: "", again };
}
