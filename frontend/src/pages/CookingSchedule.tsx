import { useState } from "react";
import type { CookingSchedule as Schedule, SessionChange } from "../types";
import styles from "./Cooking.module.css";

function displayInstant(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium", timeStyle: "short",
  }).format(new Date(value));
}

export function CookingSchedule({ schedule, disabled, onChange }: {
  schedule?: Schedule | null;
  disabled: boolean;
  onChange: (change: Omit<SessionChange, "revision">) => void;
}) {
  const [mode, setMode] = useState<"start_now" | "ready_by">("start_now");
  const [target, setTarget] = useState("");
  return (
    <section className={styles.dish} aria-label="Guided schedule">
      <h2>Guided schedule</h2>
      <form className={styles.controls} onSubmit={(event) => {
        event.preventDefault();
        if (mode === "ready_by") {
          const date = new Date(target);
          if (!target || !Number.isFinite(date.getTime())) return;
          onChange({ action: "schedule", schedule_mode: mode, ready_by: date.toISOString() });
        } else {
          onChange({ action: "schedule", schedule_mode: mode });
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
        <button type="submit" disabled={disabled}>Calculate schedule</button>
        {schedule && <button type="button" disabled={disabled}
          onClick={() => onChange({ action: "schedule", schedule_mode: "off" })}>
          Return to self-paced cooking
        </button>}
      </form>
      {schedule && <>
        <p>Start {displayInstant(schedule.start)} · Estimated finish {displayInstant(schedule.finish)}</p>
        {schedule.target && <p>Ready-by target {displayInstant(schedule.target)}</p>}
        {schedule.incomplete && <p role="status">Some durations or dependencies are missing. This estimate is incomplete.</p>}
        {schedule.delay_minutes > 0 && <p role="status">
          The target needs at least {schedule.delay_minutes} more minutes. Earliest estimated finish {displayInstant(schedule.earliest_finish)}.
        </p>}
        <ol>{schedule.tasks.map((task) => <li key={task.dish_index + ":" + task.step_id}>
          <strong>{task.dish} · {task.label}</strong>
          {task.start && <span> · Start {displayInstant(task.start)}</span>}
          {task.active_minutes === null ? <span> · Active duration unknown</span> :
            <span> · {task.active_minutes} min active</span>}
          {task.passive_minutes === null ? <span> · Passive duration unknown</span> :
            <span> · {task.passive_minutes} min passive</span>}
          {task.end && <span> · Finish {displayInstant(task.end)}</span>}
          {!task.start && <span> · Unable to schedule dependencies</span>}
        </li>)}</ol>
      </>}
    </section>
  );
}
