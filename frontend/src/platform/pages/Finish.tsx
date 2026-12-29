import { useId, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { dinnerName } from "../mealApi";
import { pageOf } from "../cooking/cooks";
import { useCooking } from "../cooking/useCooking";
import { emptied, WHOLE, stockLine, wrongIn, leaving } from "../finish/answers";
import { Ended, Unsaved } from "../finish/Ended";
import { Faces } from "../finish/Faces";
import { LeftoversRow } from "../finish/LeftoversRow";
import { Outline } from "../finish/Outline";
import { RanOut, RanOutRow } from "../finish/RanOut";
import { StockList } from "../finish/StockList";
import { useFinish, UNSURE } from "../finish/useFinish";
import { listOf, questionOf } from "../finish/words";
import { Band } from "../parts/Band";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { Checkbox } from "../parts/Checkbox";
import { Input } from "../parts/Field";
import { More } from "../parts/More";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { Leaves } from "../recipe/line/Leaves";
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
  // What the list of cooks says is there at once, but later it would change the title by itself.
  const [listed] = useState(() => cooks?.find((cook) => cook.id === id));
  const { state, data, error, again } = finish.cook;
  if (state === "missing") return <NotFound />;
  const ended = !!data && data.state !== "active";
  const waiting = finish.checking || (ended && finish.busy);
  const parts = data ? finish.parts : (listed?.parts ?? []);
  const dishes = parts.filter((part) => !part.batch_id);
  const asked = dishes.filter((part) => ended || !part.recorded);
  const title =
    data && (ended || waiting)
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
        : !data
          ? "Finish"
          : // Only batches are still open, and nobody is asked how those were.
            "Finish " + listOf(finish.open.map(finish.nameOf));
  return (
    <main data-ui>
      <Band title={title} />
      <div ref={room} />
      <div className="mx-auto grid max-w-list gap-5 px-4 py-5 md:gap-6 md:py-7">
        {!data && state === "loading" && <Outline />}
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
  const { below, moved } = finish;
  /** Nobody knows yet what leaves stock, and for a moment the page waits for that. */
  const held = below === "held";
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
          ? "Done waits until it is known what leaves stock. Try again above."
          : wrong || (moved ? "One moment, this has just moved." : "");
  // Once it was there it keeps its room, so what stands below Done does not move when it goes.
  const [told, setTold] = useState("");
  if (blocked && !held && blocked !== told) setTold(blocked);
  const rested = dishes.filter(({ scope_id }) => answers.leftovers[scope_id]);
  // One or the other, whatever has a tick now. A tick can come back.
  const wholeRest = !!answers.leftovers[WHOLE];
  const keptAs = new Map(
    Object.entries(answers.splits)
      .filter(([scope]) => open.includes(scope))
      .map(([scope, { food }]) => [food, scope]),
  );
  const gone = review ? emptied(review, answers).map(({ name }) => name) : [];
  const ranOut = {
    ...{ review, answers, kept: keptAs, moved: !!moved?.foods },
    onLost: finish.focusStock,
    lowers: !!review && answers.deduct && !!leaving(review, answers).count,
    onGone: (change: (gone: Cook["answers"]["gone"]) => typeof answers.gone) =>
      finish.change((now) => ({ ...now, gone: change(now.gone) })),
  };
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
        {held ? (
          <Loading words="Working out what leaves stock…" />
        ) : below === "behind" ? (
          <RanOutRow state={amounts.state} {...ranOut} />
        ) : (
          <RanOut {...ranOut} />
        )}
        {!held && (
          <>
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
                ref={finish.stockRow}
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
          </>
        )}
      </fieldset>
      {!held && (
        <>
          {amounts.state === "failed" && (
            <Leaves onGone={finish.focusStock}>
              <Failed
                title="What leaves stock could not load."
                onRetry={() => void finish.loadAmounts()}
              >
                <p>{amounts.error} Your answers stay here.</p>
              </Failed>
            </Leaves>
          )}
          {!!later.length && !!chosen.length && (
            <p>
              Done saves {listOf(chosen.map(nameOf))}.{" "}
              {listOf(later.map(nameOf))} {later.length > 1 ? "stay" : "stays"}{" "}
              open, with your answers.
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
              ref={finish.doneButton}
              className="w-full"
              busy={busy && "Saving…"}
              disabled={!!blocked}
              focusableWhenDisabled
              aria-describedby={blocked ? why : undefined}
              onClick={() => void finish.done()}
            >
              Done
            </Button>
            {told && (
              <p
                id={why}
                className={
                  "text-center text-quiet " +
                  (blocked && !busy ? "" : "invisible")
                }
              >
                {told}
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
      )}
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
