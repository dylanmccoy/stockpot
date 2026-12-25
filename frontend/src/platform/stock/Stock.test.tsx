import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { held, inTurn, lost, refuse, sent, signOut } from "../fakeServer";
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
  expect(screen.getByText(/^Nothing in your stock/)).toBeVisible();
  expect(await rows("Not in stock")).toHaveLength(20);
  await user.click(button("Show 11 more"));
  expect(await rows("Not in stock")).toHaveLength(31);
  await user.clear(box);
  await user.type(box, "t");
  // Listed ones first, lowest first, and then the others by name.
  expect(await rows()).toEqual(["Salt", "Crème fraîche (thick)"]);
  expect(await rows("Not in stock")).toEqual(["Truffle", "Water"]);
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
  expect(await screen.findByText("Soy sauce is Full now.")).toBeVisible();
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
  expect(await screen.findByText("Soy sauce is back to Half.")).toBeVisible();
  expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Half");
  expect(sent(calls, CHANGE)[1].body).toMatchObject({
    action: "reverse",
    reverse_id: "change-1",
    version: 4,
  });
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
  expect(await screen.findByText("Soy sauce is Full now.")).toBeVisible();
  expect(await row("Butter")).toHaveTextContent("Butter 600 g");
});

test("a refused Undo", async () => {
  const stocked = kitchen(soy());
  const { user } = openStock(stocked);
  await user.click(await row("Soy sauce"));
  await user.click(level("Full"));
  await screen.findByText("Soy sauce is Full now.");
  stocked.set("soy-sauce", { balances: [presence("out", { version: 5 })] });
  await user.click(button("Undo"));
  expect(await screen.findByText(/^Soy sauce was not undone/)).toBeVisible();
  expect(await row("Soy sauce")).toHaveTextContent("Soy sauce Out");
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
  expect(await screen.findByText("Soy sauce is Full now.")).toBeVisible();
  expect(sent(calls, CHANGE).map(({ body }) => body.version)).toEqual([3, 4]);
  expect(screen.queryByRole("button", { name: "Set to Full" })).toBeNull();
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
  expect(await screen.findByText("Butter is 500 g now.")).toBeVisible();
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
  expect(await screen.findByText("Butter is 1100 g now.")).toBeVisible();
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
  expect(await screen.findByText("Soy sauce is Out now.")).toBeVisible();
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
  expect(await screen.findByText("Butter is 250 g now.")).toBeVisible();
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
  expect(screen.getByRole("alert")).toHaveTextContent(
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
  expect(await screen.findByText("Egg is 6 now.")).toBeVisible();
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
  expect(await screen.findByText("Beans is Out now.")).toBeVisible();
  expect(sent(calls, CHANGE)[1].body).toMatchObject({
    action: "recalibrate",
    amount: "0",
    unit: "g",
    state: "cooked",
    version: 5,
  });
  expect(stocked.now("beans").balances[0]).toMatchObject({ value: "500" });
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
  await screen.findByText("Butter is About 400 g soft (400 g tub) now.");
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
  expect(await screen.findByText("Oats is 375 g now.")).toBeVisible();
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
  ).toEqual([1, 0, 0, 0, 0]);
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
  expect(await screen.findByText("scallions is Plenty now.")).toBeVisible();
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
  await screen.findByText("Basil is Full now.");
  stocked.set("truffle", { recorded: true, balances: [balance("1")] });
  stocked.set("salt", { balances: [presence("out", { version: 2 })] });
  await user.click(await row("Basil"));
  await act(async () => {
    online(false);
    window.dispatchEvent(new Event("offline"));
  });
  online(true);
  await comesBack(stocked);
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
  const reads = () => sent(calls, STOCK).length;
  const before = reads();
  const see = (state: string) =>
    act(async () => {
      Object.defineProperty(document, "visibilityState", {
        value: state,
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await see("hidden");
  expect(reads()).toBe(before);
  await see("visible");
  await waitFor(() => expect(reads()).toBe(before + 1));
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
