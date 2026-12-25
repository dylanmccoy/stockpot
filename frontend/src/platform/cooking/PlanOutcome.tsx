import type { ReactNode } from "react";
import type { Schedule, ScheduledTask } from "../cookSessionApi";
import { listOf } from "../finish/words";
import { Card } from "../parts/Card";
import type { PlanClock } from "./planClock";
import {
  hasOnlySteps,
  lacksSomeMinutes,
  lacksTime,
  standingOf,
} from "./planFacts";
import { duration, inWords } from "./time";
import { useSeconds } from "./useCooking";

const MOST_NAMED = 3;
/** “Dress for Salad”, and only how many there are of a long list. */
const namesOf = (names: string[]) =>
  names.length > MOST_NAMED
    ? listOf([
        ...names.slice(0, MOST_NAMED),
        `${names.length - MOST_NAMED} more`,
      ])
    : listOf(names);

/**
 * What the plan promises by the server's clock, and nothing that a missing time or a start that
 * nobody marked leaves open.
 */
export function PlanOutcome({
  schedule,
  clock: { time, minute },
  recorded,
  paused,
  offset,
  nameOf,
  fullName,
  again,
}: {
  schedule: Schedule;
  clock: PlanClock;
  recorded: Set<string>;
  paused: boolean;
  /** What to add to this device's clock to get the server's, in milliseconds. */
  offset: number;
  /** The dish or batch of that ID. */
  nameOf: (scopeId: string) => string;
  /** The task with its dish. */
  fullName: (task: ScheduledTask) => string;
  /** Plans the rest again. `needed` when this plan has stopped being of use. */
  again: (needed: boolean) => ReactNode;
}) {
  useSeconds(!paused);
  const { finish_at, latest_start_at, earliest_finish_at } = schedule;
  const { outcome, late_minutes, slack_minutes, ready_by_at } = schedule;
  const standing = standingOf(schedule, {
    ...{ paused, recorded, now: Date.now() + offset },
  });
  const { left, begun, first, over, finished } = standing;
  const target = ready_by_at && time(ready_by_at);
  const saved = minute(schedule.saved_at);
  const start = first ? time(first) : null;
  const finish = finish_at && time(finish_at);
  const allMarked =
    !!schedule.tasks.length &&
    schedule.tasks.every(({ completed_at }) => completed_at);
  const ended = allMarked || (!!schedule.tasks.length && !left.length);

  const open = left.filter(lacksTime);
  const untimed = open.filter(lacksSomeMinutes);
  // Their minutes are known, and their place among the other steps is not.
  const unplaced = open.filter((task) => !lacksSomeMinutes(task));
  // Without a diagram each step is its whole text, so the dish stands for them.
  const called = (tasks: ScheduledTask[]) => [
    ...new Set(
      tasks.map((task) =>
        hasOnlySteps(task, schedule.tasks)
          ? nameOf(task.scope_id!)
          : fullName(task),
      ),
    ),
  ];
  const without = called(untimed);
  const why = [
    without.length &&
      `${namesOf(without)} ${without.length === 1 ? "has" : "have"} no time`,
    unplaced.length &&
      `the recipes do not fully say when ${namesOf(called(unplaced))} can be done`,
  ].filter(Boolean);
  const noFinish = standing.timeless
    ? "No finish can be given, because the recipes do not say how long their tasks take."
    : `No finish can be given, because ${why.join(", and ") || "not every task has a time"}.`;

  /** The one line that is read first, and what it stands on. */
  function headline(): [string, ReactNode?] {
    if (allMarked)
      return [
        "Everything is done",
        finish &&
          `It was ready at ${finish}${late_minutes ? `, ${duration(late_minutes)} after the time you asked for` : ""}.`,
      ];
    if (ended) return ["Everything in this plan is done or finished"];
    if (over)
      return [
        "The time of this plan has passed",
        `It planned to be ready at ${finish}, and ${
          left.length === 1
            ? `${fullName(left[0])} is not marked as done`
            : `${left.length} tasks are not marked as done`
        }.`,
      ];
    if (standing.unstarted)
      return [
        `The start at ${start} has passed`,
        `Nothing is marked as started. ${finish} holds only if cooking began then.`,
      ];
    if (standing.behind)
      return [
        "This plan may be behind",
        `Something in it should have started or ended by now, and is not marked. ${finish} holds only if it did.`,
      ];
    if (standing.tooLate)
      return [
        `The latest start, ${time(latest_start_at!)}, has passed`,
        `Nothing is marked as started, and you asked for ${target}. ${noFinish} So no task has a clock time.`,
      ];
    if (finish)
      return [
        paused
          ? `Before the pause it was to be ready at ${finish}`
          : begun
            ? `Ready at ${finish}`
            : start
              ? `Start at ${start} to be ready at ${finish}`
              : `Ready at ${finish}`,
        !paused &&
          begun &&
          "This counts on what is marked as started and done.",
      ];
    if (latest_start_at && !standing.timeless)
      return [
        `Start by ${time(latest_start_at)} at the latest to be ready by ${target}`,
        `${
          untimed.length
            ? "Start earlier to fit the work without a time."
            : "Start earlier to be sure."
        } ${noFinish} So no task has a clock time.`,
      ];
    if (earliest_finish_at && !standing.timeless)
      return [
        `Not ready before ${time(earliest_finish_at)}`,
        standing.unsureStart
          ? `${noFinish} Nothing is marked as started, and it is later still if cooking did not begin at ${start}.`
          : noFinish,
      ];
    return ["No clock times", noFinish];
  }
  const [title, words] = headline();
  const passed =
    over ||
    standing.unstarted ||
    standing.unsureStart ||
    standing.behind ||
    standing.tooLate;
  const late = paused
    ? null
    : finish
      ? late_minutes && duration(late_minutes)
      : outcome === "impossible" && earliest_finish_at && ready_by_at
        ? inWords(
            Math.floor(
              (Date.parse(earliest_finish_at) - Date.parse(ready_by_at)) / 1000,
            ),
          )
        : null;
  const conflicts = schedule.conflicts.length;
  return (
    <>
      <Card
        tone={passed || late || finished.length ? "notice" : "good"}
        className="grid w-full gap-2 p-4"
      >
        <h3 className="text-xl leading-snug font-bold">{title}</h3>
        {words && <p>{words}</p>}
        {!ended && !over && late && (
          <p>
            <strong>
              {finish ? "" : "At least "}
              {late} late.
            </strong>{" "}
            {outcome === "impossible"
              ? `When this was saved at ${saved}, it could not be ready by ${target}.`
              : `No order found so far is ready by ${target}.`}{" "}
            {finish && "No task was shortened."}
          </p>
        )}
        {!ended && !passed && !late && target && finish && (
          <p>
            You asked for {target}
            {slack_minutes &&
              (slack_minutes === "0"
                ? `. There was no time to spare when this was saved at ${saved}`
                : `. That left ${duration(slack_minutes)} to spare when this was saved at ${saved}`)}
            .
          </p>
        )}
        {!ended && !!conflicts && (
          <p>
            {finish
              ? "The start and the finish hold only if the tasks that need one tool at once fit. Say so under Tools."
              : "This holds only if the tasks that need one tool at once fit. Say so under Tools."}
          </p>
        )}
        {!ended && schedule.estimate && (
          <p>
            <strong>Estimate.</strong> The search for the best order stopped
            early, so a faster order may exist.
          </p>
        )}
        {!!finished.length && !ended && (
          <p>
            <strong>
              {listOf(finished.map(nameOf))}{" "}
              {finished.length === 1 ? "is" : "are"} finished
            </strong>
            , and this plan still counts {finished.length === 1 ? "it" : "them"}
            .
          </p>
        )}
      </Card>
      {!ended && !paused && again(passed || !!finished.length)}
    </>
  );
}
