import { useId, type ReactNode } from "react";
import { readableText } from "../../readableAmount";
import type { Recipe } from "../../api";
import { readsSize } from "../lineWords";
import type { Plan, PlannedNeed } from "./choices";

/** What a line comes to. It is said in words, so the look is only an extra. */
const STATUS = {
  had: "On hand",
  low: "Running low",
  missing: "Missing",
  unsure: "Not sure",
  left_out: "Left out",
};
/** An amount of the server for people. Eggs are counted without a unit. */
export function plannedAmount(
  display: string | null | undefined,
  estimated?: boolean | null,
) {
  const words = readableText(display ?? "").replace(/ units?$/, "");
  return estimated && /^\d/.test(words) ? "about " + words : words;
}
/** Whether the number that the server counts is the size of one piece. */
export const isSize = (
  { document }: Recipe,
  { id, ingredient_id, selection }: PlannedNeed,
) =>
  document.ingredients.some(
    (line) =>
      line.id === ingredient_id &&
      line.interpretation?.requirements.some(
        (each) =>
          each.id === id &&
          each.choices.some(
            (choice) =>
              choice.id === selection.choice_id && readsSize(line.text, choice),
          ),
      ),
  );
export type Status = Plan["summary"]["lines"][number]["status"];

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
          className={look + "min-h-13 rounded-md hover:bg-hover"}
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
