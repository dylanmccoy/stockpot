import { useEffect, useRef, useState } from "react";
import { Button } from "../parts/Button";
import { Sheet } from "../parts/Dialog";
import { Input, Select } from "../parts/Field";
import { Problem } from "../parts/Section";
import { times, exact, written } from "../recipe/exact";
import { useKept } from "../recipes/useKept";
import { AMOUNT, capital, titleAmong, type ShownItem } from "./lines";
import { useShoppingList } from "./ShoppingList";
import { offered, useSizes } from "./useSizes";
import type { Bought } from "./waiting";

/** Every unit that stock can count. */
const UNITS = [
  ...[["g"], ["kg"], ["oz"], ["lb"], ["ml"], ["l"], ["unit", "pieces"]],
  ...[["dozen"], ["can", "cans"], ["jar", "jars"], ["bag", "bags"]],
  ...[
    ["bottle", "bottles"],
    ["box", "boxes"],
    ["package", "packages"],
  ],
  ...[
    ["bunch", "bunches"],
    ["bulb", "bulbs"],
    ["clove", "cloves"],
  ],
];
const NOTHING: Record<string, Bought> = {};

/** Asks how much was bought of what stock could not count. It opens at once, and only then. */
export function AmountSheet({
  me,
  returnTo,
}: {
  me: string;
  returnTo: () => HTMLElement | null;
}) {
  const { items, left, waiting, forgetLeft, putInStock } = useShoppingList();
  const { shown: typed, change } = useKept("shopping-bought", NOTHING);
  const [problem, setProblem] = useState("");
  const [tried, setTried] = useState(false);
  const asked = left.flatMap(({ item, problem }) =>
    problem === "needs_amount" ? [item] : [],
  );
  const open = asked.length > 0;
  /** Whether what went wrong can be said here. */
  const here = useRef(false);
  useEffect(() => {
    here.current = open;
    if (!open) {
      setProblem("");
      setTried(false);
    }
    return () => {
      here.current = false;
    };
  }, [open]);
  // What was bought or removed needs its amount no more.
  useEffect(() => {
    if (!items) return;
    const open = new Set(items.map(({ id }) => id));
    if (Object.keys(typed).some((id) => !open.has(id)))
      change((all) =>
        Object.fromEntries(Object.entries(all).filter(([id]) => open.has(id))),
      );
  }, [items, typed, change]);
  const of = (item: ShownItem): Bought =>
    typed[item.id] ?? { amount: "", unit: "g" };
  const wrong = (item: ShownItem) => {
    const amount = of(item).amount.trim();
    return !!amount && (!AMOUNT.test(amount) || !Number(amount.split("/")[0]));
  };
  const buying = waiting.find(({ kind }) => kind === "receive");
  function submit() {
    const ready = asked.filter((item) => of(item).amount.trim());
    setTried(true);
    if (asked.some(wrong)) return;
    if (!ready.length) return setProblem("Type how much you bought.");
    setProblem("");
    putInStock(
      ready,
      Object.fromEntries(
        ready.map((item) => [
          item.id,
          { ...of(item), amount: of(item).amount.trim() },
        ]),
      ),
      (why) => {
        if (!here.current) return false;
        setProblem(why);
      },
    );
  }
  return (
    <Sheet
      title="How much did you buy?"
      description="Stock cannot count these as they are on the list. What you leave empty stays there."
      open={open}
      onOpenChange={(next) => !next && forgetLeft("needs_amount")}
      returnTo={returnTo}
    >
      <form
        noValidate
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {asked.map((item) => (
          <OneAmount
            key={item.id}
            item={item}
            name={titleAmong(asked, item, me)}
            value={of(item)}
            error={tried && wrong(item)}
            onChange={(next) =>
              change((all) => ({
                ...all,
                [item.id]: { ...(all[item.id] ?? of(item)), ...next },
              }))
            }
          />
        ))}
        {problem && <Problem>{problem}</Problem>}
        {buying?.state === "unanswered" && (
          <p role="status">
            This is not saved yet. It is sent again by itself.
          </p>
        )}
        <Button
          look="main"
          type="submit"
          busy={buying && "Putting in stock…"}
          className="justify-self-end"
        >
          Put in stock
        </Button>
      </form>
    </Sheet>
  );
}

function OneAmount({
  item,
  name,
  value,
  error,
  onChange,
}: {
  item: ShownItem;
  name: string;
  value: Bought;
  error: boolean;
  onChange: (next: Partial<Bought>) => void;
}) {
  const { sizes } = useSizes(item.food?.id);
  const { state, basis, amount, unit } = item;
  const offers = offered(sizes, {
    ...{ state, basis },
    ...{ amount: amount ?? "", unit: unit ?? "unit" },
  });
  // A size that cannot be compared with what is wanted is still how it is bought.
  const usual = offers.length
    ? offers
    : offered(sizes, { state, basis, amount: "", unit: "" });
  return (
    <fieldset className="grid gap-2">
      <legend className="float-left font-bold wrap-anywhere">
        {item.food ? capital(name) : name}
      </legend>
      <div className="flex flex-wrap items-start gap-3">
        <Input
          label="Amount"
          aria-label={"Amount of " + name}
          inputMode="decimal"
          className="grow basis-24"
          error={error && "Type a number, such as 2 or 1/2."}
          value={value.amount}
          onChange={(e) => onChange({ amount: e.target.value })}
        />
        <Select
          label="Unit"
          aria-label={"Unit of " + name}
          className="grow basis-24"
          value={value.unit}
          onChange={(e) => onChange({ unit: e.target.value })}
        >
          {UNITS.map(([unit, words = unit]) => (
            <option key={unit} value={unit}>
              {words}
            </option>
          ))}
        </Select>
      </div>
      {usual.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {usual.map(({ words, packages, size, unit }) => (
            <Button
              key={words}
              onClick={() =>
                onChange({
                  amount: written(times(exact(size), exact(String(packages)))),
                  unit,
                })
              }
            >
              {words}
            </Button>
          ))}
        </div>
      )}
    </fieldset>
  );
}
