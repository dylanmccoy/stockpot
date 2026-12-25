import type { Body, Reply } from "../api";
import { exact, mixed, same } from "../recipe/exact";
import {
  capital,
  linesOf,
  listed,
  nameOf,
  things,
  titleOf,
  type Item,
  type ShownItem,
} from "./lines";

export type NewItem = Body<"platform_app__shopping__Add">["items"][number];
export type Dish = {
  title: string;
  /** What the server takes: the recipe, its scale and the choices for it. */
  sent: Body<"AddRecipes">["recipes"][number];
};
export type Bought = { amount: string; unit: string };
type Named = Pick<Item, "id" | "version"> & { title: string };

/** What was asked of the list, apart from its `operation_id`. */
export type Ask =
  | { kind: "add"; items: NewItem[] }
  /** The items as they were on the screen when it was pressed. `again` after one refusal. */
  | { kind: "tick"; on: boolean; items: Item[]; again?: boolean }
  /** What was bought of an item that says no amount of its own. */
  | { kind: "receive"; items: Item[]; bought: Record<string, Bought> }
  | { kind: "return"; purchase: string }
  /** `left` holds what is still to be asked, each with a key of its own. */
  | { kind: "takeOff"; left: Array<Named & { key: string }>; said: TakenOff[] }
  | { kind: "recipes"; about: string; dishes: Dish[] }
  | { kind: "undoRecipes"; add: string };

/** How taking one thing off the list again ended. */
export type TakenOff = {
  title: string;
  end: "taken" | "gone" | "changed" | "bought" | "refused";
};

/**
 * Something this tab asked of the list and has no answer to yet. It keeps its `operation_id` until
 * then, also after a reload, so that asking again does nothing twice.
 */
export type Waiting = Ask & { id: string; state: "sending" | "unanswered" };

const itemsOf = (ask: Ask): Array<{ id: string; version: number }> =>
  ask.kind === "tick" || ask.kind === "receive"
    ? ask.items
    : ask.kind === "takeOff"
      ? ask.left
      : [];
/** Whether one must wait for the other, because both are about one item. */
export const isAfter = (ask: Ask, earlier: Ask) => {
  const ids = new Set(itemsOf(earlier).map(({ id }) => id));
  return itemsOf(ask).some(({ id }) => ids.has(id));
};

/**
 * What waits, once `sent` was answered with these items. A later press on them was made on what
 * that answer describes, so it takes their new versions.
 */
export function renumber(
  waiting: Waiting[],
  sent: Array<Pick<Item, "id" | "version">>,
  answered: Array<Pick<Item, "id" | "version">>,
): Waiting[] {
  const before = new Map(sent.map((item) => [item.id, item.version]));
  const after = new Map(answered.map((item) => [item.id, item.version]));
  const moved = <T extends { id: string; version: number }>(items: T[]) =>
    items.map((item) => {
      const version = after.get(item.id);
      return version !== undefined && before.get(item.id) === item.version
        ? { ...item, version }
        : item;
    });
  return waiting.map((each) =>
    each.kind === "tick" || each.kind === "receive"
      ? { ...each, items: moved(each.items) }
      : each.kind === "takeOff"
        ? { ...each, left: moved(each.left) }
        : each,
  );
}

/** The list as the last press of this tab left it. */
export function shownItems(items: Item[], waiting: Waiting[]): ShownItem[] {
  const ticks = new Map<string, Pick<ShownItem, "ticked" | "unsaved">>();
  const off = new Set<string>();
  for (const each of waiting) {
    if (each.kind === "takeOff") for (const { id } of each.left) off.add(id);
    if (each.kind !== "tick") continue;
    for (const { id } of each.items)
      ticks.set(id, {
        ticked: each.on,
        unsaved: each.state === "unanswered",
      });
  }
  return items
    .filter(({ id }) => !off.has(id))
    .map((item) => ({
      ...item,
      ticked: item.ticked_by !== null,
      ...ticks.get(item.id),
    }));
}

/** What the server takes for one of these. */
export function requestOf(
  ask: Exclude<Ask, { kind: "takeOff" }>,
): [path: string, body: object] {
  const bare = ({ id, version }: Item) => ({ id, version });
  switch (ask.kind) {
    case "add":
      return ["/shopping-list/items", { items: ask.items }];
    case "tick":
      return [
        "/shopping-list/" + (ask.on ? "tick" : "untick"),
        { items: ask.items.map(bare) },
      ];
    case "receive":
      return [
        "/shopping-list/receive",
        {
          items: ask.items.map((item) => ({
            ...bare(item),
            ...ask.bought[item.id],
          })),
        },
      ];
    case "return":
      return [`/shopping-list/received-purchases/${ask.purchase}/undo`, {}];
    case "recipes":
      return [
        "/shopping-list/recipes",
        { recipes: ask.dishes.map((dish) => dish.sent) },
      ];
    case "undoRecipes":
      return ["/shopping-list/recipes/undo", { add_operation_id: ask.add }];
  }
}

/** The words of each thing that is on its way to the list. */
export const addedNames = (ask: Ask) =>
  ask.kind === "add" ? ask.items.map(({ name }) => name) : [];

/** What became of the items that someone else changed, one sentence for each line. */
export function changedText(asked: Item[], now: Reply<"ShoppingList">) {
  const open = new Map(now.items.map((item) => [item.id, item]));
  const bought = new Map(now.bought_items.map((item) => [item.id, item]));
  const said: string[] = [];
  const lines = new Map<string, Item[]>();
  for (const item of asked) {
    const line = item.food?.id ?? item.id;
    lines.set(line, [...(lines.get(line) ?? []), item]);
  }
  for (const items of lines.values()) {
    const left = items.flatMap((item) => open.get(item.id) ?? []);
    const gone = items.filter(({ id }) => !open.has(id));
    for (const item of gone) {
      const buyer = bought.get(item.id)?.received_by;
      const name = `“${titleOf([item])}”`;
      said.push(
        buyer
          ? `${name} was already bought by ${buyer}.`
          : `${name} is no longer on the list.`,
      );
    }
    const before = items.filter(({ id }) => open.has(id));
    if (left.length && titleOf(left) !== titleOf(before))
      said.push(`The list now says “${titleOf(left)}”.`);
    else if (left.some((item, i) => item.version !== before[i].version))
      said.push(`“${titleOf(left)}” was changed meanwhile.`);
  }
  return said.join(" ");
}

/** What an add did. Several things are counted, because their names would fill the message. */
export const listedText = (items: Item[]) =>
  items.length > 1
    ? things(
        linesOf(items.map((item) => ({ ...item, ticked: false }))).length,
      ) + " added to Shopping"
    : "Added " + titleOf(items);

/** What Undo of an add did, in one message. */
export function takenOffText(said: TakenOff[]) {
  const names = (...ends: Array<TakenOff["end"]>) =>
    said.filter(({ end }) => ends.includes(end)).map(({ title }) => title);
  /** Whether it is “2 eggs were” and not “milk was”. */
  const many = (titles: string[]) =>
    titles.length > 1 || /[^su]s$/.test(titles[0]);
  const stayed = (titles: string[]) =>
    `${capital(listed(titles))} ${many(titles) ? "were" : "was"} not taken back`;
  const [taken, gone, refused] = [
    names("taken"),
    names("gone"),
    names("refused"),
  ];
  const since = names("changed", "bought");
  return [
    taken.length > 0 && `Taken off the list: ${listed(taken)}.`,
    gone.length > 0 && `Already off the list: ${listed(gone)}.`,
    since.length > 0 &&
      `${stayed(since)}, because someone changed or bought ${many(since) ? "them" : "it"} since.`,
    refused.length > 0 && stayed(refused) + ".",
  ]
    .filter(Boolean)
    .join(" ");
}

type Added = Reply<"AddedToList">["items"][number];

/** What adding recipes did, in one message. */
export function addedText(dishes: Dish[], items: Added[]) {
  const names = (which: (item: Added) => boolean) =>
    listed([
      ...new Set(items.filter(which).map((item) => nameOf(item.food, item))),
    ]);
  const fresh = items.filter(({ result }) => result === "added");
  const low = names((item) => item.result === "added" && item.status === "low");
  const unsure = names(
    (item) => item.result === "added" && item.status === "unsure",
  );
  const changed = names(({ result }) => result === "changed");
  const kept = names(({ result }) => result === "kept");
  const of = listed(
    dishes.map(({ title, sent }) => title + timesText(sent.scale)),
  );
  return [
    fresh.length
      ? `Added ${things(linesOf(fresh.map((item) => ({ ...item, ticked: false }))).length)} for ${of}.`
      : "Nothing to add.",
    low && `Running low: ${low}.`,
    unsure && `Check if you have: ${unsure}.`,
    changed && `Changed: ${changed}.`,
    kept && `Already on the list: ${kept}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** “ × 2”, or nothing for a recipe as it is written. */
export const timesText = (scale: string) =>
  same(exact(scale), exact("1")) ? "" : " × " + mixed(exact(scale));
