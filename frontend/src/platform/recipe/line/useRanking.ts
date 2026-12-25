import { useState } from "react";
import type { Recipe, Reply } from "../../api";
import { usePanelRequest, whyRefused } from "../../usePanelRequest";
import { usePoll } from "../../usePoll";
import type { LineChoice, LineFoodState } from "./useLineFood";

export type Comparison = Reply<"FoodComparison">;

/** The foods of one choice as the local AI ranked them. It only ever orders them and saves nothing. */
export function useRanking({
  recipe,
  lineId,
  choice,
  foods,
}: {
  recipe: Recipe;
  lineId: string;
  choice: LineChoice;
  foods: LineFoodState;
}) {
  const { read, write, run, busy, error } = usePanelRequest();
  const [asked, setAsked] = useState<Comparison | null>(null);
  const [unread, setUnread] = useState(false);
  // A comparison is about one revision of the recipe.
  const view = asked?.revision_id === recipe.revision_id ? asked : null;
  const id = view?.id ?? choice.proposal_id;
  const show = (next: Comparison | null) => {
    setAsked(next?.state === "open" ? next : null);
    setUnread(false);
    // It was closed, so the server is asked what can be done now.
    if (next && next.state !== "open") void foods.load();
  };
  usePoll({
    watch: id && (!view || view.ranking?.done === false) ? id : null,
    now: true,
    ask: (signal) =>
      read<Comparison>("/food-proposals/" + id, undefined, signal),
    show: (next) => {
      show(next);
      return next.ranking?.done === false;
    },
    fail: () => setUnread(true),
  });

  const act = (path: string, body: object) =>
    run(async () => {
      try {
        const next = await write<Comparison>(path, "POST", body);
        if (next) show(next);
      } catch (e) {
        const why = whyRefused(e);
        if (why?.proposal_id) {
          // Another device asked already.
          const open = await read<Comparison>(
            "/food-proposals/" + why.proposal_id,
          );
          if (open) return show(open);
        }
        if (why?.stale || why?.code === "already_closed") {
          await foods.newest();
          await foods.load();
        }
        throw e;
      }
    });
  const { requirement, choice: place } = choice;
  return {
    view,
    /** It is open, and could not be read yet. */
    unread: unread && !view,
    busy,
    error,
    ask: () =>
      void (view
        ? act(`/food-proposals/${view.id}/rank`, {
            job_id: view.ranking?.job_id ?? null,
          })
        : act(`/recipes/${encodeURIComponent(recipe.id)}/food-proposals`, {
            ...{ base_revision: recipe.revision_id, ingredient_id: lineId },
            ...{ choice: { requirement, choice: place }, rank: true },
          })),
    /** Closes the comparison. The line stays without a food. */
    close: () => view && void act(`/food-proposals/${view.id}/cancel`, {}),
  };
}
export type Ranking = ReturnType<typeof useRanking>;
