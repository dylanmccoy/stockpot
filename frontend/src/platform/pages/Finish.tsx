import { useId, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { dinnerName } from "../mealApi";
import { pageOf } from "../cooking/cooks";
import { useCooking } from "../cooking/useCooking";
import {
  emptied,
  WHOLE,
  stockLine,
  stockOf,
  wrongIn,
  leaving,
} from "../finish/answers";
import { Ended, Unsaved } from "../finish/Ended";
import { Faces } from "../finish/Faces";
import { LeftoversRow } from "../finish/LeftoversRow";
import { StockList } from "../finish/StockList";
import { useFinish, UNSURE } from "../finish/useFinish";
import { listOf, questionOf } from "../finish/words";
import { Band } from "../parts/Band";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { Checkbox } from "../parts/Checkbox";
import { Chip } from "../parts/Chip";
import { Input } from "../parts/Field";
import { More } from "../parts/More";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { usePageTitle } from "./address";
import { NotFound } from "./NotFound";

/** How a cook was, what ran out and what is left. Done records it and lowers stock. */
export function Finish() {
  const { id = "" } = useParams();
  // Another cook starts anew, so a late reply never shows on it.
  return <FinishCook key={id} id={id} />;
}

type Cook = ReturnType<typeof useFinish>;
/** The same answers with this one put in, or without it. */
function withKey<T>(all: Record<string, T>, key: string, value?: T) {
  const { [key]: _, ...others } = all;
  return value === undefined ? others : { ...others, [key]: value };
}

function FinishCook({ id }: { id: string }) {
  useDeviceTheme();
  usePageTitle("Finish");
  const room = useRef<HTMLDivElement>(null);
  const finish = useFinish(id, room);
  const { cooks } = useCooking();
  const { state, data, error, again } = finish.cook;
  if (state === "missing") return <NotFound />;
  const ended = !!data && data.state !== "active";
  const waiting = finish.checking || (ended && finish.busy);
  const dishes = finish.parts.filter((part) => !part.batch_id);
  const asked = dishes.filter(
    (part) => data?.state !== "active" || !part.recorded,
  );
  const title = !data
    ? "Finish"
    : ended || waiting
      ? dinnerName(
          data.snapshot.meal?.name ?? null,
          dishes.map((part) => part.title),
        )
      : asked.length
        ? questionOf(
            asked.map((part) => part.title),
            (cooks ?? [])
              .filter((cook) => cook.id !== id)
              .flatMap((cook) => cook.dish_titles),
          )
        : // Only batches are still open, and nobody is asked how those were.
          "Finish " + listOf(finish.open.map(finish.nameOf));
  return (
    <main data-ui>
      <Band title={title} />
      <div ref={room} />
      <div className="mx-auto grid max-w-list gap-5 px-4 py-5 md:gap-6 md:py-7">
        {!data && state === "loading" && <Loading words="Loading this cook…" />}
        {error && (
          <Failed
            title="This cook could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {data &&
          (waiting ? (
            finish.lost ? (
              <Failed
                title="Nobody can tell yet whether your Done was saved."
                onRetry={finish.checkAgain}
              >
                <p>{finish.lost} Your answers stay here.</p>
              </Failed>
            ) : (
              <Loading words="Checking whether your Done was saved…" />
            )
          ) : ended ? (
            <Ended finish={finish} cook={data} />
          ) : (
            <Form finish={finish} id={id} />
          ))}
      </div>
    </main>
  );
}

function Form({ finish, id }: { finish: Cook; id: string }) {
  const { answers, change, amounts, chosen, open, nameOf, busy } = finish;
  const ready = amounts.state === "ready";
  /** Only of what has a tick. The one on screen can be from before. */
  const review = amounts.review && {
    ...amounts.review,
    scopes: amounts.review.scopes.filter(({ scope_id }) =>
      chosen.includes(scope_id),
    ),
  };
  const why = useId();
  const [listOpen, setListOpen] = useState(false);
  const dishes = finish.parts.filter(
    (part) => !part.batch_id && open.includes(part.scope_id),
  );
  const isMeal = finish.parts.filter((part) => !part.batch_id).length > 1;
  const isSaved = !!finish.cook.data?.snapshot.meal;
  const later = open.filter((scope) => !chosen.includes(scope));
  const wrong = review && ready ? wrongIn(review, answers, nameOf) : "";
  const blocked =
    amounts.state === "none"
      ? "Choose at least one dish to finish."
      : amounts.state === "loading"
        ? "Done waits until it is known what leaves stock."
        : amounts.state === "failed"
          ? "Done waits until it is known what leaves stock. Try again below."
          : wrong;
  const rested = dishes.filter(({ scope_id }) => answers.leftovers[scope_id]);
  // One or the other, whatever has a tick now. A tick can come back.
  const wholeRest = !!answers.leftovers[WHOLE];
  const keptAs = new Map(
    Object.entries(answers.splits)
      .filter(([scope]) => open.includes(scope))
      .map(([scope, { food }]) => [food, scope]),
  );
  const gone = review ? emptied(review, answers).map(({ name }) => name) : [];
  const lowers = !!review && answers.deduct && !!leaving(review, answers).count;
  return (
    <>
      <Notices finish={finish} />
      <fieldset disabled={busy} className="contents">
        <legend className="sr-only">How it was</legend>
        {dishes.map(({ scope_id }) => (
          <div key={scope_id} className="grid gap-3">
            {isMeal && (
              <h2 className="text-xl leading-snug font-bold">
                {nameOf(scope_id)}
              </h2>
            )}
            <Faces
              name={nameOf(scope_id)}
              face={answers.faces[scope_id]}
              onFace={(face) =>
                change((now) => ({
                  ...now,
                  faces: withKey(now.faces, scope_id, face),
                }))
              }
            />
          </div>
        ))}
        {!!review?.foods.length && (
          <section aria-labelledby={why + "gone"} className="grid gap-2">
            <h2 id={why + "gone"} className="text-xl leading-snug font-bold">
              Did anything run out?
            </h2>
            <p className="text-quiet">
              {lowers && "Stock goes down by what the recipe used. "}
              Tap only what is gone, and it goes on the shopping list.
            </p>
            <div
              role="group"
              aria-labelledby={why + "gone"}
              className="flex flex-wrap gap-2 pt-1"
            >
              {review.foods.map((food) => {
                const kept = keptAs.has(food.id);
                return (
                  <Chip
                    key={food.id}
                    chosen={food.id in answers.gone}
                    disabled={kept}
                    aria-describedby={kept ? why + "kept" : undefined}
                    onClick={() =>
                      change((now) => ({
                        ...now,
                        gone: withKey(
                          now.gone,
                          food.id,
                          food.id in now.gone
                            ? undefined
                            : { name: food.name, stock: stockOf(food) },
                        ),
                      }))
                    }
                  >
                    {food.name}
                  </Chip>
                );
              })}
            </div>
            {review.foods.some((food) => keptAs.has(food.id)) && (
              <p id={why + "kept"} className="text-sm text-quiet">
                {listOf(
                  review.foods
                    .filter((food) => keptAs.has(food.id))
                    .map((food) => food.name),
                )}{" "}
                cannot be gone, because you add what you kept to it.
              </p>
            )}
          </section>
        )}
        {(!!dishes.length || isSaved) && (
          <div>
            {dishes.map(({ scope_id }) => (
              <LeftoversRow
                key={scope_id}
                title={
                  isMeal ? `Leftovers of ${nameOf(scope_id)}` : "Leftovers"
                }
                of={nameOf(scope_id)}
                rest={answers.leftovers[scope_id]}
                today={finish.today}
                blocked={
                  wholeRest ? "You chose leftovers of the whole meal" : ""
                }
                onRest={(rest) => setRest(change, scope_id, rest)}
              />
            ))}
            {isSaved && (
              <LeftoversRow
                title="Leftovers of the whole meal"
                of="the whole meal"
                rest={answers.leftovers[WHOLE]}
                today={finish.today}
                blocked={
                  !finish.whole
                    ? "Only when you finish the whole meal"
                    : rested.length
                      ? `You chose leftovers of ${listOf(rested.map(({ scope_id }) => nameOf(scope_id)))}`
                      : ""
                }
                onRest={(rest) => setRest(change, WHOLE, rest)}
              />
            )}
          </div>
        )}
        {dishes.map(({ scope_id }) => (
          <Input
            key={scope_id}
            label={
              <span className="text-xl leading-snug font-bold">
                {isMeal ? (
                  `Note for ${nameOf(scope_id)}`
                ) : (
                  <>
                    Note for next time
                    <span className="sr-only"> for {nameOf(scope_id)}</span>
                  </>
                )}
              </span>
            }
            placeholder="Less salt, double the garlic"
            maxLength={4000}
            value={answers.notes[scope_id] ?? ""}
            onChange={(e) => {
              const note = e.target.value || undefined;
              change((now) => ({
                ...now,
                notes: withKey(now.notes, scope_id, note),
              }));
            }}
          />
        ))}
        <div className="grid">
          <More
            open={listOpen || amounts.state === "none"}
            onToggle={(e) => setListOpen(e.currentTarget.open)}
            title={
              review && ready
                ? stockLine(review, answers)
                : amounts.state === "loading"
                  ? "Working out what leaves stock…"
                  : amounts.state === "none"
                    ? "Nothing is chosen"
                    : "What leaves stock could not load"
            }
          >
            <h2 className="text-xl leading-snug font-bold">
              What leaves stock
            </h2>
            {finish.parts.length > 1 && (
              <div role="group" aria-label="What to finish now">
                {finish.parts.map(({ scope_id }) =>
                  open.includes(scope_id) ? (
                    <Checkbox
                      key={scope_id}
                      checked={chosen.includes(scope_id)}
                      onChange={(e) => {
                        const left = !e.target.checked;
                        change((now) => ({
                          ...now,
                          left: [
                            ...now.left.filter((each) => each !== scope_id),
                            ...(left ? [scope_id] : []),
                          ],
                        }));
                      }}
                    >
                      {nameOf(scope_id)}
                    </Checkbox>
                  ) : (
                    <p key={scope_id} className="py-2">
                      {nameOf(scope_id)} is finished already
                    </p>
                  ),
                )}
              </div>
            )}
            <Checkbox
              checked={answers.deduct}
              onChange={(e) => {
                const deduct = e.target.checked;
                change((now) => ({ ...now, deduct }));
              }}
            >
              Lower stock by what was used
            </Checkbox>
            {!!gone.length && (
              <p className="py-2">
                {listOf(gone)} ran out, so stock has none of{" "}
                {gone.length > 1 ? "them" : "it"} after Done.
              </p>
            )}
            {review && (
              <StockList
                review={review}
                answers={answers}
                nameOf={nameOf}
                onLine={(key, answer) =>
                  change((now) => ({
                    ...now,
                    lines: { ...now.lines, [key]: answer },
                  }))
                }
                onSplit={(scope, split) =>
                  change((now) => ({
                    ...now,
                    splits: withKey(now.splits, scope, split ?? undefined),
                  }))
                }
              />
            )}
          </More>
        </div>
      </fieldset>
      {amounts.state === "failed" && (
        <Failed
          title="What leaves stock could not load."
          onRetry={() => void finish.loadAmounts()}
        >
          <p>{amounts.error} Your answers stay here.</p>
        </Failed>
      )}
      {!!later.length && !!chosen.length && (
        <p>
          Done saves {listOf(chosen.map(nameOf))}. {listOf(later.map(nameOf))}{" "}
          {later.length > 1 ? "stay" : "stays"} open, with your answers.
        </p>
      )}
      <div className="grid gap-3">
        {!!finish.notice.length && (
          <Card role="alert" tone="notice" className="grid gap-1 p-4">
            {finish.notice.map((words, index) => (
              <p key={index} className={index ? "" : "font-bold"}>
                {words}
              </p>
            ))}
          </Card>
        )}
        {finish.unsure && !busy && (
          <Card role="alert" tone="bad" className="p-4 font-semibold">
            {UNSURE}
          </Card>
        )}
        <Button
          look="main"
          size="big"
          className="w-full"
          busy={busy && "Saving…"}
          disabled={!!blocked}
          focusableWhenDisabled
          aria-describedby={blocked ? why : undefined}
          onClick={() => void finish.done()}
        >
          Done
        </Button>
        {blocked && !busy && (
          <p id={why} className="text-center text-quiet">
            {blocked}
          </p>
        )}
        <Link
          to={pageOf({ id })}
          className={buttonLook({
            look: "link",
            className: "justify-self-center",
          })}
        >
          Back to the cook
        </Link>
      </div>
    </>
  );
}

const setRest = (
  change: Cook["change"],
  scope: string,
  rest: Cook["answers"]["leftovers"][string] | undefined,
) =>
  change((now) => ({
    ...now,
    leftovers: withKey(now.leftovers, scope, rest),
  }));

/** What someone should know before they answer. */
function Notices({ finish }: { finish: Cook }) {
  const { cook, stayed } = finish;
  return (
    <>
      {cook.data?.snapshot.undone_record_id && (
        <Card tone="notice" className="grid gap-1 p-4">
          <p className="font-bold">
            This cook was taken back, and its stock was put back.
          </p>
          <p>Change what you like and press Done again.</p>
          {!!stayed.length && (
            <ul className="list-disc pl-5">
              {stayed.map((each) => (
                <li key={each.kind + each.id}>
                  {each.name}: {each.reason}.
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <Unsaved finish={finish} />
    </>
  );
}
