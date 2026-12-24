import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Line } from "./api";
import { CookingPart } from "./CookingPart";
import { keyOf, partsOf, startedAt, type CheckKind } from "./cookSessionApi";
import { CookTimers } from "./CookTimers";
import { MealCompletion } from "./MealCompletion";
import { MealRecord } from "./MealRecord";
import { SessionSchedule } from "./Timeline";
import { recordedIn, useCookSession } from "./useCookSession";
import { usePanelRequest } from "./usePanelRequest";
import { useWakeLock } from "./useWakeLock";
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

/** One cook session, cooked from what was pinned at Start. Each check is saved as it is made. */
export function CookSession({
  id,
  keepAwake,
  onKeepAwake,
  onOpenRecipe,
  onList,
  onMissing,
  onEnded,
  onClose,
}: {
  id: string;
  /** Whether cooking in this tab keeps the screen awake. False after a denial or a loss. */
  keepAwake: boolean;
  onKeepAwake: (keep: boolean) => void;
  /** Leaves for a recipe, to record a missing time for future cooks. */
  onOpenRecipe: (recipeId: string) => void;
  onList: () => void;
  /** There is no such cook session. */
  onMissing: () => void;
  /** It was recorded or abandoned, here or on another device. */
  onEnded: () => void;
  onClose: () => void;
}) {
  const cook = useCookSession(id, onMissing);
  const { session: shown, checks, busy, error, message } = cook;
  const { saved, changes, pending, conflict } = checks;
  const pause = usePanelRequest();
  const mode = usePanelRequest();
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [engineering, setEngineering] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // Asking about abandoning, or not, replaces the button that had focus.
  const abandoning = useRef<HTMLElement | null>(null);
  const ask = (asking: boolean) => {
    flushSync(() => setConfirming(asking));
    abandoning.current?.focus();
  };
  // The line to focus once it can be checked again.
  const refocus = useRef("");
  useEffect(() => {
    if (!refocus.current || conflict) return;
    window.document.getElementById(controlId(refocus.current))?.focus();
    refocus.current = "";
  });

  // Whatever went wrong was about the pause as it was.
  const { setError: setPauseError } = pause;
  useEffect(() => {
    setPauseError("");
  }, [shown?.paused_at, setPauseError]);
  const { setError: setModeError } = mode;
  useEffect(() => {
    setModeError("");
  }, [shown?.guidance, setModeError]);

  const active = shown?.state === "active";
  const ended = !!shown && !active;
  useEffect(() => {
    if (ended) onEnded();
  }, [ended]); // eslint-disable-line react-hooks/exhaustive-deps
  const guided = shown?.guidance === "guided";
  const wake = useWakeLock();
  const { supported, status, request, withdraw } = wake;
  useEffect(() => {
    if (!active) return;
    if (keepAwake && supported) request();
    return withdraw;
    // Only opening it asks. Afterwards the button decides.
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (status === "denied" || status === "lost") onKeepAwake(false);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps

  const parts = shown ? partsOf(shown) : [];
  const records = shown?.cook_records ?? [];
  const recorded = shown ? recordedIn(shown) : new Set<string>();
  const part = parts.find((p) => p.scope.scope_id === scopeId) ?? parts[0];
  const names = Object.fromEntries(
    parts.map((p) => [p.scope.scope_id, p.name]),
  );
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

  // Below the guidance while anyone still cooks.
  const history = records.map(({ id: made }, index) => (
    <MealRecord
      key={made}
      id={made}
      saved={cook.records[made]}
      names={names}
      title={
        records.length > 1
          ? `Cook record ${index + 1} of ${records.length}`
          : undefined
      }
    />
  ));

  return (
    <section aria-label="Cook session" className="cook-session">
      <h2 ref={heading} tabIndex={-1}>
        {title ? "Cooking " + title : "Cook session"}
      </h2>
      <button type="button" onClick={onList}>
        All cook sessions
      </button>
      <button type="button" onClick={onClose}>
        Back to recipes
      </button>
      {error && <p role="alert">{error}</p>}
      {cook.behind && (
        <p role="alert">The progress shown may be out of date. {cook.behind}</p>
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
          {shown.state === "completed" && (
            <>
              <p className="cook-flag">
                <strong>Recorded.</strong> It cannot be resumed, and its checks
                can no longer change.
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
          )}
          {shown.state === "abandoned" && (
            <p className="cook-flag">
              <strong>Abandoned.</strong> It cannot be resumed, and its checks
              can no longer change.
              {!!records.length &&
                " What was recorded stays recorded, with its stock changes. The rest was not recorded."}
            </p>
          )}
          {!active && history}
          {active && (
            <div role="group" aria-label="While cooking">
              {shown.paused_at && (
                <p className="cook-flag">
                  <strong>Cooking is paused</strong> since{" "}
                  {startedAt(shown.paused_at)}. This does not pause timers.
                </p>
              )}
              <button
                type="button"
                aria-disabled={pause.busy}
                onClick={() =>
                  void pause.run(() => cook.setPaused(!shown.paused_at))
                }
              >
                {shown.paused_at ? "Resume cooking" : "Pause cooking"}
              </button>
              {pause.busy && <p role="status">Sending…</p>}
              {pause.error && <p role="alert">{pause.error}</p>}
              <button
                type="button"
                aria-pressed={guided}
                aria-disabled={mode.busy}
                onClick={() =>
                  void mode.run(() =>
                    cook.setGuidance(guided ? "self_paced" : "guided"),
                  )
                }
              >
                Guided cooking
              </button>
              <p>
                {guided
                  ? "Guided cooking is on. Mark each task of the schedule as you start and finish it, and the rest is planned again."
                  : "Guided cooking is off. You cook at your own pace. Turn it on to mark the tasks of the schedule."}
              </p>
              {mode.busy && <p role="status">Switching…</p>}
              {mode.error && <p role="alert">{mode.error}</p>}
              <button
                type="button"
                aria-pressed={wake.requested}
                disabled={!wake.supported}
                onClick={() => {
                  onKeepAwake(!wake.requested);
                  if (wake.requested) withdraw();
                  else request();
                }}
              >
                Keep screen awake
              </button>
              {!wake.supported && (
                <p>
                  This browser cannot keep the screen awake. Timers go on
                  without it.
                </p>
              )}
              <p role="status">{WAKE_TEXT[status]}</p>
            </div>
          )}
          {active && (
            <CookTimers
              timers={shown.timers}
              offset={cook.offset}
              parts={parts}
              change={cook.changeTimer}
              start={cook.startTimer}
              confirm={cook.confirmStart}
            />
          )}
          {active && (
            <SessionSchedule
              schedule={shown.schedule}
              behind={cook.scheduleBehind}
              parts={parts}
              recorded={recorded}
              guidance={shown.guidance}
              paused={!!shown.paused_at}
              offset={cook.offset}
              progress={shown.task_progress}
              changeTask={cook.changeTask}
              save={cook.saveSchedule}
              onReload={() => void cook.refresh()}
              onOpenRecipe={onOpenRecipe}
            />
          )}
          {conflict && (
            <section aria-label="Changed on another device">
              <p role="alert">
                Another device changed this cook session. Its current checks are
                shown. Not saved from this device:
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
                <p>This tab cannot keep a copy if you leave before it saves.</p>
              )}
            </div>
          )}
          {parts.length > 1 && (
            <div role="group" aria-label="Dish or batch" className="cook-parts">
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
          <section aria-label={part.name}>
            <h3>{part.name}</h3>
            {active && recorded.has(part.scope.scope_id) && (
              <p>
                <strong>Recorded.</strong> You can go on checking it. That
                changes no stock.
              </p>
            )}
            {part.plan.document.engineering?.complete && (
              <div role="group" aria-label="Format" className="cook-parts">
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
            <CookingPart
              key={part.scope.scope_id}
              part={part}
              warnings={shown.snapshot.warnings}
              tooManyPaths={!!shown.snapshot.expansion.problem}
              engineering={engineering}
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
                        {kind === "step" ? "Step" : "Ingredient"} {index + 1} of{" "}
                        {part.name}:{" "}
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
            <>
              <button
                type="button"
                disabled={busy || checks.saving || !!pending.length}
                onClick={() => void cook.refresh()}
              >
                Refresh progress
              </button>
              {history}
              <MealCompletion
                cook={cook}
                names={names}
                blocked={
                  pending.length
                    ? "A check is not saved yet. Save it or drop it before you record anything."
                    : ""
                }
                onRecorded={() => heading.current?.focus()}
              />
              {confirming ? (
                <div
                  ref={(node) => void (abandoning.current = node)}
                  tabIndex={-1}
                  role="group"
                  aria-label="Abandon this cook session?"
                >
                  <p>
                    Abandon this cook session? It cannot be resumed.{" "}
                    {records.length
                      ? "What you recorded stays recorded, with its stock changes. Nothing else is taken from stock or recorded."
                      : "Nothing is taken from stock and no cook is recorded."}
                  </p>
                  <button
                    type="button"
                    disabled={busy || checks.saving}
                    onClick={() =>
                      void cook.abandon(() => {
                        setConfirming(false);
                        heading.current?.focus();
                      })
                    }
                  >
                    Confirm abandon
                  </button>
                  <button type="button" onClick={() => ask(false)}>
                    Keep cooking
                  </button>
                </div>
              ) : (
                <button
                  ref={(node) => void (abandoning.current = node)}
                  type="button"
                  onClick={() => ask(true)}
                >
                  Abandon cook session
                </button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
