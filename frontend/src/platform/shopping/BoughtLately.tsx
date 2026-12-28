import { useState, type ComponentProps, type RefObject } from "react";
import { Button } from "../parts/Button";
import { More } from "../parts/More";
import { useFocusLost } from "../useFocusLost";
import { listed, restated, titleOf, type Item } from "./lines";
import { useShoppingList } from "./ShoppingList";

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
  return titleOf([restated(item, got)]);
}

type Props = {
  me: string;
  /** Takes the focus once the last purchase was taken back. */
  title: RefObject<HTMLElement | null>;
};

const purchaseOf = (item: Item) => item.received_purchase_id ?? "";

/** The last things that were bought, by purchase. Each purchase can be taken back as a whole. */
export function BoughtLately(props: Props) {
  const { bought } = useShoppingList();
  return bought.length ? <Purchases {...props} /> : null;
}

/**
 * A purchase that was taken back here keeps its place until this closes. Else the next one comes
 * under the finger, and whoever taps twice takes that back too.
 */
function Purchases({ me, title }: Props) {
  const { bought, boughtTruncated, waiting, giveBack } = useShoppingList();
  /** What this page asked to take back, as it was then, unless that was refused. */
  const [given, setGiven] = useState(() =>
    // Also what was asked before a reload.
    bought.filter((item) =>
      waiting.some(
        (each) => each.kind === "return" && each.purchase === purchaseOf(item),
      ),
    ),
  );
  const still = new Set(bought.map(purchaseOf));
  const gone = given.filter((item) => !still.has(purchaseOf(item)));
  const purchases = new Map<string, Item[]>();
  // The last one first, as the server sends them.
  for (const item of [...bought, ...gone].sort(
    (a, b) => Date.parse(b.received_at!) - Date.parse(a.received_at!),
  )) {
    const id = purchaseOf(item);
    purchases.set(id, [...(purchases.get(id) ?? []), item]);
  }
  function takeBack(id: string, items: Item[]) {
    const others = (all: Item[]) =>
      all.filter((item) => purchaseOf(item) !== id);
    setGiven((all) => [...others(all), ...items]);
    giveBack(id, () => {
      setGiven(others);
      return false;
    });
  }
  return (
    <More
      title="Bought lately"
      onToggle={({ currentTarget }) => {
        if (!currentTarget.open) setGiven([]);
      }}
    >
      {boughtTruncated && (
        <p className="text-sm text-quiet">
          These are the {bought.length} things that were bought last.
        </p>
      )}
      <ul data-rooms className="grid gap-4">
        {[...purchases].map(([id, items]) => (
          <Purchase
            key={id}
            items={items}
            me={me}
            title={title}
            back={!still.has(id)}
            busy={waiting.some(
              (each) => each.kind === "return" && each.purchase === id,
            )}
            onBack={() => takeBack(id, items)}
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
  back,
  busy,
  onBack,
}: Props & {
  items: Item[];
  /** It was taken back. */
  back: boolean;
  busy: boolean;
  onBack: () => void;
}) {
  const [{ received_at, received_by }] = items;
  const time = received_at && when.format(new Date(received_at));
  const words = items.map(boughtText);
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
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
      {back ? (
        // As high as the button that was there.
        <p className="flex min-h-11 items-center font-semibold text-quiet">
          Taken back
        </p>
      ) : (
        <TakeBack
          title={title}
          aria-label={`Take back ${listed(words)}, bought on ${time}`}
          busy={busy && "Taking back…"}
          onClick={onBack}
        />
      )}
    </li>
  );
}

/** Once it goes, the focus moves to the next one, else to the one before, else to `title`. */
function TakeBack({
  title,
  ...props
}: Pick<Props, "title"> & Omit<ComponentProps<typeof Button>, "title">) {
  const button = useFocusLost<HTMLButtonElement>((gone) => {
    const all = gone.closest("[data-rooms]")?.querySelectorAll("button") ?? [];
    const at = [...all].indexOf(gone);
    (all[at + 1] ?? all[at - 1] ?? title.current)?.focus();
  });
  return (
    <Button {...props} ref={button}>
      Take back
    </Button>
  );
}
