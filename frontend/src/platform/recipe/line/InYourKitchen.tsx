import { recorded } from "../../stockLevels";
import { stateWords } from "../../foodState";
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

/** What stock says of a food, in the words of Stock. */
export function stockSays({ mode, stock }: Held): string {
  if (mode === "untracked") return "Not tracked";
  if (mode === "always") return "Always there, so it is not counted";
  return stock.length ? stock.map(balance).join(" · ") : "Nothing recorded";
}

/** What there is of each food that the line has. */
export function InYourKitchen({ choices }: { choices: LineChoice[] }) {
  const foods = choices.filter(({ food }) => food);
  return (
    <Part title="In your kitchen">
      {!foods.length && (
        <p className="text-quiet">
          No food is chosen, so there is nothing to show.
        </p>
      )}
      <ul className="grid gap-1">
        {foods.map(({ requirement, choice, food, stock }) => (
          <li key={requirement + ":" + choice}>
            {food!.name}: <b className="font-bold">{stockSays(stock!)}</b>
          </li>
        ))}
      </ul>
    </Part>
  );
}
