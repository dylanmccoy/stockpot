import {
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  minutesOf,
  type ScheduledTask,
  type TaskProgress,
} from "./cookSessionApi";
import { inWords } from "./cooking/time";
import type { TaskAction } from "./useCookSession";
import { useFocusLost } from "./useFocusLost";
import { usePanelRequest } from "./usePanelRequest";
import { useTurned, type Turned } from "./useTurned";
import "./TaskActions.css";

const MOST = 10_080;

/** Exact minutes, such as 5 or 5/2, as 5 minutes or 2 minutes 30 seconds. */
export function duration(minutes: string) {
  const seconds = Math.round(minutesOf(minutes) * 60);
  return seconds ? inWords(seconds) : "0 minutes";
}

/** What was typed about one task, and whether it was refused since. */
export type TypedDelay = {
  later: string;
  active: string;
  passive: string;
  refused?: boolean;
};
const EMPTY: TypedDelay = { later: "", active: "", passive: "" };
/** What outlives the plan on screen, which goes away for a moment while a newer one is read. */
export type TaskMemory = {
  delays: Record<string, TypedDelay | undefined>;
  /** Null closes the form. */
  type: (taskId: string, typed: TypedDelay | null) => void;
  turned: (taskId: string) => { current: Turned | undefined };
};
export function useTaskMemory(): TaskMemory {
  const [delays, setDelays] = useState<TaskMemory["delays"]>({});
  const turned = useRef<Record<string, { current: Turned | undefined }>>({});
  return {
    delays,
    type: (id, typed) =>
      setDelays((all) => ({ ...all, [id]: typed ?? undefined })),
    turned: (id) => (turned.current[id] ??= { current: undefined }),
  };
}

/** Says that a moment has come or gone by the server's clock. It asks the server nothing. */
function SinceNote({
  at,
  offset,
  now,
  past,
}: {
  /** In milliseconds. */
  at: number;
  offset: number;
  /** Shown in the first minute. */
  now: ReactNode;
  past: (ago: string) => ReactNode;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const every = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(every);
  }, []);
  const minutes = Math.floor((Date.now() + offset - at) / 60_000);
  if (minutes < 0) return null;
  return (
    <p className="cook-flag">{minutes ? past(inWords(minutes * 60)) : now}</p>
  );
}

/** Says that an unstarted task should be going on. */
export function LateStart({ at, offset }: { at: string; offset: number }) {
  return (
    <SinceNote
      at={Date.parse(at)}
      offset={offset}
      now={
        <>
          <strong>Due now.</strong> It should start.
        </>
      }
      past={(ago) => (
        <>
          <strong>Late.</strong> It should have started {ago} ago.
        </>
      )}
    />
  );
}

/**
 * Says that a running task should be over. It counts its minutes from the second it started. The
 * plan has whole minutes, and moves the end of a task that ran over to the moment of each new plan.
 */
export function LateFinish({
  task,
  offset,
}: {
  task: ScheduledTask;
  offset: number;
}) {
  const { started_at, active_minutes, passive_minutes } = task;
  if (!started_at || active_minutes === null || passive_minutes === null)
    return null;
  const minutes = minutesOf(active_minutes) + minutesOf(passive_minutes);
  return (
    <SinceNote
      at={Date.parse(started_at) + minutes * 60_000}
      offset={offset}
      now={
        <>
          <strong>Due to end now.</strong> It should be done.
        </>
      }
      past={(ago) => (
        <>
          <strong>Overdue.</strong> It should have ended {ago} ago.
        </>
      )}
    />
  );
}

/** A control that can go away while it has the focus, which `onGone` then takes. */
function Passing({
  onGone,
  children,
}: {
  onGone: () => void;
  children: ReactNode;
}) {
  const box = useFocusLost<HTMLDivElement>(onGone);
  return <div ref={box}>{children}</div>;
}

const isReported = (said: TaskProgress | undefined) =>
  !!said &&
  [
    said.delay_minutes,
    said.added_active_minutes,
    said.added_passive_minutes,
  ].some((minutes) => minutes !== "0");
/** Every delay reported for a task, in words. */
export function Reported({ said }: { said: TaskProgress | undefined }) {
  if (!said || !isReported(said)) return null;
  const parts = [
    [said.delay_minutes, "later start"],
    [said.added_active_minutes, "more hands-on"],
    [said.added_passive_minutes, "more unattended"],
  ].flatMap(([minutes, what]) =>
    minutes === "0" ? [] : `${duration(minutes)} ${what}`,
  );
  return <p>Delay you reported: {parts.join(", ")}.</p>;
}

/** What the cook does and reports for one task of a guided plan. */
export function TaskActions({
  task,
  name,
  said,
  memory,
  change,
}: {
  task: ScheduledTask;
  /** The task with its dish or batch. */
  name: string;
  /** What was reported about it so far. */
  said: TaskProgress | undefined;
  memory: TaskMemory;
  change: (task: ScheduledTask, action: TaskAction) => Promise<boolean>;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  const main = useRef<HTMLButtonElement>(null);
  const toMain = () => main.current?.focus();
  const { started_at, completed_at } = task;
  // Each button can come to mean something else then, or take the place of another.
  const progress = JSON.stringify(said ?? null);
  const justTurned = useTurned(progress, memory.turned(task.id));
  // What went wrong was about the task as it was.
  useEffect(() => {
    setError("");
  }, [progress, setError]);

  const act = (action: TaskAction) => {
    if (!justTurned()) void run(async () => void (await change(task, action)));
  };
  const undo = (action: "start" | "complete" | "delay") =>
    act({ what: "undo", fields: { action } });
  // Disabling a button would drop keyboard focus. A second press does nothing meanwhile.
  const button = (
    text: string,
    onClick: () => void,
    more: ComponentPropsWithRef<"button"> = {},
  ) => (
    <button type="button" aria-disabled={busy} onClick={onClick} {...more}>
      {text}
      <span className="visually-hidden"> {name}</span>
    </button>
  );
  const passing = (text: string, onClick: () => void) => (
    <Passing onGone={toMain}>{button(text, onClick)}</Passing>
  );

  const typed = memory.delays[task.id];
  // Only a task with a planned start can start later, and only recorded minutes can grow.
  const can = {
    later: !started_at && !!task.start_at,
    active: task.active_minutes !== null,
    passive: task.passive_minutes !== null,
  };
  const delayable = !completed_at && (can.later || can.active || can.passive);
  const latest = useRef(typed);
  latest.current = typed;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !typed) return;
    const of = (part: keyof typeof can) =>
      (can[part] && typed[part].trim().replace(",", ".")) || "0";
    const fields = {
      delay_minutes: of("later"),
      added_active_minutes: of("active"),
      added_passive_minutes: of("passive"),
    };
    const minutes = Object.values(fields).map((text) =>
      /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN,
    );
    if (
      !minutes.every((each) => each <= MOST) ||
      minutes.every((each) => !each)
    ) {
      setError(
        `Give at least one of these in minutes, such as 10 or 2.5, up to ${MOST}.`,
      );
      return;
    }
    void run(async () => {
      const saved = await change(task, { what: "delay", fields });
      if (latest.current === typed)
        memory.type(task.id, saved ? null : { ...typed, refused: true });
    });
  }
  const minutesField = (part: keyof typeof can, label: string) =>
    can[part] && (
      <label>
        {label}
        <input
          inputMode="decimal"
          maxLength={16}
          value={typed?.[part] ?? ""}
          onChange={(e) =>
            memory.type(task.id, {
              ...EMPTY,
              ...typed,
              refused: false,
              [part]: e.target.value,
            })
          }
        />
      </label>
    );
  return (
    <div role="group" aria-label={name}>
      <div className="task-actions">
        {/* One button that changes, so it keeps the focus. */}
        {completed_at
          ? button("Undo done", () => undo("complete"), { ref: main })
          : started_at
            ? button("Done", () => act({ what: "complete" }), { ref: main })
            : button("Start", () => act({ what: "start" }), { ref: main })}
        {!started_at &&
          !completed_at &&
          passing("Done", () => act({ what: "complete" }))}
        {delayable && (
          <Passing onGone={toMain}>
            {button("Delay", () => memory.type(task.id, typed ? null : EMPTY), {
              "aria-expanded": !!typed,
            })}
          </Passing>
        )}
        {!completed_at &&
          isReported(said) &&
          passing("Undo delay", () => undo("delay"))}
        {!completed_at &&
          started_at &&
          passing("Undo start", () => undo("start"))}
      </div>
      {delayable && typed && (
        <Passing onGone={toMain}>
          <form
            aria-label={`Delay ${name}`}
            className="task-delay"
            onSubmit={submit}
            noValidate
          >
            <p>
              Added to what was reported before. Only this task changes, and the
              rest of the plan follows it.
            </p>
            {minutesField("later", "Start later by (min)")}
            {minutesField("active", "More hands-on time (min)")}
            {minutesField("passive", "More unattended time (min)")}
            <button type="submit" aria-disabled={busy}>
              Save delay
              <span className="visually-hidden"> of {name}</span>
            </button>
            {typed.refused && (
              <p role="alert">
                This delay is not in the plan, which has changed. Look at the
                newer plan and save it again if you still want it.
              </p>
            )}
          </form>
        </Passing>
      )}
      {busy && <p role="status">Sending…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
