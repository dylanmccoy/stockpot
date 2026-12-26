import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import type { Part, ScopedAction, Timer } from "./cookSessionApi";
import { agoInWords, clockTime } from "./cooking/time";
import { sameValue } from "./draftMerge";
import { Button } from "./parts/Button";
import { Input, Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem, Section } from "./parts/Section";
import { NoAnswer, type NewTimer, type TimerAction } from "./useCookSession";
import { useFocusLost } from "./useFocusLost";
import { focusInPlace } from "./steadyPage";
import { usePanelRequest } from "./usePanelRequest";
import { useTurned } from "./useTurned";

const WEEK = 7 * 24 * 60 * 60;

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
  const row = useFocusLost<HTMLLIElement>(onGone);
  // Cancel goes when the timer finishes. Stop must not take a press meant for it.
  const cancel = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node && cancel.current === document.activeElement)
        focusInPlace(row.current);
      cancel.current = node;
    },
    [row],
  );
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
    <Button
      look={action === "acknowledge" ? "main" : "plain"}
      ref={action === "cancel" ? cancelRef : undefined}
      // Disabling it would drop keyboard focus. A second press does nothing meanwhile.
      aria-disabled={busy}
      onClick={() => act(action)}
    >
      <span>
        {text}
        <span className="sr-only"> {name}</span>
      </span>
    </Button>
  );
  return (
    <li
      ref={row}
      tabIndex={-1}
      className={
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border px-3 py-2 " +
        (overdue ? "border-ink bg-notice" : "border-line")
      }
    >
      <div className="min-w-0 grow basis-40 leading-snug wrap-anywhere">
        <p className="font-bold">
          {timer.label}
          {overdue && " is done"}
        </p>
        {linked && <p className="text-sm">{linked}</p>}
        <p className="flex flex-wrap items-baseline gap-x-3">
          <span className={overdue ? "" : "text-xl font-bold tabular-nums"}>
            {overdue ? agoInWords(-left) : clockTime(Math.max(0, left))}
            {timer.state === "paused" && " · paused"}
          </span>
          <span role="status" className="text-sm">
            {busy && "Sending…"}
          </span>
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {/* One button that changes, so it keeps the focus. */}
        {overdue
          ? button("acknowledge", "Stop")
          : timer.state === "paused"
            ? button("resume", "Resume")
            : button("pause", "Pause")}
        {!overdue && button("cancel", "Cancel this timer")}
      </div>
      {error && (
        <div className="basis-full">
          <Problem>{error}</Problem>
        </div>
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
  const whole = (text: string) => (/^\d*$/.test(text) ? Number(text) : NaN);
  const typed: NewTimer = {
    label: label.trim(),
    duration_seconds: whole(minutes) * 60 + whole(seconds),
    action: linked ? (JSON.parse(linked) as ScopedAction) : null,
  };
  const latest = useRef(typed);
  latest.current = typed;
  /** Empties the form once its timer did start, unless it holds another one by now. */
  const empty = (timer: NewTimer) => {
    if (!sameValue(latest.current, timer)) return;
    setLabel("");
    setMinutes("");
    setSeconds("");
    setLinked("");
  };
  const settle = (timer: NewTimer) =>
    run(async () => {
      try {
        if (await start(timer)) {
          empty(timer);
          // The cook may be somewhere else by the time the answer comes.
          const { activeElement, body } = document;
          const form = labelInput.current?.form;
          if (activeElement === body || form?.contains(activeElement))
            focusInPlace(labelInput.current);
        }
        sent.current = null;
      } catch (e) {
        if (!(e instanceof NoAnswer)) sent.current = null;
        throw e;
      }
    });
  // Its reply was lost, but there is now a timer like it, from here or from another device.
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
    sent.current = null;
    forget(timer);
    empty(timer);
    setError("");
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
    void settle(typed);
  }
  return (
    <form
      onSubmit={submit}
      noValidate
      className="grid max-w-text justify-items-start gap-3"
    >
      <Input
        label="Timer name"
        ref={labelInput}
        value={label}
        maxLength={100}
        onChange={(e) => setLabel(e.target.value)}
        className="w-full"
      />
      <div className="grid w-full grid-cols-2 gap-3">
        <Input
          label="Minutes"
          inputMode="numeric"
          value={minutes}
          onChange={(e) => setMinutes(e.target.value.trim())}
        />
        <Input
          label="Seconds"
          inputMode="numeric"
          value={seconds}
          onChange={(e) => setSeconds(e.target.value.trim())}
        />
      </div>
      {!!actions.length && (
        <Select
          label="Step (optional)"
          value={linked}
          onChange={(e) => setLinked(e.target.value)}
          className="w-full"
        >
          <option value="">No step</option>
          {actions.map(({ action, name }) => {
            const value = JSON.stringify(action);
            return (
              <option key={value} value={value}>
                {name}
              </option>
            );
          })}
        </Select>
      )}
      <Button type="submit" look="main" busy={busy && "Starting the timer…"}>
        Start timer
      </Button>
      {invalid && (
        <Problem>
          Name the timer and give it whole minutes or seconds, up to 7 days.
        </Problem>
      )}
      {error && <Problem>{error}</Problem>}
    </form>
  );
}

/**
 * Every timer that has not ended, counted down on this device from the server's clock.
 * It sends nothing by itself, and a finished timer stays until someone stops it. The bar at the
 * bottom of the screen says aloud that one ended, so this does not say it again.
 */
export function CookTimers({
  timers,
  offset,
  parts,
  change,
  start,
  forget,
  said,
  children,
}: {
  timers: Timer[];
  /** What to add to this device's clock to get the server's, in milliseconds. */
  offset: number;
  parts: Part[];
  change: Change;
  start: (timer: NewTimer) => Promise<boolean>;
  forget: (timer: NewTimer) => void;
  /** What the last change came to, if that is worth saying. */
  said?: string;
  /** What else belongs to the timers, such as keeping the screen awake. */
  children?: ReactNode;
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
    <Section title="Timers" headingRef={heading}>
      {timers.length ? (
        <ul className="grid w-full gap-2">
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
                    ) ?? "A step")
                  : undefined
              }
              now={Date.now() + offset}
              change={change}
              onGone={() => focusInPlace(heading.current)}
            />
          ))}
        </ul>
      ) : (
        <p>No timers.</p>
      )}
      <p role="status" className="font-semibold empty:hidden">
        {said}
      </p>
      {children}
      <More title="Start a timer" className="w-full">
        <StartTimer
          parts={parts}
          timers={timers}
          start={start}
          forget={forget}
        />
      </More>
    </Section>
  );
}
