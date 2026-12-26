import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Part, ScopedAction, Timer } from "../cookSessionApi";
import { sameValue } from "../draftMerge";
import { Button } from "../parts/Button";
import { Input, Select } from "../parts/Field";
import { More } from "../parts/More";
import { Problem } from "../parts/Section";
import { useKept } from "../recipes/useKept";
import { focusInPlace } from "../steadyPage";
import type { Attempts, NewTimer, Unanswered } from "../useCookSession";
import { usePanelRequest } from "../usePanelRequest";

const WEEK = 7 * 24 * 60 * 60;

/**
 * Every action a timer can be linked to, with the dish or batch it is in. Actions of one
 * recipe can share a label, so those are numbered.
 */
export const actionsOf = (parts: Part[]) =>
  parts.flatMap(({ scope, name, plan }) => {
    const actions = plan.document.engineering?.actions ?? [];
    return actions.map(({ id, label }) => {
      const alike = actions.filter((a) => a.label === label);
      const place = alike.findIndex((a) => a.id === id) + 1;
      const which = alike.length > 1 ? ` (${place} of ${alike.length})` : "";
      return {
        action: { scope_id: scope.scope_id, action_id: id } as ScopedAction,
        name: `${label}${which} in ${name}`,
      };
    });
  });

/** A start with no answer yet, and the timers there were before it. */
type Sent = { timer: NewTimer; before: string[]; attempt?: Unanswered };
/** An own timer as it is typed, and what was sent of it and of others. */
type Kept = {
  label: string;
  minutes: string;
  seconds: string;
  /** The step as the list has it, or nothing. */
  linked: string;
  sent: Sent[];
};
const EMPTY = { label: "", minutes: "", seconds: "", linked: "" };
const NOTHING: Kept = { ...EMPTY, sent: [] };
export type Start = (timer: NewTimer, attempts: Attempts) => Promise<boolean>;

const whole = (text: string) => (/^\d*$/.test(text) ? Number(text) : NaN);
const timerOf = ({ label, minutes, seconds, linked }: Kept): NewTimer => ({
  label: label.trim(),
  duration_seconds: whole(minutes) * 60 + whole(seconds),
  action: linked ? (JSON.parse(linked) as ScopedAction) : null,
});
const isFor = (timer: NewTimer) => (sent: Sent) => sameValue(sent.timer, timer);
/** Without this start, and without its words unless they are of another timer by now. */
const without = (kept: Kept, timer: NewTimer, made: boolean): Kept => ({
  ...kept,
  ...(made && sameValue(timerOf(kept), timer) && EMPTY),
  sent: kept.sent.filter((each) => !isFor(timer)(each)),
});

/** Takes the cook's own timer. This tab keeps what is typed for this cook until the timer started. */
export function OwnTimer({
  cook,
  parts,
  timers,
  start,
}: {
  cook: string;
  parts: Part[];
  timers: Timer[];
  start: Start;
}) {
  const { run, busy, error, setError } = usePanelRequest();
  const { shown, latest, change, refresh } = useKept(
    "own-timer " + cook,
    NOTHING,
  );
  const [invalid, setInvalid] = useState(false);
  const labelInput = useRef<HTMLInputElement>(null);
  const actions = actionsOf(parts).map(({ action, name }) => ({
    value: JSON.stringify(action),
    name,
  }));
  /** The cook may have another recipe since, without the step. */
  const linked = actions.some(({ value }) => value === shown.linked)
    ? shown.linked
    : "";
  const [typedBefore] = useState(!sameValue({ ...shown, sent: [] }, NOTHING));
  const type = (words: Partial<Kept>) =>
    change((kept) => ({ ...kept, ...words }));

  // The reply to a start was lost or came to a page that was left, but there is now a timer like
  // it, from here or from another device.
  useEffect(() => {
    if (busy) return;
    const now = latest();
    const next = now.sent.reduce(
      (kept, { timer, before }) =>
        timers.some(
          (t) =>
            !before.includes(t.id) &&
            sameValue(
              [t.label, t.duration_seconds, t.action],
              [timer.label, timer.duration_seconds, timer.action],
            ),
        )
          ? without(kept, timer, true)
          : kept,
      now,
    );
    if (next.sent.length < now.sent.length) {
      change(() => next);
      setError("");
    } else refresh();
  }, [timers, busy, latest, change, refresh, setError]);

  const begin = (timer: NewTimer) =>
    start(timer, {
      get: () => latest().sent.find(isFor(timer))?.attempt,
      keep: (attempt) =>
        change((kept) => ({
          ...kept,
          sent: kept.sent.map((each) =>
            isFor(timer)(each) ? { ...each, attempt } : each,
          ),
        })),
      settle: (made) => change((kept) => without(kept, timer, made)),
    });
  const send = (timer: NewTimer) =>
    run(async () => {
      const started = await begin(timer).finally(() =>
        // Nothing of it went out, such as without a connection.
        change((kept) => ({
          ...kept,
          sent: kept.sent.filter(({ attempt }) => attempt),
        })),
      );
      // The cook may be somewhere else by the time the answer comes.
      const { activeElement, body } = document;
      const form = labelInput.current?.form;
      if (started && (activeElement === body || form?.contains(activeElement)))
        focusInPlace(labelInput.current);
    });

  function submit(event: FormEvent) {
    event.preventDefault();
    const timer = timerOf({ ...shown, linked });
    const valid =
      !!timer.label &&
      timer.duration_seconds >= 1 &&
      timer.duration_seconds <= WEEK;
    setInvalid(!valid);
    if (!valid || busy) return;
    const before = timers.map((t) => t.id);
    // The first one of an unanswered start stays, so a timer it made still counts as new.
    change((kept) => ({
      ...kept,
      linked,
      sent: kept.sent.some(isFor(timer))
        ? kept.sent
        : [...kept.sent, { timer, before }],
    }));
    void send(timer);
  }
  return (
    <More
      title="Start a timer"
      className="w-full"
      open={typedBefore || undefined}
    >
      <form
        onSubmit={submit}
        noValidate
        className="grid max-w-text justify-items-start gap-3"
      >
        <Input
          label="Timer name"
          ref={labelInput}
          value={shown.label}
          maxLength={100}
          onChange={(e) => type({ label: e.target.value })}
          className="w-full"
        />
        <div className="grid w-full grid-cols-2 gap-3">
          <Input
            label="Minutes"
            inputMode="numeric"
            value={shown.minutes}
            onChange={(e) => type({ minutes: e.target.value.trim() })}
          />
          <Input
            label="Seconds"
            inputMode="numeric"
            value={shown.seconds}
            onChange={(e) => type({ seconds: e.target.value.trim() })}
          />
        </div>
        {!!actions.length && (
          <Select
            label="Step (optional)"
            value={linked}
            onChange={(e) => type({ linked: e.target.value })}
            className="w-full"
          >
            <option value="">No step</option>
            {actions.map(({ value, name }) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </Select>
        )}
        <Button type="submit" look="main" busy={busy && "Starting the timer…"}>
          Start timer
        </Button>
        {invalid && (
          <Problem>
            Name the timer and give it whole minutes or seconds, up to 7 days.
          </Problem>
        )}
        {error && <Problem>{error}</Problem>}
      </form>
    </More>
  );
}
