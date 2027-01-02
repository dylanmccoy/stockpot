import { useLayoutEffect, useRef, type RefObject } from "react";
import type { Recipe } from "../api";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Problem } from "../parts/Section";
import {
  answerWords,
  leftOut,
  mayHave,
  notOnList,
  uncounted,
} from "./shoppingWords";
import { usesOf, type AmountsOnPage } from "./useAmounts";
import type { useShopping } from "./useShopping";

/** What is missing for the servings on the page, with one press that puts it on the shopping list. */
export function Strip({
  recipe,
  amounts: { shown, loading, retry },
  shopping,
  focus,
}: {
  recipe: Recipe;
  amounts: Pick<AmountsOnPage, "shown" | "loading" | "retry">;
  shopping: ReturnType<typeof useShopping>;
  /** Set as the strip leaves with the focus in it. The one at its new place takes it. */
  focus: RefObject<boolean>;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const within = () => box.current;
    if (focus.current)
      within()?.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      focus.current = !!within()?.contains(document.activeElement);
    };
  }, [focus]);
  const { summary, summaryError } = shown;
  // Its room is kept from the start, because the answer comes after the page.
  const place =
    "flex min-h-36 flex-wrap items-center gap-3 px-4 py-3 md:min-h-20";
  // Someone changed the recipe while it opened. The band says so.
  if (!summary && !loading && !summaryError) return null;
  if (!summary || (summaryError && !loading))
    return (
      <Card tone="notice" className={place}>
        {loading || !summaryError ? (
          <p role="status">Looking at what you have…</p>
        ) : (
          <>
            <div className="flex-1 max-md:basis-full">
              <Problem>What is missing could not be worked out.</Problem>
              <p className="text-sm">{summaryError}</p>
            </div>
            <Button onClick={retry}>Try again</Button>
          </>
        )}
      </Card>
    );
  const { added, adding, unanswered, problem, undoing } = shopping;
  const [first, ...more] = answerWords(summary);
  const maybe = [
    ...new Set(usesOf(shown).flatMap((use) => uncounted(use) ?? [])),
  ];
  const left = leftOut(summary);
  const lacks = summary.missing.length > 0 || summary.unsure.length > 0;
  const lines = [
    ...more,
    maybe.length > 0 && mayHave(maybe),
    added && left.length > 0 && notOnList(left),
  ].filter((line) => typeof line === "string");
  return (
    <Card
      ref={box}
      tone={summary.status === "ready" ? "good" : "notice"}
      role="region"
      aria-label="What is missing"
      className={place}
    >
      <div className="flex-1 max-md:basis-full">
        <p className="font-bold">{first}</p>
        {lines.map((line) => (
          <p key={line} className="text-sm text-quiet">
            {line}
          </p>
        ))}
        {problem && <Problem>{problem}</Problem>}
      </div>
      {!lacks ? null : added ? (
        <p role="status" className="font-semibold">
          {undoing
            ? "Taking it off again…"
            : added.items.length
              ? "On the shopping list"
              : "Nothing was added"}
        </p>
      ) : (
        <Button
          look="main"
          className="max-md:w-full"
          disabled={!!recipe.archived}
          busy={adding && "Adding…"}
          onClick={() => shopping.add(left)}
        >
          {unanswered ? "Try again" : "Add to Shopping"}
        </Button>
      )}
    </Card>
  );
}
