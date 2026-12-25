import { useId, useState } from "react";
import { Button } from "../parts/Button";
import { Input, Select } from "../parts/Field";
import type { Leftover } from "./answers";
import { nextDay, placeWords } from "./words";

const SLOTS = ["breakfast", "lunch", "dinner", "snack"] as const;
/** The server takes no more. */
const MOST = 1000;

/** How much is left over and where that goes. The first portion goes to tomorrow's lunch. */
export function LeftoversRow({
  title,
  of,
  rest,
  today,
  blocked,
  onRest,
}: {
  title: string;
  /** What it is left over from, for the names of the buttons. */
  of: string;
  rest?: Leftover;
  /** Where this device is, such as 2026-12-25. */
  today: string;
  /** Why it cannot be used now, or "". What is there can still be taken away. */
  blocked: string;
  onRest: (rest: Leftover | undefined) => void;
}) {
  const words = useId();
  const [changing, setChanging] = useState(false);
  const portions = rest?.portions ?? 0;
  const set = (count: number) =>
    onRest(
      count
        ? {
            ...(rest ?? { planned_on: nextDay(today), slot: "lunch" }),
            portions: count,
          }
        : undefined,
    );
  const about = <span className="sr-only"> for leftovers of {of}</span>;
  const passed = !!rest && rest.planned_on < today;
  const step = (by: 1 | -1, sign: string, how: string) => (
    <span className="rounded-lg bg-notice">
      <Button
        icon
        look="bare"
        aria-label={`${how} leftovers of ${of}`}
        aria-describedby={words}
        disabled={by < 0 ? !portions : !!blocked || portions >= MOST}
        focusableWhenDisabled
        onClick={() => set(portions + by)}
      >
        {sign}
      </Button>
    </span>
  );
  return (
    <div className="grid gap-3 border-t border-line py-4 last:border-b">
      <div className="flex items-center justify-between gap-4">
        <div className="grid justify-items-start">
          <h3 className="text-lg font-bold">{title}</h3>
          <p id={words} className="text-sm text-quiet">
            {blocked
              ? blocked
              : rest
                ? "Goes to " + placeWords(rest, today)
                : "None"}
            {passed && !blocked && ". This day has passed"}
          </p>
          {rest && !blocked && (
            <Button
              look="link"
              className="-ml-2"
              aria-expanded={changing}
              onClick={() => setChanging(!changing)}
            >
              Change the day
              {about}
            </Button>
          )}
        </div>
        <div className="flex flex-none items-center gap-2">
          {step(-1, "−", "Fewer")}
          <output className="min-w-10 text-center text-xl font-bold">
            {portions}
            <span className="sr-only"> portions of {of}</span>
          </output>
          {step(1, "+", "More")}
        </div>
      </div>
      {rest && changing && !blocked && (
        <div className="grid gap-3 md:grid-cols-2">
          <Input
            label={<>Day{about}</>}
            type="date"
            value={rest.planned_on}
            onChange={(e) =>
              e.target.value && onRest({ ...rest, planned_on: e.target.value })
            }
          />
          <Select
            label={<>Meal{about}</>}
            value={rest.slot}
            onChange={(e) =>
              onRest({ ...rest, slot: e.target.value as Leftover["slot"] })
            }
          >
            {SLOTS.map((slot) => (
              <option key={slot} value={slot}>
                {slot[0].toUpperCase() + slot.slice(1)}
              </option>
            ))}
          </Select>
        </div>
      )}
    </div>
  );
}
