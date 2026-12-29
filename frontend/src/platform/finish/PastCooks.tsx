import { useRef, useState, type ReactNode } from "react";
import type { Document, Reply } from "../api";
import { useLoad } from "../pages/useLoad";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { More } from "../parts/More";
import { Problem } from "../parts/Section";
import { Empty, Failed, Loading } from "../parts/States";
import { measured } from "../readableAmount";
import { usePanelRequest } from "../usePanelRequest";
import { RecordOf, UndoCook } from "./RecordView";
import { cookedOn, dayOf, FACES, listOf, whyWords } from "./words";
import { focusInView } from "../steadyPage";

type Listed = Reply<"ListedCookRecord">;
type Single = Reply<"SingleCookRecord">;
type Begun = Reply<"SingleCookReview">;
type Entry = { at: string; id: string } & (
  { cook: Listed; single?: undefined } | { single: Single; cook?: undefined }
);
/** How many show before someone asks for the others. */
const FIRST = 10;

/** What a change to the recipe starts with, from an old record. */
export type Proposal = { draft: Document; reason: string };

/**
 * The cooks of a recipe or a saved meal, newest first. A recipe also has records from before a cook
 * had a page of its own, and reviews from then that nobody finished.
 */
export function PastCooks({
  of,
  recipe,
  onPropose,
}: {
  /** The query that finds them, such as `recipe_id=…`. */
  of: string;
  recipe?: { id: string; archived: boolean };
  onPropose?: (proposal: Proposal) => void;
}) {
  const [all, setAll] = useState(false);
  const loaded = useLoad(async (read) => {
    const own = "/recipes/" + encodeURIComponent(recipe?.id ?? "");
    const [cooks, singles, begun] = await Promise.all([
      read<Reply<"CookRecordList">>("/cook-records/meals?" + of),
      recipe && read<Reply<"SingleCookRecords">>(own + "/cook-records"),
      recipe && read<Reply<"SingleCookReviews">>(own + "/cook-reviews"),
    ]);
    if (!cooks || singles === null || begun === null) return null;
    const entries: Entry[] = [
      ...cooks.cook_records.map((cook) => ({
        ...{ at: cook.created_at, id: cook.id, cook },
      })),
      ...(singles?.cook_records ?? []).map((single) => ({
        ...{ at: single.created_at, id: single.id, single },
      })),
    ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { entries, begun: begun?.cook_reviews ?? [] };
  });
  const { state, data, error, again } = loaded;
  const top = useRef<HTMLDivElement>(null);
  if (state === "loading") return <Loading words="Loading past cooks…" />;
  if (!data)
    return (
      <Failed title="Past cooks could not load." onRetry={() => void again()}>
        <p>{error || "They are no longer there."}</p>
      </Failed>
    );
  const { entries, begun } = data;
  const shown = all ? entries : entries.slice(0, FIRST);
  const rest = entries.length - shown.length;
  return (
    <div ref={top} tabIndex={-1} className="grid gap-4">
      {error && <Problem>{error}</Problem>}
      {begun.map((review) => (
        <Unfinished
          key={review.id}
          review={review}
          onGone={() => {
            focusInView(top.current);
            void again();
          }}
        />
      ))}
      {!entries.length && (
        <Empty
          title={
            recipe
              ? "You have not cooked this recipe yet"
              : "You have not cooked this meal yet"
          }
        >
          <p>Cook it and press Finish. Then it shows here.</p>
        </Empty>
      )}
      {!!entries.length && (
        <ul className="grid gap-3">
          {shown.map((entry) => (
            <li key={entry.id}>
              {entry.cook ? (
                <Cooked cook={entry.cook} recipeId={recipe?.id} />
              ) : (
                <OldCook
                  record={entry.single}
                  archived={!!recipe?.archived}
                  onPropose={onPropose}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {rest > 0 && (
        <Button className="justify-self-start" onClick={() => setAll(true)}>
          Show {rest} earlier {rest === 1 ? "cook" : "cooks"}
        </Button>
      )}
    </div>
  );
}

/** One cook in the list. What it used loads once it is opened. */
function Entry({
  at,
  by,
  children,
  details,
}: {
  at: string;
  by: string;
  children: ReactNode;
  details: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const day = cookedOn(at, dayOf(Date.now()));
  return (
    <Card className="grid gap-2 p-4">
      <h2 className="text-lg font-bold">{day}</h2>
      <p className="text-sm text-quiet">Finished by {by}</p>
      {children}
      <More
        title={
          <>
            What was used
            <span className="sr-only"> on {day}</span>
          </>
        }
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        {open && details}
      </More>
    </Card>
  );
}

function Cooked({ cook, recipeId }: { cook: Listed; recipeId?: string }) {
  const { meal_name, partial, dish_titles, batch_titles } = cook;
  const made = [...dish_titles, ...batch_titles];
  // On the page of a recipe only its own dishes say how it was.
  const own = cook.dishes.filter(
    (dish) => !recipeId || dish.recipe_id === recipeId,
  );
  const name = meal_name ?? listOf(made);
  return (
    <Entry
      at={cook.created_at}
      by={cook.recorded_by}
      details={
        <>
          <RecordOf id={cook.id} answers={own.length < cook.dishes.length} />
          <UndoCook id={cook.id} name={name} />
        </>
      }
    >
      {(meal_name || made.length > 1) && (
        <p>
          {meal_name && meal_name + ": "}
          {partial && "only "}
          {listOf(made)}
        </p>
      )}
      {!meal_name && partial && made.length === 1 && <p>Only {made[0]}</p>}
      {own.map((dish) => (
        <div key={dish.scope_id}>
          {dish.rating && (
            <p className="font-semibold">
              {own.length > 1 && dish.title + ": "}
              {FACES[dish.rating]}
            </p>
          )}
          {dish.note && (
            <p className="wrap-anywhere">
              {own.length > 1 && !dish.rating && dish.title + ": "}
              {dish.note}
            </p>
          )}
        </div>
      ))}
    </Entry>
  );
}

/** A record from before a cook had a page. It cannot be undone, but can change the recipe. */
function OldCook({
  record,
  archived,
  onPropose,
}: {
  record: Single;
  archived: boolean;
  onPropose?: (proposal: Proposal) => void;
}) {
  const { read, run, busy, error } = usePanelRequest();
  const { rating, feedback, discrepancies, retained, effects } = record;
  const propose = () =>
    run(async () => {
      const found = await read<Reply<"RecipeProposal">>(
        `/cook-records/${encodeURIComponent(record.id)}/proposal`,
      );
      if (found)
        onPropose?.({
          draft: found.document as Document,
          reason: found.reason,
        });
    });
  return (
    <Entry
      at={record.created_at}
      by={record.recorded_by}
      details={
        <>
          {!effects.length && <p>It used nothing from stock.</p>}
          <ul className="divide-y divide-line">
            {effects.map((effect) => (
              <li key={effect.requirement_id} className="py-2">
                <p>
                  <span className="font-bold">{effect.food}</span>{" "}
                  {effect.changes.length
                    ? measured(effect.actual, effect.unit)
                    : "took nothing"}
                </p>
                <div className="text-sm text-quiet">
                  {effect.recipe && <p>Made earlier with {effect.recipe}</p>}
                  {effect.requested !== null && (
                    <p>
                      The recipe asked for{" "}
                      {measured(effect.requested, effect.unit)}
                    </p>
                  )}
                  {effect.changes.map((change) => (
                    <p key={change.id}>
                      Stock went from {measured(change.before, change.unit)} to{" "}
                      {measured(change.after, change.unit)}
                    </p>
                  ))}
                  <p>{whyWords(effect.reason, !effect.changes.length)}</p>
                  {effect.note && <p>Note: {effect.note}</p>}
                </div>
              </li>
            ))}
          </ul>
          <p className="text-sm text-quiet">
            This cook is from before cooks had Undo, so it stays as it is.
          </p>
        </>
      }
    >
      {rating && <p className="font-semibold">{rating} out of 5</p>}
      {feedback && <p className="wrap-anywhere">{feedback}</p>}
      {discrepancies && (
        <p className="wrap-anywhere">
          Different from the recipe: {discrepancies}
        </p>
      )}
      {retained && <p className="wrap-anywhere">Kept: {retained}</p>}
      {onPropose && (
        <div className="grid justify-items-start gap-1">
          <Button
            disabled={archived}
            focusableWhenDisabled
            aria-describedby={archived ? "archived-" + record.id : undefined}
            busy={busy && "Opening the editor…"}
            onClick={() => void propose()}
          >
            Change the recipe from this
          </Button>
          {archived && (
            <p id={"archived-" + record.id} className="text-sm text-quiet">
              This recipe is archived. Unarchive it to change it.
            </p>
          )}
          {error && <Problem>{error}</Problem>}
        </div>
      )}
    </Entry>
  );
}

/** An old review that was begun and never finished. Someone can only take it away. */
function Unfinished({ review, onGone }: { review: Begun; onGone: () => void }) {
  const { write, run, busy, error } = usePanelRequest();
  return (
    <Card tone="notice" className="grid justify-items-start gap-2 p-4">
      <h2 className="text-lg font-bold">A cook that was never finished</h2>
      <p>
        Someone began to write it down the old way. Nothing of it was saved, and
        stock did not change.
      </p>
      <Button
        busy={busy && "Discarding…"}
        onClick={() =>
          void run(async () => {
            // This route takes no key. Discarding twice is the same as once.
            const path = "/cook-reviews/" + encodeURIComponent(review.id);
            if (await write(path, "DELETE", { operation_id: undefined }))
              onGone();
          })
        }
      >
        Discard
      </Button>
      {error && <Problem>{error}</Problem>}
    </Card>
  );
}
