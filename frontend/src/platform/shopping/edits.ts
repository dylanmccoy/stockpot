import type { Body } from "../api";
import { sameValue } from "../draftMerge";
import { exact, written } from "../recipe/exact";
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

const PARTS = {
  name: ["name"],
  food: ["food"],
  howMuch: ["how", "amount", "unit", "packages", "size"],
} as const;
type Part = keyof typeof PARTS;

/** A number as the server writes it: “3/2” for “1.5”. Null when there is none. */
const number = (text: string | null) => {
  const value = (text ?? "").trim();
  return AMOUNT.test(value) ? written(exact(value)) : value || null;
};
/**
 * What the boxes ask for. Two edits are compared by this and never by their text, which is only
 * what the cook sees. A box that is not shown, or a unit of nothing, asks for nothing.
 */
const meaningOf = (fields: Fields) => {
  const inPackages = fields.how === "packages";
  const much = number(inPackages ? fields.size : fields.amount);
  return {
    name: fields.name.trim(),
    food: fields.food?.id ?? null,
    howMuch: {
      amount: inPackages ? null : much,
      package_size: inPackages ? much : null,
      packages: inPackages ? number(fields.packages) : null,
      unit: much && (fields.unit.trim() || "unit"),
    },
  };
};
const sameIn = (part: Part, a: Fields, b: Fields) =>
  sameValue(meaningOf(a)[part], meaningOf(b)[part]);

/** Whether the item asks for just what these boxes say. */
export const says = (item: Item, fields: Fields) =>
  sameValue(meaningOf(fieldsOf(item)), meaningOf(fields));

/** What of these boxes is not the same as on the item. */
export function changesOf(item: Item, fields: Fields) {
  type Changes = Partial<ItemChange>;
  const there = fieldsOf(item);
  const { name, food, howMuch } = meaningOf(fields);
  const { amount, package_size, packages, unit } = howMuch;
  // A spread is not checked by the type of what it goes into.
  return {
    ...(!sameIn("name", there, fields) && ({ name } satisfies Changes)),
    ...(!sameIn("food", there, fields) &&
      ({ food_id: food } satisfies Changes)),
    ...(!sameIn("howMuch", there, fields) &&
      ({
        ...(amount !== number(item.amount) && { amount }),
        ...(package_size !== number(item.package_size) && { package_size }),
        ...(Number(packages) !== (item.packages ?? 0) && {
          packages: packages === null ? null : Number(packages),
        }),
        ...(unit !== item.unit && { unit }),
      } satisfies Changes)),
  };
}

/** Whether nothing is wrong with a box. */
export const fits = (fields: Fields) => !Object.keys(problemsOf(fields)).length;

/**
 * The boxes on another state of the item. A part that means something else than in one of `since`
 * is the cook's, and any other is as the item has it. Text that means what the item says stays.
 */
function onto(item: Item, fields: Fields, ...since: Fields[]): Edit {
  const there = fieldsOf(item);
  const next: Fields = { ...there, usual: false };
  for (const part of Object.keys(PARTS) as Part[])
    if (
      sameIn(part, there, fields) ||
      since.some((before) => !sameIn(part, before, fields))
    )
      Object.assign(
        next,
        Object.fromEntries(PARTS[part].map((box) => [box, fields[box]])),
      );
  // It is about the size that was ticked, and not about another one.
  next.usual =
    fields.usual &&
    !!next.food &&
    next.how === "packages" &&
    sameIn("howMuch", next, fields);
  return { base: item, fields: next };
}
/** The edit on a newer state of its item. Nobody knows if its lost save was made, so both count. */
export const movedOnto = (item: Item, { base, fields, sent }: Edit) =>
  onto(item, fields, fieldsOf(base), ...(sent ? [sent.fields] : []));
/**
 * What was typed after `sent`, on the reply to it. The reply is what `sent` meant, also where it
 * has other words, such as the food that another one was merged into.
 */
export const typedSince = (reply: Item, sent: Fields, fields: Fields) =>
  onto(reply, fields, sent);

/** Whether a newer state of the item leaves the cook nothing to choose. */
export const isSettled = (item: Item, edit: Edit) =>
  sameToBuy(item, edit.base) ||
  (!!edit.sent && says(item, edit.sent.fields)) ||
  says(item, movedOnto(item, edit).fields);
/** Whether an edit still has something to save. One that does not can still hold text in its boxes. */
export const isLeft = ({ base, fields, sent }: Edit) =>
  !!sent || fields.usual || !says(base, fields);
/** Whether an item that is gone had all of the edit, as it was bought or else as it was last seen. */
export const wasDone = (edit: Edit, last: Item = edit.base) =>
  says(last, movedOnto(last, edit).fields);

/** The edits that are left once the list was read. The same object if that changes none. */
export function settle(
  edits: Edits,
  items: Item[],
  bought: Item[],
  /** What this cook removed. The edit went with it. */
  removed: ReadonlySet<string>,
  typing: boolean,
): Edits {
  const kept = Object.entries(edits).flatMap(([id, edit]) => {
    if (removed.has(id)) return [];
    const has = (item: Item) => item.id === id;
    const item = items.find(has);
    if (!item) return wasDone(edit, bought.find(has)) ? [] : [[id, edit]];
    const now =
      item.version > edit.base.version && isSettled(item, edit)
        ? movedOnto(item, edit)
        : edit;
    return typing || isLeft(now) ? [[id, now]] : [];
  });
  const next = Object.fromEntries(kept) as Edits;
  return Object.keys(edits).every((id) => next[id] === edits[id])
    ? edits
    : next;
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
export const asNew = (fields: Fields): NewItem => {
  const { name, food, howMuch } = meaningOf(fields);
  const { amount, package_size, packages, unit } = howMuch;
  return {
    ...{ name, food_id: food },
    ...(packages && { packages: Number(packages), package_size, unit }),
    ...(amount && { amount, unit }),
  };
};
