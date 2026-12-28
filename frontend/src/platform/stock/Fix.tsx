import type { ReactNode, RefObject } from "react";
import { Button } from "../parts/Button";
import { LEVELS } from "../stockLevels";
import type { Corrections, Entry, Exact } from "./useCorrections";
import { unitName, type StockedFood } from "./words";

export type Fix = {
  food: StockedFood;
  corrections: Corrections;
  /** Reads the stock again. */
  onLook: () => void;
  /** Stands above everything on the page. See `drawInPlace`. */
  room: RefObject<HTMLElement | null>;
};

/** Whether something of this food is on its way or waits for an answer. */
export const isHeld = ({
  food,
  corrections,
}: Pick<Fix, "food" | "corrections">) => !!corrections.entries[food.id]?.change;

export const ACTIONS: Record<Exact["action"], string> = {
  recalibrate: "Counted",
  add: "Added",
  remove: "Removed",
};
/** What a cook filled in, in short. */
export const exactWords = ({ action, amount, unit, level }: Exact) =>
  unit === "presence"
    ? action === "recalibrate"
      ? (LEVELS[level] ?? "")
      : ACTIONS[action]
    : amount && `${amount} ${unitName(unit)}`;

/** What of these entries was chosen or typed, in short. */
export const chosenWords = ({
  level,
  typed,
  exact,
}: Pick<Entry, "level" | "typed" | "exact">) =>
  [
    level && LEVELS[level.value],
    ...Object.values(typed ?? {}).map(({ value, unit }) =>
      [value, unit && unitName(unit)].filter(Boolean).join(" "),
    ),
    exact && exactWords(exact.fields),
  ]
    .filter(Boolean)
    .join(", ");

/** Says that the stock is another than what an entry was made for. */
export function Moved({
  now,
  unread,
  onLook,
  children,
}: {
  /** What there is now, such as “Soy sauce is Out now.” */
  now: string;
  /** It is not known yet what there is now. */
  unread: boolean;
  onLook: () => void;
  children?: ReactNode;
}) {
  return (
    <div role="status" className="grid justify-items-start gap-2">
      <p>
        Its stock was changed meanwhile, so this was not saved.{" "}
        {unread ? "What there is now could not be read yet." : now}
      </p>
      {unread ? <Button onClick={onLook}>Look again</Button> : children}
    </div>
  );
}
