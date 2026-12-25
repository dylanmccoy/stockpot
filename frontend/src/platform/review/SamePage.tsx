import { useGo } from "../pages/address";
import { Button } from "../parts/Button";
import { ReasonCheck, type Ways } from "./Check";
import type { Review } from "./useReview";
import { nameOf } from "./words";

/** The recipes of a page that has several. One press goes to the other one. */
export function SamePage({ review, ways }: { review: Review; ways: Ways }) {
  const go = useGo();
  const { newest, found, choose, busy } = review;
  const recipes = newest.evidence.candidates ?? [];
  if (recipes.length < 2) return null;
  const reason = found.reasons.find(({ code }) => code === "several_recipes");
  const chosen = newest.evidence.selected ?? 0;
  return (
    <section
      aria-label="Recipes on this page"
      className={
        "grid gap-2 rounded-xl p-3 " + (reason ? "bg-notice" : "bg-soft")
      }
    >
      <ul className="flex flex-wrap gap-2">
        {recipes.map(({ title }, index) => (
          <li key={index}>
            {index === chosen ? (
              <p
                aria-current="true"
                className="flex min-h-11 items-center gap-2 rounded-lg border-2 border-accent bg-card px-4 py-2 font-bold"
              >
                <span aria-hidden="true">✓</span>
                {nameOf(title)}
                <span className="sr-only">, shown below</span>
              </p>
            ) : (
              <Button
                disabled={busy}
                focusableWhenDisabled
                onClick={() => void choose(index, (id) => go("/imports/" + id))}
              >
                {nameOf(title)}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {reason && <ReasonCheck reason={reason} ways={ways} />}
    </section>
  );
}
