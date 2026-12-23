import { useRef, useState, type FormEvent } from "react";
import type {
  EquipmentAnswer,
  EquipmentConflict,
  Part,
  Schedule,
  ScheduleRequest,
} from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import { usePanelRequest } from "./usePanelRequest";
import "./Equipment.css";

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
  save: (asked: ScheduleRequest) => Promise<boolean>,
) {
  const { run, busy, error, setError } = usePanelRequest();
  const [chosen, setChosen] = useState<Record<string, Choice>>({});
  const latest = useRef(chosen);
  latest.current = chosen;
  const choose = (key: string, choice: Choice) =>
    setChosen((all) => ({ ...all, [key]: choice }));

  function submit(questions: Question[], toolOf: (id: string) => string) {
    if (busy || !schedule) return;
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
    if (sameValue(equipment_answers, schedule.equipment_answers)) {
      setError("Choose an answer first.");
      return;
    }
    const sent = chosen;
    const { mode, ready_by_at, time_zone, plating_minutes } = schedule;
    void run(async () => {
      const done = await save({
        mode,
        ready_by_at,
        time_zone,
        plating_minutes,
        equipment_answers,
      });
      // What was chosen while it was on its way is not saved yet.
      if (done)
        setChosen(
          Object.fromEntries(
            Object.entries(latest.current).filter(
              ([key, choice]) => sent[key] !== choice,
            ),
          ),
        );
    });
  }
  return { chosen, choose, submit, busy, error };
}

const CAUSES: Record<EquipmentConflict["cause"], string> = {
  temperature: "These need an oven at different temperatures at once.",
  unclear_temperature:
    "These use an oven at once, and not every temperature is clear.",
  capacity: "These use an oven at once.",
  same_tool: "These use the same equipment at once.",
};
const SAID = {
  exclusive: "one at a time",
  shared: "room for all at once",
};

/** Which tasks use one tool at once, and what the cook says about it. Nothing here is needed to go on cooking. */
export function Equipment({
  schedule,
  parts,
  recorded,
  answers,
  time,
}: {
  schedule: Schedule;
  parts: Part[];
  recorded: Set<string>;
  answers: ReturnType<typeof useEquipmentAnswers>;
  time: (at: string) => string;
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
      dish: part?.name ?? "A dish",
      equipment: action?.equipment ?? "",
      temperature: action?.temperature,
      done: recorded.has(scope),
    };
  };
  const toolOf = (id: string) => about(id).equipment;

  // An answer set back to what is saved is no longer a change.
  const changed = (key: string, saved?: EquipmentAnswer) =>
    !!chosen[key] && !sameValue(meant(chosen[key]), savedChoice(saved));
  const saved = new Map(
    schedule.equipment_answers.map((each) => [keyOf(each), each]),
  );
  const questions = questionsOf(
    schedule,
    Object.keys(chosen).filter((key) => changed(key, saved.get(key))),
  );
  const conflicts = questions.filter((each) => each.conflict);
  const others = questions.filter((each) => !each.conflict);
  const compared = schedule.tasks.some((task) => task.equipment);

  const row = ({ key, task_ids, conflict, saved: answer }: Question) => {
    const tasks = task_ids.map(about);
    const tool = answer?.tool ?? tasks[0].equipment;
    const choice = chosen[key] ?? savedChoice(answer);
    const names = `for ${tool}: ${tasks.map(({ label, dish }) => `${label} in ${dish}`).join(", ")}`;
    const asksHeat =
      choice.use === "shared" &&
      (task_ids.some((id) => unclear.has(id)) || !!answer?.temperature);
    const option = (use: Choice["use"], text: string) => (
      <label>
        <input
          type="radio"
          name={"equipment:" + key}
          checked={choice.use === use}
          onChange={() => choose(key, { ...choice, use })}
        />
        <span>
          {text}
          <span className="visually-hidden"> {names}</span>
        </span>
      </label>
    );
    return (
      <li key={key}>
        <fieldset>
          <legend>{tool}</legend>
          {conflict && (
            <p className="cook-flag">
              <strong>{CAUSES[conflict.cause]}</strong>{" "}
              {conflict.start_at && conflict.finish_at
                ? `Together from ${time(conflict.start_at)} to ${time(conflict.finish_at)}.`
                : "Their clock times are not known yet."}
            </p>
          )}
          <ul>
            {tasks.map(({ id, label, dish, equipment, temperature, done }) => (
              <li key={id}>
                <strong>{label}</strong> · {dish} · “{equipment}”
                {temperature
                  ? ` · “${temperature}”`
                  : unclear.has(id) && " · No temperature recorded"}
                {done && " · Recorded"}
              </li>
            ))}
          </ul>
          <p>
            {answer
              ? `Saved answer: ${SAID[answer.use]}${answer.temperature ? `, at ${answer.temperature} where the recipe is unclear` : ""}.`
              : "No answer is saved."}
            {changed(key, answer) && " Your choice below is not saved yet."}
          </p>
          {option("exclusive", "One at a time")}
          {option("shared", "Room for all at once")}
          {option("", "No answer")}
          {choice.use === "shared" && conflict?.cause === "temperature" && (
            <p>
              Tasks at different temperatures still take turns. The others can
              share.
            </p>
          )}
          {asksHeat && (
            <label>
              <span>
                Temperature where the recipe is unclear, such as 180 °C
                <span className="visually-hidden"> {names}</span>
              </span>
              <input
                value={choice.temperature}
                maxLength={100}
                onChange={(e) =>
                  choose(key, { ...choice, temperature: e.target.value })
                }
              />
            </label>
          )}
        </fieldset>
      </li>
    );
  };
  if (!compared && !questions.length) return null;
  return (
    <section aria-label="Shared equipment">
      <h4>Shared equipment</h4>
      {!!conflicts.length && (
        <p className="cook-flag">
          <strong>
            {conflicts.length === 1
              ? "One overlap is open."
              : `${conflicts.length} overlaps are open.`}
          </strong>{" "}
          {schedule.finish_at
            ? "The start and finish hold only if these tasks can overlap."
            : schedule.tasks.some((task) => task.start_at)
              ? "The clock times hold only if these tasks can overlap."
              : "If these tasks cannot overlap, the plan has to change."}{" "}
          You can cook without answering.
        </p>
      )}
      {!conflicts.length && <p>No overlap is open.</p>}
      {compared && (
        <p>
          Only the same wording, or two ovens, are compared. Equipment written
          in different words is not.
        </p>
      )}
      {!!questions.length && (
        <form
          noValidate
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            submit(questions, toolOf);
          }}
        >
          {!!conflicts.length && (
            <ul aria-label="Overlaps" className="equipment-questions">
              {conflicts.map(row)}
            </ul>
          )}
          {!!others.length && (
            <>
              <h5>Your other answers</h5>
              <ul aria-label="Other answers" className="equipment-questions">
                {others.map(row)}
              </ul>
            </>
          )}
          <button type="submit" aria-disabled={busy}>
            Save answers and plan again
          </button>
          {busy && <p role="status">Saving the answers…</p>}
          {error && <p role="alert">{error}</p>}
        </form>
      )}
    </section>
  );
}
