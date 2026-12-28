import { act, screen, waitFor } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";
import { held, inTurn, lost, refuse, sent } from "../fakeServer";
import type { Item } from "./lines";
import {
  LIST,
  button,
  comeBack,
  item,
  list,
  open,
  says,
} from "./shoppingPage.fixture";

afterEach(() => vi.restoreAllMocks());

vi.mock("../Catalog", async (original) => ({
  ...(await original<object>()),
  FoodPicker: ({ onSelect }: { onSelect: (food: object) => void }) => (
    <button
      type="button"
      onClick={() => onSelect({ id: "food:wheat", name: "Wheat" })}
    >
      Pick wheat
    </button>
  ),
}));
const flour = item("Flour", { amount: "500", unit: "g" });
const PATCH = "PATCH /shopping-list/items/" + flour.id;
const SIZE = "POST /groceries/purchase-defaults";
const FOOD = { knowledge: { purchase_defaults: [] } };
type User = ReturnType<typeof userEvent.setup>;
const field = (name: string) => screen.findByRole("textbox", { name });
const type = async (user: User, name: string, words: string) => {
  const box = await field(name);
  await user.clear(box);
  await user.type(box, words);
};
const MARK = /You changed something and did not save it/;
const card = () =>
  screen.queryByRole("group", { name: "Someone else changed this" });
const offer = () =>
  screen.queryByRole("button", { name: "Add as a new thing" });
const rye = { id: "food:rye", name: "Rye", category: null };

/** What the list says can be set, and is read again on `show`. */
async function start(patch: unknown, of: Item = flour, more: object = {}) {
  let now = list([of]);
  const { user, calls, unmount } = await open({
    [LIST]: () => now,
    [PATCH]: patch,
    "GET /catalog/foods/food%3Aflour": FOOD,
    "GET /catalog/foods/food%3Arye": FOOD,
    [SIZE]: {},
    ...more,
  });
  const show = async (items: Item[], bought: Item[] = []) => {
    now = list(items, bought);
    const reads = sent(calls, LIST).length;
    await comeBack();
    await waitFor(() =>
      expect(sent(calls, LIST).length).toBeGreaterThan(reads),
    );
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
  };
  await user.click(await screen.findByRole("button", { name: /^Details of/ }));
  const press = async (name = "Save") => user.click(button(name));
  const patches = () =>
    sent(calls, PATCH).map(({ body: { operation_id: _, ...rest } }) => rest);
  const tried = async (count: number) => {
    await waitFor(() => expect(patches()).toHaveLength(count));
    await waitFor(() => expect(button("Save")).toBeEnabled());
  };
  const close = async () => {
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull(),
    );
  };
  return { user, calls, show, press, patches, tried, close, unmount };
}
type Started = Awaited<ReturnType<typeof start>>;
const packs = async (
  { user }: Started,
  count: string,
  size: string,
  unit?: string,
) => {
  await user.click(screen.getByRole("radio", { name: "Packages" }));
  await type(user, "Packages", count);
  await type(user, "Size of one", size);
  if (unit) await type(user, "Unit", unit);
};
const v = (version: number, changes: object): Item => ({
  ...flour,
  version,
  ...changes,
});
const PACKED = { amount: null, unit: "g", packages: 2, package_size: "500" };

/** A lost save that the list shows: nothing is left, whether the sheet was open or closed. */
const SAVES: Array<[string, Item, (s: Started) => Promise<void>, Item]> = [
  ["switch to packages", flour, (s) => packs(s, "2", "500"), v(2, PACKED)],
  ["1.5", flour, (s) => type(s.user, "Amount", "1.5"), v(2, { amount: "3/2" })],
  [
    "space in the name",
    flour,
    (s) => type(s.user, "Name", "Rye "),
    v(2, { name: "Rye" }),
  ],
  [
    "switch to an amount",
    v(1, PACKED),
    async (s) => {
      await s.user.click(screen.getByRole("radio", { name: "An amount" }));
      await type(s.user, "Amount", "700");
    },
    v(2, { amount: "700" }),
  ],
  [
    "no amount",
    flour,
    async (s) => s.user.clear(await field("Amount")),
    v(2, { amount: null, unit: null }),
  ],
];
describe.each(SAVES)("lost save: %s", (_, from, typed, saved) => {
  test.each(["open", "closed"])(
    "sheet %s, then shown, then bought",
    async (how) => {
      const s = await start(lost, from);
      await typed(s);
      await s.press();
      await s.tried(1);
      if (how === "closed") await s.close();
      await s.show([saved]);
      expect(card()).toBeNull();
      if (how === "open") await s.close();
      expect(screen.queryByText(MARK)).toBeNull();
      await s.show([], [{ ...saved, received_by: "bob" }]);
      expect(offer()).toBeNull();
    },
  );
  test("bought at once", async () => {
    const s = await start(lost, from);
    await typed(s);
    await s.press();
    await s.tried(1);
    await s.show([], [{ ...saved, received_by: "bob" }]);
    expect(offer()).toBeNull();
  });
});

describe.each(SAVES.filter(([, , , saved]) => saved.name === flour.name))(
  "lost save: %s",
  (_, from, typed, saved) => {
    test("then someone else renames it: their name, and nothing to choose", async () => {
      const s = await start(lost, from);
      await typed(s);
      await s.press();
      await s.tried(1);
      await s.show([{ ...saved, name: "Spelt", version: 3 }]);
      expect(card()).toBeNull();
      expect(await field("Name")).toHaveValue("Spelt");
      await s.close();
      expect(screen.queryByText(MARK)).toBeNull();
    });
  },
);

describe("typed since a lost save", () => {
  const lose = async (more: object = {}, patch: unknown = lost) => {
    const s = await start(patch, flour, more);
    await type(s.user, "Amount", "700");
    await s.press();
    await s.tried(1);
    return s;
  };
  test("back, list shows the save: 500 stays, marked, sent on version 2", async () => {
    const s = await lose({}, inTurn(lost, v(3, {})));
    await type(s.user, "Amount", "500");
    await s.show([v(2, { amount: "700" })]);
    expect(card()).toBeNull();
    expect(await field("Amount")).toHaveValue("500");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(2));
    expect(s.patches()[1]).toEqual({ version: 2, amount: "500" });
  });
  test("back, and someone renamed it: 500 is offered", async () => {
    const s = await lose();
    await type(s.user, "Amount", "500");
    await s.show([v(3, { amount: "700", name: "Spelt" })]);
    expect(card()).toHaveTextContent(/Theirs: 700 g.*Yours: 500 g/);
  });
  test("back, and someone set 900: 500 is offered", async () => {
    const s = await lose();
    await type(s.user, "Amount", "500");
    await s.show([v(3, { amount: "900" })]);
    expect(card()).toHaveTextContent(/Theirs: 900 g.*Yours: 500 g/);
  });
  test("back, save never made, someone renamed it: nothing is left", async () => {
    const s = await lose();
    await type(s.user, "Amount", "500");
    await s.show([v(2, { name: "Spelt" })]);
    expect(card()).toBeNull();
    await s.close();
    expect(screen.queryByText(MARK)).toBeNull();
  });
  test("not typed back, save never made, someone renamed it: 700 is offered", async () => {
    const s = await lose();
    await s.show([v(2, { name: "Spelt" })]);
    expect(card()).toHaveTextContent(/Theirs: 500 g.*Yours: 700 g/);
  });
  test("on, list shows the save: 800 stays, sent alone", async () => {
    const s = await lose({}, inTurn(lost, v(3, { amount: "800" })));
    await type(s.user, "Amount", "800");
    await s.show([v(2, { amount: "700" })]);
    expect(card()).toBeNull();
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(2));
    expect(s.patches()[1]).toEqual({ version: 2, amount: "800" });
  });
  test("on, and someone renamed it: 800 is offered", async () => {
    const s = await lose();
    await type(s.user, "Amount", "800");
    await s.show([v(3, { amount: "700", name: "Spelt" })]);
    expect(card()).toHaveTextContent(/Theirs: 700 g.*Yours: 800 g/);
  });
  test("on, and it was bought: 800 is offered as a new thing", async () => {
    const s = await lose();
    await type(s.user, "Amount", "800");
    await s.show([], [v(3, { amount: "700", received_by: "bob" })]);
    expect(offer()).toBeVisible();
  });
  test("renamed by someone and bought: the save was made, so nothing is offered", async () => {
    const s = await lose();
    await s.show(
      [],
      [v(4, { amount: "700", name: "Spelt", received_by: "bob" })],
    );
    expect(offer()).toBeNull();
  });
  test("while that save is asked again: it stays", async () => {
    const again = held();
    const s = await lose(
      {},
      inTurn(
        lost,
        again.route,
        v(3, { amount: "800" }),
        v(4, { amount: "8000" }),
      ),
    );
    await type(s.user, "Amount", "800");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(2));
    await s.user.type(await field("Amount"), "0");
    await again.answer(v(2, { amount: "700" }));
    await waitFor(() => expect(s.patches()).toHaveLength(3));
    await says("Saved 800 g flour");
    expect(await field("Amount")).toHaveValue("8000");
  });
});

test.each(["80", "8000", "80/"])(
  "%s, typed while a lost save is asked again and the list goes on, waits for another press",
  async (typed) => {
    const again = held();
    const s = await start(
      inTurn(lost, again.route, v(4, { amount: "800", ticked_by: "bob" })),
    );
    await type(s.user, "Amount", "700");
    await s.press();
    await s.tried(1);
    await type(s.user, "Amount", "800");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(2));
    await type(s.user, "Amount", typed);
    await s.show([v(3, { amount: "700", ticked_by: "bob" })]);
    await again.answer(v(2, { amount: "700" }));
    await waitFor(() => expect(s.patches()).toHaveLength(3));
    expect(s.patches()[2]).toEqual({ version: 3, amount: "800" });
    await says("Saved 800 g flour");
    expect(await field("Amount")).toHaveValue(typed);
  },
);

describe("a save that the list has shown is done", () => {
  const saved = v(2, { amount: "700" });
  const theirs = v(3, { amount: "900" });
  /** Presses Save and shuts the sheet. The reply is lost, or comes once the sheet is shut. */
  const shut = async (how: string) => {
    const saving = held();
    const s = await start(how === "lost" ? lost : saving.route);
    await type(s.user, "Amount", "700");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(1));
    if (how === "lost") await s.tried(1);
    await s.close();
    if (how !== "lost") await saving.answer(saved);
    return s;
  };
  test.each(["lost", "late"])("a %s reply, then others", async (how) => {
    const s = await shut(how);
    await s.show([saved]);
    expect(screen.queryByText(MARK)).toBeNull();
    await s.show([theirs]);
    expect(screen.queryByText(MARK)).toBeNull();
    await s.show([], [{ ...theirs, version: 4, received_by: "bob" }]);
    expect(offer()).toBeNull();
  });
  test.each(["lost", "late"])("a %s reply, then removed", async (how) => {
    const s = await shut(how);
    await s.show([saved]);
    await s.show([]);
    expect(offer()).toBeNull();
  });
  test("also when another page showed the number to buy meanwhile", async () => {
    const s = await shut("lost");
    await s.user.click(screen.getByRole("link", { name: "Stock" }));
    await s.show([saved]);
    await s.show([theirs]);
    await s.user.click(screen.getByRole("link", { name: /^Shopping/ }));
    await screen.findByRole("button", { name: "Details of 900 g flour" });
    expect(screen.queryByText(MARK)).toBeNull();
  });
  test("with a name that someone gave it before the reply came", async () => {
    const saving = held();
    const s = await start(saving.route);
    await type(s.user, "Amount", "700");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(1));
    await s.show([v(3, { amount: "700", name: "Spelt" })]);
    expect(card()).toBeNull();
    await saving.answer(saved);
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull(),
    );
    expect(screen.queryByText(MARK)).toBeNull();
  });
  test("but not one that was refused because of a tick", async () => {
    const saving = held();
    const s = await start(inTurn(saving.route, v(3, { amount: "700" })));
    await type(s.user, "Amount", "700");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(1));
    await s.show([v(2, { ticked_by: "bob" })]);
    await saving.answer(
      refuse(409, { code: "shopping_item_changed", message: "Changed." }),
    );
    await s.tried(1);
    expect(card()).toBeNull();
    expect(await field("Amount")).toHaveValue("700");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(2));
    expect(s.patches()[1]).toEqual({ version: 2, amount: "700" });
  });
});

describe("typing", () => {
  const half = v(1, { amount: "3/2", unit: "kg" });
  test("1.50 on 3/2 stays as text, also when the list moves, and is nothing to save", async () => {
    const s = await start({}, half);
    await type(s.user, "Amount", "1.50");
    expect(await field("Amount")).toHaveValue("1.50");
    await s.show([{ ...half, name: "Spelt", version: 2 }]);
    expect(card()).toBeNull();
    expect(await field("Amount")).toHaveValue("1.50");
    await s.user.type(await field("Amount"), "5");
    expect(await field("Amount")).toHaveValue("1.505");
    await type(s.user, "Amount", "1.50");
    await s.close();
    expect(screen.queryByText(MARK)).toBeNull();
    await s.show([]);
    expect(offer()).toBeNull();
  });
  test("a space typed after a lost save stays when the list shows the save", async () => {
    const s = await start(lost);
    await type(s.user, "Name", "Rye");
    await s.press();
    await s.tried(1);
    await s.user.type(await field("Name"), " ");
    await s.show([v(2, { name: "Rye" })]);
    expect(card()).toBeNull();
    expect(await field("Name")).toHaveValue("Rye ");
    await s.user.type(await field("Name"), "bread");
    expect(await field("Name")).toHaveValue("Rye bread");
  });
});

describe("the usual size", () => {
  const usual = (user: User) =>
    user.click(
      screen.getByRole("checkbox", { name: "I usually buy this size" }),
    );
  test("lost save, list shows it: marked, and Save writes only the size", async () => {
    const s = await start(lost);
    await packs(s, "2", "1.5", "kg");
    await usual(s.user);
    await s.press();
    await s.tried(1);
    await s.show([v(2, { ...PACKED, package_size: "3/2", unit: "kg" })]);
    expect(card()).toBeNull();
    expect(screen.getAllByText(MARK).length).toBeGreaterThan(0);
    await s.press();
    await waitFor(() => expect(sent(s.calls, SIZE)).toHaveLength(1));
    expect(s.patches()).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText(MARK)).toBeNull());
  });
  test("lost save, then bought: nothing is offered", async () => {
    const s = await start(lost);
    await packs(s, "2", "500");
    await usual(s.user);
    await s.press();
    await s.tried(1);
    await s.show([], [v(3, { ...PACKED, received_by: "bob" })]);
    expect(offer()).toBeNull();
  });
  test("typing while the size is saved stays", async () => {
    const saving = held();
    const s = await start(v(2, PACKED), flour, { [SIZE]: saving.route });
    await packs(s, "2", "500");
    await usual(s.user);
    await s.press();
    await waitFor(() => expect(sent(s.calls, SIZE)).toHaveLength(1));
    await type(s.user, "Name", "Spelt");
    await saving.answer({});
    await says(/Saved/);
    expect(await field("Name")).toHaveValue("Spelt");
  });
  test("someone else changed the size: their size is not taken as usual", async () => {
    const s = await start({}, v(1, PACKED));
    await usual(s.user);
    await s.show([v(2, { ...PACKED, package_size: "800" })]);
    expect(await field("Size of one")).toHaveValue("800");
    expect(
      screen.getByRole("checkbox", { name: "I usually buy this size" }),
    ).not.toBeChecked();
  });

  /** The server keeps a size in the unit of stock, and refuses a save that did not see the last one. */
  const keeping = (kept: string, size: string) => {
    let known = { unit: kept, size, state: "", basis: "", version: 1 };
    return {
      "GET /catalog/foods/food%3Aflour": () => ({
        knowledge: { purchase_defaults: [known] },
      }),
      [SIZE]: ({ version, size }: { version: number; size: string }) => {
        if (version !== known.version)
          return refuse(409, {
            code: "package_size_changed",
            message: "Purchase size changed. Reload before saving.",
          });
        known = { ...known, size, version: version + 1 };
        return known;
      },
    };
  };
  test.each([
    ["can", "can"],
    ["cans", "can"],
    ["Jar", "jar"],
    ["US cup", "ml"],
    ["kg", "g"],
  ])(
    "a size in %s that was saved before can be changed",
    async (typed, kept) => {
      const packed = { amount: null, packages: 2, package_size: "12" };
      const of = v(1, { ...packed, unit: typed });
      const s = await start(of, of, keeping(kept, "6"));
      await usual(s.user);
      await s.press();
      await waitFor(() =>
        expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull(),
      );
      expect(sent(s.calls, SIZE).map(({ body }) => body)).toMatchObject([
        { unit: typed, size: "12", version: 1 },
      ]);
    },
  );
  test.each([
    ["cans", "can", "6", "2 × 6 cans"],
    ["Jar", "jar", "6", "2 × 6 jars"],
    ["US cup", "ml", "500", "6 × 500 ml"],
  ])("12 %s offers the size saved in %s", async (typed, kept, size, words) => {
    const s = await start(
      {},
      v(1, { amount: "12", unit: typed }),
      keeping(kept, size),
    );
    await s.user.click(await screen.findByRole("button", { name: words }));
    expect(await field("Packages")).toHaveValue(words.split(" ")[0]);
    expect(await field("Size of one")).toHaveValue(size);
    expect(await field("Unit")).toHaveValue(kept);
  });

  // The cook picked food:wheat, which became food:rye before the save.
  const merged = v(2, { ...PACKED, food: rye });
  const picked = async (patch: unknown) => {
    const s = await start(patch, flour, {
      "GET /catalog/foods/food%3Awheat": FOOD,
    });
    await packs(s, "2", "500");
    await usual(s.user);
    await s.user.click(button("Another food"));
    await s.user.click(button("Pick wheat"));
    return s;
  };
  test("merged food: one Save closes the sheet and writes the size of the food in use", async () => {
    const s = await picked(merged);
    await s.press();
    await waitFor(() => expect(sent(s.calls, SIZE)).toHaveLength(1));
    expect(sent(s.calls, SIZE)[0].body.food_id).toBe("food:rye");
    expect(s.patches()).toHaveLength(1);
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull(),
    );
    expect(screen.queryByText(MARK)).toBeNull();
  });
  test("merged food, typed on while it is saved: only the new words are left", async () => {
    const saving = held();
    const s = await picked(
      inTurn(saving.route, { ...merged, name: "Flour x", version: 3 }),
    );
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(1));
    await s.user.type(await field("Name"), " x");
    await saving.answer(merged);
    await says(/^Saved/);
    await s.show([merged]);
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(2));
    expect(s.patches()[1]).toEqual({ version: 2, name: "Flour x" });
    await waitFor(() => expect(sent(s.calls, SIZE)).toHaveLength(1));
  });
  test("merged food, lost save, asked again before the list is read: closes", async () => {
    const s = await picked(inTurn(lost, merged));
    await s.press();
    await s.tried(1);
    await s.press();
    await waitFor(() => expect(sent(s.calls, SIZE)).toHaveLength(1));
    expect(sent(s.calls, PATCH)[1].body).toEqual(sent(s.calls, PATCH)[0].body);
    await waitFor(() => expect(screen.queryByText(MARK)).toBeNull());
  });
  test("merged food, lost save, card, Keep mine: one Save ends it", async () => {
    const s = await picked(inTurn(lost, merged));
    await s.press();
    await s.tried(1);
    await s.show([merged]);
    // The list cannot tell that both are one food.
    await s.press("Keep mine");
    await s.press();
    await waitFor(() => expect(sent(s.calls, SIZE)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(MARK)).toBeNull());
  });
});

/** The list answers for a removal, whatever becomes of the sheet or the page. */
describe("removing an item with an unsaved edit", () => {
  const DELETE = "DELETE /shopping-list/items/" + flour.id;
  const lostEdit = () =>
    screen.queryByRole("group", { name: "Your change of 500 g flour" });
  const removing = async (reply: unknown) => {
    const s = await start(lost, flour, { [DELETE]: reply });
    await type(s.user, "Amount", "700");
    await s.press("Remove 500 g flour");
    await s.user.click(await screen.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(sent(s.calls, DELETE)).toHaveLength(1));
    return s;
  };
  test("the list is read before the reply: “Removed” and nobody is blamed", async () => {
    const gone = held();
    const s = await removing(gone.route);
    await s.show([]);
    expect(lostEdit()).toBeNull();
    expect(screen.queryByText(/^Removed/)).toBeNull();
    await gone.answer({ id: flour.id, deleted: true });
    await says("Removed 500 g flour");
    expect(lostEdit()).toBeNull();
    await s.show([]);
    expect(lostEdit()).toBeNull();
  });
  test("without an answer it is sent again with its key, and never shown as done", async () => {
    const gone = held();
    const s = await removing(inTurn(lost, gone.route));
    await screen.findByText(/Your last change of the list is not saved yet/);
    expect(lostEdit()).toBeNull();
    expect(screen.queryByText(/^Removed/)).toBeNull();
    await s.show([]);
    await waitFor(() => expect(sent(s.calls, DELETE)).toHaveLength(2));
    await gone.answer({ id: flour.id, deleted: true });
    await says("Removed 500 g flour");
    const [first, again] = sent(s.calls, DELETE).map(({ body }) => body);
    expect(again).toEqual(first);
    expect(lostEdit()).toBeNull();
  });
  test("a removal answered just before a reload blames nobody after it", async () => {
    const gone = held();
    const s = await removing(gone.route);
    s.unmount();
    const waits = (kind: string) =>
      Object.keys(sessionStorage).filter((key) => key.includes(kind));
    expect(waits("shopping-edits")).toHaveLength(1);
    const again = await open({
      [LIST]: list([]),
      [DELETE]: { id: flour.id, deleted: true },
    });
    await says("Removed 500 g flour");
    expect(sent(again.calls, DELETE)[0].body).toEqual(
      sent(s.calls, DELETE)[0].body,
    );
    expect(lostEdit()).toBeNull();
  });
  test("refused after a change: it is back with the edit, and a message says why", async () => {
    const s = await removing(
      refuse(409, { code: "shopping_item_changed", message: "Changed." }),
    );
    await says(
      "“500 g flour” was not removed, because someone changed it since.",
    );
    await s.show([v(2, { amount: "900" })]);
    await screen.findByText(MARK);
    await s.user.click(button(/^Details of/));
    await waitFor(() => expect(card()).toHaveTextContent("Yours: 700 g flour"));
  });
  test("someone else removed it first: a message says so", async () => {
    await removing(refuse(404, "Shopping item not found"));
    await says("“500 g flour” was already off the list.");
    expect(lostEdit()).toBeNull();
  });
  test("someone else removes it, and this cook did not: the page says so", async () => {
    const s = await start(lost);
    await type(s.user, "Amount", "700");
    await s.show([]);
    await waitFor(() =>
      expect(lostEdit()).toHaveTextContent(
        "“500 g flour” is no longer on the list. Your change was not saved: 700 g flour.",
      ),
    );
  });
});

describe("an item in the package of its recipe", () => {
  const CAN = "136077711/320000";
  const measure = {
    ...{ amount: "1", unit: "can", size: "15", size_unit: "oz", one: CAN },
  };
  const text = "1 can (15 oz) flour";
  const can: Item = {
    ...{ ...flour, amount: CAN, added_from: "recipe" as const },
    recipe: { id: "chili", revision_id: "r", title: "Chili" },
    recipe_lines: [{ text, recipe: null, beside: [], measure }],
  };
  const now = (version: number, changes: Partial<Item>): Item => ({
    ...{ ...can, version, ...changes },
  });
  const edited = {
    amount: "850",
    amount_edited: true,
    recipe_lines: [{ text, recipe: null, beside: [], measure: null }],
  };

  test("the box has a short amount, and leaves the exact one alone", async () => {
    const s = await start(now(2, { name: "Bread flour" }), can);
    expect(screen.getByText("Chili: " + text)).toBeInTheDocument();
    expect(await field("Amount")).toHaveValue("425");
    await type(s.user, "Amount", "42");
    await type(s.user, "Amount", "425");
    expect(await field("Amount")).toHaveValue("425");
    await type(s.user, "Name", "Bread flour");
    await s.press();
    await waitFor(() => expect(s.patches()).toHaveLength(1));
    expect(s.patches()).toEqual([{ version: 1, name: "Bread flour" }]);
    await says("Saved " + text);
  });
  test("yours and theirs: an amount that was typed is no can", async () => {
    const s = await start(now(3, edited), can);
    await type(s.user, "Amount", "850");
    await s.show([now(2, { name: "Bread flour" })]);
    expect(card()).toHaveTextContent(
      /Theirs: 1 can \(15 oz\) flour.*Yours: 850 g flour/,
    );
    await s.show([now(3, { ...edited, amount: "900" })]);
    expect(card()).toHaveTextContent(/Theirs: 900 g.*Yours: 850 g flour/);
  });
  test("an open edit from the version before, once the words arrive", async () => {
    const { recipe_lines: _, ...old } = can;
    const s = await start(now(2, edited), old);
    await type(s.user, "Amount", "850");
    await s.show([can]);
    expect(card()).toBeNull();
    expect(await field("Amount")).toHaveValue("850");
    await s.press();
    await waitFor(() =>
      expect(s.patches()).toEqual([{ version: 1, amount: "850" }]),
    );
  });
  test("saved, and said so", async () => {
    const s = await start(now(2, edited), can);
    await type(s.user, "Amount", "850");
    await s.press();
    await says("Saved 850 g flour");
  });
});
