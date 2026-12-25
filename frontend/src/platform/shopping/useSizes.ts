import { useEffect, useState } from "react";
import type { Reply } from "../api";
import { exact, written } from "../recipe/exact";
import { usePanelRequest } from "../usePanelRequest";
import { amountText, counted, packagesFor } from "./lines";

export type Size =
  Reply<"FoodDetail">["knowledge"]["purchase_defaults"][number];
type Kind = { state: string; basis: string };

/** The package sizes the household usually buys of a food. Empty until they are known, and without them. */
export function useSizes(food: string | undefined): {
  sizes: Size[];
  /** Reads them again. Null when there was no answer. */
  look: () => Promise<Size[] | null>;
} {
  const { read } = usePanelRequest();
  const [known, setKnown] = useState<{ food: string; sizes: Size[] } | null>(
    null,
  );
  const look = async () => {
    if (!food) return [];
    const detail = await read<Reply<"FoodDetail">>(
      "/catalog/foods/" + encodeURIComponent(food),
    );
    const sizes = detail && detail.knowledge.purchase_defaults;
    if (sizes) setKnown({ food, sizes });
    return sizes;
  };
  useEffect(() => {
    // An offer that cannot be read is only not there.
    void look().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Once for each food.
  }, [food]);
  return { sizes: known && known.food === food ? known.sizes : [], look };
}

export const sizeFor = (sizes: Size[], unit: string, { state, basis }: Kind) =>
  sizes.find(
    (each) =>
      each.unit === unit && each.state === state && each.basis === basis,
  );

export type Packages = {
  packages: number;
  size: string;
  unit: string;
  /** “2 × 500 g”. */
  words: string;
};
/** What to buy of the saved size for an amount, or one package when nobody said how much. */
export function offered(
  sizes: Size[],
  { amount, unit, ...kind }: Kind & { amount: string; unit: string },
): Packages[] {
  const asked = amount ? counted(amount, unit) : null;
  return sizes.flatMap((each) => {
    if (each.state !== kind.state || each.basis !== kind.basis) return [];
    if (amount && asked?.unit !== each.unit) return [];
    const packages = asked ? packagesFor(asked.value, exact(each.size)) : 1;
    const words = `${packages} × ${amountText(exact(each.size), each.unit)}`;
    return [
      { packages, size: written(exact(each.size)), unit: each.unit, words },
    ];
  });
}
