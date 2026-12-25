import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  minutesOf,
  type Schedule,
  type ScheduleRequest,
} from "./cookSessionApi";
import { sameValue } from "./draftMerge";
import { Button } from "./parts/Button";
import { Input } from "./parts/Field";
import { Radio } from "./parts/Radio";
import { Problem } from "./parts/Section";
import type { useCookSession } from "./useCookSession";
import { usePanelRequest } from "./usePanelRequest";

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

/** Whether both ask for the same plan. The server writes 5.0 minutes as 5. */
const asksSame = (typed: Typed, saved: Typed) =>
  typed.mode === saved.mode &&
  (typed.mode === "start_now" || typed.readyBy === saved.readyBy) &&
  (typed.plating === saved.plating ||
    minutesOf(typed.plating) === minutesOf(saved.plating));

/** Asks when to cook. What was typed stays until it is saved. */
export function ScheduleForm({
  schedule,
  behind,
  zone: named,
  save,
  onType,
  onSaved,
}: {
  schedule: Schedule | null;
  /** A newer one was saved, which the cook has not seen. */
  behind: boolean;
  /** The place whose time this device shows, if the plan has another one. */
  zone: string | null;
  /** Whether it was saved. */
  save: ReturnType<typeof useCookSession>["saveSchedule"];
  onType: () => void;
  /** It was, and nothing was typed since. */
  onSaved: () => void;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  const [typed, setTyped] = useState<Typed | null>(null);
  const latest = useRef(typed);
  latest.current = typed;
  const target = useRef<HTMLInputElement>(null);
  const saved = typedFrom(schedule);
  const shown = typed ?? saved;
  const type = (change: Partial<Typed>) => {
    setTyped({ ...shown, ...change });
    // It was about what was typed before.
    setError("");
    onType();
  };
  // A read can show that a save without an answer did arrive.
  useEffect(() => {
    if (busy || !typed || !schedule || !asksSame(typed, saved)) return;
    setTyped(null);
    setError("");
    onSaved();
  }, [schedule]); // eslint-disable-line react-hooks/exhaustive-deps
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
      setError(
        "A newer plan is not on this page yet. Load it before you replace it.",
      );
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
      if (!done || !sameValue(latest.current, shown)) return;
      setTyped(null);
      onSaved();
    });
  }
  const mode = (value: Typed["mode"], text: string) => (
    <Radio
      name="schedule-mode"
      checked={shown.mode === value}
      onChange={() => type({ mode: value })}
    >
      {text}
    </Radio>
  );
  const unsaved = !!typed && !asksSame(typed, saved) && !busy;
  return (
    <form
      onSubmit={submit}
      noValidate
      className="grid justify-items-start gap-3"
    >
      <fieldset className="grid min-w-0">
        <legend className="font-semibold">When to cook</legend>
        {mode("start_now", "Start now")}
        {mode("ready_by", "Be ready by a time")}
      </fieldset>
      {shown.mode === "ready_by" && (
        <Input
          ref={target}
          type="datetime-local"
          label="Ready by"
          hint={named && `By the clock of this device, in ${named} time`}
          value={shown.readyBy}
          onChange={(e) => type({ readyBy: e.target.value })}
        />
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
      <Input
        label="Plating time at the end (min)"
        inputMode="decimal"
        value={shown.plating}
        maxLength={32}
        onChange={(e) => type({ plating: e.target.value })}
      />
      <Button
        type="submit"
        look={schedule && !unsaved ? "plain" : "main"}
        busy={busy && "Saving…"}
      >
        {schedule ? "Save a new plan" : "Save plan"}
      </Button>
      {unsaved && !error && <p>What you typed is not saved yet.</p>}
      {error && <Problem>{error}</Problem>}
    </form>
  );
}
