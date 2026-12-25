import type { Body } from "../api";
import { sameValue } from "../draftMerge";
import { exact, same } from "../recipe/exact";
import { AMOUNT, sameToBuy, type Item } from "./lines";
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
export type ItemChange = Body<"platform_app__shopping__Change">;
/**
 * An edit that this tab keeps, with the item as it was when it began.
 *
 * It follows the rules of `useRecoverableDraft`, which keeps one record that is open. Here the
 * page marks every line with an edit, and an edit outlives its item, so they are kept together.
 */
export type Edit = {
  base: Item;
  fields: Fields;
  /** A save without an answer. It is asked again as it was before anything typed since is sent. */
  sent?: { key: string; body: ItemChange; fields: Fields };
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
  type Changes = Partial<ItemChange>;
  const wanted = (
    fields.how === "packages"
      ? {
          amount: null,
          package_size: said(fields.size),
          packages: said(fields.packages) ? Number(fields.packages) : null,
          unit: said(fields.size) && (unit || "unit"),
        }
      : {
          amount: said(fields.amount),
          package_size: null,
          packages: null,
          unit: said(fields.amount) && (unit || "unit"),
        }
  ) satisfies Changes;
  // A spread is not checked by the type of what it goes into.
  return {
    ...(fields.name.trim() !== item.name &&
      ({ name: fields.name.trim() } satisfies Changes)),
    ...(fields.food?.id !== item.food?.id &&
      ({ food_id: fields.food?.id ?? null } satisfies Changes)),
    ...(!sameAmount(before, fields) &&
      (Object.fromEntries(
        Object.entries(wanted).filter(
          ([name, value]) =>
            !alike(
              String(item[name as keyof typeof wanted] ?? ""),
              String(value ?? ""),
            ),
        ),
      ) as Partial<typeof wanted>)),
  };
}
const sameAmount = (before: Fields, now: Fields) =>
  (now.how === "packages"
    ? (["how", "packages", "size", "unit"] as const)
    : (["how", "amount", "unit"] as const)
  ).every((name) => alike(before[name], now[name]));

const isEmpty = (changes: object) => !Object.keys(changes).length;
/** Whether the item asks for just what these boxes say. */
export const says = (item: Item, fields: Fields) =>
  isEmpty(changesOf(item, fields));
/** Whether nothing is wrong with a box. */
export const fits = (fields: Fields) => isEmpty(problemsOf(fields));

/** Whether what is there now is only the save of this edit whose answer got lost. */
const isOwn = (item: Item, { sent }: Edit) => !!sent && says(item, sent.fields);

/** The edit moved onto a newer state of its item. What the cook did not touch is as it is there. */
export function movedOnto(item: Item, edit: Edit): Edit {
  const { base, fields, sent } = edit;
  // Also what was typed back to the old words after a save that has no answer.
  const touched = (same: (before: Fields) => boolean) =>
    !same(fieldsOf(base)) || (!!sent && !same(sent.fields));
  const { how, amount, unit, packages, size } = fields;
  return {
    base: item,
    fields: {
      ...fieldsOf(item),
      ...(touched(({ name }) => name.trim() === fields.name.trim()) && {
        name: fields.name,
      }),
      ...(touched(({ food }) => food?.id === fields.food?.id) && {
        food: fields.food,
      }),
      ...(touched((before) => sameAmount(before, fields)) && {
        ...{ how, amount, unit, packages, size },
      }),
      usual: fields.usual,
    },
  };
}
/** Whether a newer state of the item leaves the cook nothing to choose. */
export const isSettled = (item: Item, edit: Edit) =>
  sameToBuy(item, edit.base) ||
  isOwn(item, edit) ||
  says(item, movedOnto(item, edit).fields);
/** The edit, or null when it changes nothing. */
export const unlessDone = (edit: Edit): Edit | null =>
  !edit.sent && sameValue(edit.fields, fieldsOf(edit.base)) ? null : edit;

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
