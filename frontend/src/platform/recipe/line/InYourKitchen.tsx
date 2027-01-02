import type { ReactNode, Ref } from "react";
import { recorded } from "../../stockLevels";
import { stateWords } from "../../foodState";
import type { Reason } from "../marks";
import { Part } from "./Part";
import type { LineChoice } from "./useLineFood";

type Held = NonNullable<LineChoice["stock"]>;

const balance = (held: Held["stock"][number]) =>
  [
    (held.estimated ? "about " : "") + recorded(held.value, held.unit),
    stateWords(held.state),
    held.stale && "needs a count",
  ]
    .filter(Boolean)
    .join(", ");

const SINCE = "counted before it was tracked by level";

/** What stock says of a food, in the words of Stock. */
export function stockSays({ mode, stock, counted }: Held): string {
  if (mode === "untracked") return "Not tracked";
  if (mode === "always") return "Always there, so it is not counted";
  // Only while nobody has given a level since.
  if (counted.length)
    return counted
      .map((each) => balance(each) + (each.stale ? "" : ", " + SINCE))
      .join(" · ");
  return stock.length ? stock.map(balance).join(" · ") : "Nothing recorded";
}

/** What there is of each food that the line has. `children` says why some of it is “Not sure”. */
export function InYourKitchen({
  choices,
  unsure,
  headingRef,
  children,
}: {
  /** Null while nobody knows them. */
  choices: LineChoice[] | null;
  /** Why the line is “Not sure”. What those say is not said here as well. */
  unsure: Reason[];
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  const foods = (choices ?? []).filter(({ food }) => food);
  const told = ({ id }: { id: string }) =>
    unsure.some(({ cause, food }) => cause === "untracked" && food?.id === id);
  const shown = foods.filter(({ food }) => !told(food!));
  return (
    <Part title="In your kitchen" headingRef={headingRef}>
      {choices && !foods.length && !unsure.length && (
        <p className="text-quiet">
          No food is chosen, so there is nothing to show.
        </p>
      )}
      {shown.length > 0 && (
        <ul className="grid gap-1">
          {shown.map(({ requirement, choice, food, stock }) => (
            <li key={requirement + ":" + choice}>
              {food!.name}: <b className="font-bold">{stockSays(stock!)}</b>
            </li>
          ))}
        </ul>
      )}
      {children}
    </Part>
  );
}
