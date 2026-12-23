import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { Part, ScopedAction, Timer } from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import { NoAnswer, type NewTimer, type TimerAction } from "./useCookSession";
import { usePanelRequest } from "./usePanelRequest";
import { useTurned } from "./useTurned";
import "./CookTimers.css";

const WEEK = 7 * 24 * 60 * 60;

/** 7:00, or 1:07:00 from an hour on. */
export function clockTime(seconds: number) {
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours
    ? `${hours}:${two(minutes)}:${two(seconds % 60)}`
    : `${minutes}:${two(seconds % 60)}`;
}
/** 1 hour 2 minutes, leaving out what is zero. */
export function inWords(seconds: number) {
  const count = (value: number, unit: string) =>
    value ? [`${value} ${unit}${value === 1 ? "" : "s"}`] : [];
  const found = [
    ...count(Math.floor(seconds / 3600), "hour"),
    ...count(Math.floor((seconds % 3600) / 60), "minute"),
    ...count(seconds % 60, "second"),
  ];
  return found.join(" ") || "0 seconds";
}

/**
 * Every action a timer can be linked to, with the dish or batch it is in. Actions of one
 * recipe can share a label, so those are numbered.
 */
const actionsOf = (parts: Part[]) =>
  parts.flatMap(({ scope, name, plan }) => {
    const actions = plan.document.engineering?.actions ?? [];
    return actions.map(({ id, label }) => {
      const alike = actions.filter((a) => a.label === label);
      const place = alike.findIndex((a) => a.id === id) + 1;
      const which = alike.length > 1 ? ` (${place} of ${alike.length})` : "";
      return {
        action: { scope_id: scope.scope_id, action_id: id } as ScopedAction,
        name: `${label}${which} in ${name}`,
      };
    });
  });

type Change = (timer: Timer, action: TimerAction) => Promise<void>;

function TimerRow({
  timer,
  linked,
  now,
  change,
  onGone,
}: {
  timer: Timer;
  /** The action it is for, with its dish or batch. */
  linked: string | undefined;
  /** The server's clock, in milliseconds. */
  now: number;
  change: Change;
  /** It left the screen while one of its buttons had focus. */
  onGone: () => void;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  const row = useRef<HTMLLIElement>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const node = row.current;
    return () => {
      if (node?.contains(document.activeElement)) gone.current();
    };
  }, []);
  // Cancel goes when the timer finishes. Acknowledge must not take a press meant for it.
  const cancel = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node && cancel.current === document.activeElement)
      row.current?.focus();
    cancel.current = node;
  }, []);
  // What went wrong was about the timer as it was.
  useEffect(() => {
    setError("");
  }, [timer.state, timer.deadline_at, setError]);

  const name = linked ? `${timer.label}, ${linked}` : timer.label;
  const left =
    timer.deadline_at === null
      ? timer.remaining_seconds!
      : Math.ceil((Date.parse(timer.deadline_at) - now) / 1000);
  const overdue = timer.state === "running" && left <= 0;
  const justTurned = useTurned(overdue ? "acknowledge" : "count");
  function act(action: TimerAction) {
    // Meant for Pause, which this button was until the timer finished. The cook may not have seen that yet.
    if (action === "acknowledge" && justTurned()) return;
    void run(() => change(timer, action));
  }
  const button = (action: TimerAction, text: string) => (
    <button
      type="button"
      ref={action === "cancel" ? cancelRef : undefined}
      // Disabling it would drop keyboard focus. A second press does nothing meanwhile.
      aria-disabled={busy}
      onClick={() => act(action)}
    >
      {text}
      <span className="visually-hidden"> {name}</span>
    </button>
  );
  return (
    <li
      ref={row}
      tabIndex={-1}
      className={overdue ? "cook-timer overdue" : "cook-timer"}
    >
      <p>
        <strong>{timer.label}</strong>
        {linked && " · " + linked}
      </p>
      {overdue && (
        <p role="alert" className="visually-hidden">
          Timer finished: {name}
        </p>
      )}
      <p className="cook-timer-time">
        {timer.state === "paused"
          ? `Paused with ${clockTime(left)} left`
          : overdue
            ? `Finished · ${inWords(-left)} overdue`
            : `${clockTime(left)} left`}
      </p>
      {/* One button that changes, so it keeps the focus. */}
      {overdue
        ? button("acknowledge", "Acknowledge")
        : timer.state === "paused"
          ? button("resume", "Resume")
          : button("pause", "Pause")}
      {!overdue && button("cancel", "Cancel")}
      {busy && <p role="status">Sending…</p>}
      {error && <p role="alert">{error}</p>}
    </li>
  );
}

function StartTimer({
  parts,
  timers,
  start,
  confirm,
}: {
  parts: Part[];
  timers: Timer[];
  start: (timer: NewTimer) => Promise<boolean>;
  confirm: (timer: NewTimer) => Promise<boolean>;
}) {
  const { run, busy, error } = usePanelRequest();
  const [label, setLabel] = useState("");
  const [minutes, setMinutes] = useState("");
  const [seconds, setSeconds] = useState("");
  const [linked, setLinked] = useState("");
  const [invalid, setInvalid] = useState(false);
  const labelInput = useRef<HTMLInputElement>(null);
  // The start with no answer yet, and the timers there were before it.
  const sent = useRef<{ timer: NewTimer; before: string[] } | null>(null);
  const actions = actionsOf(parts);
  const whole = (text: string) => (/^\d*$/.test(text) ? Number(text) : NaN);
  const typed: NewTimer = {
    label: label.trim(),
    duration_seconds: whole(minutes) * 60 + whole(seconds),
    action: linked ? (JSON.parse(linked) as ScopedAction) : null,
  };
  const latest = useRef(typed);
  latest.current = typed;
  /** Empties the form once its timer did start, unless it holds another one by now. */
  const settle = (timer: NewTimer, request: typeof start) =>
    run(async () => {
      try {
        if ((await request(timer)) && sameValue(latest.current, timer)) {
          setLabel("");
          setMinutes("");
          setSeconds("");
          setLinked("");
        }
        sent.current = null;
      } catch (e) {
        if (!(e instanceof NoAnswer)) sent.current = null;
        throw e;
      }
    });
  // Its reply was lost, but there is now a timer like it. Another device may have started that.
  useEffect(() => {
    if (busy || !sent.current) return;
    const { timer, before } = sent.current;
    const found = timers.some(
      (t) =>
        !before.includes(t.id) &&
        sameValue(
          [t.label, t.duration_seconds, t.action],
          [timer.label, timer.duration_seconds, timer.action],
        ),
    );
    if (!found) return;
    sent.current.before = timers.map((t) => t.id);
    void settle(timer, confirm);
  }); // Reads only what changed since the start, and does nothing without one.

  function submit(event: FormEvent) {
    event.preventDefault();
    const valid =
      !!typed.label &&
      typed.duration_seconds >= 1 &&
      typed.duration_seconds <= WEEK;
    setInvalid(!valid);
    if (!valid || busy) return;
    // The first one of an unanswered start stays, so a timer it made still counts as new.
    if (!sameValue(sent.current?.timer, typed))
      sent.current = { timer: typed, before: timers.map((t) => t.id) };
    void settle(typed, async (timer) => {
      const started = await start(timer);
      if (started) labelInput.current?.focus();
      return started;
    });
  }
  return (
    <form onSubmit={submit} noValidate>
      <label>
        Timer name
        <input
          ref={labelInput}
          value={label}
          maxLength={100}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <div className="cook-timer-length">
        <label>
          Minutes
          <input
            inputMode="numeric"
            value={minutes}
            onChange={(e) => setMinutes(e.target.value.trim())}
          />
        </label>
        <label>
          Seconds
          <input
            inputMode="numeric"
            value={seconds}
            onChange={(e) => setSeconds(e.target.value.trim())}
          />
        </label>
      </div>
      {!!actions.length && (
        <label>
          Step (optional)
          <select value={linked} onChange={(e) => setLinked(e.target.value)}>
            <option value="">No step</option>
            {actions.map(({ action, name }) => {
              const value = JSON.stringify(action);
              return (
                <option key={value} value={value}>
                  {name}
                </option>
              );
            })}
          </select>
        </label>
      )}
      <button type="submit" aria-disabled={busy}>
        Start timer
      </button>
      {busy && <p role="status">Starting the timer…</p>}
      {invalid && (
        <p role="alert">
          Name the timer and give it whole minutes or seconds, up to 7 days.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

/**
 * Every timer that has not ended, counted down on this device from the server's clock.
 * It sends nothing by itself, and a finished timer stays until someone acknowledges it.
 */
export function CookTimers({
  timers,
  offset,
  parts,
  change,
  start,
  confirm,
}: {
  timers: Timer[];
  /** What to add to this device's clock to get the server's, in milliseconds. */
  offset: number;
  parts: Part[];
  change: Change;
  start: (timer: NewTimer) => Promise<boolean>;
  confirm: (timer: NewTimer) => Promise<boolean>;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [, tick] = useState(0);
  const counting = timers.some((timer) => timer.state === "running");
  useEffect(() => {
    if (!counting) return;
    const every = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(every);
  }, [counting]);
  const names = new Map(
    actionsOf(parts).map(({ action, name }) => [JSON.stringify(action), name]),
  );
  return (
    <section aria-label="Timers">
      <h3 ref={heading} tabIndex={-1}>
        Timers
      </h3>
      {!timers.length && <p>No timers.</p>}
      <ul className="cook-timers">
        {timers.map((timer) => (
          <TimerRow
            key={timer.id}
            timer={timer}
            linked={
              timer.action
                ? (names.get(
                    JSON.stringify({
                      scope_id: timer.action.scope_id,
                      action_id: timer.action.action_id,
                    }),
                  ) ?? "a step")
                : undefined
            }
            now={Date.now() + offset}
            change={change}
            onGone={() => heading.current?.focus()}
          />
        ))}
      </ul>
      <details>
        <summary>Start a timer</summary>
        <StartTimer
          parts={parts}
          timers={timers}
          start={start}
          confirm={confirm}
        />
      </details>
    </section>
  );
}
