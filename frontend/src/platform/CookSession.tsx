import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Line } from "./api";
import { CookingPart } from "./CookingPart";
import {
  partsOf,
  startedAt,
  type Checked,
  type CheckKind,
  type Progress,
  type StoredCookSession,
} from "./cookSessionApi";
import { usePanelRequest, whyRefused } from "./usePanelRequest";
import { useRecoverableDraft } from "./useRecoverableDraft";
import "./CookSession.css";

/** The checks this device wants to change, by line. */
type Changes = Record<string, boolean>;

const keyOf = (scope: string, kind: CheckKind, line: string) =>
  JSON.stringify([scope, kind, line]);
const keysOf = (checks: Checked[]) =>
  new Set(checks.map((c) => keyOf(c.scope_id, c.kind, c.line_id)));
const controlId = (key: string) => "cook-check-" + encodeURIComponent(key);

/** One cook session, cooked from what was pinned at Start. Each check is saved as it is made. */
export function CookSession({
  id,
  onList,
  onClose,
}: {
  id: string;
  onList: () => void;
  onClose: () => void;
}) {
  const url = "/cook-sessions/" + encodeURIComponent(id);
  const { read, write, run, busy, error } = usePanelRequest();
  // Apart from `run`, so a line can be checked while an earlier check is on its way.
  const saver = usePanelRequest();
  const draft = useRecoverableDraft<StoredCookSession, Changes>({
    scope: () => "cook-session:" + id,
    revision: (saved) => String(saved.version),
    value: () => ({}),
    prepare: (changes) => changes,
    adopt: (changes, sent) =>
      Object.fromEntries(
        Object.entries(changes).filter(([key, want]) => sent[key] !== want),
      ),
    merge: (changes) => changes,
    send: async ({ id: operation_id, revision, value }, saved) => {
      const progress = await saver.write<Progress>(url, "PATCH", {
        operation_id,
        version: Number(revision),
        checks: Object.entries(value).map(([key, checked]) => {
          const [scope_id, kind, line_id] = JSON.parse(key) as string[];
          return { scope_id, kind, line_id, checked };
        }),
      });
      return progress && { ...saved, ...progress };
    },
  });
  const { record, latest } = draft;
  const changes = draft.value ?? {};
  // What the server has, which is newer than the edits after a conflict.
  const shown = latest ?? record;
  const saved = keysOf(shown?.checks ?? []);
  // An unconfirmed save may have arrived, so even a line set back is not settled.
  const pending = Object.keys(changes).filter(
    (key) => draft.unconfirmed || saved.has(key) !== changes[key],
  );
  const [message, setMessage] = useState("");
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
    if (!refocus.current || latest) return;
    window.document.getElementById(controlId(refocus.current))?.focus();
    refocus.current = "";
  });

  /** What the server says about a refused change. Anything else is shown as it is. */
  async function settle(e: unknown, session: StoredCookSession) {
    const why = whyRefused(e);
    if (why?.code === "cook_session_changed") {
      draft.review({
        ...session,
        version: why.version!,
        checks: why.checks ?? [],
      });
      return why.code;
    }
    if (why?.code !== "already_closed") throw e;
    draft.start({ ...session, state: "abandoned" });
    setMessage(
      "This cook session was already abandoned. Your last change was not saved.",
    );
    const now = await read<StoredCookSession>(url);
    if (now) draft.start(now);
    return why.code;
  }
  const load = () =>
    run(async () => {
      const found = await read<StoredCookSession>(url);
      if (!found) return;
      if (found.state !== "active") draft.start(found);
      // Only this tab's own check came between, so there is nothing to compare.
      else if (await draft.open(found)) draft.keep();
    });
  useEffect(() => {
    void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Another device already made the same change, so there is nothing to choose.
  const settled = !!latest && !pending.length;
  useEffect(() => {
    if (settled) draft.start(latest!);
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Sends every check made here, and returns the cook session they leave. */
  async function flush() {
    for (;;) {
      const outcome = await draft.save();
      if (!outcome?.edited) return outcome?.saved ?? null;
      // A line checked while another was on its way is sent straight after it.
      draft.keep();
    }
  }
  const save = () =>
    saver.run(async () => {
      setMessage("");
      try {
        await flush();
      } catch (e) {
        await settle(e, record!);
      }
    });
  function check(key: string, checked: boolean) {
    const next = { ...changes, [key]: checked };
    // Undone before anything was sent.
    if (!draft.unconfirmed && saved.has(key) === checked) delete next[key];
    draft.change(next);
    if (draft.unconfirmed || Object.keys(next).length) void save();
  }
  function apply() {
    refocus.current = pending[0];
    draft.keep();
    void save();
  }
  const abandon = () =>
    run(async () => {
      setMessage("");
      try {
        // A check with no answer may have been saved, which moves the version.
        const session = draft.unconfirmed && !latest ? await flush() : shown;
        if (!session) return;
        const closed = await write<Progress>(url + "/abandon", "POST", {
          version: session.version,
        });
        if (!closed) return;
        draft.start({ ...session, ...closed });
        setMessage("Cook session abandoned. Nothing was taken from stock.");
      } catch (e) {
        if ((await settle(e, shown!)) === "cook_session_changed")
          setMessage(
            "Another device changed the checks, so it was not abandoned. Abandon it again if you still want to.",
          );
      }
      setConfirming(false);
      heading.current?.focus();
    });
  const refresh = () =>
    run(async () => {
      setMessage("");
      const now = await read<StoredCookSession>(url);
      if (!now) return;
      draft.start(now);
      setMessage("Progress is up to date.");
    });

  const parts = shown ? partsOf(shown) : [];
  const part = parts.find((p) => p.scope.scope_id === scopeId) ?? parts[0];
  const active = shown?.state === "active";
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
      {!shown && busy && <p role="status">Loading the cook session…</p>}
      {!shown && !busy && (
        <button type="button" onClick={() => void load()}>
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
          {!active && (
            <p className="cook-flag">
              <strong>Abandoned.</strong> It cannot be resumed, and its checks
              can no longer change.
            </p>
          )}
          {!!latest && !!pending.length && (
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
              <button type="button" disabled={busy} onClick={apply}>
                Apply my changes again
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  draft.start(latest);
                  heading.current?.focus();
                }}
              >
                Drop my changes
              </button>
            </section>
          )}
          {!latest && !!pending.length && (
            <div className="cook-pending">
              {saver.busy ? (
                <p role="status">Saving…</p>
              ) : (
                <>
                  <p role="alert">
                    Not saved yet: {pending.map(describe).join("; ")}.{" "}
                    {saver.error}
                  </p>
                  <button type="button" onClick={() => void save()}>
                    Save checks again
                  </button>
                </>
              )}
              {!draft.stored && (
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
                </button>
              ))}
            </div>
          )}
          <section aria-label={part.name}>
            <h3>{part.name}</h3>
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
                  waiting && !latest ? changes[key] : saved.has(key);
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
                      disabled={busy || !!latest}
                      onChange={(e) => check(key, e.target.checked)}
                    />
                    <span>
                      <span className="visually-hidden">
                        {kind === "step" ? "Step" : "Ingredient"} {index + 1} of{" "}
                        {part.name}:{" "}
                      </span>
                      {line.text}
                      {waiting &&
                        (latest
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
                disabled={busy || saver.busy || !!pending.length}
                onClick={() => void refresh()}
              >
                Refresh progress
              </button>
              {confirming ? (
                <div
                  ref={(node) => void (abandoning.current = node)}
                  tabIndex={-1}
                  role="group"
                  aria-label="Abandon this cook session?"
                >
                  <p>
                    Abandon this cook session? It cannot be resumed. Nothing is
                    taken from stock and no cook is recorded.
                  </p>
                  <button
                    type="button"
                    disabled={busy || saver.busy}
                    onClick={() => void abandon()}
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
