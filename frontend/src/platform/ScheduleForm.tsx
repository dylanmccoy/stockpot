import { useRef, useState, type FormEvent } from "react";
import type { Schedule, ScheduleRequest } from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import { usePanelRequest } from "./usePanelRequest";
import "./ScheduleForm.css";

const HOUR = 3_600_000;

type Typed = {
  mode: ScheduleRequest["mode"];
  /** A local date and time of this device, such as 2027-01-01T18:30. */
  readyBy: string;
  plating: string;
};

/** An instant as this device's own date and time, to the minute. */
function localInput(at: Date) {
  const two = (value: number) => String(value).padStart(2, "0");
  const year = String(at.getFullYear()).padStart(4, "0");
  return `${year}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`;
}
const typedFrom = (saved: Schedule | null): Typed => ({
  mode: saved?.mode ?? "start_now",
  readyBy: saved?.ready_by_at ? localInput(new Date(saved.ready_by_at)) : "",
  plating: saved?.plating_minutes ?? "0",
});

/** Asks when to cook. What was typed stays until it is saved. */
export function ScheduleForm({
  schedule,
  behind,
  save,
}: {
  schedule: Schedule | null;
  /** A newer one was saved, which the cook has not seen. */
  behind: boolean;
  /** Whether it was saved. */
  save: (asked: ScheduleRequest) => Promise<boolean>;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  const [typed, setTyped] = useState<Typed | null>(null);
  const latest = useRef(typed);
  latest.current = typed;
  const target = useRef<HTMLInputElement>(null);
  const saved = typedFrom(schedule);
  const shown = typed ?? saved;
  const type = (change: Partial<Typed>) => setTyped({ ...shown, ...change });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  // A time that was not changed keeps its instant, which its clock time alone does not tell when it comes twice.
  const readyBy = new Date(
    schedule?.ready_by_at && shown.readyBy === saved.readyBy
      ? schedule.ready_by_at
      : shown.readyBy,
  );
  const twice = [-HOUR, HOUR].some(
    (apart) =>
      !Number.isNaN(readyBy.getTime()) &&
      localInput(new Date(readyBy.getTime() + apart)) === localInput(readyBy),
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (behind) {
      setError("A newer schedule was saved. Load it before you replace it.");
      return;
    }
    if (shown.mode === "ready_by") {
      const wrong = Number.isNaN(readyBy.getTime())
        ? "Give the date and time to be ready by."
        : localInput(readyBy) !== shown.readyBy.slice(0, 16)
          ? "The clocks skip that time on that day. Give another one."
          : "";
      if (wrong) {
        setError(wrong);
        target.current?.focus();
        return;
      }
    }
    // Kept even if nothing was typed, so another device's schedule cannot replace what was sent.
    setTyped(shown);
    void run(async () => {
      const done = await save({
        mode: shown.mode,
        ready_by_at: shown.mode === "ready_by" ? readyBy.toISOString() : null,
        time_zone: zone,
        plating_minutes: shown.plating.trim(),
        equipment_answers: schedule?.equipment_answers ?? [],
      });
      if (done && sameValue(latest.current, shown)) setTyped(null);
    });
  }
  const mode = (value: Typed["mode"], text: string) => (
    <label>
      <input
        type="radio"
        name="schedule-mode"
        checked={shown.mode === value}
        onChange={() => type({ mode: value })}
      />
      {text}
    </label>
  );
  return (
    <form onSubmit={submit} noValidate>
      <fieldset className="schedule-mode">
        <legend>When to cook</legend>
        {mode("start_now", "Start now")}
        {mode("ready_by", "Be ready by a time")}
      </fieldset>
      {shown.mode === "ready_by" && (
        <label>
          Ready by, in this device’s time zone ({zone})
          <input
            ref={target}
            type="datetime-local"
            value={shown.readyBy}
            onChange={(e) => type({ readyBy: e.target.value })}
          />
        </label>
      )}
      {shown.mode === "ready_by" && twice && (
        <p role="status">
          The clocks go back, so this time comes twice. This is{" "}
          {readyBy.toLocaleTimeString(undefined, {
            hour: "numeric",
            minute: "2-digit",
            timeZoneName: "short",
          })}
          .
        </p>
      )}
      <label>
        Plating time at the end (min)
        <input
          inputMode="decimal"
          value={shown.plating}
          maxLength={32}
          onChange={(e) => type({ plating: e.target.value })}
        />
      </label>
      <button type="submit" aria-disabled={busy}>
        {schedule ? "Save a new schedule" : "Save schedule"}
      </button>
      {busy && <p role="status">Saving the schedule…</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
