import { exact, same } from "../recipe/exact";
import { AMOUNT, type Item } from "./lines";
import type { NewItem } from "./waiting";

/** What a cook can change of an item, as the boxes hold it. */
export type Fields = {
  name: string;
  food: { id: string; name: string } | null;
  how: "amount" | "packages";
  amount: string;
  /** Of the amount, or of the size of one package. */
  unit: string;
  packages: string;
  size: string;
  usual: boolean;
};
/** An edit that this tab keeps, with the item as it was when it began. */
export type Edit = {
  base: Item;
  fields: Fields;
  /** The last save, with its key, until it is answered. */
  sent?: { key: string; body: object };
};
export type Edits = Record<string, Edit>;

export const fieldsOf = (item: Item): Fields => ({
  name: item.name,
  food: item.food && { id: item.food.id, name: item.food.name },
  how: item.packages ? "packages" : "amount",
  amount: item.amount ?? "",
  unit: item.unit === "unit" ? "" : (item.unit ?? ""),
  packages: item.packages ? String(item.packages) : "",
  size: item.package_size ?? "",
  usual: false,
});

/** Whether two boxes say the same. The server keeps “1.5” as “3/2”. */
const alike = (a: string, b: string) =>
  a.trim() === b.trim() ||
  (AMOUNT.test(a.trim()) &&
    AMOUNT.test(b.trim()) &&
    same(exact(a.trim()), exact(b.trim())));

/** What of these boxes is not the same as on the item. Empty when nothing is. */
export function changesOf(item: Item, fields: Fields) {
  const before = fieldsOf(item);
  const unit = fields.unit.trim();
  const said = (value: string) => value.trim() || null;
  const boxes =
    fields.how === "packages"
      ? (["how", "packages", "size", "unit"] as const)
      : (["how", "amount", "unit"] as const);
  const wanted =
    fields.how === "packages"
      ? {
          amount: null,
          package_size: said(fields.size),
          packages: said(fields.packages) && Number(fields.packages),
          unit: said(fields.size) && (unit || "unit"),
        }
      : {
          amount: said(fields.amount),
          package_size: null,
          packages: null,
          unit: said(fields.amount) && (unit || "unit"),
        };
  const moved = boxes.some((name) => !alike(before[name], fields[name]));
  return {
    ...(fields.name.trim() !== item.name && { name: fields.name.trim() }),
    ...(fields.food?.id !== item.food?.id && {
      food_id: fields.food?.id ?? null,
    }),
    ...(moved &&
      Object.fromEntries(
        Object.entries(wanted).filter(
          ([name, value]) =>
            !alike(
              String(item[name as keyof typeof wanted] ?? ""),
              String(value ?? ""),
            ),
        ),
      )),
  };
}

/** What is wrong with a box, by its name. */
export function problemsOf(fields: Fields) {
  const bad = (value: string) => !!value.trim() && !AMOUNT.test(value.trim());
  const packages = fields.packages.trim();
  const whole = /^[1-9]\d{0,6}$/.test(packages);
  const inPackages = fields.how === "packages";
  return {
    ...(!fields.name.trim() && { name: "Say what to buy." }),
    ...(!inPackages &&
      bad(fields.amount) && { amount: "Type a number, such as 2 or 1/2." }),
    ...(inPackages &&
      (!whole || Number(packages) > 1_000_000) && {
        packages: "Type a whole number, such as 2.",
      }),
    ...(inPackages &&
      (!fields.size.trim() || bad(fields.size)) && {
        size: "Say how much is in one package, such as 500.",
      }),
  };
}

/** The same thing once more, for an item that is gone. */
export const asNew = (fields: Fields): NewItem => ({
  name: fields.name.trim(),
  food_id: fields.food?.id ?? null,
  ...(fields.how === "packages"
    ? {
        packages: Number(fields.packages),
        package_size: fields.size.trim(),
        unit: fields.unit.trim() || "unit",
      }
    : fields.amount.trim()
      ? { amount: fields.amount.trim(), unit: fields.unit.trim() || "unit" }
      : {}),
});
