import { Link } from "react-router-dom";
import { Below } from "../pages/Frame";
import { useLinkTo } from "../pages/address";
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
  const off = !!buying || !online;
  return (
    <Below>
      <div data-ui className="mx-auto max-w-list px-4 pb-2">
        <div className={off ? "grid gap-2 rounded-lg bg-page" : "grid"}>
          {why && (
            <p id="why-not-in-stock" className="px-2 pt-2 text-center">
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
  const link = useLinkTo("/stock");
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
        <Link {...link} className={buttonLook({ look: "main" })}>
          Open Stock
        </Link>
        <Button onClick={() => forgetLeft("needs_count")}>Not now</Button>
      </div>
    </Card>
  );
}
