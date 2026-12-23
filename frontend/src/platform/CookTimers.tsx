import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { Part, ScopedAction, Timer } from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import type { NewTimer, TimerAction } from "./useCookSession";
import { usePanelRequest } from "./usePanelRequest";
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

/** Every action a timer can be linked to, with the dish or batch it is in. */
const actionsOf = (parts: Part[]) =>
  parts.flatMap(({ scope, name, plan }) =>
    (plan.document.engineering?.actions ?? []).map(({ id, label }) => ({
      action: { scope_id: scope.scope_id, action_id: id } as ScopedAction,
      name: `${label} in ${name}`,
    })),
  );

type Change = (timer: Timer, action: TimerAction) => Promise<boolean>;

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
  const act = (action: TimerAction) =>
    void run(async () => void (await change(timer, action)));
  const button = (action: TimerAction, text: string) => (
    <button
      type="button"
      // Disabling it would drop keyboard focus. A second press does nothing meanwhile.
      aria-disabled={busy}
      onClick={() => act(action)}
    >
      {text}
      <span className="visually-hidden"> {name}</span>
    </button>
  );
  return (
    <li ref={row} className={overdue ? "cook-timer overdue" : "cook-timer"}>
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
      {error && (
        <p role="alert">
          Not confirmed, so this shows the timer as it was. {error} Press the
          button again.
        </p>
      )}
    </li>
  );
}

function StartTimer({
  parts,
  timers,
  start,
  forget,
}: {
  parts: Part[];
  timers: Timer[];
  start: (timer: NewTimer) => Promise<boolean>;
  forget: (timer: NewTimer) => void;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  const [label, setLabel] = useState("");
  const [minutes, setMinutes] = useState("");
  const [seconds, setSeconds] = useState("");
  const [linked, setLinked] = useState("");
  const [invalid, setInvalid] = useState(false);
  const labelInput = useRef<HTMLInputElement>(null);
  // The start with no answer yet, and the timers there were before it.
  const sent = useRef<{ timer: NewTimer; before: string[] } | null>(null);
  const actions = actionsOf(parts);

  function clear() {
    sent.current = null;
    setLabel("");
    setMinutes("");
    setSeconds("");
    setLinked("");
  }
  // Its reply was lost, but another one shows that it did start.
  useEffect(() => {
    if (busy || !sent.current) return;
    const { timer, before } = sent.current;
    const { label, duration_seconds, action } = timer;
    const started = timers.some(
      (t) =>
        !before.includes(t.id) &&
        sameValue(
          [t.label, t.duration_seconds, t.action],
          [label, duration_seconds, action],
        ),
    );
    if (!started) return;
    forget(timer);
    clear();
    setError("");
  }, [timers, busy, forget, setError]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const whole = (text: string) => (/^\d*$/.test(text) ? Number(text) : NaN);
    const duration_seconds = whole(minutes) * 60 + whole(seconds);
    const valid =
      !!label.trim() && duration_seconds >= 1 && duration_seconds <= WEEK;
    setInvalid(!valid);
    if (!valid) return;
    const timer: NewTimer = {
      label: label.trim(),
      duration_seconds,
      action: linked ? (JSON.parse(linked) as ScopedAction) : null,
    };
    void run(async () => {
      if (!sent.current || !sameValue(sent.current.timer, timer))
        sent.current = { timer, before: timers.map((t) => t.id) };
      if (!(await start(timer))) return;
      clear();
      labelInput.current?.focus();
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
            {actions.map(({ action, name }) => (
              <option key={name} value={JSON.stringify(action)}>
                {name}
              </option>
            ))}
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
      {error && (
        <p role="alert">
          Not confirmed, so it may not be running. {error} Press Start timer
          again.
        </p>
      )}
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
  forget,
}: {
  timers: Timer[];
  /** What to add to this device's clock to get the server's, in milliseconds. */
  offset: number;
  parts: Part[];
  change: Change;
  start: (timer: NewTimer) => Promise<boolean>;
  forget: (timer: NewTimer) => void;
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
          forget={forget}
        />
      </details>
    </section>
  );
}
