import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Part, Timer } from "./cookSessionApi";
import { agoInWords, clockTime } from "./cooking/time";
import { actionsOf, StartTimer, type Start } from "./cooking/StartTimer";
import { Button } from "./parts/Button";
import { Problem, Section } from "./parts/Section";
import type { TimerAction } from "./useCookSession";
import { useFocusLost } from "./useFocusLost";
import { focusInPlace } from "./steadyPage";
import { usePanelRequest } from "./usePanelRequest";
import { useTurned } from "./useTurned";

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
  cook,
  said,
  children,
}: {
  timers: Timer[];
  /** What to add to this device's clock to get the server's, in milliseconds. */
  offset: number;
  parts: Part[];
  change: Change;
  start: Start;
  /** Which cook they are of. */
  cook: string;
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
      <StartTimer
        key={cook}
        cook={cook}
        parts={parts}
        timers={timers}
        start={start}
      />
    </Section>
  );
}
