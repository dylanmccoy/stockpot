import { act, render, screen, waitFor, within } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "../App";
import type { Reply } from "../api";
import { held, inTurn, lost, refuse, sent } from "../fakeServer";
import { scaleOf } from "../shopping/AddToList";
import type { Item } from "../shopping/lines";
import {
  NO_OFFERS,
  LIST,
  box,
  button,
  comeBack,
  connect,
  item,
  list,
  offers,
  open,
  says,
  ticked,
} from "../shopping/shoppingPage.fixture";
import {
  addedText,
  listedText,
  takenOffText,
  type Dish,
} from "../shopping/waiting";

const eggs = item("Egg", { amount: "2", unit: "unit" });
const more = item("Egg", { amount: "1", unit: "dozen" });
const lemons = item("Lemon", { amount: "3", unit: "unit" });
const salt = item("Salt");

beforeEach(() => {
  offers.reply = () => NO_OFFERS;
});
afterEach(() => vi.restoreAllMocks());

test("each state", async () => {
  const slow = held();
  const { user } = await open({
    [LIST]: inTurn(slow.route, list([]), refuse(500, "Out of order")),
  });
  expect(await screen.findByText("Loading your shopping list…")).toBeVisible();
  expect(screen.getByRole("link", { name: "Shopping" })).toBeVisible();
  await slow.answer(refuse(500, "Not today"));
  expect(await screen.findByText("Not today")).toBeVisible();
  await user.click(button("Try again"));
  expect(await screen.findByText("Nothing to buy")).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Shopping" }));
  // What was there stays.
  expect(
    await screen.findByText(/This may not be the latest list/),
  ).toBeVisible();
  expect(screen.getByText("Nothing to buy")).toBeVisible();
});

test("what is counted", async () => {
  await open({ [LIST]: list([eggs, more, lemons, ticked(salt)]) });
  await box("2 eggs + 1 dozen");
  expect(
    screen.getByRole("link", { name: "Shopping, 2 to buy" }),
  ).toBeVisible();
  expect(button("Put 1 thing in stock")).toBeEnabled();
  expect(await box("salt")).toBeChecked();
});

describe("a tick that meets a change", () => {
  const changed = () =>
    refuse(409, { code: "shopping_item_changed", message: "Changed." });

  test("is sent once more when there is as much to buy", async () => {
    const now = { ...eggs, version: 4 };
    const { user, calls } = await open({
      [LIST]: inTurn(list([eggs]), list([now])),
      "POST /shopping-list/tick": inTurn(changed(), { items: [ticked(now)] }),
    });
    await user.click(await box("2 eggs"));
    await waitFor(() =>
      expect(sent(calls, "POST /shopping-list/tick")).toHaveLength(2),
    );
    const [first, second] = sent(calls, "POST /shopping-list/tick");
    expect(second.body.items).toEqual([{ id: eggs.id, version: 4 }]);
    expect(second.body.operation_id).not.toBe(first.body.operation_id);
    expect(await box("2 eggs")).toBeChecked();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("goes back when there is another amount to buy, and says so", async () => {
    const now = { ...more, amount: "3", version: 5 };
    const { user, calls } = await open({
      [LIST]: inTurn(list([eggs, more]), list([eggs, now])),
      "POST /shopping-list/tick": changed(),
    });
    await user.click(await box("2 eggs + 1 dozen"));
    await says("The list now says “2 eggs + 3 dozen”. Tick it again");
    expect(await box("2 eggs + 3 dozen")).not.toBeChecked();
    expect(sent(calls, "POST /shopping-list/tick")).toHaveLength(1);
  });

  test("asks for nothing when the line already is as the last press wants it", async () => {
    const first = held();
    const now = { ...eggs, amount: "6", version: 4 };
    const { user } = await open({
      [LIST]: inTurn(list([eggs]), list([now])),
      "POST /shopping-list/tick": first.route,
      "POST /shopping-list/untick": changed(),
    });
    const line = await box("2 eggs");
    await user.click(line);
    await user.click(line);
    await first.answer(changed());
    expect(await box("6 eggs")).not.toBeChecked();
    await says("The list now says “6 eggs”");
    expect(screen.queryByText(/again/)).toBeNull();
  });

  test("stops when someone else ticked it", async () => {
    const { user, calls } = await open({
      [LIST]: inTurn(list([eggs]), list([ticked(eggs)])),
      "POST /shopping-list/tick": changed(),
    });
    await user.click(await box("2 eggs"));
    await waitFor(() => expect(sent(calls, LIST).length).toBeGreaterThan(1));
    expect(await box("2 eggs")).toBeChecked();
    expect(sent(calls, "POST /shopping-list/tick")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("says who bought it", async () => {
    const { user } = await open({
      [LIST]: inTurn(
        list([eggs, lemons]),
        list([lemons], [{ ...eggs, received_by: "bob" }]),
      ),
      "POST /shopping-list/tick": refuse(409, {
        code: "already_bought",
        message: "Bought.",
      }),
    });
    await user.click(await box("2 eggs"));
    await says("“2 eggs” was already bought by bob.");
    expect(screen.queryByRole("checkbox", { name: /eggs/ })).toBeNull();
  });
});

describe("partly ticked, unsaved and late replies", () => {
  test("a line that is ticked in part says what is not, and one press ticks the rest", async () => {
    const { user, calls } = await open({
      [LIST]: list([ticked(eggs), more]),
      "POST /shopping-list/tick": { items: [ticked(more)] },
    });
    const line = await box("2 eggs + 1 dozen");
    expect(line).not.toBeChecked();
    expect(line).toHaveAccessibleDescription(/1 dozen not ticked yet/);
    expect(screen.queryByRole("button", { name: /in stock/ })).toBeNull();
    await user.click(line);
    expect(sent(calls, "POST /shopping-list/tick")[0].body.items).toEqual([
      { id: more.id, version: 1 },
    ]);
    expect(await screen.findByText("Put 1 thing in stock")).toBeVisible();
  });

  test("a tick without an answer stays marked and is sent again with its key", async () => {
    const { user, calls, unmount } = await open({
      [LIST]: list([eggs]),
      "POST /shopping-list/tick": inTurn(lost, lost, lost, {
        items: [ticked(eggs)],
      }),
    });
    const line = await box("2 eggs");
    await user.click(line);
    expect(await screen.findByText("Not saved yet")).toBeVisible();
    expect(line).toBeChecked();
    unmount();
    // The same tab after a reload.
    render(<App />);
    expect(await box("2 eggs")).toBeChecked();
    await comeBack();
    await user.click(screen.getByRole("link", { name: /^Shopping/ }));
    await waitFor(() => expect(screen.queryByText("Not saved yet")).toBeNull());
    const keys = sent(calls, "POST /shopping-list/tick").map(
      ({ body }) => body.operation_id,
    );
    expect(keys.length).toBeGreaterThan(1);
    expect(new Set(keys).size).toBe(1);
  });

  test("quick presses end as the last one said", async () => {
    const first = held();
    const { user, calls } = await open({
      [LIST]: list([eggs]),
      "POST /shopping-list/tick": inTurn(first.route, {
        items: [{ ...ticked(eggs), version: 4 }],
      }),
      "POST /shopping-list/untick": { items: [{ ...eggs, version: 3 }] },
    });
    const line = await box("2 eggs");
    await user.click(line);
    await user.click(line);
    await user.click(line);
    expect(line).toBeChecked();
    await first.answer({ items: [ticked(eggs)] });
    await waitFor(() =>
      expect(sent(calls, "POST /shopping-list/tick")).toHaveLength(2),
    );
    expect(line).toBeChecked();
    const versions = calls
      .filter(({ path }) => /tick$/.test(path))
      .map(({ body }) => (body.items as Item[])[0].version);
    expect(versions).toEqual([1, 2, 3]);
  });

  test("a read that began before a tick does not take it back", async () => {
    const late = held();
    const { user } = await open({
      [LIST]: inTurn(list([eggs]), late.route, list([ticked(eggs)])),
      "POST /shopping-list/tick": { items: [ticked(eggs)] },
    });
    const line = await box("2 eggs");
    await user.click(screen.getByRole("link", { name: /^Shopping/ }));
    await user.click(line);
    await late.answer(list([eggs]));
    expect(line).toBeChecked();
    expect(await screen.findByText("Put 1 thing in stock")).toBeVisible();
  });

  test("a read that began before a save does not take it back", async () => {
    const late = held();
    const flour = item("Flour", { amount: "1", unit: "kg" });
    const now = { ...flour, amount: "2", version: 2 };
    const { user } = await open({
      [LIST]: inTurn(list([flour]), late.route, list([now])),
      ["PATCH /shopping-list/items/" + flour.id]: now,
    });
    await box("1 kg flour");
    await user.click(screen.getByRole("link", { name: /^Shopping/ }));
    await user.click(button("Details of 1 kg flour"));
    const amount = await screen.findByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "2");
    await user.click(button("Save"));
    expect(await box("2 kg flour")).toBeVisible();
    await late.answer(list([flour]));
    expect(await box("2 kg flour")).toBeVisible();
  });

  test("the focus goes to the section, or to the title when that is gone", async () => {
    const basil = item("Basil");
    await open({
      [LIST]: inTurn(list([salt, basil]), list([basil]), list([])),
    });
    const used = await box("salt");
    act(() => used.focus());
    await comeBack();
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: "Tick salt" })).toBeNull(),
    );
    expect(screen.getByRole("heading", { name: "Other things" })).toHaveFocus();
    await comeBack();
    await screen.findByText("Nothing to buy");
    expect(screen.getByRole("heading", { name: "Shopping" })).toHaveFocus();
  });
});

describe("typing a thing", () => {
  const input = () => screen.getByLabelText("Add something");
  const ADD = "POST /shopping-list/items";

  test("empties the box, shows the words and then the item, with Undo", async () => {
    const saving = held();
    const { user, calls } = await open({
      [LIST]: inTurn(list([]), list([more]), list([])),
      [ADD]: saving.route,
      ["DELETE /shopping-list/items/" + more.id]: { id: more.id },
    });
    await screen.findByText("Nothing to buy");
    await user.type(input(), "a dozen eggs{Enter}");
    expect(input()).toHaveValue("");
    expect(input()).toHaveFocus();
    const adding = screen.getByRole("list", { name: "Being added" });
    expect(adding).toHaveTextContent("a dozen eggsAdding…");
    await saving.answer({ items: [more] });
    await says("Added 1 dozen eggs");
    expect(await box("1 dozen eggs")).toBeVisible();
    expect(sent(calls, ADD)[0].body.items).toEqual([{ name: "a dozen eggs" }]);
    await user.click(button("Undo"));
    await says("Taken off the list: 1 dozen eggs.");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  test("a refusal gives the words back without replacing newer ones", async () => {
    const first = held();
    const { user } = await open({
      [LIST]: list([]),
      [ADD]: inTurn(refuse(422, "Say it shorter."), first.route),
    });
    await screen.findByText("Nothing to buy");
    await user.type(input(), "too long{Enter}");
    await waitFor(() => expect(input()).toHaveValue("too long"));
    expect(input()).toHaveAccessibleDescription("Say it shorter.");
    await user.type(input(), "!{Enter}tea");
    await first.answer(refuse(422, "Say it shorter."));
    await waitFor(() =>
      expect(input()).toHaveAccessibleDescription(
        "“too long!” was not added. Say it shorter.",
      ),
    );
    expect(input()).toHaveValue("tea");
  });

  test("a refusal on another page names the words and keeps them for the box", async () => {
    const saving = held();
    const { user } = await open({ [LIST]: list([]), [ADD]: saving.route });
    await screen.findByText("Nothing to buy");
    await user.type(input(), "smoked tea{Enter}");
    await user.click(screen.getByRole("link", { name: "Stock" }));
    await saving.answer(refuse(422, "Say it shorter."));
    await says("“smoked tea” was not added. Say it shorter.");
    await user.click(screen.getByRole("link", { name: "Shopping" }));
    expect(await screen.findByLabelText("Add something")).toHaveValue(
      "smoked tea",
    );
  });

  test("words without an answer stay and are sent again with their key", async () => {
    const { user, calls } = await open({
      [LIST]: list([]),
      [ADD]: inTurn(lost, { items: [lemons] }),
    });
    await screen.findByText("Nothing to buy");
    await user.type(input(), "3 lemons{Enter}");
    expect(await screen.findByText(/^Not saved yet/)).toBeVisible();
    await connect(false);
    await connect(true);
    await says("Added 3 lemons");
    const keys = sent(calls, ADD).map(({ body }) => body.operation_id);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  test("Undo without an answer is sent again with its key", async () => {
    const { user, calls } = await open({
      [LIST]: inTurn(list([]), list([lemons]), list([lemons]), list([])),
      [ADD]: { items: [lemons] },
      ["DELETE /shopping-list/items/" + lemons.id]: inTurn(lost, {
        id: lemons.id,
      }),
    });
    await screen.findByText("Nothing to buy");
    await user.type(input(), "3 lemons{Enter}");
    await says("Added 3 lemons");
    await user.click(button("Undo"));
    await comeBack();
    await says("Taken off the list: 3 lemons.");
    const keys = sent(calls, "DELETE /shopping-list/items/" + lemons.id).map(
      ({ body }) => body.operation_id,
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  test("Undo says what somebody changed or bought since", async () => {
    const { user } = await open({
      [LIST]: inTurn(list([]), list([{ ...lemons, version: 2 }])),
      [ADD]: { items: [lemons] },
      ["DELETE /shopping-list/items/" + lemons.id]: refuse(409, {
        code: "shopping_item_changed",
        message: "Changed.",
      }),
    });
    await screen.findByText("Nothing to buy");
    await user.type(input(), "3 lemons{Enter}");
    await says("Added 3 lemons");
    await user.click(button("Undo"));
    await says(
      "3 lemons were not taken back, because someone changed or bought them since.",
    );
    expect(await box("3 lemons")).toBeVisible();
  });
});

describe("offers", () => {
  const cream = { id: "food:cream", name: "Cream" };
  const recipes = (...titles: string[]) =>
    titles.map((title) => ({ id: title, title }));

  test("name what they are for, and go when they are pressed", async () => {
    offers.reply = () => ({
      ...NO_OFFERS,
      buy_too: [
        { food: cream, recipes: recipes("A", "B", "C", "D", "E", "F") },
      ],
      usual: [
        {
          food: { id: "food:milk", name: "Milk" },
          purchase_day_count: 4,
        },
      ],
      buy_soon: [{ food: { id: "food:tea", name: "Tea" } }],
    });
    const { user, calls } = await open({
      [LIST]: list([]),
      "POST /shopping-list/items": inTurn(
        { items: [item("Cream", { added_from: "buy_too" })] },
        refuse(409, "Not now."),
      ),
    });
    expect(await screen.findByText("Buy cream too?")).toBeVisible();
    expect(
      screen.getByText("Then you can also make A, B, C and 3 more"),
    ).toBeVisible();
    expect(screen.queryByText(/tea/i)).toBeNull();
    await user.click(button("Add cream"));
    expect(screen.queryByText("Buy cream too?")).toBeNull();
    await says("Added cream");
    expect(sent(calls, "POST /shopping-list/items")[0].body.items).toEqual([
      { name: "Cream", food_id: "food:cream", added_from: "buy_too" },
    ]);
    await user.click(button("+ Milk"));
    await says("“Milk” was not added. Not now.");
    expect(button("+ Milk")).toBeVisible();
  });

  test("are read after Undo reached the server, not before", async () => {
    let asked = 0;
    offers.reply = () => {
      asked++;
      return NO_OFFERS;
    };
    const milk = item("Milk");
    const gone = held();
    const { user } = await open({
      [LIST]: list([]),
      "POST /shopping-list/items": { items: [milk] },
      ["DELETE /shopping-list/items/" + milk.id]: gone.route,
    });
    await screen.findByText("Nothing to buy");
    await user.type(screen.getByLabelText("Add something"), "milk{Enter}");
    await box("milk");
    await waitFor(() => expect(asked).toBe(2));
    await user.click(button("Undo"));
    await waitFor(() =>
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument(),
    );
    expect(asked).toBe(2);
    await gone.answer({ id: milk.id });
    await waitFor(() => expect(asked).toBe(3));
  });

  test("that cannot be read leave the list working", async () => {
    offers.reply = () => refuse(500, "Not today");
    const { user } = await open({ [LIST]: list([eggs]) });
    expect(
      await screen.findByText(/What else to buy could not load/),
    ).toBeVisible();
    expect(await box("2 eggs")).toBeEnabled();
    offers.reply = () => ({
      ...NO_OFFERS,
      buy_too: [{ food: cream, recipes: recipes("Soup") }],
    });
    await user.click(button("Try again"));
    expect(await screen.findByText("Buy cream too?")).toBeVisible();
  });
});

describe("what stays on the list", () => {
  const buy = "POST /shopping-list/receive";
  const purchase = (
    bought_items: Item[],
    left_items: Reply<"PutInStock">["left_items"] = [],
  ) => ({
    received_purchase_id: bought_items.length ? "p" : null,
    bought_items: bought_items.map((each) => ({
      ...each,
      received_purchase_id: "p",
      received_at: "2026-12-25T10:00:00Z",
      received_by: "alice",
    })),
    left_items,
  });

  test("a part of a line is not counted as bought", async () => {
    const { user } = await open({
      [LIST]: list([ticked(eggs), ticked(more), ticked(lemons)]),
      [buy]: purchase(
        [ticked(eggs), ticked(lemons)],
        [{ id: more.id, problem: "needs_count", reason: "" }],
      ),
    });
    await box("3 lemons");
    await user.click(button("Put 2 things in stock"));
    await says("Bought 1 thing. Part of the eggs is still on the list");
    expect(await screen.findByText(/Still on the list: eggs/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Stock" })).toHaveAttribute(
      "href",
      "/stock",
    );
  });

  test("a thing without an amount asks for it, and keeps what was typed", async () => {
    const { user, calls } = await open({
      [LIST]: list([ticked(salt)]),
      [buy]: inTurn(
        purchase([], [{ id: salt.id, problem: "needs_amount", reason: "" }]),
        purchase([], [{ id: salt.id, problem: "needs_amount", reason: "" }]),
        purchase([ticked(salt)]),
      ),
      "GET /catalog/foods/food%3Asalt": {
        knowledge: {
          purchase_defaults: [
            { unit: "g", size: "500", state: "", basis: "", version: 1 },
          ],
        },
      },
    });
    await box("salt");
    await user.click(button("Put 1 thing in stock"));
    const sheet = await screen.findByRole("dialog", {
      name: "How much did you buy?",
    });
    await user.click(
      await within(sheet).findByRole("button", { name: "1 × 500 g" }),
    );
    expect(within(sheet).getByLabelText("Amount of salt")).toHaveValue("500");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(sheet).not.toBeInTheDocument());
    expect(await box("salt")).toBeChecked();
    expect(sent(calls, buy)).toHaveLength(1);
    await user.click(button("Put 1 thing in stock"));
    expect(await screen.findByLabelText("Amount of salt")).toHaveValue("500");
    await user.click(button("Put in stock"));
    await says("Bought 1 thing");
    const [first, , last] = sent(calls, buy);
    expect(last.body.items).toEqual([
      { id: salt.id, version: 2, amount: "500", unit: "g" },
    ]);
    expect(last.body.operation_id).not.toBe(first.body.operation_id);
  });

  test("the word about a food to count stays while another thing gets its amount", async () => {
    const { user } = await open({
      [LIST]: list([ticked(salt), ticked(eggs)]),
      [buy]: inTurn(
        purchase(
          [],
          [
            { id: salt.id, problem: "needs_amount", reason: "" },
            { id: eggs.id, problem: "needs_count", reason: "" },
          ],
        ),
        purchase([ticked(salt)]),
      ),
    });
    await box("salt");
    await user.click(button("Put 2 things in stock"));
    await user.type(await screen.findByLabelText("Amount of salt"), "500");
    await user.click(button("Put in stock"));
    await says("Bought 1 thing");
    expect(screen.getByText(/Still on the list: eggs/)).toBeVisible();
    await user.click(button("Not now"));
    expect(screen.getByRole("heading", { name: "Shopping" })).toHaveFocus();
  });

  test("the sheet closes when only some amounts are given", async () => {
    const pepper = item("Pepper");
    const { user } = await open({
      [LIST]: list([ticked(salt), ticked(pepper)]),
      [buy]: inTurn(
        purchase(
          [],
          [salt, pepper].map(({ id }) => ({
            ...{ id, problem: "needs_amount", reason: "" },
          })),
        ),
        purchase([ticked(salt)]),
      ),
    });
    await box("salt");
    await user.click(button("Put 2 things in stock"));
    await user.type(await screen.findByLabelText("Amount of salt"), "500");
    await user.click(button("Put in stock"));
    await says("Bought 1 thing");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "How much did you buy?" }),
      ).toBeNull(),
    );
    expect(await box("pepper")).toBeChecked();
  });

  test("an amount without an answer says so in its sheet, also of packages", async () => {
    const eggBox = item("Egg", { ...{ packages: 2, package_size: null } });
    const { user } = await open({
      [LIST]: list([ticked(eggBox)]),
      [buy]: inTurn(
        purchase([], [{ id: eggBox.id, problem: "needs_amount", reason: "" }]),
        lost,
      ),
    });
    await user.click(await screen.findByText("Put 1 thing in stock"));
    await user.type(await screen.findByLabelText(/^Amount of/), "12");
    await user.click(button("Put in stock"));
    const sheet = screen.getByRole("dialog", { name: "How much did you buy?" });
    expect(
      await within(sheet).findByText(
        "This is not saved yet. It is sent again by itself.",
      ),
    ).toBeVisible();
  });

  test("a purchase is named in words, and Take back leaves the focus on the next", async () => {
    const bought = (one: Item, id: string): Item => ({
      ...ticked(one),
      ...{ received_purchase_id: id, received_by: "alice" },
      received_at: "2026-12-25T10:00:00Z",
    });
    const dozen = bought(
      { ...more, received_amount: "1", received_unit: "dozen" },
      "p",
    );
    const tape = bought(
      {
        ...item("Tape", { of: null }),
        ...{ received_amount: "2", received_unit: "unit" },
      },
      "p",
    );
    const lemon = bought(
      { ...lemons, received_amount: "3", received_unit: "unit" },
      "q",
    );
    let now = list([], [dozen, tape, { ...lemon, received_by: "bob" }], true);
    const { user, calls } = await open({
      [LIST]: () => now,
      "POST /shopping-list/received-purchases/p/undo": inTurn(lost, () => {
        now = list([more], [lemon]);
        return { items: [more] };
      }),
      "POST /shopping-list/received-purchases/q/undo": () => {
        now = list([more, lemons]);
        return { items: [lemons] };
      },
    });
    await user.click(await screen.findByText("Bought lately"));
    expect(
      screen.getByText("These are the 3 things that were bought last."),
    ).toBeVisible();
    expect(screen.getByText(/ · you$/)).toBeVisible();
    expect(screen.getByText(/ · bob$/)).toBeVisible();
    await user.click(
      button(/^Take back 1 dozen eggs and Tape, 2, bought on .*25/),
    );
    await screen.findAllByText(/^Not saved yet|^Taking back/);
    await comeBack();
    const other = await screen.findByRole("button", {
      name: /^Take back 3 lemons, bought on/,
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /dozen eggs and/ }),
      ).toBeNull(),
    );
    const keys = sent(
      calls,
      "POST /shopping-list/received-purchases/p/undo",
    ).map(({ body }) => body.operation_id);
    expect(keys.length).toBe(2);
    expect(new Set(keys).size).toBe(1);
    expect(other).toHaveFocus();
    await user.click(other);
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Shopping" })).toHaveFocus(),
    );
  });

  describe("what was taken back keeps its place", () => {
    const undo = (id: string) =>
      `POST /shopping-list/received-purchases/${id}/undo`;
    const [p, q, r] = [eggs, lemons, salt].map((one, i): Item => ({
      ...ticked(one),
      ...{ received_purchase_id: "pqr"[i], received_by: "alice" },
      ...{ received_amount: one.amount, received_unit: one.unit },
      received_at: `2026-12-25T1${2 - i}:00:00Z`,
    }));
    const rows = () =>
      [...document.querySelectorAll("details [data-rooms] > li")].map((row) => [
        row.querySelector("ul")?.textContent,
        row.querySelector("button")?.textContent ??
          row.querySelector("ul ~ *, div ~ *")?.textContent,
      ]);
    const takeBack = (name: string) =>
      button(new RegExp("^Take back " + name + ", bought on"));
    const section = () => screen.findByText("Bought lately");

    test("without a button, and the focus goes to the next that has one", async () => {
      let now = list([], [p, q, r]);
      const { user, calls } = await open({
        [LIST]: () => now,
        [undo("q")]: () => {
          now = list([lemons], [p, r]);
          return { items: [lemons] };
        },
        [undo("p")]: () => {
          now = list([lemons, eggs], [r]);
          return { items: [eggs] };
        },
        [undo("r")]: () => {
          now = list([lemons, eggs, salt]);
          return { items: [salt] };
        },
      });
      await user.click(await section());
      await user.click(takeBack("3 lemons"));
      await says("1 thing back on the list");
      await box("3 lemons");
      expect(rows()).toEqual([
        ["2 eggs", "Take back"],
        ["3 lemons", "Taken back"],
        ["salt", "Take back"],
      ]);
      expect(takeBack("salt")).toHaveFocus();
      // A press where the button was does nothing.
      await user.click(screen.getByText("Taken back"));
      await user.click(takeBack("2 eggs"));
      await box("2 eggs");
      // The one between them has no button any more.
      expect(takeBack("salt")).toHaveFocus();
      expect(rows().map(([, end]) => end)).toEqual([
        ...["Taken back", "Taken back", "Take back"],
      ]);
      expect(sent(calls, undo("q"))).toHaveLength(1);
      expect(sent(calls, undo("r"))).toHaveLength(0);
      // It ends once nothing is left.
      await user.click(takeBack("salt"));
      await waitFor(() =>
        expect(screen.queryByText("Bought lately")).toBeNull(),
      );
      expect(screen.getByRole("heading", { name: "Shopping" })).toHaveFocus();
    });

    test("until the section is closed", async () => {
      let now = list([], [p, q]);
      const { user } = await open({
        [LIST]: () => now,
        [undo("p")]: () => {
          now = list([eggs], [q]);
          return { items: [eggs] };
        },
      });
      await user.click(await section());
      await user.click(takeBack("2 eggs"));
      await screen.findByText("Taken back");
      await user.click(await section());
      await waitFor(() => expect(screen.queryByText("Taken back")).toBeNull());
      await user.click(await section());
      expect(rows()).toEqual([["3 lemons", "Take back"]]);
    });

    test("not when it was refused, and what is bought again is a new row", async () => {
      let now = list([], [p, q]);
      const { user } = await open({
        [LIST]: () => now,
        [undo("p")]: inTurn(
          refuse(409, { code: "purchase_protected", message: "Counted." }),
          () => {
            now = list([eggs], [q]);
            return { items: [eggs] };
          },
        ),
      });
      await user.click(await section());
      await user.click(takeBack("2 eggs"));
      await says("Counted.");
      expect(await screen.findAllByText("Take back")).toHaveLength(2);
      expect(takeBack("2 eggs")).toHaveFocus();
      // It is no longer among the last hundred. Nobody took it back.
      now = list([], [q], true);
      await comeBack();
      await waitFor(() => expect(rows()).toEqual([["3 lemons", "Take back"]]));
      now = list([], [p, q]);
      await comeBack();
      await user.click(
        await screen.findByRole("button", { name: /^Take back 2 eggs/ }),
      );
      await screen.findByText("Taken back");
      const again = {
        ...{ ...p, received_purchase_id: "s" },
        received_at: "2026-12-25T13:00:00Z",
      };
      now = list([], [again, q]);
      await comeBack();
      await waitFor(() =>
        expect(rows()).toEqual([
          ["2 eggs", "Take back"],
          ["2 eggs", "Taken back"],
          ["3 lemons", "Take back"],
        ]),
      );
    });

    test("when somebody else had done it, or the reply got lost", async () => {
      let now = list([], [p, q, r]);
      const { user } = await open({
        [LIST]: () => now,
        [undo("p")]: () => {
          now = list([eggs], [q, r]);
          return refuse(404, "This purchase was already undone.");
        },
        [undo("q")]: inTurn(
          () => {
            now = list([eggs, lemons], [r]);
            return lost();
          },
          { items: [lemons] },
        ),
      });
      await user.click(await section());
      await user.click(takeBack("2 eggs"));
      await says("This purchase was already undone.");
      await box("2 eggs");
      expect(rows()[0]).toEqual(["2 eggs", "Taken back"]);
      await user.click(takeBack("3 lemons"));
      // The list is read before the request is sent again.
      await comeBack();
      await box("3 lemons");
      expect(rows().map(([name]) => name)).toEqual([
        ...["2 eggs", "3 lemons", "salt"],
      ]);
      expect(rows()[2]).toEqual(["salt", "Take back"]);
      // What another device takes back goes.
      now = list([eggs, lemons, salt], []);
      await comeBack();
      await waitFor(() =>
        expect(screen.queryByText("Bought lately")).toBeNull(),
      );
    });
  });

  test("a refusal buys nothing and says why", async () => {
    const { user } = await open({
      [LIST]: inTurn(
        list([ticked(eggs), ticked(lemons)]),
        list(
          [ticked({ ...lemons, amount: "5" })],
          [{ ...eggs, received_by: "bob" }],
        ),
      ),
      [buy]: refuse(409, { code: "already_bought", message: "Bought." }),
    });
    await box("2 eggs");
    await user.click(button("Put 2 things in stock"));
    await says(
      /Nothing was bought\. “2 eggs” was already bought by bob\. The list now says “5 lemons”/,
    );
  });

  test("offline the button says why it waits", async () => {
    await open({ [LIST]: list([ticked(eggs)]) });
    await box("2 eggs");
    await connect(false);
    const put = button("Put 1 thing in stock");
    expect(put).toHaveAttribute("aria-disabled", "true");
    expect(put).toHaveAccessibleDescription(/^You are offline/);
    await connect(true);
  });
});

describe("what somebody else did meanwhile", () => {
  const buy = "POST /shopping-list/receive";
  const details = (title: string) => button("Details of " + title);
  const gone = () =>
    waitFor(() =>
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument(),
    );
  const milk = item("Milk");

  test("closes the details for good once the thing is gone", async () => {
    const { user } = await open({
      [LIST]: inTurn(list([salt]), list([]), list([item("Salt")])),
    });
    await box("salt");
    await user.click(details("salt"));
    const sheet = await screen.findByRole("dialog", { name: "Salt" });
    await comeBack();
    await waitFor(() => expect(sheet).not.toBeInTheDocument());
    await comeBack();
    expect(await box("salt")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Salt" })).toBeNull();
  });

  test("is said when it closes the sheet that asks for the amount", async () => {
    const { user } = await open({
      [LIST]: inTurn(
        list([ticked(salt)]),
        list([], [{ ...salt, received_by: "bob" }]),
      ),
      [buy]: inTurn(
        {
          received_purchase_id: null,
          bought_items: [],
          left_items: [{ id: salt.id, problem: "needs_amount", reason: "" }],
        },
        refuse(409, { code: "already_bought", message: "Bought." }),
      ),
    });
    await box("salt");
    await user.click(button("Put 1 thing in stock"));
    await user.type(await screen.findByLabelText("Amount of salt"), "500");
    await user.click(button("Put in stock"));
    await says(/Nothing was bought\. “salt” was already bought by bob/);
  });

  test("takes back what a lost add put on the list", async () => {
    const { user, calls } = await open({
      [LIST]: list([]),
      "POST /shopping-list/items": inTurn(lost, { items: [milk] }),
    });
    await screen.findByText("Nothing to buy");
    await user.type(screen.getByLabelText("Add something"), "milk{Enter}");
    await screen.findByText(/^Not saved yet/);
    await comeBack();
    await says("Added milk");
    expect(sent(calls, "POST /shopping-list/items").length).toBe(2);
    await gone();
    expect(screen.getByRole("link", { name: "Shopping" })).toBeVisible();
  });

  test("is not blamed for a save of one's own that lost its reply", async () => {
    const flour = item("Flour", { amount: "1", unit: "kg" });
    const { user } = await open({
      [LIST]: inTurn(
        list([flour]),
        list([{ ...flour, amount: "3/2", version: 2 }]),
      ),
      ["PATCH /shopping-list/items/" + flour.id]: lost,
    });
    await box("1 kg flour");
    await user.click(details("1 kg flour"));
    const amount = await screen.findByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "1.5");
    await user.click(button("Save"));
    await comeBack();
    expect(
      await screen.findByRole("dialog", { name: "1.5 kg flour" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("group", { name: "Someone else changed this" }),
    ).toBeNull();
  });
});

describe("a change that is typed", () => {
  const flour = item("Flour", { amount: "500", unit: "g" });
  const PATCH = "PATCH /shopping-list/items/" + flour.id;
  const field = (name: string) => screen.findByRole("textbox", { name });
  const type = async (
    user: ReturnType<typeof userEvent.setup>,
    name: string,
    words: string,
  ) => {
    const box = await field(name);
    await user.clear(box);
    await user.type(box, words);
  };
  const bodies = (calls: Parameters<typeof sent>[0]) =>
    sent(calls, PATCH).map(
      ({ body: { operation_id: _, ...changes } }) => changes,
    );
  const start = async (routes: Record<string, unknown>) => {
    const opened = await open(routes);
    await box("500 g flour");
    await opened.user.click(button("Details of 500 g flour"));
    return opened;
  };

  test("keeps what someone else changed next to it", async () => {
    const theirs = { ...flour, amount: "750", version: 2 };
    const { user, calls } = await start({
      [LIST]: inTurn(list([flour]), list([theirs])),
      [PATCH]: { ...theirs, name: "Rye", version: 3 },
    });
    await type(user, "Name", "Rye");
    await comeBack();
    const card = await screen.findByRole("group", {
      name: "Someone else changed this",
    });
    expect(card).toHaveTextContent("Yours: 750 g");
    await user.click(button("Keep mine"));
    expect(screen.getByRole("heading", { level: 3 })).toHaveFocus();
    expect(await field("Amount")).toHaveValue("750");
    await user.click(button("Save"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    expect(bodies(calls)[0]).toEqual({ version: 2, name: "Rye" });
  });

  test("goes back to the list's words with “Use theirs”", async () => {
    const theirs = { ...flour, amount: "750", version: 2 };
    const { user } = await start({
      [LIST]: inTurn(list([flour]), list([theirs])),
    });
    await type(user, "Amount", "600");
    await comeBack();
    await user.click(await screen.findByRole("button", { name: "Use theirs" }));
    expect(screen.getByRole("heading", { level: 3 })).toHaveFocus();
    expect(await field("Amount")).toHaveValue("750");
  });

  test("is not dropped when it is typed back while a save has no answer", async () => {
    const saved = { ...flour, amount: "700", version: 2 };
    const { user, calls } = await start({
      [LIST]: inTurn(list([flour]), list([saved])),
      [PATCH]: inTurn(lost, { ...flour, version: 3 }),
    });
    await type(user, "Amount", "700");
    await user.click(button("Save"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    await type(user, "Amount", "500");
    await comeBack();
    await screen.findByRole("dialog", { name: "700 g flour" });
    expect(await field("Amount")).toHaveValue("500");
    await user.click(button("Save"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(2));
    expect(bodies(calls)[1]).toEqual({ version: 2, amount: "500" });
  });

  test("is sent after the save that lost its answer, and not instead of it", async () => {
    const saved = { ...flour, amount: "700", version: 2 };
    const { user, calls } = await start({
      [LIST]: list([flour]),
      [PATCH]: inTurn(lost, saved, { ...saved, amount: "800", version: 3 }),
    });
    await type(user, "Amount", "700");
    await user.click(button("Save"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    await type(user, "Amount", "800");
    await user.click(button("Save"));
    await says("Saved 800 g flour");
    const [first, again, last] = sent(calls, PATCH);
    expect(again.body).toEqual(first.body);
    expect(last.body).toMatchObject({ version: 2, amount: "800" });
    expect(last.body.operation_id).not.toBe(first.body.operation_id);
    expect(screen.queryByText("Someone else changed this.")).toBeNull();
  });

  test("typed back is offered when someone else changed another box meanwhile", async () => {
    const theirs = { ...flour, name: "Rye", amount: "700", version: 3 };
    const { user, calls } = await start({
      [LIST]: inTurn(list([flour]), list([theirs])),
      [PATCH]: lost,
    });
    await type(user, "Amount", "700");
    await user.click(button("Save"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    await type(user, "Amount", "500");
    await comeBack();
    const card = await screen.findByRole("group", {
      name: "Someone else changed this",
    });
    expect(card).toHaveTextContent(/Theirs: 700 g.*Yours: 500 g/);
  });

  test("typed back to the start is not called saved when the lost save is refused", async () => {
    const { user, calls } = await start({
      [LIST]: list([flour]),
      [PATCH]: inTurn(lost, refuse(422, "Not that much.")),
    });
    await type(user, "Amount", "700");
    await user.click(button("Save"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    await type(user, "Amount", "500");
    await user.click(button("Save"));
    expect(await screen.findByText("Not that much.")).toBeVisible();
    expect(screen.queryByText(/^Saved/)).toBeNull();
  });

  test("the size to remember is saved also when the list was faster than the reply", async () => {
    const saved = {
      ...{ ...flour, amount: null, unit: "kg", version: 2 },
      ...{ packages: 2, package_size: "3/2" },
    };
    const saving = held();
    let now = list([flour]);
    const SIZE = "POST /groceries/purchase-defaults";
    const { user, calls } = await start({
      [LIST]: () => now,
      [PATCH]: saving.route,
      "GET /catalog/foods/food%3Aflour": {
        knowledge: { purchase_defaults: [] },
      },
      [SIZE]: {},
    });
    await user.click(screen.getByRole("radio", { name: "Packages" }));
    await type(user, "Packages", "2");
    await type(user, "Size of one", "1.5");
    await type(user, "Unit", "kg");
    await user.click(
      screen.getByRole("checkbox", { name: "I usually buy this size" }),
    );
    await user.click(button("Save"));
    await waitFor(() => expect(bodies(calls)).toHaveLength(1));
    now = list([saved]);
    await comeBack();
    await screen.findByRole("dialog", { name: /1\.5 kg flour/ });
    await saving.answer(saved);
    await says(/^Saved 2 × 1\.5 kg flour/);
    await waitFor(() => expect(sent(calls, SIZE)).toHaveLength(1));
  });

  test("“No food” leaves the focus on the button that chooses one", async () => {
    const { user } = await start({ [LIST]: list([flour]) });
    await user.click(button("No food"));
    expect(button("Choose a food")).toHaveFocus();
  });
});

describe("two things with one title", () => {
  const soup = item("Salt", {
    recipe: { id: "soup", revision_id: "soup-1", title: "Soup" },
    added_from: "recipe",
  });
  const bread = item("Salt", {
    recipe: { id: "bread", revision_id: "bread-1", title: "Bread" },
    added_from: "recipe",
  });

  test("have names of their own, and one that stays is not counted as bought", async () => {
    const { user } = await open({
      [LIST]: list([ticked(soup), ticked(bread)]),
      "POST /shopping-list/receive": inTurn(
        {
          received_purchase_id: null,
          bought_items: [],
          left_items: [soup, bread].map(({ id }) => ({
            ...{ id, problem: "needs_amount", reason: "" },
          })),
        },
        {
          received_purchase_id: "p",
          bought_items: [ticked(soup)],
          left_items: [],
        },
      ),
    });
    await box("salt");
    await user.click(button("Put 1 thing in stock"));
    await user.type(
      await screen.findByLabelText("Amount of salt (Soup)"),
      "500",
    );
    expect(screen.getByLabelText("Amount of salt (Bread)")).toBeVisible();
    await user.click(button("Put in stock"));
    await says("Bought a part. Part of the salt is still on the list");
  });

  test("removing one drops what was typed for it", async () => {
    const { user } = await open({
      [LIST]: inTurn(list([soup, bread]), list([bread])),
      ["DELETE /shopping-list/items/" + soup.id]: { id: soup.id },
    });
    await box("salt");
    await user.click(button("Details of salt"));
    const [name] = await screen.findAllByLabelText("Name");
    await user.type(name, " flakes");
    await user.click(button("Remove salt (Soup)"));
    await user.click(await screen.findByRole("button", { name: "Remove" }));
    await says("Removed salt");
    expect(screen.queryByRole("group", { name: /^Your change of/ })).toBeNull();
    await waitFor(() =>
      expect(screen.getAllByLabelText("Name")).toHaveLength(1),
    );
  });
});

describe("scales and messages", () => {
  const dish = (title: string, scale: string): Dish => ({
    title,
    sent: { recipe_id: title, scale },
  });
  const added = (
    name: string,
    result: "added" | "changed" | "kept",
    status: "missing" | "low" | "unsure" | "had" = "missing",
  ) =>
    ({
      ...item(name),
      result,
      status,
    }) as Reply<"AddedToList">["items"][number];

  test("a dish is multiplied by its meal and by the plan of the week", () => {
    expect(scaleOf("2", "3/2", "1/2")).toBe("3/2");
    expect(scaleOf("1.5")).toBe("3/2");
  });

  test("several things are counted, and Undo says what became of each", () => {
    expect(listedText([more])).toBe("Added 1 dozen eggs");
    expect(listedText([lemons, eggs, more])).toBe("2 things added to Shopping");
    expect(
      takenOffText([
        { title: "tea", end: "taken" },
        { title: "soap", end: "gone" },
        { title: "milk", end: "bought" },
        { title: "2 eggs", end: "changed" },
      ]),
    ).toBe(
      "Taken off the list: tea. Already off the list: soap. Milk and 2 eggs were not taken back, because someone changed or bought them since.",
    );
    expect(takenOffText([{ title: "milk", end: "changed" }])).toBe(
      "Milk was not taken back, because someone changed or bought it since.",
    );
  });

  test("the message counts lines and names what is not simply added", () => {
    expect(
      addedText(
        [dish("Steak", "2"), dish("Mash", "1")],
        [
          added("Butter", "added"),
          added("Butter", "added"),
          added("Salt", "added", "low"),
          added("Oil", "added", "unsure"),
          {
            ...added("Potato", "changed"),
            ...{ amount: "200", unit: "g" },
            ...{ earlier_amount: "100", earlier_unit: "g" },
          },
          added("Pepper", "kept"),
        ],
      ),
    ).toBe(
      "Added 3 things for Steak × 2 and Mash. Not sure about oil. Running low: salt. Potato: now 200 g, was 100 g. Already on the list: pepper",
    );
    expect(addedText([dish("Mash", "1")], [])).toBe("Nothing to add");
  });
});
