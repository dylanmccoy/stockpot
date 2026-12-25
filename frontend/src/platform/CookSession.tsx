import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useLocation } from "react-router-dom";
import type { Line } from "./api";
import { CookingPart } from "./CookingPart";
import { keyOf, partsOf, startedAt, type CheckKind } from "./cookSessionApi";
import { finishOf, partName } from "./cooking/cooks";
import { CookSchedule } from "./cooking/CookSchedule";
import { DropCook } from "./cooking/DropCook";
import { useCooking } from "./cooking/useCooking";
import { useKeepAwake } from "./cooking/useKeepAwake";
import { CookTimers } from "./CookTimers";
import { RecordOf } from "./finish/RecordView";
import { Band } from "./parts/Band";
import { Button, buttonLook } from "./parts/Button";
import { recordedIn, useCookSession } from "./useCookSession";
import "./CookSession.css";

const controlId = (key: string) => "cook-check-" + encodeURIComponent(key);

const WAKE_TEXT = {
  off: "",
  asking: "Asking to keep the screen awake…",
  held: "The screen is staying awake.",
  denied:
    "The screen could not be kept awake. It may sleep while you cook. Timers go on.",
  lost: "The device let the screen sleep again. Timers go on. Press the button to ask once more.",
};

/** Keeps this page and the bar below it alike, whichever of the two hears of a change first. */
function useFollowed(id: string, cook: ReturnType<typeof useCookSession>) {
  const { cooks, look } = useCooking();
  const listed = cooks?.find((each) => each.id === id)?.version;
  const { version, state } = cook.session ?? {};
  const latest = useRef(cook);
  latest.current = cook;
  const was = useRef<number>(undefined);
  useEffect(() => {
    const before = was.current;
    was.current = listed;
    if (before !== undefined && before !== listed) void latest.current.look();
  }, [listed]);
  const said = useRef<string>(undefined);
  useEffect(() => {
    if (version === undefined) return;
    const now = `${version} ${state}`;
    if (said.current !== undefined && said.current !== now) void look();
    said.current = now;
  }, [version, state, look]);
}

/**
 * Goes to a heading that the address names, once it is there. It leaves someone alone who has
 * pressed or scrolled meanwhile, and nothing later moves the page.
 */
function useOpenedAt(
  hash: string,
  heading: RefObject<HTMLHeadingElement | null>,
  loaded: boolean,
) {
  const wanted = useRef(useLocation().hash === hash);
  useEffect(() => {
    const leave = () => {
      wanted.current = false;
    };
    const events = ["pointerdown", "keydown", "wheel"];
    for (const type of events) window.addEventListener(type, leave, true);
    return () => {
      for (const type of events) window.removeEventListener(type, leave, true);
    };
  }, []);
  useEffect(() => {
    if (!loaded || !wanted.current) return;
    wanted.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "start" });
  }, [loaded, heading]);
}

/** The old panels around the diagram, which is made of parts and so stands outside them. */
const OLD = "grid justify-items-start gap-3 px-4 md:px-6 ";

/** One cook session, cooked from what was pinned at Start. Each check is saved as it is made. */
export function CookSession({
  id,
  onOpenRecipe,
  onList,
  onMissing,
  onEnded,
  onClose,
}: {
  id: string;
  /** Leaves for a recipe, to record a missing time for future cooks. */
  onOpenRecipe: (recipeId: string) => void;
  onList: () => void;
  /** There is no such cook session. */
  onMissing: () => void;
  /** It was recorded or dropped, here or on another device. */
  onEnded: () => void;
  onClose: () => void;
}) {
  const cook = useCookSession(id, onMissing);
  const { session: shown, checks, busy, error, message } = cook;
  const { saved, changes, pending, conflict } = checks;
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [engineering, setEngineering] = useState(false);
  const [dropping, setDropping] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // The line to focus once it can be checked again.
  const refocus = useRef("");
  useEffect(() => {
    if (!refocus.current || conflict) return;
    window.document.getElementById(controlId(refocus.current))?.focus();
    refocus.current = "";
  });

  const active = shown?.state === "active";
  const ended = !!shown && !active;
  useEffect(() => {
    if (ended) onEnded();
  }, [ended]); // eslint-disable-line react-hooks/exhaustive-deps
  const wake = useKeepAwake(active);
  useFollowed(id, cook);
  const planned = useRef<HTMLHeadingElement>(null);
  useOpenedAt("#schedule", planned, active);

  const parts = shown ? partsOf(shown) : [];
  const records = shown?.cook_records ?? [];
  const recorded = shown ? recordedIn(shown) : new Set<string>();
  const part = parts.find((p) => p.scope.scope_id === scopeId) ?? parts[0];
  const title =
    shown?.snapshot.meal?.name ??
    shown?.snapshot.dishes.map((dish) => dish.title).join(", ");
  const done = (
    name: string,
    document: { ingredients: Line[]; steps: Line[] },
  ) =>
    (["ingredient", "step"] as const).reduce(
      (sum, kind) =>
        sum +
        document[kind === "step" ? "steps" : "ingredients"].filter((line) =>
          saved.has(keyOf(name, kind, line.id!)),
        ).length,
      0,
    );
  /** A line as the cook reads it, for a change that may belong to another dish. */
  const describe = (key: string) => {
    const [scope, kind, line] = JSON.parse(key) as [string, CheckKind, string];
    const at = parts.find((p) => p.scope.scope_id === scope);
    const text = at?.plan.document[
      kind === "step" ? "steps" : "ingredients"
    ].find((l) => l.id === line)?.text;
    return `${changes[key] ? "Check" : "Uncheck"} “${text}” in ${at?.name}`;
  };

  const scopes = parts.map(({ scope }) => scope);
  const names = Object.fromEntries(
    scopes.map((scope) => [scope.scope_id, partName(scopes, scope)]),
  );
  /** What was recorded so far. After an undo it is no longer so. An old box would restyle it. */
  const history = !shown?.undone && !!records.length && (
    <section
      aria-label="What was recorded"
      className="grid gap-4 px-4 py-5 md:px-6"
    >
      <h2 className="text-xl leading-snug font-bold">What was recorded</h2>
      {records.map(({ id }) => (
        <RecordOf key={id} id={id} names={names} said />
      ))}
    </section>
  );

  return (
    <section aria-label="Cook session">
      <Band
        title={title ? "Cooking " + title : "Cook session"}
        titleRef={heading}
      >
        <div className="flex flex-wrap gap-2">
          <Button onClick={onClose}>Back to recipes</Button>
          <Button onClick={onList}>All cook sessions</Button>
          {active && (
            <Link
              to={finishOf({ id })}
              className={buttonLook({ look: "main" })}
            >
              Finish
            </Link>
          )}
        </div>
      </Band>
      <div className="mx-auto max-w-page pb-5">
        {!active && history}
        <div data-old className={OLD + "pt-5 pb-3"}>
          {error && <p role="alert">{error}</p>}
          {cook.behind && (
            <p role="alert">
              The progress shown may be out of date. {cook.behind}
            </p>
          )}
          {!shown && busy && <p role="status">Loading the cook session…</p>}
          {!shown && !busy && (
            <button type="button" onClick={() => void cook.load()}>
              Load it again
            </button>
          )}
          {message && <p role="status">{message}</p>}
          {shown && part && (
            <>
              <p>
                Started {startedAt(shown.started_at)} by {shown.started_by}. It
                follows the recipes as they were then.
              </p>
              {shown.undone ? (
                <p className="cook-flag">
                  <strong>{shown.undone.undone_by} took this cook back.</strong>{" "}
                  Its stock was put back.{" "}
                  {shown.undone.cook_session_id && (
                    <Link to={finishOf({ id: shown.undone.cook_session_id })}>
                      Go on with it
                    </Link>
                  )}
                </p>
              ) : (
                shown.state === "completed" && (
                  <>
                    <p className="cook-flag">
                      <strong>Recorded.</strong> It cannot be resumed, and its
                      checks can no longer change.
                    </p>
                    {!shown.cook_record_id && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void cook.refresh()}
                      >
                        Load the cook record
                      </button>
                    )}
                  </>
                )
              )}
              {shown.state === "abandoned" && (
                <p className="cook-flag">
                  <strong>Dropped.</strong> It cannot be resumed, and its checks
                  can no longer change.
                  {!!records.length &&
                    " What was recorded stays recorded, with its stock changes. The rest was not recorded."}
                </p>
              )}
              {active && (
                <div role="group" aria-label="While cooking">
                  <button
                    type="button"
                    aria-pressed={wake.requested}
                    disabled={!wake.supported}
                    onClick={wake.toggle}
                  >
                    Keep screen awake
                  </button>
                  {!wake.supported && (
                    <p>
                      This browser cannot keep the screen awake. Timers go on
                      without it.
                    </p>
                  )}
                  <p role="status">{WAKE_TEXT[wake.status]}</p>
                </div>
              )}
              {active && (
                <CookTimers
                  timers={shown.timers}
                  offset={cook.offset}
                  parts={parts}
                  change={cook.changeTimer}
                  start={cook.startTimer}
                  forget={cook.forgetStart}
                />
              )}
            </>
          )}
        </div>
        {active && (
          <CookSchedule
            {...{ cook, session: shown, parts, names, onOpenRecipe }}
            headingRef={planned}
            onGone={() => heading.current?.focus()}
          />
        )}
        <div data-old className={OLD + "py-3"}>
          {shown && part && (
            <>
              {conflict && (
                <section aria-label="Changed on another device">
                  <p role="alert">
                    Another device changed this cook session. Its current checks
                    are shown. Not saved from this device:
                  </p>
                  <ul>
                    {pending.map((key) => (
                      <li key={key}>{describe(key)}</li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      refocus.current = pending[0];
                      checks.apply();
                    }}
                  >
                    Apply my changes again
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      checks.drop();
                      heading.current?.focus();
                    }}
                  >
                    Drop my changes
                  </button>
                </section>
              )}
              {!conflict && !!pending.length && (
                <div className="cook-pending">
                  {checks.saving ? (
                    <p role="status">Saving…</p>
                  ) : (
                    <>
                      <p role="alert">
                        Not saved yet: {pending.map(describe).join("; ")}.{" "}
                        {checks.error}
                      </p>
                      <button type="button" onClick={checks.save}>
                        Save checks again
                      </button>
                    </>
                  )}
                  {!checks.stored && (
                    <p>
                      This tab cannot keep a copy if you leave before it saves.
                    </p>
                  )}
                </div>
              )}
              {parts.length > 1 && (
                <div
                  role="group"
                  aria-label="Dish or batch"
                  className="cook-parts"
                >
                  {parts.map(({ scope, name, plan }) => (
                    <button
                      key={scope.scope_id}
                      type="button"
                      aria-pressed={scope === part.scope}
                      onClick={() => setScopeId(scope.scope_id)}
                    >
                      {name} · {done(scope.scope_id, plan.document)} of{" "}
                      {plan.document.ingredients.length +
                        plan.document.steps.length}{" "}
                      checked
                      {shown.state !== "completed" &&
                        recorded.has(scope.scope_id) &&
                        " · Recorded"}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
        {shown && part && (
          <>
            <section aria-label={part.name}>
              <CookingPart
                key={part.scope.scope_id}
                part={part}
                warnings={shown.snapshot.warnings}
                tooManyPaths={!!shown.snapshot.expansion.problem}
                engineering={engineering}
                head={
                  <>
                    <h3>{part.name}</h3>
                    {active && recorded.has(part.scope.scope_id) && (
                      <p>
                        <strong>Recorded.</strong> You can go on checking it.
                        That changes no stock.
                      </p>
                    )}
                    {part.plan.document.engineering?.complete && (
                      <div
                        role="group"
                        aria-label="Format"
                        className="cook-parts"
                      >
                        <button
                          type="button"
                          aria-pressed={!engineering}
                          onClick={() => setEngineering(false)}
                        >
                          Traditional
                        </button>
                        <button
                          type="button"
                          aria-pressed={engineering}
                          onClick={() => setEngineering(true)}
                        >
                          Engineering
                        </button>
                      </div>
                    )}
                  </>
                }
                check={(kind, line, index) => {
                  const key = keyOf(part.scope.scope_id, kind, line.id!);
                  const waiting = pending.includes(key);
                  const checked =
                    waiting && !conflict ? changes[key] : saved.has(key);
                  if (!active)
                    return (
                      <span>
                        {line.text}
                        {checked && " · Checked"}
                      </span>
                    );
                  return (
                    <label>
                      <input
                        id={controlId(key)}
                        type="checkbox"
                        checked={checked}
                        disabled={busy || conflict}
                        onChange={(e) => checks.check(key, e.target.checked)}
                      />
                      <span>
                        <span className="visually-hidden">
                          {kind === "step" ? "Step" : "Ingredient"} {index + 1}{" "}
                          of {part.name}:{" "}
                        </span>
                        {line.text}
                        {waiting &&
                          (conflict
                            ? ` · Your change is not saved: ${changes[key] ? "check" : "uncheck"}`
                            : " · Not saved yet")}
                      </span>
                    </label>
                  );
                }}
              />
            </section>
            {active && (
              <div data-old className={OLD + "pt-3"}>
                <button
                  type="button"
                  disabled={busy || checks.saving || !!pending.length}
                  onClick={() => void cook.refresh()}
                >
                  Refresh progress
                </button>
                <Button
                  look="danger"
                  disabled={busy || checks.saving}
                  onClick={() => setDropping(true)}
                >
                  Drop this cook
                </Button>
              </div>
            )}
            {active && history}
          </>
        )}
      </div>
      <DropCook
        name={title ?? "this cook"}
        recorded={!!records.length}
        open={dropping}
        onClose={() => setDropping(false)}
        onDrop={() => cook.abandon(() => undefined)}
        // The button that asked is gone with the cook.
        returnTo={() => (active ? null : heading.current)}
      />
    </section>
  );
}
