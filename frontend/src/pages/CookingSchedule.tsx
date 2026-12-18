import { useEffect, useState } from "react";
import type { CookingDish, CookingSchedule as Schedule, CookingSession, SessionChange } from "../types";
import styles from "./Cooking.module.css";
import { formatDateTime } from "../lib/format";

type SavedRequest = NonNullable<CookingSession["progress"]["schedule_request"]>;

function localInput(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function CookingSchedule({ schedule, dishes, request, disabled, onChange }: {
  schedule?: Schedule | null;
  dishes: CookingDish[];
  request?: SavedRequest | null;
  disabled: boolean;
  onChange: (change: Omit<SessionChange, "revision">) => void;
}) {
  const [mode, setMode] = useState<"start_now" | "ready_by">(request?.mode ?? "start_now");
  const [target, setTarget] = useState(() => localInput(request?.target));
  const [selected, setSelected] = useState<Record<string, number[]>>(request?.component_consumers ?? {});
  useEffect(() => {
    setMode(request?.mode ?? "start_now");
    setTarget(localInput(request?.target));
    setSelected(request?.component_consumers ?? {});
  }, [request]);
  const linked = dishes.flatMap((dish, index) => {
    const parent = dish.component_parent_index;
    return parent !== null && parent !== undefined && dishes[parent]?.steps.length
      ? [{ dish, index, parent: dishes[parent] }] : [];
  });
  const selectedSteps = (index: number, parent: CookingDish) =>
    selected[index] ?? parent.steps.map((step) => step.id);
  const missingSelection = linked.some(({ index, parent }) => !selectedSteps(index, parent).length);
  return (
    <section className={styles.dish} aria-label="Guided schedule">
      <h2>Guided schedule</h2>
      <form className={styles.controls} onSubmit={(event) => {
        event.preventDefault();
        const component_consumers = Object.fromEntries(linked.map(({ index, parent }) =>
          [String(index), selectedSteps(index, parent)]));
        if (mode === "ready_by") {
          const date = new Date(target);
          if (!target || !Number.isFinite(date.getTime())) return;
          // Preserve the original offset during a repeated daylight-saving hour.
          const readyBy = request?.target && target === localInput(request.target)
            ? request.target : date.toISOString();
          onChange({ action: "schedule", schedule_mode: mode, ready_by: readyBy, component_consumers });
        } else {
          onChange({ action: "schedule", schedule_mode: mode, component_consumers });
        }
      }}>
        <label>Schedule from
          <select value={mode} disabled={disabled} onChange={(event) => setMode(event.target.value as typeof mode)}>
            <option value="start_now">Start now</option>
            <option value="ready_by">Ready by</option>
          </select>
        </label>
        {mode === "ready_by" && <label>Ready by date and time
          <input type="datetime-local" required value={target} disabled={disabled}
            onChange={(event) => setTarget(event.target.value)} />
        </label>}
        {linked.map(({ dish, index, parent }) => <fieldset key={index} disabled={disabled}>
          <legend>Use {dish.component_path ?? dish.title} in {parent.title} at</legend>
          {parent.steps.map((step) => {
            const checked = selectedSteps(index, parent).includes(step.id);
            return <label key={step.id}><input type="checkbox" checked={checked}
              onChange={(event) => setSelected({ ...selected, [index]: event.target.checked
                ? [...selectedSteps(index, parent), step.id]
                : selectedSteps(index, parent).filter((id) => id !== step.id) })} /> {step.text}</label>;
          })}
        </fieldset>)}
        {missingSelection && <p role="status">Choose at least one consuming step for each linked preparation.</p>}
        <button type="submit" disabled={disabled || missingSelection}>Calculate schedule</button>
        {schedule && <button type="button" disabled={disabled}
          onClick={() => onChange({ action: "schedule", schedule_mode: "off" })}>
          Return to self-paced cooking
        </button>}
      </form>
      {schedule && <>
        {schedule.start && schedule.finish && <p>Start {formatDateTime(schedule.start)} · Estimated finish {formatDateTime(schedule.finish)}</p>}
        {schedule.target && <p>Ready-by target {formatDateTime(schedule.target)}</p>}
        {schedule.incomplete && <p role="status">Some durations or dependencies are missing. Only tasks with known timing can be shown.</p>}
        {schedule.delay_minutes > 0 && <p role="status">
          {schedule.incomplete ? `Known work needs at least ${schedule.delay_minutes} more minutes than the target allows.`
            : schedule.optimal ? `The target needs at least ${schedule.delay_minutes} more minutes.`
              : `This plan finishes ${schedule.delay_minutes} minutes after the target. Another order may finish earlier.`}
          {schedule.earliest_finish && <> Earliest estimated finish {formatDateTime(schedule.earliest_finish)}.</>}
        </p>}
        <ol>{schedule.tasks.map((task) => <li key={task.dish_index + ":" + task.step_id}>
          <strong>{task.dish} · {task.label}</strong>
          {task.start && <span> · Start {formatDateTime(task.start)}</span>}
          {task.active_minutes === null ? <span> · Active duration unknown</span> :
            <span> · {task.active_minutes} min active</span>}
          {task.passive_minutes === null ? <span> · Passive duration unknown</span> :
            <span> · {task.passive_minutes} min passive</span>}
          {task.end && <span> · Finish {formatDateTime(task.end)}</span>}
          {!task.start && !schedule.incomplete && <span> · Unable to schedule dependencies</span>}
        </li>)}</ol>
      </>}
    </section>
  );
}
