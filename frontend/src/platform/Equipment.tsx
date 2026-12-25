import { useEffect, useState, type FormEvent } from "react";
import type {
  EquipmentAnswer,
  EquipmentConflict,
  Part,
  ScheduledTask,
  Schedule,
} from "./cookSessionApi";
import { isSure } from "./cooking/planFacts";
import { sameValue } from "./draftMerge";
import { listOf } from "./finish/words";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Input } from "./parts/Field";
import { Radio } from "./parts/Radio";
import { Problem } from "./parts/Section";
import type { Said, useCookSession } from "./useCookSession";
import { usePanelRequest } from "./usePanelRequest";

/** What is chosen on screen for one set of tasks. */
type Choice = { use: EquipmentAnswer["use"] | ""; temperature: string };
type Question = {
  key: string;
  task_ids: string[];
  conflict?: EquipmentConflict;
  saved?: EquipmentAnswer;
};

/** One answer covers one set of tasks, whatever their order. */
const keyOf = ({ task_ids }: { task_ids: string[] }) =>
  JSON.stringify([...task_ids].sort());
const savedChoice = (saved?: EquipmentAnswer): Choice => ({
  use: saved?.use ?? "",
  temperature: saved?.temperature ?? "",
});
/** What a choice sends. A temperature typed before the cook chose otherwise counts for nothing. */
const meant = ({ use, temperature }: Choice): Choice => ({
  use,
  temperature: use === "shared" ? temperature.trim() : "",
});

/** What overlaps now, then what was answered, then what was chosen here before another schedule came. */
function questionsOf(schedule: Schedule, chosen: string[]): Question[] {
  const saved = new Map(
    schedule.equipment_answers.map((each) => [keyOf(each), each]),
  );
  const found = new Map<string, Question>();
  for (const conflict of schedule.conflicts) {
    const key = keyOf(conflict);
    const { task_ids } = conflict;
    // The same tasks can never overlap twice.
    found.set(key, { key, task_ids, conflict, saved: saved.get(key) });
  }
  for (const [key, answer] of saved)
    if (!found.has(key))
      found.set(key, { key, task_ids: answer.task_ids, saved: answer });
  for (const key of chosen)
    if (!found.has(key))
      found.set(key, { key, task_ids: JSON.parse(key) as string[] });
  return [...found.values()];
}

/** The answers chosen on this screen, and the save that sends them with the schedule as it is. */
export function useEquipmentAnswers(
  schedule: Schedule | null,
  save: ReturnType<typeof useCookSession>["saveSchedule"],
  onChoose: () => void,
) {
  const { run, busy, error, setError } = usePanelRequest();
  const [chosen, setChosen] = useState<Record<string, Choice>>({});
  /** Without what is saved already, so another device can change that later. */
  const unsaved = (all: Record<string, Choice>) =>
    Object.fromEntries(
      Object.entries(all).filter(
        ([key, choice]) =>
          !sameValue(
            meant(choice),
            savedChoice(
              schedule?.equipment_answers.find((each) => keyOf(each) === key),
            ),
          ),
      ),
    );
  function choose(key: string, choice: Choice) {
    setChosen((all) => unsaved({ ...all, [key]: choice }));
    // It was about what was chosen before.
    setError("");
    onChoose();
  }
  // A choice made while a save was on its way stays. One that is saved by now needs no answer.
  useEffect(() => {
    setChosen(unsaved);
    if (!Object.keys(unsaved(chosen)).length) setError("");
  }, [schedule]); // eslint-disable-line react-hooks/exhaustive-deps

  function submit(questions: Question[], toolOf: (id: string) => string) {
    if (busy || !schedule) return;
    if (!Object.keys(chosen).length) {
      setError("Choose an answer first.");
      return;
    }
    const equipment_answers = questions.flatMap((question) => {
      const { key, task_ids, saved } = question;
      const { use, temperature } = meant(chosen[key] ?? savedChoice(saved));
      if (!use) return [];
      const tool = saved?.tool ?? toolOf(task_ids[0]);
      return {
        task_ids: saved?.task_ids ?? task_ids,
        tool,
        use,
        temperature: temperature || null,
      };
    });
    const { mode, ready_by_at, time_zone, plating_minutes } = schedule;
    void run(async () => {
      const asked = { mode, ready_by_at, time_zone, plating_minutes };
      await save({ ...asked, equipment_answers }, "tools");
    });
  }
  return { chosen, choose, submit, busy, error };
}

const CAUSES: Record<EquipmentConflict["cause"], string> = {
  temperature: "These need an oven at different temperatures at once.",
  unclear_temperature:
    "These use an oven at once, and not every temperature is clear.",
  capacity: "These use an oven at once.",
  same_tool: "These use the same tool at once.",
};
const SAID = {
  exclusive: "one at a time",
  shared: "room for all at once",
};

/** What the plan knows about the tools of the tasks that are left. */
function Compared({
  schedule,
  left,
  fullName,
}: {
  schedule: Schedule;
  /** What is neither done nor in a finished dish. */
  left: ScheduledTask[];
  fullName: (task: ScheduledTask) => string;
}) {
  // Plating is no work of a recipe.
  const tasks = left.filter((task) => task.kind !== "plating");
  const silent = tasks.filter((task) => !task.equipment);
  const unsure = tasks.filter((task) => task.equipment && !isSure(task));
  if (!tasks.length) return null;
  if (silent.length === tasks.length)
    return tasks.length === 1 ? (
      <p>The recipe does not say which tools {fullName(tasks[0])} needs.</p>
    ) : (
      <p>
        The recipes do not say which tools are needed, so two tasks may need the
        oven at once.
      </p>
    );
  const several = schedule.equipment_answers.some(
    (answer) => answer.use === "shared",
  );
  return (
    <>
      {!schedule.conflicts.length && !silent.length && !unsure.length && (
        <p>
          {several
            ? "No question about a tool is open."
            : "No two tasks need the same tool at once."}
        </p>
      )}
      {!!silent.length && (
        <p>
          The recipes do not say which tools are needed for{" "}
          {listOf(silent.map(fullName))}, so{" "}
          {silent.length === 1 ? "it" : "these"} may need the oven at the same
          time as another task.
        </p>
      )}
      {!!unsure.length && (
        <p>
          <strong>Not compared:</strong>{" "}
          {unsure
            .map((task) => `${fullName(task)} (“${task.equipment}”)`)
            .join(", ")}
          . {unsure.length === 1 ? "Its time is" : "Their times are"} not
          certain, so check the tool yourself before you start.
        </p>
      )}
      <p className="text-quiet">
        Only the same words, or two ovens, are compared. Tools written in
        different words are not.
      </p>
    </>
  );
}

/** Which tasks need one tool at once, and what the cook says about it. Nothing here is needed to go on cooking. */
export function Equipment({
  schedule,
  parts,
  recorded,
  left,
  answers,
  said,
  time,
  nameOf,
  fullName,
}: {
  schedule: Schedule;
  parts: Part[];
  recorded: Set<string>;
  left: ScheduledTask[];
  answers: ReturnType<typeof useEquipmentAnswers>;
  /** What the last save here came to. */
  said: Said | null;
  time: (at: string) => string;
  /** The dish or batch of that ID. */
  nameOf: (scopeId: string) => string;
  /** The task with its dish. */
  fullName: (task: ScheduledTask) => string;
}) {
  const { chosen, choose, submit, busy, error } = answers;
  const unclear = new Set(schedule.unclear_task_ids);
  /** The recipe's own words for a task, also once its dish is recorded. */
  const about = (id: string) => {
    const [scope, , line] = id.split(":").map(decodeURIComponent);
    const part = parts.find((each) => each.scope.scope_id === scope);
    const action = part?.plan.document.engineering?.actions.find(
      (each) => each.id === line,
    );
    return {
      id,
      label: action?.label ?? "A task",
      dish: nameOf(scope),
      equipment: action?.equipment ?? "",
      temperature: action?.temperature,
      done: recorded.has(scope),
    };
  };
  const toolOf = (id: string) => about(id).equipment;

  const questions = questionsOf(schedule, Object.keys(chosen));
  const conflicts = questions.filter((each) => each.conflict);
  const others = questions.filter((each) => !each.conflict);

  const row = ({ key, task_ids, conflict, saved: answer }: Question) => {
    const tasks = task_ids.map(about);
    const tool = answer?.tool ?? tasks[0].equipment;
    const choice = chosen[key] ?? savedChoice(answer);
    const names = ` for ${tool}: ${tasks.map(({ label, dish }) => `${label}, ${dish}`).join(" and ")}`;
    const asksHeat =
      choice.use === "shared" &&
      (task_ids.some((id) => unclear.has(id)) || !!answer?.temperature);
    const under = tasks.filter(({ id }) => {
      const task = schedule.tasks.find((each) => each.id === id);
      return task?.started_at && !task.completed_at;
    });
    /** The cook said that they fit, and the temperatures of two of them do not. */
    const heatApart =
      answer?.use === "shared" &&
      schedule.takes_turns.some(
        (turn) =>
          turn.because === "temperature" &&
          turn.task_ids.every((id) => task_ids.includes(id)),
      );
    const option = (use: Choice["use"], text: string) => (
      <Radio
        name={"equipment:" + key}
        checked={choice.use === use}
        onChange={() => choose(key, { ...choice, use })}
      >
        {text}
        <span className="sr-only">{names}</span>
      </Radio>
    );
    return (
      <li key={key}>
        <Card className="p-4">
          <fieldset className="grid min-w-0 gap-2">
            <legend className="font-bold">{tool}</legend>
            {conflict && (
              <p>
                <strong>{CAUSES[conflict.cause]}</strong>{" "}
                {conflict.start_at && conflict.finish_at
                  ? `Together from ${time(conflict.start_at)} to ${time(conflict.finish_at)}.`
                  : "Their clock times are not known yet."}
              </p>
            )}
            <ul className="grid gap-1">
              {tasks.map(
                ({ id, label, dish, equipment, temperature, done }) => (
                  <li key={id}>
                    <strong>{label}</strong> · {dish} · “{equipment}”
                    {temperature
                      ? ` · “${temperature}”`
                      : unclear.has(id) && " · No temperature recorded"}
                    {done && " · Finished"}
                  </li>
                ),
              )}
            </ul>
            <p>
              {answer
                ? `Saved answer: ${SAID[answer.use]}${answer.temperature ? `, at ${answer.temperature} where the recipe is unclear` : ""}.`
                : "No answer is saved."}
              {heatApart &&
                (under.length > 1
                  ? " Their temperatures differ, and more than one of them is started."
                  : " Their temperatures differ, so they still take turns.")}
              {chosen[key] && " Your choice below is not saved yet."}
            </p>
            {option("exclusive", "One at a time")}
            {option("shared", "Room for all at once")}
            {option("", "No answer")}
            {choice.use === "shared" &&
              !heatApart &&
              tasks.some((t) => t.temperature) && (
                <p>
                  In an oven, tasks whose temperatures do not match still take
                  turns.
                </p>
              )}
            {asksHeat && (
              <Input
                label={
                  <>
                    Temperature where the recipe is unclear, such as 180 °C
                    <span className="sr-only">{names}</span>
                  </>
                }
                value={choice.temperature}
                maxLength={100}
                onChange={(e) =>
                  choose(key, { ...choice, temperature: e.target.value })
                }
              />
            )}
          </fieldset>
        </Card>
      </li>
    );
  };
  if (!left.length && !questions.length) return null;
  return (
    <section aria-label="Tools" className="grid w-full gap-3">
      <h3 className="text-lg leading-snug font-bold">Tools</h3>
      <Compared schedule={schedule} left={left} fullName={fullName} />
      {!!conflicts.length && (
        <p>
          <strong>
            {conflicts.length === 1
              ? "One question is open."
              : `${conflicts.length} questions are open.`}
          </strong>{" "}
          With your answer the rest is planned again. Tasks can move then, and
          the start and the finish can change or stay. You can cook without
          answering.
        </p>
      )}
      {!!questions.length && (
        <form
          noValidate
          className="grid justify-items-start gap-3"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            submit(questions, toolOf);
          }}
        >
          {!!conflicts.length && (
            <ul aria-label="Overlaps" className="grid w-full gap-3">
              {conflicts.map(row)}
            </ul>
          )}
          {!!others.length && (
            <>
              <h4 className="font-bold">Your other answers</h4>
              <ul aria-label="Other answers" className="grid w-full gap-3">
                {others.map(row)}
              </ul>
            </>
          )}
          <Button type="submit" busy={busy && "Saving…"}>
            Save answers and plan again
          </Button>
          <p role="status" className="empty:hidden">
            {said?.at === "tools" && said.words}
          </p>
          {error && <Problem>{error}</Problem>}
        </form>
      )}
    </section>
  );
}
