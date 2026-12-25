import { Button } from "../parts/Button";
import { More } from "../parts/More";
import { exact } from "../recipe/exact";
import { amountText, nameOf, plural, type Item } from "./lines";
import { useShoppingList } from "./ShoppingList";

const when = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** What was bought of an item, such as “3 lemons” or “candles”. */
function boughtText(item: Item) {
  const { food, received_amount: amount, received_unit: unit } = item;
  const name = nameOf(food, item);
  if (!amount) return name;
  const many = food && !["1"].includes(amount) && unit === "unit";
  return food
    ? `${amountText(exact(amount), unit ?? "unit")} ${many ? plural(name) : name}`
    : `${name}, ${amountText(exact(amount), unit ?? "unit")}`;
}

/** The last things that were bought, by purchase. Each purchase can be taken back as a whole. */
export function BoughtLately({ me }: { me: string }) {
  const { bought, boughtTruncated, waiting, giveBack } = useShoppingList();
  if (!bought.length) return null;
  const purchases = new Map<string, Item[]>();
  for (const item of bought) {
    const id = item.received_purchase_id ?? "";
    purchases.set(id, [...(purchases.get(id) ?? []), item]);
  }
  return (
    <More title="Bought lately">
      {boughtTruncated && (
        <p className="text-sm text-quiet">
          These are the {bought.length} things that were bought last.
        </p>
      )}
      <ul className="grid gap-4">
        {[...purchases].map(([id, items]) => {
          const [{ received_at, received_by }] = items;
          const time = received_at && when.format(new Date(received_at));
          const back = waiting.some(
            (each) => each.kind === "return" && each.purchase === id,
          );
          return (
            <li
              key={id}
              className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3"
            >
              <div className="grow basis-40">
                <p className="text-sm text-quiet">
                  {time} · {received_by === me ? "you" : received_by}
                </p>
                <ul>
                  {items.map((item) => (
                    <li key={item.id} className="wrap-anywhere">
                      {boughtText(item)}
                    </li>
                  ))}
                </ul>
              </div>
              <Button
                aria-label={`Take back what was bought on ${time}`}
                busy={back && "Taking back…"}
                onClick={() => giveBack(id)}
              >
                Take back
              </Button>
            </li>
          );
        })}
      </ul>
    </More>
  );
}
