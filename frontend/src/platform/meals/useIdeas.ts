import { useMemo, type RefObject } from "react";
import type { Reply } from "../api";
import { sameValue } from "../draftMerge";
import { useHere } from "../pages/useOnline";
import { useSteadyLoad } from "../recipes/useSteadyLoad";

export type Idea = Reply<"DinnerIdea">;
export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const ideasFor = (day: string) =>
  "/dinner-ideas?" +
  new URLSearchParams({ planned_on: day, time_zone: zone() });

/**
 * What the household could cook today, best first. It asks when the page opens, on a new day and on
 * return to the tab or the connection. The server works out every recipe for it, so nothing that the
 * page saves or polls asks again.
 */
export function useIdeas(today: string, room: RefObject<HTMLElement | null>) {
  const here = useHere();
  const { data, problem, retry } = useSteadyLoad<{
    day: string;
    ideas: Idea[];
  }>(
    async (read, shown) => {
      if (!here) return null;
      const found = await read<Reply<"DinnerIdeas">>(ideasFor(today));
      if (!found) return null;
      const next = { day: today, ideas: found.ideas };
      return shown && sameValue(shown, next) ? shown : next;
    },
    { key: [today, here].join(" "), room },
  );
  return useMemo(
    () => ({
      /** Null until the first answer. What there was stays if a later one fails. */
      ideas: data?.ideas ?? null,
      problem,
      retry,
    }),
    [data, problem, retry],
  );
}
