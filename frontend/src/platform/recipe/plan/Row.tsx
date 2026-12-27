import { useId, type ReactNode } from "react";
import { readableText } from "../../readableAmount";
import type { Amount, Choice } from "../../IngredientReview";
import { exact, over, written } from "../exact";
import { readsSize } from "../lineWords";
import type { Plan } from "./choices";

/** What a line comes to. It is said in words, so the look is only an extra. */
const STATUS = {
  had: "On hand",
  low: "Running low",
  missing: "Missing",
  unsure: "Not sure",
  left_out: "Left out",
};
/** What the server says a line comes to. Everything but the words is null while nobody knows. */
type Planned = {
  display: string | null;
  estimated?: boolean | null;
  amount?: object | null;
  scale_factor?: string | null;
};

/**
 * An amount of the server for people. Eggs are counted without a unit. `display` may be newer than
 * the line. “9-inch pie crust” is one crust of 9 inches and not nine, so that has no amount.
 */
export function plannedAmount(
  line: string,
  { display, estimated, amount, scale_factor }: Planned,
  newer?: string | null,
) {
  const { unit, value, max } = (amount ?? {}) as Partial<Amount>;
  const counted = value ?? max;
  if (counted && scale_factor) {
    const own = written(over(exact(counted), exact(scale_factor)));
    if (readsSize(line, { amount: { unit, value: own } } as Choice)) return "";
  }
  const words = readableText(newer ?? display ?? "").replace(/ units?$/, "");
  return estimated && /^\d/.test(words) ? "about " + words : words;
}
export type Status = NonNullable<Plan["summary"]>["lines"][number]["status"];

export const StatusWord = ({ status }: { status: Status }) => (
  <span
    className={
      "flex-none text-sm " +
      (status === "missing" || status === "unsure"
        ? "rounded-round bg-notice px-3 py-1 font-semibold"
        : "text-quiet")
    }
  >
    {STATUS[status]}
  </span>
);

/** One food with its amount and how it stands. A press shows what can be changed about it. */
export function Row({
  food,
  amount,
  status,
  note,
  open,
  onOpen,
  children,
}: {
  food: string;
  amount: string;
  status?: Status;
  /** What needs an answer, or what was chosen. It shows while the row is closed too. */
  note?: ReactNode;
  open: boolean;
  /** Left out where nothing can be changed. */
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const words = (
    <>
      <span className="grow basis-32 text-left">
        <b className="font-bold">{food}</b>
        {amount && <span className="text-quiet"> {amount}</span>}
      </span>
      {status && <StatusWord status={status} />}
    </>
  );
  const look = "flex w-full items-center gap-3 py-2 ";
  return (
    <li className="border-b border-line last:border-b-0">
      {onOpen ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onOpen}
          className={
            look +
            "presses min-h-13 rounded-md hover:bg-hover motion-safe:transition"
          }
        >
          {words}
          <span aria-hidden="true" className="w-5 flex-none text-quiet">
            {open ? "−" : "+"}
          </span>
        </button>
      ) : (
        <div className={look + "min-h-11"}>{words}</div>
      )}
      {note && (
        <div className="grid justify-items-start gap-2 pb-3">{note}</div>
      )}
      <div id={id} hidden={!open}>
        {open && <div className="grid gap-4 pt-1 pb-5">{children}</div>}
      </div>
    </li>
  );
}
