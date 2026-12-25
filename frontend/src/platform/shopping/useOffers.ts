import { type RefObject } from "react";
import { useLocation } from "react-router-dom";
import type { Reply } from "../api";
import { sameValue } from "../draftMerge";
import { dayOf } from "../meals/days";
import { useOnline, useVisible } from "../pages/useOnline";
import { useSteadyLoad } from "../recipes/useSteadyLoad";

export type Offers = Reply<"ShoppingOffers">;

type Shown =
  | { state: "loading"; data: null; error: "" }
  | { state: "failed"; data: null; error: string }
  | { state: "ready"; data: Offers; error: string };
/** An answer, and the `changed` that it was asked for. */
type Answer = { offers: Offers; of: string };

/**
 * What the household could buy and why: `buy_soon`, `usual`, `buy_too` and what each plan of the
 * `week` lacks. A food on the shopping list is in none but `week`. `error` says why the last read
 * failed. Once there is something, it stays beside it.
 *
 * It asks when the page opens, on return to the tab, when the connection is back and when
 * `changed` changes, each time for the day it is then. `of` is the `changed` that the answer on
 * screen is for. `again` asks once more and is settled once
 * that is drawn, also if it failed. The server works out every recipe for this, so leave it out
 * of a poll.
 */
export function useOffers({
  changed = "",
  wait = false,
  visit,
  room,
}: {
  /** For a page whose own addresses are no other visit. It then asks for none of them. */
  visit?: string;
  /** Says what the list or the stock on screen holds, such as its IDs and versions. */
  changed?: string;
  /** Asks nothing yet, for a page that does not know `changed` before its first answer. */
  wait?: boolean;
  /** Stands above what the offers can move. See `drawInPlace`. */
  room: RefObject<HTMLElement | null>;
}): Shown & { of: string; again: () => Promise<void> } {
  const { key } = useLocation();
  const online = useOnline();
  const visible = useVisible();
  const here = online && visible && !wait;
  const {
    data: answer,
    problem: error,
    retry: again,
  } = useSteadyLoad<Answer>(
    async (read, shown) => {
      if (!here) return null;
      const asked = new URLSearchParams({
        today: dayOf(new Date()),
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      const found = await read<Offers>("/shopping-offers?" + asked);
      if (!found) return null;
      const next = { offers: found, of: changed };
      return shown && sameValue(shown, next) ? shown : next;
    },
    { key: [visit ?? key, here, changed].join(" "), room },
  );
  const of = answer?.of ?? "";
  if (answer) return { state: "ready", data: answer.offers, error, of, again };
  return error
    ? { state: "failed", data: null, error, of, again }
    : { state: "loading", data: null, error: "", of, again };
}
