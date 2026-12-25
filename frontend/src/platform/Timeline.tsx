import { useMemo } from "react";
import {
  minutesOf,
  type NoTime,
  type Part,
  type Schedule,
  type ScheduledTask,
  type TaskProgress,
} from "./cookSessionApi";
import type { PlanClock } from "./cooking/planClock";
import {
  aroundEach,
  isSure,
  lacksTime,
  type Around,
  type ToolBeside,
} from "./cooking/planFacts";
import { duration } from "./cooking/time";
import { listOf } from "./finish/words";
import { Button } from "./parts/Button";
import { Tag } from "./parts/Tag";
import {
  LateFinish,
  LateStart,
  Reported,
  TaskActions,
  type TaskMemory,
} from "./TaskActions";
import type { Said, TaskAction } from "./useCookSession";
import { useFocusLost } from "./useFocusLost";

const REASONS: Record<NoTime, string> = {
  not_worked_out: "There is no worked out method for it in this cook.",
  no_time: "Its hands-on or unattended minutes are not recorded.",
  incomplete_graph: "The order of its recipe’s steps is not fully recorded.",
  no_consuming_action:
    "Its recipe does not say which step uses a linked recipe.",
  waits: "It waits for something without a time.",
  after_untimed_step: "It comes after a step without a time.",
};

/** When a task is, was or is planned, in one line. */
function when(task: ScheduledTask, time: PlanClock["time"]) {
  const { start_at, finish_at, started_at, completed_at } = task;
  if (completed_at && !started_at) return `Done at ${time(finish_at!)}`;
  if (started_at && !finish_at) return `Since ${time(start_at!)}`;
  if (!start_at) return "No clock time";
  return task.reason && !started_at
    ? `Not before ${time(start_at)}`
    : `${time(start_at)} to ${time(finish_at!)}`;
}

/** How far something fell behind the plan the cook last saved, if it did. */
const later = (behind: string | null) =>
  !!behind && behind !== "0" && `${duration(behind)} later than you planned.`;

/** How long a task takes, and when its unattended part begins. */
function Work({
  task,
  time,
}: Pick<PlanClock, "time"> & { task: ScheduledTask }) {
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
    isSure(task) && !task.completed_at && active !== "0" && passive !== "0"
      ? new Date(
          Date.parse(task.start_at!) + minutesOf(active!) * 60_000,
        ).toISOString()
      : null;
  return (
    <p>
      {text[0].toUpperCase() + text.slice(1)}
      {hands && `, from ${time(hands)}`}
    </p>
  );
}

/** What else goes on, and what else needs hands or the same tool. */
function Besides({
  task,
  around: { meanwhile, hands, tools },
  time,
  fullName,
}: Pick<PlanClock, "time"> & {
  task: ScheduledTask;
  around: Around;
  fullName: (task: ScheduledTask) => string;
}) {
  const clock = (at: number) => time(new Date(at).toISOString());
  const heat = ({ temperature }: ScheduledTask) =>
    temperature ? ` (${temperature})` : "";
  const tool = `“${task.equipment}”${heat(task)}`;
  const besideTool = ({ task: other, how, from, to }: ToolBeside) => {
    const name = fullName(other);
    if (how === "turns")
      return `Takes turns with ${name} for ${tool}. The saved answer is one at a time.`;
    if (how === "heat")
      return `Takes turns with ${name}, because one oven cannot have both temperatures${
        task.temperature && other.temperature
          ? `, ${task.temperature} and ${other.temperature}`
          : ""
      }.`;
    const span =
      from !== undefined && to !== undefined
        ? `, from ${clock(from)} to ${clock(to)}`
        : "";
    return `Needs ${tool} at the same time as ${name}${heat(other)}${span}.${
      how === "room" ? " The saved answer is that there is room for both." : ""
    }`;
  };
  return (
    <>
      {!!meanwhile?.length && (
        <p>
          At the same time:{" "}
          {listOf(meanwhile.map(({ task: other }) => fullName(other)))}
        </p>
      )}
      {!!hands.length && (
        <p>
          <strong>Hands are needed twice.</strong>{" "}
          {hands
            .map(
              ({ task: other, to }) =>
                `${fullName(other)} needs them at the same time, until ${clock(to)}.`,
            )
            .join(" ")}
        </p>
      )}
      {tools.map((each) => (
        <p key={each.task.id}>{besideTool(each)}</p>
      ))}
    </>
  );
}

/** A saved plan, from its first task to its last. What has no time comes at the end. */
export function Timeline({
  schedule,
  clock: { time },
  parts,
  recorded,
  memory,
  guided,
  paused,
  offset,
  progress,
  said,
  changeTask,
  nameOf,
  fullName,
  onOpenRecipe,
  onGone,
}: {
  schedule: Schedule;
  clock: PlanClock;
  parts: Part[];
  /** The dishes and batches that are in a cook record by now. */
  recorded: Set<string>;
  memory: TaskMemory;
  /** Each task has buttons to mark it. */
  guided: boolean;
  paused: boolean;
  /** What to add to this device's clock to get the server's, in milliseconds. */
  offset: number;
  progress: TaskProgress[];
  /** What the last change of a task came to. */
  said: Said | null;
  changeTask: (task: ScheduledTask, action: TaskAction) => Promise<boolean>;
  /** The dish or batch of that ID. */
  nameOf: (scopeId: string) => string;
  /** The task with its dish. */
  fullName: (task: ScheduledTask) => string;
  onOpenRecipe: (recipeId: string) => void;
  /** It left the screen while something in it had focus. */
  onGone: () => void;
}) {
  const list = useFocusLost<HTMLOListElement>(onGone);
  const around = useMemo(() => aroundEach(schedule), [schedule]);
  const reported = new Map(progress.map((said) => [said.task_id, said]));
  const recipes = new Map(
    parts.map(({ scope }) => [scope.scope_id, scope.recipe_id]),
  );
  const several = parts.length > 1;
  const dishOf = ({ scope_id }: ScheduledTask) =>
    scope_id ? nameOf(scope_id) : several ? "Every dish" : "";
  const done = (scope: string | null) => !!scope && recorded.has(scope);

  const rows = schedule.tasks.map((task) => {
    const dish = dishOf(task);
    const finished = done(task.scope_id);
    const state = task.completed_at
      ? "Done"
      : finished
        ? "Finished"
        : task.started_at && "Running";
    const recipe = lacksTime(task) && recipes.get(task.scope_id ?? "");
    const late = later(task.behind_minutes);
    const beside = around.get(task.id)!;
    return {
      key: task.id,
      // A task can be done without a start.
      at: task.start_at ?? task.finish_at,
      row: (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="font-bold tabular-nums">{when(task, time)}</p>
            {state && <Tag strong={state === "Running"}>{state}</Tag>}
            {task.optional && <Tag>Optional</Tag>}
          </div>
          <p className="text-lg leading-snug">
            <strong>{task.label}</strong>
            {dish && ` · ${dish}`}
          </p>
          {guided &&
            !paused &&
            !finished &&
            !task.completed_at &&
            !task.reason &&
            (task.started_at ? (
              <LateFinish task={task} offset={offset} />
            ) : (
              task.start_at && <LateStart at={task.start_at} offset={offset} />
            ))}
          <Work task={task} time={time} />
          <Reported said={reported.get(task.id)} />
          {late && (
            <p>
              <strong>{late}</strong>
            </p>
          )}
          {task.cue && <p>Look for: {task.cue}</p>}
          {task.equipment && (
            <p>
              Tool: {task.equipment}
              {task.temperature && `, ${task.temperature}`}
            </p>
          )}
          <Besides {...{ task, time, fullName }} around={beside} />
          {task.reason && (
            <p>
              {REASONS[task.reason]}
              {!task.started_at &&
                task.start_at &&
                task.finish_at &&
                ` It ends not before ${time(task.finish_at)}.`}
            </p>
          )}
          {!beside.meanwhile && schedule.tasks.length > 1 && (
            <p>What goes on at the same time is not known.</p>
          )}
          {recipe && (
            <Button onClick={() => onOpenRecipe(recipe)}>
              Open the recipe
              <span className="sr-only"> for {fullName(task)}</span>
            </Button>
          )}
          {guided && !finished && (
            <TaskActions
              task={task}
              name={dish ? `${task.label}, ${dish}` : task.label}
              said={reported.get(task.id)}
              memory={memory}
              change={changeTask}
            />
          )}
          <p role="status" className="empty:hidden">
            {said?.at === `task:${task.id}` && said.words}
          </p>
        </>
      ),
    };
  });
  // What is finished was eaten or stands ready, whatever this plan says.
  const holds = schedule.dishes.flatMap(
    ({ dish_id, ready_at, hold_minutes }) =>
      ready_at && hold_minutes && hold_minutes !== "0" && !done(dish_id)
        ? {
            key: "hold:" + dish_id,
            at: ready_at,
            row: (
              <>
                <p className="font-bold tabular-nums">From {time(ready_at)}</p>
                <p className="text-lg leading-snug">
                  <strong>Ready</strong> · {nameOf(dish_id)}
                </p>
                <p>
                  It waits {duration(hold_minutes)}
                  {several && " for the others"}.
                </p>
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
    <ol ref={list} aria-label="Tasks in time order" className="grid w-full">
      {ordered.map(({ key, row }) => (
        <li
          key={key}
          className="grid min-w-0 justify-items-start gap-1 border-t border-line py-4 wrap-anywhere"
        >
          {row}
        </li>
      ))}
    </ol>
  );
}
