import type { Recipe } from "../api";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { Problem } from "../parts/Section";
import { planChanges } from "../planNotes";
import {
  leftOut,
  listed,
  mayHave,
  notOnList,
  uncounted,
} from "./shoppingWords";
import { usesOf, type AmountsOnPage, type Summary } from "./useAmounts";
import { useShopping } from "./useShopping";

/** The food as the recipe names it, such as “heavy cream” for the catalog's “Heavy cream”. */
function nameIn(recipe: Recipe, { food_id, name, lines }: Missing) {
  const line = recipe.document.ingredients.find(({ id }) =>
    lines.some((each) => !each.path.length && each.ingredient_id === id),
  );
  const own = line?.interpretation?.requirements
    .flatMap((each) => each.choices)
    .find((choice) => choice.food_id === food_id);
  return own?.food ?? name;
}
type Missing = Summary["missing"][number];

/** What the strip says: what is known in bold, and what else matters below it. */
function words(recipe: Recipe, summary: Summary): [string, ...string[]] {
  const { status, missing, unsure, food_count, missing_count } = summary;
  if (status === "ready") return ["You have everything"];
  if (!missing.length && !unsure.length) return ["No ingredients to check"];
  const others = food_count - missing_count;
  const have = others
    ? [`You have the other ${others > 1 ? others : "one"}`]
    : [];
  const doubts = unsure.length
    ? [`Not sure about ${listed(unsure.map((each) => `“${each.text}”`))}`]
    : [];
  return missing.length
    ? [
        "Missing " + listed(missing.map((each) => nameIn(recipe, each))),
        ...have,
        ...doubts,
      ]
    : ["Not sure you have everything", ...doubts];
}

/** What is missing for the servings on the page, with one press that puts it on the shopping list. */
export function Strip({
  recipe,
  amounts: { shown, asked, loading, retry },
}: {
  recipe: Recipe;
  amounts: Pick<AmountsOnPage, "shown" | "asked" | "loading" | "retry">;
}) {
  const { summary, summaryError, plan } = shown;
  const shopping = useShopping(recipe, asked);
  // Its room is kept from the start, because the answer comes after the page.
  const place =
    "flex min-h-36 flex-wrap items-center gap-3 px-4 py-3 md:min-h-20";
  // Someone changed the recipe while it opened. The band says so.
  if (!summary && !loading && !summaryError) return null;
  if (!summary)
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
  const [first, ...more] = words(recipe, summary);
  const maybe = [
    ...new Set(usesOf(shown).flatMap((use) => uncounted(use) ?? [])),
  ];
  const left = leftOut(summary);
  const lacks = summary.missing.length > 0 || summary.unsure.length > 0;
  const lines = [
    ...more,
    maybe.length > 0 && mayHave(maybe),
    plan &&
      planChanges(plan).size > 0 &&
      "For the recipe as written, without your plan's changes",
    added && left.length > 0 && notOnList(left),
  ].filter((line) => typeof line === "string");
  return (
    <Card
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
