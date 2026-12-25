import type { RefObject } from "react";
import { Button } from "../parts/Button";
import { More } from "../parts/More";
import { itemAmount, listed, ownWords, titleOf, type Item } from "./lines";
import { useShoppingList } from "./ShoppingList";
import { useNextFocus } from "./useNextFocus";

const when = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** What was bought of an item, such as “3 lemons” or “candles”. */
function boughtText(item: Item) {
  const got: Item = {
    ...{ ...item, amount: item.received_amount, unit: item.received_unit },
    ...{ package_size: null, packages: null },
  };
  return got.food
    ? titleOf([got])
    : ownWords(got.name, itemAmount(got), "bought");
}

/** The last things that were bought, by purchase. Each purchase can be taken back as a whole. */
export function BoughtLately({
  me,
  title,
}: {
  me: string;
  /** Takes the focus once the last purchase was taken back. */
  title: RefObject<HTMLElement | null>;
}) {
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
        {[...purchases].map(([id, items]) => (
          <Purchase
            key={id}
            items={items}
            me={me}
            title={title}
            busy={waiting.some(
              (each) => each.kind === "return" && each.purchase === id,
            )}
            onBack={() => giveBack(id)}
          />
        ))}
      </ul>
    </More>
  );
}

function Purchase({
  items,
  me,
  title,
  busy,
  onBack,
}: {
  items: Item[];
  me: string;
  title: RefObject<HTMLElement | null>;
  busy: boolean;
  onBack: () => void;
}) {
  const row = useNextFocus<HTMLLIElement>(title);
  const [{ received_at, received_by }] = items;
  const time = received_at && when.format(new Date(received_at));
  const words = items.map(boughtText);
  return (
    <li
      ref={row}
      className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3"
    >
      <div className="grow basis-40">
        <p className="text-sm text-quiet">
          {time} · {received_by === me ? "you" : received_by}
        </p>
        <ul>
          {items.map((item, i) => (
            <li key={item.id} className="wrap-anywhere">
              {words[i]}
            </li>
          ))}
        </ul>
      </div>
      <Button
        aria-label={`Take back ${listed(words)}, bought on ${time}`}
        busy={busy && "Taking back…"}
        onClick={onBack}
      >
        Take back
      </Button>
    </li>
  );
}
