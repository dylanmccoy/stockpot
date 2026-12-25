import { Link } from "react-router-dom";
import { Below } from "../pages/Frame";
import { useOnline } from "../pages/useOnline";
import { Button, buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";
import { isTicked, lineName, things, type Line } from "./lines";
import { useShoppingList } from "./ShoppingList";

/** The button that ends a trip to the shop. It is there while something is ticked. */
export function PutInStock({ lines }: { lines: Line[] }) {
  const { waiting, putInStock } = useShoppingList();
  const online = useOnline();
  const buying = waiting.find(({ kind }) => kind === "receive");
  const ticked = lines.filter(isTicked);
  if (!ticked.length && !buying) return null;
  const why = buying
    ? buying.state === "unanswered" &&
      "This is not saved yet. It is sent again by itself."
    : !online &&
      "You are offline. You can put this in stock once you are connected again.";
  return (
    <Below>
      <div data-ui className="bg-page py-2">
        <div className="mx-auto grid max-w-list gap-2 px-4">
          {why && (
            <p id="why-not-in-stock" className="text-center">
              {why}
            </p>
          )}
          <Button
            look="main"
            className="min-h-14 w-full text-lg"
            busy={buying && "Putting in stock…"}
            disabled={!online}
            focusableWhenDisabled
            aria-describedby={why ? "why-not-in-stock" : undefined}
            onClick={() => putInStock(ticked.flatMap(({ items }) => items))}
          >
            Put {things(ticked.length)} in stock
          </Button>
        </div>
      </div>
    </Below>
  );
}

/** Says which foods have to be counted before more of them can go in stock. */
export function NeedsCount() {
  const { left, forgetLeft } = useShoppingList();
  const uncounted = left.filter(({ problem }) => problem === "needs_count");
  if (!uncounted.length) return null;
  const names = [
    ...new Set(
      uncounted.map(({ item }) => lineName({ food: item.food, items: [item] })),
    ),
  ];
  return (
    <Card
      tone="notice"
      role="status"
      className="grid justify-items-start gap-3 p-4"
    >
      <p>
        <strong className="font-bold">
          Still on the list: {names.join(", ")}.
        </strong>{" "}
        Nobody knows how much of it is left at home. Count it in Stock first,
        then put it in stock here.
      </p>
      <div className="flex flex-wrap gap-2">
        <Link to="/stock" className={buttonLook({ look: "main" })}>
          Open Stock
        </Link>
        <Button onClick={() => forgetLeft("needs_count")}>Not now</Button>
      </div>
    </Card>
  );
}
