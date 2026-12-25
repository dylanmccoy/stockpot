import { useRef } from "react";
import {
  minutesOf,
  type Guidance,
  type NoTime,
  type Part,
  type Schedule,
  type ScheduledTask,
  type ScheduleRequest,
  type TaskProgress,
} from "./cookSessionApi";
import { inWords } from "./cooking/time";
import { Equipment, useEquipmentAnswers } from "./Equipment";
import { ScheduleForm } from "./ScheduleForm";
import {
  duration,
  LateFinish,
  LateStart,
  Reported,
  TaskActions,
  useTaskMemory,
  type TaskMemory,
} from "./TaskActions";
import type { TaskAction } from "./useCookSession";
import { useFocusLost } from "./useFocusLost";
import "./Timeline.css";

const HOUR = 3_600_000;

/** The zone the schedule was saved with, or UTC in a browser that does not know it. */
function zoneOf(name: string) {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: name });
    return name;
  } catch {
    return "UTC";
  }
}

/**
 * Writes the instants of one schedule as clock times in its own zone, whatever this device's is.
 * A time on another day than the target, or than the start without one, has its date too. When the
 * clocks change around the schedule, each time says which of the two it is.
 */
function clockOf(schedule: Schedule) {
  const timeZone = zoneOf(schedule.time_zone);
  const format = (at: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(undefined, { timeZone, ...options }).format(at);
  const offset = (at: number) =>
    new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
  const instants = [
    schedule.ready_by_at,
    schedule.start_at,
    schedule.finish_at,
    schedule.latest_start_at,
    schedule.earliest_finish_at,
    ...schedule.tasks.flatMap((task) => [task.start_at, task.finish_at]),
  ].flatMap((at) => (at ? [Date.parse(at)] : []));
  // An hour to each side, because a time that repeats is unclear even on its own.
  const [first, last] = [
    Math.min(...instants) - HOUR,
    Math.max(...instants) + HOUR,
  ];
  const changes = instants.length > 0 && offset(first) !== offset(last);
  const full = { dateStyle: "full" } as const;
  const day = format(new Date(schedule.ready_by_at ?? schedule.from_at), full);
  const time = (raw: string) => {
    const at = new Date(Math.round(Date.parse(raw) / 1000) * 1000);
    return format(at, {
      hour: "numeric",
      minute: "2-digit",
      ...(at.getUTCSeconds() && { second: "2-digit" }),
      ...(changes && { timeZoneName: "short" }),
      ...(format(at, full) !== day && {
        weekday: "short",
        month: "short",
        day: "numeric",
        ...(format(at, { year: "numeric" }) !==
          format(new Date(schedule.ready_by_at ?? schedule.from_at), {
            year: "numeric",
          }) && { year: "numeric" }),
      }),
    });
  };
  /** Without the seconds, for a moment that nobody has to meet. */
  const minute = (raw: string) =>
    time(raw.replace(/:\d\d(\.\d+)?(?=[Z+-])/, ":00"));
  return { time, minute, day, timeZone };
}
type Clock = Pick<ReturnType<typeof clockOf>, "time" | "minute">;

const REASONS: Record<NoTime, string> = {
  not_worked_out: "There is no worked out method for it in this cook session.",
  no_time: "Its hands-on or unattended minutes are not recorded.",
  incomplete_graph: "The order of its recipe’s steps is not fully recorded.",
  no_consuming_action:
    "Its recipe does not say which step uses a linked recipe.",
  waits: "It waits for something without a time.",
  after_untimed_step: "It comes after a step without a time.",
};
/** What a change to the recipe would settle. The other reasons follow from these. */
const lacksTime = (task: ScheduledTask) =>
  !!task.reason && !["waits", "after_untimed_step"].includes(task.reason);

/** What the schedule promises, and nothing that a missing time leaves open. */
function Outcome({ schedule, time, minute }: Clock & { schedule: Schedule }) {
  const { finish_at, outcome, estimate } = schedule;
  const { late_minutes, slack_minutes, latest_start_at, earliest_finish_at } =
    schedule;
  const target = schedule.ready_by_at && time(schedule.ready_by_at);
  const saved = minute(schedule.saved_at);
  const missing = schedule.tasks.filter(lacksTime).length;
  const noFinish = `No finish can be given, because ${missing} task${missing === 1 ? "" : "s"} could not be timed.`;
  const begun = schedule.tasks.some(
    (task) => task.started_at || task.completed_at,
  );
  const over =
    !!schedule.tasks.length &&
    schedule.tasks.every((task) => task.completed_at);
  /** When the first of these tasks starts. `start_at` can be of a dish recorded since. */
  const first = schedule.tasks.length
    ? schedule.tasks.reduce<string | null>(
        (found, { start_at: at }) =>
          at && (!found || Date.parse(at) < Date.parse(found)) ? at : found,
        null,
      )
    : schedule.start_at;
  /** How the plan gets to its finish, for the start of a sentence. */
  const way = !begun
    ? `Starting at ${time(first ?? schedule.from_at)}, it is ready`
    : over
      ? "Everything is done. It was ready"
      : "With what is started and done, it is ready";
  const spare =
    slack_minutes &&
    (slack_minutes === "0"
      ? `There was no time to spare when saved at ${saved}.`
      : `${duration(slack_minutes)} to spare when saved at ${saved}.`);
  return (
    <>
      {target && <p>You asked for it to be ready by {target}.</p>}
      {outcome !== "impossible" && !late_minutes && finish_at && (
        <p>
          <strong>
            {begun || !first
              ? `${way} at ${time(finish_at)}.`
              : `Start at ${time(first)} to be ready at ${time(finish_at)}.`}
          </strong>{" "}
          {spare}
        </p>
      )}
      {late_minutes && finish_at && (
        <p className="cook-flag">
          <strong>{duration(late_minutes)} late.</strong>{" "}
          {!over &&
            (outcome === "impossible"
              ? `When saved at ${saved}, this could not be ready by ${target}. `
              : `No order found so far is ready by ${target}. `)}
          {way} at {time(finish_at)}. No task was shortened.
        </p>
      )}
      {!finish_at && latest_start_at && (
        <p className="cook-flag">
          <strong>Start by {time(latest_start_at)} at the latest</strong> to be
          ready by {target}, and earlier to fit the work without a time.{" "}
          {noFinish} So no task has a clock time.
        </p>
      )}
      {!finish_at && earliest_finish_at && (
        <p className="cook-flag">
          {outcome === "impossible" && schedule.ready_by_at && (
            <>
              <strong>
                At least{" "}
                {inWords(
                  Math.floor(
                    (Date.parse(earliest_finish_at) -
                      Date.parse(schedule.ready_by_at)) /
                      1000,
                  ),
                )}{" "}
                late.
              </strong>{" "}
              When saved at {saved}, this could not be ready by {target}.{" "}
            </>
          )}
          {noFinish} {way} no earlier than {time(earliest_finish_at)}.
        </p>
      )}
      {estimate && (
        <p className="cook-flag">
          <strong>Estimate.</strong> The search for the best order stopped
          early, so a faster order may exist.
        </p>
      )}
    </>
  );
}

/** When a task is, was or is planned, in one line. */
function when(task: ScheduledTask, time: Clock["time"]) {
  const { start_at, finish_at, started_at, completed_at } = task;
  if (completed_at && !started_at) return `Done at ${time(finish_at!)}`;
  if (started_at && !finish_at) return `Since ${time(start_at!)}`;
  if (!start_at) return "No clock time";
  return task.reason && !started_at
    ? `Not before ${time(start_at)}`
    : `${time(start_at)} to ${time(finish_at!)}`;
}

/** How far something fell behind the schedule the cook last saved, if it did. */
const later = (behind: string | null) =>
  !!behind && behind !== "0" && `${duration(behind)} later than you planned.`;

/** How long a task takes, and when its unattended part begins. */
function Work({ task, time }: Pick<Clock, "time"> & { task: ScheduledTask }) {
  const { active_minutes: active, passive_minutes: passive } = task;
  const parts = [
    active === null
      ? "hands-on time not recorded"
      : active !== "0" && `${duration(active)} hands-on`,
    passive === null
      ? "unattended time not recorded"
      : passive !== "0" && `${duration(passive)} unattended`,
  ].filter(Boolean);
  const text = parts.join(", then ") || "Takes no time";
  const hands =
    task.start_at &&
    !task.reason &&
    !task.completed_at &&
    active !== "0" &&
    passive !== "0"
      ? new Date(
          Date.parse(task.start_at) + minutesOf(active!) * 60_000,
        ).toISOString()
      : null;
  return (
    <p>
      {text[0].toUpperCase() + text.slice(1)}
      {hands && `. Unattended from ${time(hands)}`}
    </p>
  );
}
/** What guides the cook through the tasks, and what they reported so far. */
type Guiding = {
  guidance: Guidance;
  paused: boolean;
  /** What to add to this device's clock to get the server's, in milliseconds. */
  offset: number;
  progress: TaskProgress[];
  changeTask: (task: ScheduledTask, action: TaskAction) => Promise<boolean>;
};

/** A saved schedule in time order, with what has no time last. */
export function Timeline({
  schedule,
  parts,
  recorded,
  answers,
  memory,
  guidance,
  paused,
  offset,
  progress,
  changeTask,
  onOpenRecipe,
  onGone,
}: Guiding & {
  schedule: Schedule;
  parts: Part[];
  /** The dishes and batches that are in a cook record by now. */
  recorded: Set<string>;
  answers: ReturnType<typeof useEquipmentAnswers>;
  memory: TaskMemory;
  onOpenRecipe: (recipeId: string) => void;
  /** It left the screen while something in it had focus. */
  onGone: () => void;
}) {
  const list = useFocusLost<HTMLOListElement>(onGone);
  const guided = guidance === "guided";
  const reported = new Map(progress.map((said) => [said.task_id, said]));
  const { time, minute, day, timeZone } = clockOf(schedule);
  const part = new Map(parts.map((p) => [p.scope.scope_id, p]));
  const nameOf = (task: ScheduledTask) =>
    task.scope_id ? (part.get(task.scope_id)?.name ?? "A dish") : "Every dish";
  const done = (scope: string | null) => !!scope && recorded.has(scope);
  const repairs = schedule.tasks.filter(
    (task) => lacksTime(task) && part.has(task.scope_id ?? ""),
  );

  const rows = schedule.tasks.map((task) => ({
    key: task.id,
    // A task can be done without a start.
    at: task.start_at ?? task.finish_at,
    row: (
      <>
        <p className="timeline-time">
          {when(task, time)}
          {task.completed_at
            ? task.started_at && " · Done"
            : task.started_at && " · Running"}
        </p>
        <p>
          <strong>{task.label}</strong> · {nameOf(task)}
          {task.optional && " · Optional"}
          {done(task.scope_id) && " · Recorded"}
        </p>
        {guided &&
          !paused &&
          !done(task.scope_id) &&
          !task.completed_at &&
          !task.reason &&
          (task.started_at ? (
            <LateFinish task={task} offset={offset} />
          ) : (
            task.start_at && <LateStart at={task.start_at} offset={offset} />
          ))}
        <Work task={task} time={time} />
        <Reported said={reported.get(task.id)} />
        {later(task.behind_minutes) && (
          <p className="cook-flag">
            <strong>{later(task.behind_minutes)}</strong>
          </p>
        )}
        {task.cue && <p>Cue: {task.cue}</p>}
        {task.equipment && (
          <p>
            Equipment: {task.equipment}
            {task.temperature && ` · ${task.temperature}`}
            {task.reason && ". Not compared, because its time is not certain"}
          </p>
        )}
        {task.reason && (
          <p className="cook-flag">
            {REASONS[task.reason]}
            {!task.started_at &&
              task.start_at &&
              task.finish_at &&
              ` It ends not before ${time(task.finish_at)}.`}
          </p>
        )}
        {guided && !done(task.scope_id) && (
          <TaskActions
            task={task}
            name={`${task.label}, ${nameOf(task)}`}
            said={reported.get(task.id)}
            memory={memory}
            change={changeTask}
          />
        )}
      </>
    ),
  }));
  const delayed = schedule.dishes.filter((dish) => later(dish.behind_minutes));
  const holds = schedule.dishes.flatMap(
    ({ dish_id, ready_at, hold_minutes }) =>
      ready_at && hold_minutes && hold_minutes !== "0"
        ? {
            key: "hold:" + dish_id,
            at: ready_at,
            row: (
              <>
                <p className="timeline-time">From {time(ready_at)}</p>
                <p>
                  <strong>Hold</strong> · {part.get(dish_id)?.name}
                  {done(dish_id) && " · Recorded"}
                </p>
                <p>Ready. It waits {duration(hold_minutes)} for the others.</p>
              </>
            ),
          }
        : [],
  );
  const order = (at: string | null) => (at ? Date.parse(at) : Infinity);
  const ordered = [...rows, ...holds].sort((a, b) =>
    order(a.at) === order(b.at) ? 0 : order(a.at) - order(b.at),
  );
  return (
    <>
      <p>
        Times are for {day}, in {timeZone} time.
        {timeZone !== schedule.time_zone &&
          ` This browser does not know ${schedule.time_zone}.`}
      </p>
      <Outcome schedule={schedule} time={time} minute={minute} />
      {!!delayed.length && (
        <ul aria-label="Delayed dishes">
          {delayed.map((dish) => (
            <li key={dish.dish_id}>
              <strong>{part.get(dish.dish_id)?.name}</strong> ·{" "}
              {later(dish.behind_minutes)}
            </li>
          ))}
        </ul>
      )}
      <Equipment
        schedule={schedule}
        parts={parts}
        recorded={recorded}
        answers={answers}
        time={time}
      />
      <p>
        It follows only the tasks that you mark as started or done
        {!guided && " in guided cooking"}, never your checks or timers. It plans
        everything else that was not recorded when it was saved at{" "}
        {minute(schedule.saved_at)}.
      </p>
      <ol ref={list} aria-label="Tasks in time order" className="timeline">
        {ordered.map(({ key, row }) => (
          <li key={key}>{row}</li>
        ))}
      </ol>
      {!!repairs.length && (
        <section aria-label="Tasks without a time">
          <h4>Tasks without a time</h4>
          <p>
            You can cook these at your own pace. This cook session keeps its
            recipes as they were, so a time added to a recipe helps only future
            cooks.
          </p>
          <ul>
            {repairs.map((task) => (
              <li key={task.id}>
                <p>
                  <strong>{task.label}</strong> · {nameOf(task)} ·{" "}
                  {REASONS[task.reason!]}
                </p>
                <button
                  type="button"
                  onClick={() =>
                    onOpenRecipe(part.get(task.scope_id!)!.scope.recipe_id)
                  }
                >
                  Open the recipe
                  <span className="visually-hidden">
                    {" "}
                    for {task.label} in {nameOf(task)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The schedule of an active cook session and the form that replaces it. Cooking goes on without either. */
export function SessionSchedule({
  schedule,
  behind,
  save,
  onReload,
  ...timeline
}: Guiding & {
  schedule: Schedule | null;
  /** A newer one was saved than the one on hand. */
  behind: boolean;
  parts: Part[];
  recorded: Set<string>;
  save: (asked: ScheduleRequest) => Promise<boolean>;
  onReload: () => void;
  onOpenRecipe: (recipeId: string) => void;
}) {
  // Kept here, so a choice outlives a wait for a newer schedule.
  const answers = useEquipmentAnswers(schedule, save);
  const memory = useTaskMemory();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-label="Schedule" className="cook-schedule">
      <h3 ref={heading} tabIndex={-1}>
        Schedule
      </h3>
      {behind ? (
        <>
          <p role="status">
            Another schedule was saved. It is not on this screen yet.
          </p>
          <button type="button" onClick={onReload}>
            Load the schedule
          </button>
        </>
      ) : schedule ? (
        <Timeline
          schedule={schedule}
          answers={answers}
          memory={memory}
          onGone={() => heading.current?.focus()}
          {...timeline}
        />
      ) : timeline.guidance === "guided" ? (
        <p>No schedule. Save one first to be guided through its tasks.</p>
      ) : (
        <p>No schedule. You can cook at your own pace.</p>
      )}
      <details>
        <summary>{schedule ? "Change the schedule" : "Plan the times"}</summary>
        <ScheduleForm schedule={schedule} behind={behind} save={save} />
      </details>
    </section>
  );
}
