import type {
  NoTime,
  Part,
  Schedule,
  ScheduledTask,
  ScheduleRequest,
} from "./cookSessionApi";
import { inWords } from "./CookTimers";
import { Equipment, useEquipmentAnswers } from "./Equipment";
import { ScheduleForm } from "./ScheduleForm";
import "./Timeline.css";

const HOUR = 3_600_000;

/** Exact minutes, such as 5 or 5/2, as 5 minutes or 2 minutes 30 seconds. */
function duration(minutes: string) {
  const [over, under = "1"] = minutes.split("/");
  const seconds = Math.round((Number(over) * 60) / Number(under));
  return seconds ? inWords(seconds) : "0 minutes";
}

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
/** Nobody can say how long it holds its tool. */
const endless = (task: ScheduledTask) =>
  !!task.reason && task.reason !== "after_untimed_step";

/** What the schedule promises, and nothing that a missing time leaves open. */
function Outcome({ schedule, time, minute }: Clock & { schedule: Schedule }) {
  const { start_at, finish_at, outcome, estimate } = schedule;
  const { late_minutes, slack_minutes, latest_start_at, earliest_finish_at } =
    schedule;
  const target = schedule.ready_by_at && time(schedule.ready_by_at);
  const from = time(schedule.from_at);
  const saved = minute(schedule.saved_at);
  const missing = schedule.tasks.filter(lacksTime).length;
  const noFinish = `No finish can be given, because ${missing} task${missing === 1 ? "" : "s"} could not be timed.`;
  return (
    <>
      {outcome === "met" && start_at && finish_at && slack_minutes && (
        <p>
          <strong>
            Start at {time(start_at)} to be ready at {time(finish_at)}.
          </strong>{" "}
          {slack_minutes === "0"
            ? `There was no time to spare when saved at ${saved}.`
            : `${duration(slack_minutes)} to spare when saved at ${saved}.`}
        </p>
      )}
      {!outcome && start_at && finish_at && (
        <p>
          <strong>
            Start at {time(start_at)} to be ready at {time(finish_at)}.
          </strong>
        </p>
      )}
      {outcome !== "met" && late_minutes && start_at && finish_at && (
        <p className="cook-flag">
          <strong>{duration(late_minutes)} late.</strong>{" "}
          {outcome === "impossible"
            ? `When saved at ${saved}, this could not be ready by ${target}.`
            : `No order found so far is ready by ${target}.`}{" "}
          Starting at {time(start_at)}, it is ready at {time(finish_at)}. No
          task was shortened.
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
          {schedule.ready_by_at && (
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
          {noFinish} Starting at {from}, it is ready no earlier than{" "}
          {time(earliest_finish_at)}.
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
    task.start_at && !task.reason && active !== "0" && passive !== "0"
      ? new Date(
          Date.parse(task.finish_at!) - minutesOf(passive!) * 60_000,
        ).toISOString()
      : null;
  return (
    <p>
      {text[0].toUpperCase() + text.slice(1)}
      {hands && `. Unattended from ${time(hands)}`}
    </p>
  );
}
function minutesOf(minutes: string) {
  const [over, under = "1"] = minutes.split("/");
  return Number(over) / Number(under);
}

/** A saved schedule in time order, with what has no time last. */
export function Timeline({
  schedule,
  parts,
  recorded,
  answers,
  onOpenRecipe,
}: {
  schedule: Schedule;
  parts: Part[];
  /** The dishes and batches that are in a cook record by now. */
  recorded: Set<string>;
  answers: ReturnType<typeof useEquipmentAnswers>;
  onOpenRecipe: (recipeId: string) => void;
}) {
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
    at: task.start_at,
    row: (
      <>
        <p className="timeline-time">
          {task.start_at === null
            ? "No clock time"
            : task.reason
              ? `Not before ${time(task.start_at)}`
              : `${time(task.start_at)} to ${time(task.finish_at!)}`}
        </p>
        <p>
          <strong>{task.label}</strong> · {nameOf(task)}
          {task.optional && " · Optional"}
          {done(task.scope_id) && " · Recorded"}
        </p>
        <Work task={task} time={time} />
        {task.cue && <p>Cue: {task.cue}</p>}
        {task.equipment && (
          <p>
            Equipment: {task.equipment}
            {task.temperature && ` · ${task.temperature}`}
            {endless(task) &&
              ". Not compared with other tasks, because it has no finish"}
          </p>
        )}
        {task.reason && (
          <p className="cook-flag">
            {REASONS[task.reason]}
            {task.start_at &&
              task.finish_at &&
              ` It ends not before ${time(task.finish_at)}.`}
          </p>
        )}
      </>
    ),
  }));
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
      <Equipment
        schedule={schedule}
        parts={parts}
        recorded={recorded}
        answers={answers}
        time={time}
      />
      <p>
        It plans, from the beginning, every dish and batch that was not recorded
        when it was saved at {minute(schedule.saved_at)}. It does not know what
        you have checked or already started.
      </p>
      <ol aria-label="Tasks in time order" className="timeline">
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
}: {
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
  return (
    <section aria-label="Schedule" className="cook-schedule">
      <h3>Schedule</h3>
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
        <Timeline schedule={schedule} answers={answers} {...timeline} />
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
