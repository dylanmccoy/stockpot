import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, onTestFinished } from "vitest";
import { held, inTurn, lost, refuse, sent, signOut } from "../fakeServer";
import type { ShownItem } from "../shopping/lines";
import { item } from "../shopping/shopping.fixture";
import { Toaster } from "../parts/Toast";
import {
  balance,
  food,
  kitchen,
  openStock,
  presence,
  type Kitchen,
} from "./stockKitchen";

const CHANGE = "POST /stock/change";
const STOCK = "GET /stock?view=all";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const list = (name = "Stock") => screen.findByRole("list", { name });
/** The names of the foods on screen, in order. */
const rows = async (name = "Stock") =>
  within(await list(name))
    .getAllByRole("button")
    .filter((each) => each.hasAttribute("aria-expanded"))
    .map((each) => each.firstChild!.textContent);
const row = (name: string) =>
  screen.findByRole("button", { name: new RegExp("^" + name + " ") });
const level = (name: string) =>
  within(screen.getByRole("group", { name: /^How much there is/ })).getByRole(
    "button",
    { name },
  );
const soy = () => food("Soy sauce", [presence("half", { version: 3 })]);
const butter = () => food("Butter", [balance("600", { version: 3 })]);
const comesBack = async (stocked: Kitchen) => {
  void stocked;
  await act(async () => window.dispatchEvent(new Event("online")));
};
function online(is: boolean) {
  Object.defineProperty(navigator, "onLine", { value: is, configurable: true });
}
/** Goes offline and returns, so the page reads again. */
async function comesBackAfterAWhile(stocked: Kitchen) {
  await act(async () => {
    online(false);
    window.dispatchEvent(new Event("offline"));
  });
  online(true);
  await comesBack(stocked);
}

const WEEK = [
  food("Salt", [presence("available")]),
  food("Flour", [balance("500", { level: 0.5 })]),
  food("Dill", [presence("unknown")], { category_id: null }),
  food("Bread", [presence("half")]),
  food("Rice", [balance("490", { level: 0.49 })]),
  food("Basil", [presence("low")]),
  food("Egg", [balance("2", { unit: "unit", level: 0.2 })], {
    category_id: "dairy",
  }),
  food("Truffle"),
  food("Water", [], { mode: "always" }),
];

/** A message can show just before the fields of its food take the next change. */
const isFree = (control: () => HTMLElement) =>
  waitFor(() => expect(control()).toBeEnabled());

test("order and plenty left", async () => {
  const { user } = openStock(kitchen(...WEEK));
  expect(await rows()).toEqual(["Egg", "Basil", "Rice", "Bread", "Dill"]);
  await user.click(button("Show 2 more with plenty left"));
  expect(await rows()).toEqual([
    "Egg",
    "Basil",
    "Rice",
    "Bread",
    "Dill",
    "Flour",
    "Salt",
  ]);
});

test("the chips count and filter", async () => {
  const { user } = openStock(kitchen(...WEEK));
  await list();
  expect(
    within(screen.getByRole("group", { name: "Kinds of food" }))
      .getAllByRole("button")
      .map((each) => each.textContent),
  ).toEqual(["All 7", "Dairy 1", "Pantry 5", "Other 1"]);
  await user.click(button("Pantry 5"));
  expect(await rows()).toEqual(["Basil", "Rice", "Bread", "Flour", "Salt"]);
  expect(screen.queryByText(/more with plenty left/)).toBeNull();
});

test("what Everything lists", async () => {
  openStock(
    kitchen(
      food("Lemon", [balance("0", { level: 0 })], { recorded: false }),
      food("Lime", [balance("0", { level: 0 })]),
      food("Flour", [], { mode: "presence", recorded: true }),
      food("Oats", [], { mode: "untracked", recorded: true }),
    ),
  );
  expect(await rows()).toEqual(["Lime", "Flour"]);
  expect(await row("Lime")).toHaveTextContent("Lime Out");
  expect(await row("Flour")).toHaveTextContent("Flour Unknown");
});

test("without stock", async () => {
  openStock(kitchen(food("Truffle"), food("Salt")));
  expect(await screen.findByText("No stock yet")).toBeVisible();
  expect(
    screen.getByText(/put bought things in stock on Shopping/),
  ).toBeVisible();
  expect(screen.queryByText("Truffle")).toBeNull();
  expect(screen.queryByRole("group", { name: "Kinds of food" })).toBeNull();
});

test("the search looks at every known food, and typing sends nothing", async () => {
  const many = Array.from({ length: 31 }, (_, i) =>
    food(`Bean ${String(i).padStart(2, "0")}`),
  );
  const { user, calls } = openStock(
    kitchen(
      ...WEEK,
      ...many,
      food("Crème fraîche", [presence("full")], { form: "thick" }),
    ),
  );
  await list();
  await user.click(button("Pantry 6"));
  const before = calls.length;
  const box = screen.getByRole("searchbox");
  await user.type(box, "FRAICHE thi");
  expect(await rows()).toEqual(["Crème fraîche (thick)"]);
  expect(screen.queryByRole("group", { name: "Kinds of food" })).toBeNull();
  await user.clear(box);
  await user.type(box, "bean");
  expect(
    screen.getByText("The foods with a name like that are below."),
  ).toBeVisible();
  expect(await rows("Other foods")).toHaveLength(20);
  await user.click(button("Show 11 more"));
  expect(await rows("Other foods")).toHaveLength(31);
  await user.clear(box);
  await user.type(box, "t");
  // Listed ones first, lowest first, and then the others by name.
  expect(await rows()).toEqual(["Salt", "Crème fraîche (thick)"]);
  expect(await rows("Other foods")).toEqual(["Truffle", "Water"]);
  expect(await row("Truffle")).toHaveTextContent("Not in stock yet");
  expect(await row("Water")).toHaveTextContent("Always on hand");
  await user.clear(box);
  expect(await rows()).toHaveLength(6);
  expect(button("Pantry 6")).toHaveAttribute("aria-pressed", "true");
  expect(calls).toHaveLength(before);
});

test("two presses set a level, and Undo takes it back", async () => {
  const stocked = kitchen(soy());
  const { user, calls } = openStock(stocked);
  await user.click(await row("Soy sauce"));
  expect(level("Half")).toHaveAttribute("aria-pressed", "true");
  await user.click(level("Full"));
  expect(await screen.findByText("Soy sauce was set to Full.")).toBeVisible();
  expect(level("Full")).toHaveAttribute("aria-pressed", "true");
  expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Full");
  expect(sent(calls, CHANGE)[0].body).toEqual({
    operation_id: expect.any(String),
    food_id: "soy-sauce",
    action: "recalibrate",
    presence: "full",
    version: 3,
  });
  await user.click(button("Undo"));
  expect(
    await screen.findByText("The change to Soy sauce was taken back."),
  ).toBeVisible();
  expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Half");
  expect(sent(calls, CHANGE)[1].body).toMatchObject({
    action: "reverse",
    reverse_id: "change-1",
    version: 4,
  });
});

test("Undo of a count of old stock leaves it waiting for a count", async () => {
  const stocked = kitchen(
    food("Flour", [balance("500", { version: 3, stale: 1, level: null })]),
  );
  const { user } = openStock(stocked);
  await user.click(await row("Flour"));
  await user.type(screen.getByLabelText("How much"), "200");
  await user.click(button("Save"));
  await screen.findByText("Flour was set to 200 g.");
  await user.click(button("Undo"));
  expect(
    await screen.findByText("The change to Flour was taken back."),
  ).toBeVisible();
  expect(await row("Flour")).toHaveTextContent("Flour Needs a count");
});

test("no Undo of a first count says that the food is out", async () => {
  const stocked = kitchen(food("Lemon"), butter());
  const waiting = held();
  const read = stocked.routes[STOCK];
  const { user } = openStock(stocked, {
    // What the last Undo leaves shows before the next read has it.
    [STOCK]: inTurn(read, read, read, read, waiting.route),
  });
  await user.type(await screen.findByRole("searchbox"), "lemon");
  await user.click(await row("Lemon"));
  const count = within(screen.getByRole("form", { name: "Count Lemon" }));
  for (const amount of ["3", "4"]) {
    await isFree(() => screen.getByLabelText("How much"));
    await user.type(screen.getByLabelText("How much"), amount);
    if (amount === "3")
      await user.selectOptions(count.getByLabelText("Unit"), "pieces");
    await user.click(button("Save"));
    await screen.findByText(`Lemon was set to ${amount}.`);
    await user.click(screen.getAllByRole("button", { name: "Undo" })[0]);
    await waitFor(async () =>
      expect(await row("Lemon")).not.toHaveTextContent(`Lemon ${amount}`),
    );
    expect(await row("Lemon")).not.toHaveTextContent("Out");
    expect(screen.queryByText(/back to|is Out/)).toBeNull();
  }
});

/** Beans in two states, whose “None left” for the cooked ones got no answer. */
async function twoBeans(later: (stocked: Kitchen) => Record<string, unknown>) {
  const stocked = kitchen(
    food("Beans", [
      balance("500", { state: "dry" }),
      balance("200", { state: "cooked", version: 5, level: 0.1 }),
    ]),
  );
  const first = openStock(stocked, {
    [CHANGE]: (body: Record<string, unknown>) => {
      stocked.change(body);
      return lost();
    },
  });
  await first.user.click(await row("Beans"));
  await first.user.click(button(/^None left.*cooked$/));
  expect(await screen.findByText(/^It is not certain/)).toHaveTextContent(
    "Beans was set to 0 g cooked",
  );
  first.unmount();
  openStock(stocked, later(stocked));
  await screen.findByText("Beans was set to 0 g cooked.");
  expect(screen.queryByText(/\bOut\b/)).toBeNull();
}

test("a repeated change says nothing of stock that is not read yet", async () => {
  const waiting = held();
  await twoBeans(() => ({ [STOCK]: waiting.route }));
  expect(screen.getByText("Loading your stock…")).toBeVisible();
});

test("nor of stock that cannot be read", async () => {
  await twoBeans(() => ({ [STOCK]: refuse(503, "Busy") }));
  expect(await screen.findByText("Your stock could not load.")).toBeVisible();
});

test("a message says nothing of a balance that somebody added since", async () => {
  const stocked = kitchen(
    food("Beans", [balance("200", { state: "cooked", version: 5 })]),
  );
  const { user } = openStock(stocked);
  await user.click(await row("Beans"));
  const { balances } = stocked.now("beans");
  stocked.set("beans", {
    balances: [...balances, balance("500", { state: "dry" })],
  });
  await user.click(button("None left"));
  expect(await screen.findByText("Beans was set to 0 g cooked.")).toBeVisible();
  await waitFor(async () =>
    expect(await row("Beans")).toHaveTextContent("Beans 500 g dry"),
  );
});

test("a reply that comes once more is not what there is now", async () => {
  const stocked = kitchen(soy());
  const first = openStock(stocked, {
    [CHANGE]: (body: Record<string, unknown>) => {
      stocked.change(body);
      return lost();
    },
  });
  await first.user.click(await row("Soy sauce"));
  await first.user.click(level("Full"));
  await screen.findByText(/^It is not certain/);
  first.unmount();
  stocked.set("soy-sauce", { balances: [presence("out", { version: 9 })] });
  openStock(stocked);
  expect(await screen.findByText("Soy sauce was set to Full.")).toBeVisible();
  expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Out");
});

test("a level that needs a count is not filled in", async () => {
  const { user } = openStock(
    kitchen(food("Soy sauce", [presence("half", { stale: 1 })])),
  );
  await user.click(await row("Soy sauce"));
  await user.click(screen.getByText("Exact change"));
  expect(screen.getByLabelText("Level")).toHaveValue("");
  expect(button("Save change")).toBeDisabled();
});

test("an entry for stock that needs a count by now says so", async () => {
  const stocked = kitchen(butter());
  const first = openStock(stocked);
  await first.user.click(await row("Butter"));
  await first.user.type(screen.getByLabelText("How much"), "250");
  first.unmount();
  stocked.set("butter", {
    balances: [balance("600", { version: 4, stale: 1, level: null })],
  });
  const { user } = openStock(stocked);
  await user.click(await row("Butter"));
  expect(
    screen.getByText(/was changed meanwhile, so this was not saved/),
  ).toHaveTextContent("There is stock that needs a count now.");
});

test("an Undo that was left before its answer is not certain", async () => {
  const stocked = kitchen(soy());
  const waiting = held();
  const { user } = openStock(stocked, {
    [CHANGE]: inTurn(stocked.change, waiting.route),
  });
  await user.click(await row("Soy sauce"));
  await user.click(level("Full"));
  await screen.findByText("Soy sauce was set to Full.");
  await user.click(button("Undo"));
  await user.click(screen.getByRole("link", { name: "Shopping" }));
  await waiting.answer(lost);
  expect(
    await screen.findByText(
      "It is not certain that the change to Soy sauce was taken back. Stock says more.",
    ),
  ).toBeVisible();
});

test("nothing reads as saved before the reply", async () => {
  const stocked = kitchen(soy(), butter());
  const waiting = held();
  const { user } = openStock(stocked, { [CHANGE]: waiting.route });
  await user.click(await row("Soy sauce"));
  await user.click(level("Full"));
  expect(level("Saving…")).toBeVisible();
  expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Half · Saving…");
  expect(screen.queryByText(/now\.$/)).toBeNull();
  // Another food does not wait for it.
  await user.click(await row("Butter"));
  expect(screen.getByLabelText("How much")).toBeEnabled();
  await waiting.answer(stocked.change);
  expect(await screen.findByText("Soy sauce was set to Full.")).toBeVisible();
  expect(await row("Butter")).toHaveTextContent("Butter 600 g");
});

test("a refused Undo", async () => {
  const stocked = kitchen(soy());
  const { user } = openStock(stocked);
  await user.click(await row("Soy sauce"));
  await user.click(level("Full"));
  await screen.findByText("Soy sauce was set to Full.");
  stocked.set("soy-sauce", { balances: [presence("out", { version: 5 })] });
  await user.click(button("Undo"));
  expect(await screen.findByText(/^Soy sauce was not undone/)).toBeVisible();
  await waitFor(async () =>
    expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Out"),
  );
  expect(screen.queryByText(/not certain/)).toBeNull();
});

test("a conflict keeps the choice", async () => {
  const stocked = kitchen(soy());
  const { user, calls } = openStock(stocked);
  await user.click(await row("Soy sauce"));
  stocked.set("soy-sauce", { balances: [presence("out", { version: 4 })] });
  await user.click(level("Full"));
  expect(await screen.findByText(/Soy sauce is Out now\./)).toBeVisible();
  expect(level("Full")).toHaveAttribute("aria-pressed", "true");
  expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Out");
  await user.click(button("Set to Full"));
  expect(await screen.findByText("Soy sauce was set to Full.")).toBeVisible();
  expect(sent(calls, CHANGE).map(({ body }) => body.version)).toEqual([3, 4]);
  expect(screen.queryByRole("button", { name: "Set to Full" })).toBeNull();
  // “Buy soon” can be as old as the level that was pressed on.
  await waitFor(() =>
    expect(
      calls.filter(({ path }) => path.startsWith("/shopping-offers?")).length,
    ).toBeGreaterThan(2),
  );
});

test("a typed amount stays in a conflict too", async () => {
  const stocked = kitchen(butter());
  const { user, calls } = openStock(stocked);
  await user.click(await row("Butter"));
  await user.type(screen.getByLabelText("How much"), "500");
  stocked.set("butter", { balances: [balance("200", { version: 7 })] });
  await user.click(button("Save"));
  expect(await screen.findByText(/There is 200 g now\./)).toBeVisible();
  expect(screen.getByLabelText("How much")).toHaveValue("500");
  await user.click(button("Set to 500 g"));
  expect(await screen.findByText("Butter was set to 500 g.")).toBeVisible();
  expect(screen.getByLabelText("How much")).toHaveValue("");
  expect(sent(calls, CHANGE).map(({ body }) => body.version)).toEqual([3, 7]);
});

test("a choice waits until the stock could be read again", async () => {
  const stocked = kitchen(soy());
  const read = stocked.routes[STOCK] as () => unknown;
  const { user, calls } = openStock(stocked, {
    [STOCK]: inTurn(read, refuse(503, "Busy"), read),
  });
  await user.click(await row("Soy sauce"));
  stocked.set("soy-sauce", { balances: [presence("out", { version: 4 })] });
  await user.click(level("Full"));
  expect(await screen.findByText(/could not be read yet/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Set to Full" })).toBeNull();
  await user.click(button("Look again"));
  expect(await screen.findByText(/Soy sauce is Out now\./)).toBeVisible();
  expect(sent(calls, CHANGE)).toHaveLength(1);
});

test("a lost reply is sent again unchanged", async () => {
  const stocked = kitchen(butter());
  let lose = 2;
  const { user, calls } = openStock(stocked, {
    [CHANGE]: (body: Record<string, unknown>) => {
      const reply = stocked.change(body);
      return lose-- > 0 ? lost() : reply;
    },
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("Exact change"));
  await user.selectOptions(screen.getByLabelText("What happened"), "Added");
  await user.type(screen.getByLabelText("Amount"), "500");
  await user.click(button("Save change"));
  expect(
    await screen.findByText(
      /^It is not certain that Butter was raised by 500 g/,
    ),
  ).toBeVisible();
  expect(button("Save change")).toBeDisabled();
  expect(await row("Butter")).toHaveTextContent("Not certain");
  // The stock is read again, and already has it.
  await act(async () => {
    window.dispatchEvent(new Event("offline"));
  });
  online(false);
  await act(async () => window.dispatchEvent(new Event("offline")));
  online(true);
  await comesBack(stocked);
  await waitFor(() => expect(sent(calls, CHANGE)).toHaveLength(2));
  await waitFor(async () =>
    expect(await row("Butter")).toHaveTextContent("1100 g"),
  );
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Butter was set to 1100 g.")).toBeVisible();
  expect(stocked.now("butter").balances[0].value).toBe("1100");
  expect(stocked.history).toHaveLength(1);
  const bodies = sent(calls, CHANGE).map(({ body }) => body);
  expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]]);
  expect(screen.getByLabelText("Amount")).toHaveValue("");
});

test("a lost reply survives leaving the page and a reload", async () => {
  const stocked = kitchen(soy());
  const first = openStock(stocked, {
    [CHANGE]: (body: Record<string, unknown>) => {
      stocked.change(body);
      return lost();
    },
  });
  await first.user.click(await row("Soy sauce"));
  await first.user.click(level("Out"));
  await screen.findByText(/^It is not certain that Soy sauce was set to Out/);
  const sentFirst = sent(first.calls, CHANGE)[0].body;
  first.unmount();
  const { calls } = openStock(stocked);
  expect(await screen.findByText("Soy sauce was set to Out.")).toBeVisible();
  expect(sent(calls, CHANGE).map(({ body }) => body)).toEqual([sentFirst]);
  expect(stocked.history).toHaveLength(1);
  expect(screen.queryByText("Not saved yet")).toBeNull();
});

test("entries are kept for each food", async () => {
  const stocked = kitchen(butter(), food("Rice", [balance("5")]), food("Egg"));
  const first = openStock(stocked);
  await first.user.click(await row("Butter"));
  await first.user.type(screen.getByLabelText("How much"), "250");
  await first.user.click(await row("Rice"));
  expect(screen.getByLabelText("How much")).toHaveValue("");
  await first.user.click(screen.getByText("Exact change"));
  await first.user.type(screen.getByLabelText("Reason"), "Spilled");
  first.unmount();
  const { user, calls } = openStock(stocked);
  const kept = await screen.findByRole("region", { name: "Not saved yet" });
  expect(kept).toHaveTextContent("Butter: 250 g, not saved");
  expect(await row("Butter")).toHaveTextContent("Butter 600 g · Not saved");
  await user.click(within(kept).getByRole("button", { name: /at Butter$/ }));
  expect(screen.getByLabelText("How much")).toHaveValue("250");
  await user.click(await row("Rice"));
  expect(screen.getByLabelText("Reason")).toHaveValue("Spilled");
  await user.click(button("Discard"));
  expect(screen.getByLabelText("Reason")).toHaveValue("");
  expect(sent(calls, CHANGE)).toEqual([]);
});

test("a kept entry on stock that changed", async () => {
  const stocked = kitchen(butter());
  const first = openStock(stocked);
  await first.user.click(await row("Butter"));
  await first.user.type(screen.getByLabelText("How much"), "250");
  first.unmount();
  stocked.set("butter", { balances: [balance("90", { version: 4 })] });
  const { user, calls } = openStock(stocked);
  await user.click(await row("Butter"));
  expect(screen.getByText(/There is 90 g now\./)).toBeVisible();
  expect(sent(calls, CHANGE)).toEqual([]);
  await user.click(button("Set to 250 g"));
  expect(await screen.findByText("Butter was set to 250 g.")).toBeVisible();
});

test("signing out removes what this tab kept", async () => {
  const { user } = openStock(kitchen(butter()));
  await user.click(await row("Butter"));
  await user.type(screen.getByLabelText("How much"), "250");
  expect(JSON.stringify({ ...sessionStorage })).toContain("250");
  await signOut(user);
  expect(await screen.findByLabelText("Username")).toBeVisible();
  expect(JSON.stringify({ ...sessionStorage })).toBe("{}");
});

test("tracked another way meanwhile", async () => {
  const stocked = kitchen(soy());
  const { user, calls } = openStock(stocked);
  await user.click(await row("Soy sauce"));
  stocked.set("soy-sauce", { mode: "quantity", balances: [] });
  await user.click(level("Full"));
  expect(
    await screen.findByText(/tracked by amount now, so/),
  ).toHaveTextContent(
    "Soy sauce is tracked by amount now, so Full was not saved.",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Nothing was saved, because it is tracked another way now.",
  );
  expect(screen.getByLabelText("How much")).toBeEnabled();
  expect(sent(calls, CHANGE)).toHaveLength(1);
  await user.click(button("Discard"));
  expect(screen.queryByText(/was not saved/)).toBeNull();
});

test("none, one and several balances", async () => {
  const stocked = kitchen(
    food("Egg", [], { recorded: true }),
    food("Oats", [], {
      recorded: true,
      package_sizes: [
        { unit: "g", state: "", basis: "", size: "500", version: 1 },
      ],
    }),
    food("Beans", [
      balance("500", { state: "dry", level: 0.4, version: 2 }),
      balance("200", { state: "cooked", level: 0.1, version: 5 }),
    ]),
    food("Milk", [balance("9", { unit: "ml", stale: 1, level: null })]),
  );
  const { user, calls } = openStock(stocked);
  await user.click(await row("Egg"));
  const count = (name: string) =>
    within(screen.getByRole("form", { name: "Count " + name }));
  expect(count("Egg").getByLabelText("Unit")).toHaveValue("");
  expect(button("Save")).toBeDisabled();
  expect(
    screen.getByText("Choose a unit and type how much there is."),
  ).toBeVisible();
  await user.type(screen.getByLabelText("How much"), "6");
  await user.selectOptions(count("Egg").getByLabelText("Unit"), "pieces");
  await user.click(button("Save"));
  expect(await screen.findByText("Egg was set to 6.")).toBeVisible();
  await user.click(await row("Oats"));
  expect(count("Oats").getByLabelText("Unit")).toHaveValue("g");
  await user.click(await row("Milk"));
  expect(screen.getByRole("form", { name: "Count Milk" })).toHaveTextContent(
    "Needs a count",
  );
  await user.click(await row("Beans"));
  const cooked = screen.getByRole("form", { name: "Count Beans, cooked" });
  expect(
    screen.getByRole("form", { name: "Count Beans, dry" }),
  ).toHaveTextContent("500 g dry");
  await user.click(within(cooked).getByRole("button", { name: /^None left/ }));
  expect(await screen.findByText("Beans was set to 0 g cooked.")).toBeVisible();
  expect(sent(calls, CHANGE)[1].body).toMatchObject({
    action: "recalibrate",
    amount: "0",
    unit: "g",
    state: "cooked",
    version: 5,
  });
  expect(stocked.now("beans").balances[0]).toMatchObject({ value: "500" });
  expect(await row("Beans")).toHaveTextContent("Beans 500 g dry");
});

test("a first count saves only what its form shows", async () => {
  const eggs = food("Egg", [], {
    recorded: true,
    package_sizes: [
      { unit: "unit", state: "", basis: "large", size: "12", version: 1 },
    ],
  });
  const { user, calls } = openStock(kitchen(eggs));
  await user.click(await row("Egg"));
  const form = screen.getByRole("form", { name: "Count Egg" });
  expect(within(form).getByLabelText("Unit")).toHaveValue("unit");
  expect(form).not.toHaveTextContent("large");
  await user.type(screen.getByLabelText("How much"), "6");
  await user.click(button("Save"));
  expect(await screen.findByText("Egg was set to 6.")).toBeVisible();
  expect(sent(calls, CHANGE)[0].body).toMatchObject({
    amount: "6",
    unit: "unit",
    state: "",
    basis: "",
    version: 0,
  });
});

test.each(["drained ", "Drained"])(
  "an exact change of “%s” is of the drained stock",
  async (spelled) => {
    const stocked = kitchen(
      food("Beans", [balance("500", { state: "drained", version: 4 })]),
    );
    const { user, calls } = openStock(stocked);
    await user.click(await row("Beans"));
    await user.click(screen.getByText("Exact change"));
    await user.clear(screen.getByLabelText("Food state"));
    await user.type(screen.getByLabelText("Food state"), spelled);
    await user.type(screen.getByLabelText("Amount"), "300");
    await user.click(button("Save change"));
    expect(
      await screen.findByText("Beans was set to 300 g drained."),
    ).toBeVisible();
    expect(sent(calls, CHANGE)[0].body).toMatchObject({ version: 4 });
    expect(stocked.now("beans").balances).toHaveLength(1);
  },
);

test("a size or a cut that is typed is more of the same stock", async () => {
  const eggs = food("Eggs", [balance("12", { unit: "unit", version: 3 })]);
  const { user, calls } = openStock(kitchen(eggs));
  await user.click(await row("Eggs"));
  await user.click(screen.getByText("Exact change"));
  await user.type(
    screen.getByLabelText("Food state"),
    "beaten after measuring",
  );
  await user.type(screen.getByLabelText("Package"), "large");
  await user.type(screen.getByLabelText("Amount"), "6");
  await user.click(button("Save change"));
  await waitFor(() => expect(sent(calls, CHANGE)).toHaveLength(1));
  expect(sent(calls, CHANGE)[0].body).toMatchObject({
    ...{ version: 3, unit: "unit", amount: "6" },
    ...{ state: "beat after measuring", basis: "large" },
  });
});

test("the package on offer is the one spelled like the stock", async () => {
  const beans = food("Beans", [balance("500", { basis: "can" })], {
    package_sizes: [
      { unit: "g", state: "", basis: "Can", size: "400", version: 1 },
      { unit: "g", state: "", basis: "can", size: "800", version: 1 },
    ],
  });
  const { user } = openStock(kitchen(beans));
  await user.click(await row("Beans"));
  await user.click(screen.getByText("Exact change"));
  expect(screen.getByText(/^A package of 800 g/)).toBeVisible();
});

test("looking saves nothing", async () => {
  const { user, calls } = openStock(kitchen(...WEEK), {
    "GET /stock/history/egg": { changes: [] },
    "POST /stock/settings/preview": {
      preview_digest: "d",
      current: null,
      affected: [],
    },
  });
  await user.click(await row("Egg"));
  await user.click(screen.getByText("History"));
  await screen.findByText("Nothing has changed its stock yet.");
  await user.click(screen.getByText("Exact change"));
  await user.type(screen.getByLabelText("Amount"), "5");
  await user.click(screen.getByText("How it is tracked"));
  await user.click(await screen.findByLabelText("By level"));
  await user.click(button("Show what changes"));
  await screen.findByRole("button", { name: "Confirm" });
  expect(
    calls.filter(
      ({ method, path }) => method !== "GET" && !path.endsWith("/preview"),
    ),
  ).toEqual([]);
});

test("why a press is not possible", async () => {
  const { user } = openStock(kitchen(butter()));
  await user.click(await row("Butter"));
  expect(button("Save")).toBeDisabled();
  expect(screen.getByText("Type how much there is.")).toBeVisible();
  await user.click(screen.getByText("Exact change"));
  expect(button("Save change")).toBeDisabled();
  expect(screen.getByText("Type an amount.")).toBeVisible();
  await user.type(screen.getByLabelText("Amount"), "5");
  await user.selectOptions(screen.getByLabelText("Unit"), "Choose a unit");
  expect(screen.getByText("Choose a unit.")).toBeVisible();
});

test("an exact change, with every field of the old form", async () => {
  const { user, calls } = openStock(kitchen(butter()));
  await user.click(await row("Butter"));
  await user.click(screen.getByText("Exact change"));
  await user.type(screen.getByLabelText("Size of a full package"), "800");
  await user.click(button("Half"));
  expect(screen.getByLabelText("Amount")).toHaveValue("400");
  expect(screen.getByLabelText("This is an estimate")).toBeChecked();
  await user.type(screen.getByLabelText("Reason"), "Checked package");
  await user.type(screen.getByLabelText("Food state"), "soft");
  await user.type(screen.getByLabelText("Package"), "400 g tub");
  await user.click(button("Save change"));
  await screen.findByText("Butter was set to about 400 g soft (400 g tub).");
  expect(sent(calls, CHANGE)[0].body).toMatchObject({
    action: "recalibrate",
    amount: "400",
    unit: "g",
    state: "soft",
    basis: "400 g tub",
    estimated: true,
    reason: "Checked package",
    version: 0,
  });
});

test("removing the amount shown removes the exact balance", async () => {
  const pound = "45359237/100000";
  const { user, calls } = openStock(kitchen(food("Butter", [balance(pound)])), {
    [CHANGE]: refuse(409, "Not now"),
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("Exact change"));
  await user.selectOptions(screen.getByLabelText("What happened"), "Removed");
  const remove = async (amount: string, times: number) => {
    await user.clear(screen.getByLabelText("Amount"));
    await user.type(screen.getByLabelText("Amount"), amount);
    await user.click(button("Save change"));
    await waitFor(() => expect(sent(calls, CHANGE)).toHaveLength(times));
    await waitFor(() => expect(screen.getByLabelText("Amount")).toBeEnabled());
    return sent(calls, CHANGE).pop()!.body;
  };
  expect(await remove("454", 1)).toMatchObject({ amount: pound });
  expect(await remove("400", 2)).toMatchObject({ amount: "400" });
});

test("parts of a package that is remembered", async () => {
  const oats = food("Oats", [balance("90", { version: 2 })], {
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 4 },
    ],
  });
  const { user, calls } = openStock(kitchen(oats), {
    "POST /stock/recalibrate-package": inTurn(
      refuse(409, {
        code: "package_size_changed",
        message:
          "Remembered package size changed. Refresh and review the package",
      }),
      {
        id: "c",
        value: "375",
        unit: "g",
        state: "",
        basis: "",
        estimated: false,
        version: 3,
        fraction: "3/4",
      },
    ),
  });
  await user.click(await row("Oats"));
  await user.click(screen.getByText("Exact change"));
  await user.click(button("Three quarters package"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Remembered package size changed.",
  );
  await user.click(button("Three quarters package"));
  expect(await screen.findByText("Oats was set to 375 g.")).toBeVisible();
  expect(sent(calls, "POST /stock/recalibrate-package")[1].body).toEqual({
    operation_id: expect.any(String),
    food_id: "oats",
    unit: "g",
    state: "",
    basis: "",
    fraction: "3/4",
    version: 2,
    default_version: 4,
  });
});

test("a part of a package keeps what was filled in", async () => {
  const oats = food("Oats", [balance("90", { version: 2 })], {
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 4 },
    ],
  });
  const stocked = kitchen(oats);
  const { user, calls } = openStock(stocked, {
    "POST /stock/recalibrate-package": () => {
      stocked.set("oats", { balances: [balance("250", { version: 3 })] });
      const place = { unit: "g", state: "", basis: "" };
      return { id: "c", value: "250", ...place, estimated: false, version: 3 };
    },
  });
  await user.click(await row("Oats"));
  await user.click(screen.getByText("Exact change"));
  await user.type(screen.getByLabelText("Reason"), "Spilled");
  await user.click(screen.getByLabelText("This is an estimate"));
  await user.click(button("Half package"));
  expect(await screen.findByText("Oats was set to 250 g.")).toBeVisible();
  expect(screen.getByLabelText("Reason")).toHaveValue("Spilled");
  expect(screen.getByLabelText("This is an estimate")).toBeChecked();
  // It fits the stock that the press made, so nothing was changed meanwhile.
  expect(screen.queryByText(/was changed meanwhile/)).toBeNull();
  await isFree(() => screen.getByLabelText("Amount"));
  await user.type(screen.getByLabelText("Amount"), "240");
  await user.click(button("Save change"));
  await screen.findByText("Oats was set to about 240 g.");
  expect(sent(calls, CHANGE)[0].body).toMatchObject({
    reason: "Spilled",
    estimated: true,
    version: 3,
  });
});

test("Exact change stays open after a save and after Discard", async () => {
  const { user } = openStock(kitchen(butter()));
  await user.click(await row("Butter"));
  await user.click(screen.getByText("Exact change"));
  const part = screen.getByText("Exact change").closest("details")!;
  await user.type(screen.getByLabelText("Amount"), "400");
  await user.click(button("Save change"));
  await screen.findByText("Butter was set to 400 g.");
  expect(part).toHaveAttribute("open");
  await isFree(() => screen.getByLabelText("Amount"));
  await user.type(screen.getByLabelText("Amount"), "300");
  await user.click(button("Discard"));
  expect(part).toHaveAttribute("open");
});

test("tracking waits for a change that has no answer", async () => {
  const { user } = openStock(kitchen(butter()), {
    [CHANGE]: lost,
    [PREVIEW]: {
      preview_digest: "one",
      current: null,
      affected: [affected("Butter")],
    },
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("How it is tracked"));
  await user.click(await screen.findByLabelText("By level"));
  await user.click(button("Show what changes"));
  expect(await screen.findByRole("button", { name: "Confirm" })).toBeEnabled();
  await user.type(screen.getByLabelText("How much"), "250");
  await user.click(button("Save"));
  await screen.findByText(/^It is not certain/);
  expect(button("Confirm")).toBeDisabled();
  expect(
    screen.getByText("Another change of it has no answer yet."),
  ).toBeVisible();
});

test("a food whose own setting goes is no exception to itself", async () => {
  const { user } = openStock(kitchen(butter()), {
    [PREVIEW]: {
      preview_digest: "one",
      current: "quantity",
      affected: [
        affected("Butter", { next_mode: "quantity", overridden: true }),
      ],
    },
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("How it is tracked"));
  await user.click(await screen.findByLabelText("As its kind of food"));
  await user.click(button("Show what changes"));
  expect(
    await screen.findByText("No food is tracked another way after this."),
  ).toBeVisible();
  expect(screen.queryByText(/a setting of their own/)).toBeNull();
});

test("a food that has an amount shows what is lost before it is tracked", async () => {
  const stocked = kitchen(
    food("Water", [balance("500", { stale: 1 })], { mode: "untracked" }),
  );
  const { user, calls } = openStock(stocked, {
    [PREVIEW]: {
      preview_digest: "one",
      current: null,
      affected: [
        affected("Water", { mode: "untracked", next_mode: "quantity" }),
      ],
    },
    [SETTINGS]: () => {
      stocked.set("water", { mode: "quantity" });
      return { id: "water" };
    },
  });
  await user.type(await screen.findByRole("searchbox"), "water");
  await user.click(await row("Water"));
  await user.click(button("By amount"));
  expect(await screen.findByLabelText("What changes")).toHaveTextContent(
    "Water: Not tracked → By amount. Needs a new count",
  );
  expect(sent(calls, SETTINGS)).toEqual([]);
  await user.click(button("Confirm"));
  expect(await screen.findByLabelText("How much")).toBeVisible();
  expect(sent(calls, SETTINGS)[0].body).toMatchObject({
    scope: "food",
    target: "water",
    mode: "quantity",
    preview_digest: "one",
  });
});

const entry = (changes: object) => ({
  sequence: 1,
  id: "one",
  household_id: "h",
  food_id: "butter",
  unit: "g",
  state: "",
  basis: "",
  mode: "quantity",
  action: "add",
  before_value: "100",
  after_value: "600",
  before_estimated: 0,
  before_said: true,
  after_said: true,
  estimated: 1,
  version: 3,
  actor_id: "a",
  created_at: "2026-12-23T10:00:00Z",
  reason: "Bought",
  reverses_id: null,
  merge_id: null,
  actor: "mia",
  reversed_by: null,
  ...changes,
});

test("history and its Undo", async () => {
  const stocked = kitchen(butter());
  const { user, calls } = openStock(stocked, {
    "GET /stock/history/butter": {
      changes: [
        entry({}),
        entry({ id: "two", action: "recalibrate", reversed_by: "three" }),
        entry({ id: "three", action: "reverse" }),
        entry({ id: "four", action: "transfer", reason: "Merged with Ghee" }),
        entry({
          id: "five",
          action: "mode",
          unit: "mode",
          before_value: "presence",
          after_value: "quantity",
          estimated: 0,
        }),
        entry({
          id: "six",
          reason: "Ran out in cook 2cbd6812-adc2-47e0-a253-8c66c23c5ea4",
        }),
        // The server says 0 before a first count, and nobody knew that.
        entry({
          id: "seven",
          action: "recalibrate",
          before_value: "0",
          before_said: false,
          after_value: "9",
          estimated: 0,
          version: 1,
          reason: "",
        }),
        entry({
          ...{ id: "eight", action: "reverse", estimated: 0 },
          ...{ before_value: "3", after_value: "0", after_said: false },
        }),
        entry({
          ...{ id: "nine", reversed_by: "eight", estimated: 0 },
          ...{ before_value: "0", before_said: false, after_value: "3" },
        }),
      ],
    },
    [CHANGE]: refuse(409, "A later check protects this balance"),
  });
  await user.click(await row("Butter"));
  expect(calls.some(({ path }) => path.includes("history"))).toBe(false);
  await user.click(screen.getByText("History"));
  const lines = within(
    await screen.findByRole("list", { name: "History of Butter" }),
  ).getAllByRole("listitem");
  expect(lines[0]).toHaveTextContent(
    /^Added 100 g → About 600 gmia, .*2026.* · Bought/,
  );
  expect(lines[1]).toHaveTextContent("Taken back");
  expect(lines[3]).toHaveTextContent("Moved by a food merge");
  expect(lines[4]).toHaveTextContent(
    "Tracked another way By level → By amount",
  );
  expect(
    lines.map((each) => within(each).queryAllByRole("button").length),
  ).toEqual([1, 0, 0, 0, 0, 1, 1, 0, 0]);
  expect(lines[6]).toHaveTextContent(/9 g/);
  expect(lines[6]).not.toHaveTextContent("→");
  expect(lines[7]).toHaveTextContent(/^Undone 3 g → Needs a countmia/);
  expect(lines[8]).toHaveTextContent(/^Added 3 gmia/);
  // The ID of a cook is only for dev mode.
  expect(lines[5]).toHaveTextContent(/ · Ran out in cookUndo/);
  await user.click(within(lines[0]).getByRole("button", { name: /^Undo/ }));
  expect(
    await screen.findByText(
      /counted or merged since\. Set a new level or amount/,
    ),
  ).toBeVisible();
  expect(sent(calls, CHANGE)[0].body).toMatchObject({
    action: "reverse",
    reverse_id: "one",
    version: 3,
  });
});

const PREVIEW = "POST /stock/settings/preview";
const SETTINGS = "POST /stock/settings";
const affected = (name: string, changes: object = {}) => ({
  id: name.toLowerCase(),
  name,
  mode: "quantity",
  next_mode: "presence",
  origin: "curated",
  overridden: false,
  balance_count: 1,
  ...changes,
});

test("tracking of a food and of a kind of food", async () => {
  const shown = (preview_digest: string, ...foods: object[]) => ({
    preview_digest,
    current: null,
    affected: foods,
  });
  const { user, calls } = openStock(kitchen(butter()), {
    [PREVIEW]: inTurn(
      shown("one", affected("Butter")),
      shown("two", affected("Butter", { balance_count: 2 })),
      shown(
        "three",
        affected("Butter"),
        affected("Milk", { balance_count: 0 }),
        affected("Cream", { next_mode: "quantity", overridden: true }),
      ),
    ),
    [SETTINGS]: inTurn(
      refuse(409, { code: "preview_changed", message: "Preview again" }),
      { id: "butter" },
      lost,
      { id: "dairy" },
    ),
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("How it is tracked"));
  expect(
    await screen.findByText("By amount. The app chose this."),
  ).toBeVisible();
  await user.click(screen.getByLabelText("By level"));
  await user.click(button("Show what changes"));
  expect(await screen.findByText(/Needs a new count/)).toHaveTextContent(
    "Butter: By amount → By level. Needs a new count",
  );
  await user.click(button("Confirm"));
  expect(await screen.findByText(/so nothing was saved/)).toBeVisible();
  expect(screen.getByLabelText("By level")).toBeChecked();
  await user.click(button("Confirm"));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull(),
  );
  expect(sent(calls, SETTINGS).map(({ body }) => body.preview_digest)).toEqual([
    "one",
    "two",
  ]);
  await user.click(await row("Butter"));

  await user.click(screen.getByText("Tracking by kind of food"));
  await user.selectOptions(screen.getByLabelText("Kind of food"), "Dairy");
  await user.click(screen.getByLabelText("By level"));
  await user.click(button("Show what changes"));
  expect(
    await screen.findByText(
      "These have a setting of their own and stay: Cream.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Milk").closest("li")).not.toHaveTextContent("count");
  await user.click(button("Confirm"));
  expect(await screen.findByRole("alert")).toBeVisible();
  await user.click(button("Confirm"));
  await waitFor(() => expect(sent(calls, SETTINGS)).toHaveLength(4));
  const [, , one, again] = sent(calls, SETTINGS);
  expect(again.body).toEqual(one.body);
  expect(one.body).toMatchObject({
    scope: "category",
    target: "dairy",
    mode: "presence",
  });
});

const SEARCH = "GET /catalog/search?q=scallions";
const CREATE = "POST /catalog/foods";
const APPROVE = "POST /catalog/foods/scallions/approve";
const hit = (name: string, score: number) => ({
  id: name.toLowerCase().replace(/ /g, "-"),
  name,
  form: "",
  score,
  basis: "name",
});

test("another name of a food", async () => {
  const { user, calls } = openStock(kitchen(food("Green onion")), {
    [SEARCH]: { foods: [hit("Green onion", 1)], foods_truncated: false },
  });
  await user.type(await screen.findByRole("searchbox"), "scallions");
  await user.click(
    await screen.findByRole("button", { name: "Add “scallions”" }),
  );
  expect(
    await screen.findByText("“scallions” is Green onion here."),
  ).toBeVisible();
  expect(await row("Green onion")).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("searchbox")).toHaveValue("Green onion");
  expect(calls.filter(({ method }) => method === "POST")).toEqual([]);
});

test("a new food goes on where it stopped", async () => {
  const stocked = kitchen(food("Shallot"));
  const made = {
    id: "scallions",
    household_id: "h",
    name: "scallions",
    normalized: "scallions",
    form: "",
    category_id: null,
    state: "draft",
  };
  const routes = {
    [SEARCH]: { foods: [hit("Shallot", 0.6)], foods_truncated: false },
    [CREATE]: inTurn(lost, () => {
      stocked.add(
        food("scallions", [], { mode: "untracked", category_id: null }),
      );
      return made;
    }),
    [APPROVE]: inTurn(refuse(503, "Busy"), { ...made, state: "approved" }),
    [PREVIEW]: {
      preview_digest: "d",
      current: null,
      affected: [
        affected("scallions", { mode: "untracked", balance_count: 0 }),
      ],
    },
    [SETTINGS]: () => {
      stocked.set("scallions", { mode: "presence" });
      return { id: "scallions" };
    },
  };
  const first = openStock(stocked, routes);
  await first.user.type(await screen.findByRole("searchbox"), "scallions");
  await first.user.click(
    await screen.findByRole("button", { name: "Add “scallions”" }),
  );
  const form = await screen.findByRole("region", { name: "Add a food" });
  expect(within(form).getByLabelText("Kind of food")).toHaveValue("");
  expect(within(form).getByRole("button", { name: "Add" })).toBeDisabled();
  expect(screen.getByText("Choose a kind first.")).toBeVisible();
  expect(within(form).getByRole("button", { name: "Shallot" })).toBeVisible();
  await first.user.selectOptions(
    within(form).getByLabelText("Kind of food"),
    "Other",
  );
  await first.user.click(within(form).getByRole("button", { name: "Add" }));
  expect(await screen.findByText(/^It is not certain/)).toBeVisible();
  first.unmount();
  // The next visit goes on with the same request.
  const { user, calls } = openStock(stocked, routes);
  await user.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByText(/^scallions was made/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByText("How do you want to track scallions?"),
  ).toBeVisible();
  const key = sent(first.calls, CREATE)[0].body;
  expect(key).toMatchObject({ name: "scallions", category_id: null });
  expect(sent(calls, CREATE).map(({ body }) => body)).toEqual([key]);
  expect(sent(calls, APPROVE)).toHaveLength(2);
  expect(sent(calls, APPROVE)[1].body).toEqual(sent(calls, APPROVE)[0].body);
  // One press saves how to track it, because there is nothing to lose.
  await user.click(button("By level"));
  await user.click(await screen.findByRole("button", { name: "Plenty" }));
  expect(await screen.findByText("scallions was set to Plenty.")).toBeVisible();
  expect(sent(calls, SETTINGS)).toHaveLength(1);
});

test("a food that someone made meanwhile opens", async () => {
  const stocked = kitchen(food("Shallot"));
  const { user, calls } = openStock(stocked, {
    [SEARCH]: inTurn(
      { foods: [], foods_truncated: false },
      { foods: [hit("Scallions", 1)], foods_truncated: false },
    ),
    [CREATE]: () => {
      stocked.add(food("Scallions"));
      return refuse(409, { code: "already_exists", message: "Exists" });
    },
  });
  await user.type(await screen.findByRole("searchbox"), "scallions");
  await user.click(
    await screen.findByRole("button", { name: "Add “scallions”" }),
  );
  const form = within(
    await screen.findByRole("region", { name: "Add a food" }),
  );
  await user.selectOptions(form.getByLabelText("Kind of food"), "Pantry");
  await user.click(form.getByRole("button", { name: "Add" }));
  expect(await row("Scallions")).toHaveAttribute("aria-expanded", "true");
  expect(sent(calls, CREATE)).toHaveLength(1);
  expect(screen.queryByRole("region", { name: "Add a food" })).toBeNull();
});

test("a food keeps its place until the page, the chip or the search is another", async () => {
  const stocked = kitchen(...WEEK);
  const { user } = openStock(stocked);
  await user.click(await row("Basil"));
  await user.click(level("Full"));
  await screen.findByText("Basil was set to Full.");
  stocked.set("truffle", { recorded: true, balances: [balance("1")] });
  stocked.set("salt", { balances: [presence("out", { version: 2 })] });
  await user.click(await row("Basil"));
  await comesBackAfterAWhile(stocked);
  await waitFor(async () =>
    expect(await rows()).toEqual([
      "Egg",
      "Basil",
      "Rice",
      "Bread",
      "Dill",
      "Salt",
      "Truffle",
    ]),
  );
  await user.click(button(/^Dairy/));
  await user.click(button(/^All/));
  expect(await rows()).toEqual([
    "Salt",
    "Egg",
    "Truffle",
    "Rice",
    "Bread",
    "Dill",
  ]);
});

test("foods with plenty left keep their place too", async () => {
  const plenty = (name: string, value: number) =>
    food(name, [balance(String(value * 1000), { level: value })]);
  const stocked = kitchen(
    plenty("Flour", 0.5),
    plenty("Oats", 0.6),
    plenty("Salt", 0.7),
    food("Egg", [presence("low")]),
  );
  const { user } = openStock(stocked);
  await user.click(await screen.findByRole("button", { name: /^Show 3 more/ }));
  const order = ["Egg", "Flour", "Oats", "Salt"];
  expect(await rows()).toEqual(order);
  await user.click(await row("Salt"));
  expect(await rows()).toEqual(order);
  await user.click(await row("Salt"));
  stocked.set("flour", {
    balances: [balance("900", { version: 2, level: 0.9 })],
  });
  stocked.set("oats", { balances: [balance("9", { version: 2, level: 0.1 })] });
  await comesBackAfterAWhile(stocked);
  await waitFor(async () =>
    expect(await row("Flour")).toHaveTextContent("900 g"),
  );
  expect(await rows()).toEqual(order);
});

test.each([
  ["Plenty", "Dragon fruit Plenty"],
  ["Out", "Dragon fruit Out"],
])(
  "a food that gets its first level, %s, is said to have no more than that",
  async (chosen, shows) => {
    const stocked = kitchen(
      food("Dragon fruit", [], { mode: "presence" }),
      food("Dragon roll"),
    );
    const { user } = openStock(stocked);
    await user.type(await screen.findByRole("searchbox"), "dragon");
    const where = await screen.findByText(
      "The foods with a name like that are below.",
    );
    await user.click(await row("Dragon fruit"));
    await user.click(level(chosen));
    await screen.findByText(`Dragon fruit was set to ${chosen}.`);
    expect(where).toBeVisible();
    expect(await row("Dragon fruit")).toHaveTextContent(shows);
    expect(await rows("Other foods")).toEqual(["Dragon fruit", "Dragon roll"]);
    expect(screen.queryByText(/in stock, below|Nothing in your/)).toBeNull();
  },
);

test("a search says where the names are, and nothing of their stock", async () => {
  const many = Array.from({ length: 25 }, (_, i) =>
    food(`Kiwi ${String(i).padStart(2, "0")}`),
  );
  const stocked = kitchen(...many, food("Water", [], { mode: "always" }));
  const { user } = openStock(stocked);
  const box = await screen.findByRole("searchbox");
  const below = "The foods with a name like that are below.";
  await user.type(box, "water");
  expect(await screen.findByText(below)).toBeVisible();
  expect(await row("Water")).toHaveTextContent("Water Always on hand");
  await user.clear(box);
  await user.type(box, "kiwi");
  stocked.set("kiwi-24", { recorded: true, balances: [balance("3")] });
  await comesBackAfterAWhile(stocked);
  // It has stock, and is not among the first 20.
  expect(screen.getByText(below)).toBeVisible();
  await user.click(button("Show 5 more"));
  await waitFor(async () =>
    expect(await row("Kiwi 24")).toHaveTextContent("Kiwi 24 3 g"),
  );
  expect(screen.getByText(below)).toBeVisible();
  await user.clear(box);
  await user.type(box, "scallions");
  expect(screen.getByText("No food is listed under that name.")).toBeVisible();
});

test("a food whose only count is taken back shows once", async () => {
  const stocked = kitchen(
    food("Dragon fruit", [presence("half")]),
    food("Dragon roll"),
  );
  const { user } = openStock(stocked);
  await user.type(await screen.findByRole("searchbox"), "dragon");
  await user.click(await row("Dragon fruit"));
  await user.click(level("Out"));
  await screen.findByText("Dragon fruit was set to Out.");
  stocked.set("dragon-fruit", { recorded: false, balances: [] });
  await comesBackAfterAWhile(stocked);
  await waitFor(async () =>
    expect(await row("Dragon fruit")).toHaveTextContent("Not in stock yet"),
  );
  expect(await rows()).toEqual(["Dragon fruit"]);
  expect(await rows("Other foods")).toEqual(["Dragon roll"]);
});

test("“Look” finds a food that the search or a chip hides", async () => {
  const { user } = openStock(kitchen(...WEEK, butter()));
  await user.click(await row("Butter"));
  await user.type(screen.getByLabelText("How much"), "250");
  await user.click(await row("Butter"));
  const box = screen.getByRole("searchbox");
  const look = () => user.click(button(/^Look at Butter/));
  await user.type(box, "egg");
  await look();
  expect(await row("Butter")).toHaveAttribute("aria-expanded", "true");
  await waitFor(async () => expect(await row("Butter")).toHaveFocus());
  expect(screen.getByLabelText("How much")).toHaveValue("250");
  await user.click(await row("Butter"));
  await user.click(button(/^Dairy/));
  await look();
  expect(await row("Butter")).toBeVisible();
});

test("the focus stays near what was pressed", async () => {
  const { user } = openStock(kitchen(...WEEK, butter()));
  await screen.findByRole("list", { name: "Stock" });
  button(/^Show \d+ more/).focus();
  await user.keyboard("{Enter}");
  await waitFor(async () => expect(await row("Flour")).toHaveFocus());
  await user.keyboard("{Enter}");
  await user.type(screen.getByLabelText("How much"), "5");
  button("Discard").focus();
  await user.keyboard("{Enter}");
  await waitFor(async () => expect(await row("Flour")).toHaveFocus());
});

test("the focus is not taken from a field that got it since", async () => {
  const { user } = openStock(kitchen(butter()));
  await user.click(await row("Butter"));
  await user.type(screen.getByLabelText("How much"), "400");
  const frames: FrameRequestCallback[] = [];
  const later = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((frame) => frames.push(frame));
  onTestFinished(() => later.mockRestore());
  await user.click(button("Save"));
  await waitFor(() => expect(frames).not.toHaveLength(0));
  await user.click(screen.getByLabelText("How much"));
  frames.forEach((frame) => frame(0));
  expect(screen.getByLabelText("How much")).toHaveFocus();
});

test("a late reply shows on no other food", async () => {
  const late = held();
  const { user } = openStock(kitchen(butter(), soy()), {
    "GET /stock/history/butter": late.route,
    "GET /stock/history/soy-sauce": { changes: [] },
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("History"));
  await user.click(await row("Soy sauce"));
  await user.click(screen.getByText("History"));
  await screen.findByText("Nothing has changed its stock yet.");
  await late.answer({ changes: [entry({ reason: "Secret" })] });
  expect(screen.queryByText(/Secret/)).toBeNull();
});

test("when the page reads again", async () => {
  const stocked = kitchen(butter());
  const { user, calls } = openStock(stocked);
  await user.click(await row("Butter"));
  await user.type(screen.getByLabelText("How much"), "5");
  const asked = () =>
    calls.filter(({ path }) => path.startsWith("/shopping-offers?"));
  const reads = () => [sent(calls, STOCK).length, asked().length];
  await waitFor(() => expect(reads()).toEqual([1, 1]));
  const see = (state: string) =>
    act(async () => {
      Object.defineProperty(document, "visibilityState", {
        value: state,
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await see("hidden");
  expect(reads()).toEqual([1, 1]);
  await see("visible");
  await waitFor(() => expect(reads()).toEqual([2, 2]));
  expect(asked()[1].path).toMatch(/\?today=\d{4}-\d\d-\d\d&time_zone=\w+/);
  expect(screen.getByLabelText("How much")).toHaveValue("5");
  expect(await row("Butter")).toHaveAttribute("aria-expanded", "true");
});

test("the stock that could not load says so, with what was there", async () => {
  const stocked = kitchen(butter());
  const read = stocked.routes[STOCK] as () => unknown;
  const { user } = openStock(stocked, {
    [STOCK]: inTurn(refuse(503, "Busy"), read, refuse(503, "Busy"), read),
  });
  const failed = await screen.findByRole("alert");
  expect(failed).toHaveTextContent("Your stock could not load.");
  await user.click(within(failed).getByRole("button", { name: "Try again" }));
  await user.click(await row("Butter"));
  await user.type(screen.getByLabelText("How much"), "5{Enter}");
  expect(await screen.findByText("What you see is from before.")).toBeVisible();
  // What the server confirmed shows, though the read after it failed.
  expect(await row("Butter")).toHaveTextContent("Butter 5 g");
});

const OFFERS = "GET /shopping-offers";
const ADD = "POST /shopping-list/items";
const LIST = "GET /shopping-list";
const offer = (name: string, more: object = {}) => ({
  food: { id: name.toLowerCase(), name, category: null },
  status: "short",
  reason: "Enough for Friday, then out",
  runs_out_on: "2026-12-25",
  presence: null,
  left: [
    {
      amount: "2",
      unit: "unit",
      state: "",
      basis: "",
      estimated: false,
      level: 0.5,
    },
  ],
  needed: [{ amount: "3", unit: "unit", estimated: false }],
  planned_meals: [],
  ...more,
});
const offers = (...buy_soon: object[]) => ({
  buy_soon,
  usual: [],
  buy_too: [],
  buy_too_truncated: false,
  week: [],
});

type Asked = {
  operation_id: string;
  items: Array<{ name: string; food_id: string }>;
};
/** A shopping list that repeats its answer to a key it knows. */
function shoppingList() {
  let items: ShownItem[] = [];
  const done = new Map<string, object>();
  const add = (body: Asked) => {
    const known = done.get(body.operation_id);
    if (known) return known;
    const added = body.items.map(({ name, food_id }, i) =>
      item(name, {
        id: `${food_id}-${done.size}-${i}`,
        of: food_id,
        added_from: "buy_soon",
      }),
    );
    items = [...items, ...added];
    done.set(body.operation_id, { items: added });
    return { items: added };
  };
  return {
    add,
    names: () => items.map(({ food }) => food?.id),
    take: (id: string) => (items = items.filter((each) => each.id !== id)),
    routes: {
      "GET /shopping-list": () => ({
        items,
        bought_items: [],
        bought_items_truncated: false,
      }),
      [ADD]: add,
    } as Record<string, unknown>,
  };
}
const soonRow = async (name: string) =>
  within(await screen.findByRole("list", { name: "Buy soon" }))
    .getByText(name, { exact: true, selector: "p" })
    .closest("li")!;

test("what to buy soon says why, how much there is and what the week needs", async () => {
  openStock(kitchen(butter()), {
    [OFFERS]: offers(
      offer("Egg"),
      offer("Milk", { left: [], needed: [], presence: "low" }),
    ),
  });
  expect(await soonRow("Egg")).toHaveTextContent(
    "Enough for Friday, then out. 2 left, 3 needed this week",
  );
  expect(
    screen.getByText("The dark line is what this week’s dinners need"),
  ).toBeVisible();
  expect(await soonRow("Milk")).toHaveTextContent("A little");
});

test("every bar has its words", async () => {
  openStock(kitchen(...WEEK), {
    [OFFERS]: offers(
      offer("Egg"),
      offer("Ghee", { left: [], needed: [], presence: "unknown" }),
    ),
  });
  await soonRow("Egg");
  await list();
  const bars = screen.getAllByRole("meter", { hidden: true });
  expect(bars.length).toBeGreaterThan(5);
  for (const bar of bars) {
    const words = bar.getAttribute("aria-valuetext")!;
    expect(words).not.toBe("");
    expect(bar.closest("li")).toHaveTextContent(words);
  }
  expect(within(await soonRow("Ghee")).queryByRole("meter")).toBeNull();
});

test("without a line nothing explains one, and without offers there is no section", async () => {
  const first = openStock(kitchen(butter()), {
    [OFFERS]: offers(offer("Egg", { needed: [] })),
  });
  await soonRow("Egg");
  expect(screen.queryByText(/line is what/)).toBeNull();
  first.unmount();
  openStock(kitchen(butter()));
  await list();
  await waitFor(() => expect(screen.queryByText(/^Looking at/)).toBeNull());
  expect(screen.queryByText("Buy soon")).toBeNull();
});

test("Add and Add all", async () => {
  const shop = shoppingList();
  const names = ["Egg", "Flour", "Lemon", "Milk", "Oil", "Rice"];
  const { user, calls } = openStock(kitchen(butter()), {
    ...shop.routes,
    [OFFERS]: offers(...names.map((name) => offer(name))),
  });
  await soonRow("Egg");
  await user.click(button("Add Egg"));
  expect(await screen.findByText("Added egg")).toBeVisible();
  expect(await soonRow("Egg")).toHaveTextContent("On the list");
  expect(sent(calls, ADD)[0].body).toEqual({
    operation_id: expect.any(String),
    items: [{ name: "Egg", food_id: "egg", added_from: "buy_soon" }],
  });
  await user.click(button("Add all to Shopping"));
  expect(await screen.findByText("5 things added to Shopping")).toBeVisible();
  expect(
    (sent(calls, ADD)[1].body as Asked).items.map(({ name }) => name),
  ).toEqual(names.slice(1));
  expect(sent(calls, ADD)).toHaveLength(2);
  expect(button("All on the list")).toBeDisabled();
});

test("more than one request takes is added in parts", async () => {
  const shop = shoppingList();
  const names = Array.from({ length: 101 }, (_, i) => `Food ${i}`);
  const { user, calls } = openStock(kitchen(butter()), {
    ...shop.routes,
    [OFFERS]: offers(...names.map((name) => offer(name))),
  });
  await user.click(
    await screen.findByRole("button", { name: "Add all to Shopping" }),
  );
  await waitFor(() => expect(sent(calls, ADD)).toHaveLength(2));
  const asked = sent(calls, ADD).map(({ body }) =>
    (body as Asked).items.map(({ name }) => name),
  );
  expect(asked.map((each) => each.length)).toEqual([100, 1]);
  expect(asked.flat()).toEqual(names);
});

test("Undo names what it could not take back", async () => {
  const shop = shoppingList();
  const takeOff = (id: string, answer: unknown) => [
    `DELETE /shopping-list/items/${id}`,
    answer,
  ];
  const { user, calls } = openStock(kitchen(butter()), {
    ...shop.routes,
    [OFFERS]: offers(offer("Egg"), offer("Milk"), offer("Rice")),
    ...Object.fromEntries([
      takeOff("egg-0-0", () => {
        shop.take("egg-0-0");
        return {};
      }),
      takeOff(
        "milk-0-1",
        refuse(409, { code: "shopping_item_changed", message: "Changed" }),
      ),
      takeOff("rice-0-2", () => {
        shop.take("rice-0-2");
        return refuse(404, { code: "not_found", message: "Gone" });
      }),
    ]),
  });
  await soonRow("Egg");
  await user.click(button("Add all to Shopping"));
  await screen.findByText("3 things added to Shopping");
  await user.click(button("Undo"));
  expect(
    await screen.findByText(
      /Milk was not taken back, because someone changed or bought it since\./,
    ),
  ).toBeVisible();
  const gone = calls.filter(({ method }) => method === "DELETE");
  expect(gone.map(({ body }) => body.version)).toEqual([1, 1, 1]);
  await waitFor(async () =>
    expect(await soonRow("Milk")).toHaveTextContent("On the list"),
  );
  expect(button("Add Egg")).toBeEnabled();
  expect(button("Add Rice")).toBeEnabled();
});

test("an Undo without an answer is not certain, and is repeated unchanged", async () => {
  const shop = shoppingList();
  const { user, calls } = openStock(kitchen(butter()), {
    ...shop.routes,
    [OFFERS]: offers(offer("Egg")),
    "DELETE /shopping-list/items/egg-0-0": inTurn(lost, () => {
      shop.take("egg-0-0");
      return {};
    }),
  });
  await soonRow("Egg");
  await user.click(button("Add Egg"));
  await screen.findByText("Added egg");
  await user.click(button("Undo"));
  expect(
    await screen.findByText(/not certain that Egg was taken off the list/),
  ).toBeVisible();
  expect(button("Add Egg")).toBeDisabled();
  // Nothing is on its way, and it is not on the list either.
  expect(button("Add all to Shopping")).toBeDisabled();
  expect(screen.queryByText("Saving…")).toBeNull();
  await user.click(button("Try again"));
  await waitFor(() => expect(button("Add Egg")).toBeEnabled());
  const [one, two] = calls.filter(({ method }) => method === "DELETE");
  expect(two.body).toEqual(one.body);
  expect(shop.names()).toEqual([]);
});

test("a lost reply to Add", async () => {
  const shop = shoppingList();
  let lose = true;
  const { user, calls } = openStock(kitchen(butter()), {
    ...shop.routes,
    [OFFERS]: offers(offer("Egg"), offer("Milk")),
    [ADD]: (body: Asked) => {
      const reply = shop.add(body);
      if (!lose) return reply;
      lose = false;
      return lost();
    },
  });
  await soonRow("Egg");
  await user.click(button("Add Egg"));
  expect(
    await within(await soonRow("Egg")).findByText(/not certain/),
  ).toBeVisible();
  await user.click(button("Add all to Shopping"));
  await waitFor(() => expect(button("All on the list")).toBeVisible());
  const adds = sent(calls, ADD).map(({ body }) => body as Asked);
  expect(adds.map(({ items }) => items.map(({ name }) => name))).toEqual([
    ["Egg"],
    ["Egg"],
    ["Milk"],
  ]);
  expect(adds[1]).toEqual(adds[0]);
  expect(shop.names()).toEqual(["egg", "milk"]);
});

test("a corrected food is checked again", async () => {
  const stocked = kitchen(food("Rice", [balance("400", { version: 2 })]));
  const second = held();
  const { user, calls } = openStock(stocked, {
    [OFFERS]: inTurn(
      offers(offer("Rice"), offer("Egg")),
      second.route,
      refuse(503, "Busy"),
      offers(offer("Egg")),
    ),
  });
  const reads = () =>
    calls.filter(({ path }) => path.startsWith("/shopping-offers")).length;
  await soonRow("Rice");
  await user.click(
    within(await list()).getByRole("button", { name: /^Rice / }),
  );
  const count = async (amount: string) => {
    await user.type(screen.getByLabelText("How much"), amount);
    await user.click(button("Save"));
  };
  await count("100");
  await waitFor(async () =>
    expect(await soonRow("Rice")).toHaveTextContent("Checking again"),
  );
  expect(await soonRow("Rice")).not.toHaveTextContent("Friday");
  expect(within(await soonRow("Rice")).queryByRole("meter")).toBeNull();
  expect(await soonRow("Egg")).toHaveTextContent("Friday");
  await second.answer(
    offers(offer("Rice", { reason: "Running low" }), offer("Egg")),
  );
  await waitFor(async () =>
    expect(await soonRow("Rice")).toHaveTextContent("Running low"),
  );
  expect(reads()).toBe(2);
  await count("900");
  const again = await within(await soonRow("Rice")).findByRole("button", {
    name: /^Try again ?: Rice$/,
  });
  expect(await soonRow("Rice")).not.toHaveTextContent("Running low");
  await user.click(again);
  await waitFor(async () =>
    expect((await list("Buy soon")).querySelectorAll("li")).toHaveLength(1),
  );
});

test("a food on the list stays, but its old reason goes with a correction", async () => {
  const shop = shoppingList();
  const stocked = kitchen(food("Rice", [balance("400", { version: 2 })]));
  const { user } = openStock(stocked, {
    ...shop.routes,
    [OFFERS]: inTurn(offers(offer("Rice")), offers()),
  });
  await soonRow("Rice");
  await user.click(button("Add Rice"));
  await screen.findByText("Added rice");
  await user.click(
    within(await list()).getByRole("button", { name: /^Rice / }),
  );
  await user.type(screen.getByLabelText("How much"), "900{Enter}");
  await screen.findByText("Rice was set to 900 g.");
  await waitFor(async () =>
    expect(await soonRow("Rice")).not.toHaveTextContent("Checking"),
  );
  expect(await soonRow("Rice")).toHaveTextContent("On the list");
  expect(await soonRow("Rice")).not.toHaveTextContent("Friday");
});

test("each part loads apart", async () => {
  const stocked = kitchen(butter());
  const read = stocked.routes[STOCK] as () => unknown;
  const { user } = openStock(stocked, {
    [STOCK]: inTurn(refuse(503, "Busy"), read),
    [OFFERS]: inTurn(refuse(503, "Busy"), offers(offer("Egg"))),
  });
  const failed = await screen.findAllByRole("alert");
  expect(failed.map((each) => each.textContent)).toEqual([
    expect.stringContaining("What to buy soon could not load."),
    expect.stringContaining("Your stock could not load."),
  ]);
  await user.click(within(failed[0]).getByRole("button"));
  expect(await soonRow("Egg")).toBeVisible();
  await user.click(button("Try again"));
  expect(await row("Butter")).toBeVisible();
});

test("offers are not read while an Undo is on its way", async () => {
  const shop = shoppingList();
  const taken = held();
  const { user, calls } = openStock(kitchen(soy()), {
    ...shop.routes,
    // As the server does: what is on the list is not offered.
    [OFFERS]: () =>
      offers(...(shop.names().includes("egg") ? [] : [offer("Egg")])),
    "DELETE /shopping-list/items/egg-0-0": taken.route,
  });
  const reads = () =>
    calls.filter(({ path }) => path.startsWith("/shopping-offers")).length;
  await soonRow("Egg");
  await user.click(button("Add Egg"));
  await screen.findByText("Added egg");
  await user.click(button("Undo"));
  expect(await screen.findByText("Taking off…")).toBeVisible();
  await user.click(await row("Soy sauce"));
  await user.click(level("Full"));
  await screen.findByText("Soy sauce was set to Full.");
  expect(reads()).toBe(1);
  await taken.answer(() => {
    shop.take("egg-0-0");
    return {};
  });
  await waitFor(() => expect(button("Add Egg")).toBeEnabled());
  await waitFor(() => expect(reads()).toBeGreaterThan(1));
  expect(await soonRow("Egg")).toHaveTextContent("Friday");
  expect(await soonRow("Egg")).not.toHaveTextContent("Checking");
});

test("“All on the list” waits for the reply", async () => {
  const shop = shoppingList();
  const added = held();
  const { user } = openStock(kitchen(soy()), {
    ...shop.routes,
    [OFFERS]: offers(offer("Egg"), offer("Milk")),
    [ADD]: added.route,
  });
  await soonRow("Egg");
  await user.click(button("Add all to Shopping"));
  expect(await screen.findAllByText("Adding…")).toHaveLength(2);
  expect(screen.queryByText("All on the list")).toBeNull();
  expect(screen.queryByText("On the list")).toBeNull();
  await added.answer(shop.add);
  expect(
    await screen.findByRole("button", { name: "All on the list" }),
  ).toBeDisabled();
});

// Found by the attack pass.

test("a late reply from an earlier visit takes nothing that was typed since", async () => {
  const stocked = kitchen(butter());
  const slow = held();
  const change = inTurn(slow.route, stocked.change);
  const { user } = openStock(stocked, { [CHANGE]: change });
  await user.click(await row("Butter"));
  await user.type(screen.getByLabelText("How much"), "20{Enter}");
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await user.click(screen.getByRole("link", { name: "Stock" }));
  // This visit sends the same again, and that is answered first.
  await screen.findByText("Butter was set to 20 g.");
  await user.click(screen.getByRole("button", { name: /^Show 1 more/ }));
  await user.click(await row("Butter"));
  await isFree(() => screen.getByLabelText("How much"));
  await user.type(screen.getByLabelText("How much"), "77");
  await slow.answer(stocked.change);
  expect(screen.getByLabelText("How much")).toHaveValue("77");
  expect(JSON.stringify({ ...sessionStorage })).toContain("77");
  expect(stocked.history).toHaveLength(1);
});

test("“None left” and an untouched exact change stay in a conflict", async () => {
  const stocked = kitchen(butter(), soy());
  const { user } = openStock(stocked);
  await user.click(await row("Butter"));
  stocked.set("butter", { balances: [balance("200", { version: 7 })] });
  await user.click(button("None left"));
  expect(await screen.findByText(/There is 200 g now\./)).toBeVisible();
  await user.click(button("Set to 0 g"));
  expect(await screen.findByText("Butter was set to 0 g.")).toBeVisible();
  await user.click(await row("Soy sauce"));
  await user.click(screen.getByText("Exact change"));
  stocked.set("soy-sauce", { balances: [presence("low", { version: 9 })] });
  await user.click(button("Save change"));
  await user.click(await screen.findByRole("button", { name: "Set to Half" }));
  expect(await screen.findByText("Soy sauce was set to Half.")).toBeVisible();
});

test("one balance needs no words about itself", async () => {
  const { user } = openStock(kitchen(butter()));
  await user.click(await row("Butter"));
  expect(screen.getByRole("form", { name: "Count Butter" })).toHaveTextContent(
    /^How much/,
  );
});

test("a package part for old stock says that nothing was saved", async () => {
  const oats = food("Oats", [balance("90", { version: 2 })], {
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 4 },
    ],
  });
  const { user } = openStock(kitchen(oats), {
    "POST /stock/recalibrate-package": refuse(409, {
      code: "stock_changed",
      message: "Stock changed. Reload the current balance.",
    }),
  });
  await user.click(await row("Oats"));
  await user.click(screen.getByText("Exact change"));
  await user.click(button("Half package"));
  expect(
    await screen.findByText(/^Nothing was saved for Oats, because its stock/),
  ).toBeVisible();
});

test("a late answer tells the next person nothing", async () => {
  const oats = food("Oats", [balance("90", { version: 2 })], {
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 4 },
    ],
  });
  const stocked = kitchen(oats);
  const read = stocked.routes[STOCK];
  const waiting = held();
  const { user, calls } = openStock(stocked, {
    [STOCK]: inTurn(read, waiting.route, read),
    "POST /stock/recalibrate-package": refuse(409, {
      code: "stock_changed",
      message: "Stock changed. Reload the current balance.",
    }),
  });
  await user.click(await row("Oats"));
  await user.click(screen.getByText("Exact change"));
  await user.click(button("Half package"));
  await waitFor(() => expect(sent(calls, STOCK)).toHaveLength(2));
  await signOut(user);
  await screen.findByLabelText("Username");
  await waiting.answer(read);
  // What is said while nobody is signed in waits for the next one who is.
  render(<Toaster />);
  await act(async () => undefined);
  expect(screen.queryByText(/Oats/)).toBeNull();
});

test("an Undo that has to wait says so and can be pressed again", async () => {
  const stocked = kitchen(soy());
  const waiting = held();
  const { user } = openStock(stocked, {
    [CHANGE]: inTurn(stocked.change, waiting.route, stocked.change),
  });
  await user.click(await row("Soy sauce"));
  await user.click(level("Full"));
  await screen.findByText("Soy sauce was set to Full.");
  await isFree(() => level("Out"));
  await user.click(level("Out"));
  await user.click(button("Undo"));
  expect(
    await screen.findByText(/^Soy sauce was not undone yet/),
  ).toBeVisible();
  await waiting.answer(stocked.change);
  expect(await screen.findByText("Soy sauce was set to Out.")).toBeVisible();
});

test("a confirmed level stays on screen whatever read is dropped", async () => {
  const names = ["Basil", "Chives", "Dill"];
  const stocked = kitchen(
    ...names.map((name) => food(name, [presence("half")])),
  );
  const read = stocked.routes[STOCK] as () => unknown;
  const [first, second, third] = [held(), held(), held()];
  const { user } = openStock(stocked, {
    [STOCK]: inTurn(read, first.route, second.route, third.route),
  });
  for (const name of names) {
    await user.click(await row(name));
    await user.click(level("Out"));
    await screen.findByText(name + " was set to Out.");
  }
  await second.answer(read);
  for (const name of names)
    expect(await row(name)).toHaveTextContent(name + " Out");
  await third.answer(refuse(503, "Busy"));
  for (const name of names)
    expect(await row(name)).toHaveTextContent(name + " Out");
});

test("tracking that is confirmed after its panel closed shows too", async () => {
  const stocked = kitchen(butter(), soy());
  const waiting = held();
  const { user, calls } = openStock(stocked, {
    [PREVIEW]: {
      preview_digest: "one",
      current: null,
      affected: [affected("Butter")],
    },
    [SETTINGS]: waiting.route,
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("How it is tracked"));
  await user.click(await screen.findByLabelText("By level"));
  await user.click(button("Show what changes"));
  await user.click(await screen.findByRole("button", { name: "Confirm" }));
  await user.click(await row("Soy sauce"));
  await waiting.answer(() => {
    stocked.set("butter", { mode: "presence", balances: [] });
    return { id: "butter" };
  });
  await waitFor(async () =>
    expect(await row("Butter")).toHaveTextContent("Butter Unknown"),
  );
  await waitFor(() =>
    expect(
      calls.filter(({ path }) => path.startsWith("/shopping-offers?")),
    ).toHaveLength(2),
  );
});

test("the last press is what stays after a second conflict", async () => {
  const stocked = kitchen(soy());
  const { user } = openStock(stocked);
  await user.click(await row("Soy sauce"));
  stocked.set("soy-sauce", { balances: [presence("out", { version: 4 })] });
  await user.click(level("Full"));
  await screen.findByRole("button", { name: "Set to Full" });
  stocked.set("soy-sauce", { balances: [presence("low", { version: 5 })] });
  await user.click(level("Plenty"));
  expect(
    await screen.findByRole("button", { name: "Set to Plenty" }),
  ).toBeVisible();
});

test("what was typed for a food that is gone can be discarded", async () => {
  const stocked = kitchen(butter(), soy());
  const first = openStock(stocked);
  await first.user.click(await row("Butter"));
  await first.user.type(screen.getByLabelText("How much"), "250");
  first.unmount();
  const { user } = openStock(kitchen(soy()));
  const kept = await screen.findByRole("region", { name: "Not saved yet" });
  expect(kept).toHaveTextContent("Butter: 250 g, not saved");
  await user.click(within(kept).getByRole("button", { name: /^Discard/ }));
  expect(screen.queryByText("Not saved yet")).toBeNull();
});

test.each([
  ["is read again", 200],
  ["cannot be read", 503],
])(
  "an Add that was sent again is not offered while the list %s",
  async (_, status) => {
    const shop = shoppingList();
    const read = shop.routes[LIST] as () => unknown;
    const waiting = held();
    let adds = 0;
    const { user } = openStock(kitchen(butter()), {
      ...shop.routes,
      // What is asked once the second Add is there gets no answer yet.
      [LIST]: (body: Asked) => (adds < 2 ? read() : waiting.route(body)),
      [OFFERS]: offers(offer("Egg")),
      [ADD]: (body: Asked) => {
        return ++adds < 2 ? lost() : shop.add(body);
      },
    });
    await soonRow("Egg");
    await user.click(button("Add Egg"));
    await user.click(button("Add all to Shopping"));
    await screen.findByText("Added egg");
    expect(screen.queryByRole("button", { name: "Add Egg" })).toBeNull();
    await waiting.answer(status === 200 ? read : refuse(503, "Busy"));
    expect(
      await within(await soonRow("Egg")).findByText(
        status === 200 ? "On the list" : /not certain/,
      ),
    ).toBeVisible();
    expect(shop.names()).toEqual(["egg"]);
  },
);

test("an Undo while a refused change is read again is sent", async () => {
  const stocked = kitchen(soy());
  const read = stocked.routes[STOCK];
  const waiting = held();
  const { user, calls } = openStock(stocked, {
    [STOCK]: inTurn(read, read, waiting.route, read),
  });
  await user.click(await row("Soy sauce"));
  await user.click(level("Full"));
  await screen.findByText("Soy sauce was set to Full.");
  await waitFor(() => expect(sent(calls, STOCK)).toHaveLength(2));
  stocked.set("soy-sauce", { balances: [presence("low", { version: 9 })] });
  await isFree(() => level("Out"));
  await user.click(level("Out"));
  await waitFor(() => expect(sent(calls, STOCK)).toHaveLength(3));
  await user.click(button("Undo"));
  await waitFor(() => expect(sent(calls, CHANGE)).toHaveLength(3));
  expect(sent(calls, CHANGE)[2].body).toMatchObject({ action: "reverse" });
  await waiting.answer(read);
});

test("a saved way of tracking moves nothing under a finger", async () => {
  const stocked = kitchen(butter(), soy());
  const waiting = held();
  const { user } = openStock(stocked, {
    [PREVIEW]: {
      preview_digest: "one",
      current: null,
      affected: [affected("Butter")],
    },
    [SETTINGS]: waiting.route,
  });
  await user.click(await row("Butter"));
  await user.click(screen.getByText("How it is tracked"));
  await user.click(await screen.findByLabelText("By level"));
  await user.click(button("Show what changes"));
  await user.click(await screen.findByRole("button", { name: "Confirm" }));
  const other = await row("Soy sauce");
  fireEvent.pointerDown(other);
  await waiting.answer({ id: "butter" });
  expect(screen.getByLabelText("What changes")).toBeVisible();
  fireEvent.pointerUp(other);
  await waitFor(() =>
    expect(screen.queryByLabelText("What changes")).toBeNull(),
  );
});
