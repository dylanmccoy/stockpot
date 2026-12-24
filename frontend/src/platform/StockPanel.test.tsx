import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";
import { StockPanel } from "./StockPanel";

const AVAILABLE = "GET /stock?q=&view=available";
const ALL = "GET /stock?q=&view=all";
const HISTORY = "GET /stock/history/food%3Abutter";
const CATEGORIES = "GET /catalog/categories";
const CHANGE = "POST /stock/change";
const PACKAGE = "POST /stock/recalibrate-package";
const butter = {
  id: "food:butter",
  name: "Butter",
  form: "",
  mode: "quantity",
  origin: "curated",
  balances: [
    {
      unit: "g",
      state: "",
      basis: "",
      value: "600",
      estimated: 1,
      version: 3,
      stale: 0,
    },
  ],
};
test("physical check uses the current balance version and refreshes history", async () => {
  const user = userEvent.setup();
  const calls = serve({
    [AVAILABLE]: { foods: [butter] },
    [ALL]: { foods: [butter] },
    [CATEGORIES]: { categories: [] },
    [HISTORY]: { changes: [] },
    [CHANGE]: { id: "change" },
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    screen.getByRole("button", { name: "Browse tracking settings" }),
  );
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await screen.findByText("Tracking quantity · curated");
  await user.type(
    screen.getByLabelText("Full package quantity in selected unit"),
    "800",
  );
  await user.click(screen.getByRole("button", { name: "Half" }));
  await user.type(screen.getByLabelText("Reason"), "Checked package");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByText("Stock change saved.");
  expect(sent(calls, CHANGE)[0].body).toMatchObject({
    food_id: "food:butter",
    action: "recalibrate",
    version: 3,
    amount: "400",
    estimated: true,
  });
});

test.each([
  {
    title: "names the entries of a merge",
    action: "transfer",
    said: "moved by a food merge",
    into: "Merged with Farm butter",
    out: "Merged into Butter",
  },
  {
    title: "names the entries of an undone merge",
    action: "transfer_back",
    said: "moved back by undoing a food merge",
    into: "Merge into Butter undone",
    out: "Merge with Farm butter undone",
  },
  {
    title: "names the entries of a split",
    action: "split",
    said: "moved by splitting a food merge",
    into: "Split from Butter",
    out: "Split off Farm butter",
  },
])("$title", async ({ action, said, ...reasons }) => {
  const user = userEvent.setup();
  const moved = {
    action,
    before_value: "100",
    after_value: "0",
    unit: "g",
    state: "",
    basis: "",
    actor: "alice",
    created_at: "2026-12-23",
    estimated: 0,
  };
  serve({
    [AVAILABLE]: { foods: [butter] },
    [ALL]: { foods: [butter] },
    [CATEGORIES]: { categories: [] },
    [HISTORY]: {
      changes: [
        {
          ...moved,
          id: "in",
          before_value: "150",
          after_value: "250",
          reason: reasons.into,
        },
        { ...moved, id: "out", reason: reasons.out },
        { ...moved, id: "bought", action: "add", reason: "Bought" },
      ],
    },
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    screen.getByRole("button", { name: "Browse tracking settings" }),
  );
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  const line = async (words: string) =>
    (await screen.findByText(new RegExp(words))).closest("li")!;
  const [into, out] = [await line(reasons.into), await line(reasons.out)];
  expect(into).toHaveTextContent(said + " · 150 → 250 g");
  expect(out).toHaveTextContent(said + " · 100 → 0 g");
  for (const entry of [into, out])
    expect(within(entry).queryByRole("button")).toBeNull();
  expect(
    within(await line("Bought")).getByRole("button", {
      name: "Reverse change",
    }),
  ).toBeInTheDocument();
});

test("category changes require a preview and explicit confirmation", async () => {
  const user = userEvent.setup();
  const calls = serve({
    [AVAILABLE]: { foods: [butter] },
    [CATEGORIES]: { categories: [{ id: "category:dairy", name: "Dairy" }] },
    "POST /stock/settings/preview": {
      preview_digest: "snapshot",
      affected: [
        {
          id: "food:butter",
          name: "Butter",
          mode: "quantity",
          balance_count: 1,
        },
      ],
    },
    "POST /stock/settings": {},
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText("Override scope"), "category");
  await user.click(screen.getByRole("button", { name: "Load categories" }));
  await user.selectOptions(
    await screen.findByLabelText("Category"),
    "category:dairy",
  );
  await user.selectOptions(screen.getByLabelText("Tracking mode"), "untracked");
  await user.click(
    screen.getByRole("button", { name: "Preview tracking change" }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Confirm tracking change" }),
  );
  await screen.findByText(/Tracking settings saved/);
  expect(sent(calls, "POST /stock/settings")[0].body).toMatchObject({
    scope: "category",
    target: "category:dairy",
    mode: "untracked",
    preview_digest: "snapshot",
  });
});

test("switching foods clears the draft and ignores delayed history", async () => {
  const user = userEvent.setup();
  const milk = { ...butter, id: "food:milk", name: "Milk" };
  let resolveButter: (value: unknown) => void = () => {};
  const delayed = new Promise((resolve) => {
    resolveButter = resolve;
  });
  serve({
    [AVAILABLE]: { foods: [butter, milk] },
    [HISTORY]: () => delayed,
    "GET /stock/history/food%3Amilk": { changes: [] },
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(screen.getByLabelText("Quantity", { exact: true }), "600");
  await user.type(screen.getByLabelText("Reason"), "Butter count");
  await user.click(screen.getByRole("button", { name: /Milk.*quantity/ }));
  expect(screen.getByLabelText("Quantity", { exact: true })).toHaveValue("");
  expect(screen.getByLabelText("Reason")).toHaveValue("");
  resolveButter({
    changes: [{ id: "old", action: "add", reason: "Butter history" }],
  });
  await waitFor(() =>
    expect(screen.queryByText(/Butter history/)).not.toBeInTheDocument(),
  );
});

test("fractional package checks retain exact decimal quantities", async () => {
  const user = userEvent.setup();
  serve({ [AVAILABLE]: { foods: [butter] }, [HISTORY]: { changes: [] } });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(
    screen.getByLabelText("Full package quantity in selected unit"),
    "1.1",
  );
  await user.click(screen.getByRole("button", { name: "Three quarters" }));
  expect(screen.getByLabelText("Quantity", { exact: true })).toHaveValue(
    "33/40",
  );
});

test("remembered package sizes offer fraction checks through the recalibration endpoint", async () => {
  const user = userEvent.setup();
  const remembered = {
    ...butter,
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 1 },
    ],
  };
  const calls = serve({
    [AVAILABLE]: { foods: [remembered] },
    [HISTORY]: { changes: [] },
    [PACKAGE]: { id: "change", fraction: "1/2" },
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.click(screen.getByRole("button", { name: "Half package" }));
  await screen.findByText("Half package check saved.");
  expect(sent(calls, PACKAGE)[0].body).toMatchObject({
    food_id: "food:butter",
    unit: "g",
    state: "",
    basis: "",
    fraction: "1/2",
    version: 3,
    default_version: 1,
  });
});

test("a confirmed package check stays confirmed when history refresh fails", async () => {
  const user = userEvent.setup();
  const remembered = {
    ...butter,
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 1 },
    ],
  };
  const calls = serve({
    [AVAILABLE]: { foods: [remembered] },
    [HISTORY]: inTurn({ changes: [] }, refuse(500, "History unavailable")),
    [PACKAGE]: { id: "change" },
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.click(screen.getByRole("button", { name: "Half package" }));
  await screen.findByText("Half package check saved.");
  await screen.findByText(/History unavailable/);
  expect(sent(calls, PACKAGE)).toHaveLength(1);
});

test("a changed remembered package requires refresh before retrying", async () => {
  const user = userEvent.setup();
  const old = {
    ...butter,
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 1 },
    ],
  };
  const next = {
    ...old,
    package_sizes: [{ ...old.package_sizes[0], size: "1000", version: 2 }],
  };
  const calls = serve({
    [AVAILABLE]: inTurn({ foods: [old] }, { foods: [next] }),
    [HISTORY]: { changes: [] },
    [PACKAGE]: inTurn(
      refuse(409, {
        code: "package_size_changed",
        message: "Remembered package size changed.",
      }),
      {
        id: "change",
      },
    ),
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.click(screen.getByRole("button", { name: "Half package" }));
  await screen.findByText(/Refresh the balance and review/);
  expect(screen.getByRole("button", { name: "Half package" })).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Refresh stock balance" }),
  );
  await screen.findByText("Remembered package · 1000 g");
  await user.click(screen.getByRole("button", { name: "Half package" }));
  await screen.findByText("Half package check saved.");
  expect(calls[calls.length - 1].path).toBe("/stock/history/food%3Abutter");
  expect(sent(calls, PACKAGE)[1].body).toMatchObject({
    version: 3,
    default_version: 2,
  });
});

test("fraction checks are unavailable without a remembered size", async () => {
  const user = userEvent.setup();
  serve({ [AVAILABLE]: { foods: [butter] }, [HISTORY]: { changes: [] } });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  expect(
    screen.queryByRole("button", { name: "Half package" }),
  ).not.toBeInTheDocument();
});

test("looking at another food still works while a change is being saved", async () => {
  const user = userEvent.setup();
  const milk = { ...butter, id: "food:milk", name: "Milk" };
  let finish: (value: unknown) => void = () => undefined;
  const calls = serve({
    [AVAILABLE]: { foods: [butter, milk] },
    [HISTORY]: { changes: [] },
    "GET /stock/history/food%3Amilk": { changes: [] },
    [CHANGE]: () => new Promise((resolve) => (finish = resolve)),
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(screen.getByLabelText("Quantity", { exact: true }), "500");
  await user.type(screen.getByLabelText("Reason"), "Count");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  expect(
    screen.getByRole("button", { name: "Save stock change" }),
  ).toBeDisabled();
  await user.click(screen.getByRole("button", { name: /Milk.*quantity/ }));
  expect(screen.getByRole("heading", { name: "Milk" })).toBeVisible();
  await act(async () => finish({ id: "change" }));
  // The reply belongs to the food that was saved, not the one now open.
  expect(screen.queryByText("Stock change saved.")).toBeNull();
  expect(sent(calls, CHANGE)).toHaveLength(1);
});

test("an unanswered change repeats and an ended session signs out", async () => {
  const user = userEvent.setup();
  const calls = serve({
    [AVAILABLE]: { foods: [butter] },
    [HISTORY]: { changes: [] },
    [CHANGE]: inTurn(lost, refuse(401, "Sign in again")),
  });
  const { signOut } = renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(screen.getByLabelText("Quantity", { exact: true }), "500");
  await user.type(screen.getByLabelText("Reason"), "Count");
  const save = screen.getByRole("button", { name: "Save stock change" });
  await user.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Stock change unconfirmed. Retry safely after reconnecting.",
  );
  expect(signOut).not.toHaveBeenCalled();
  await user.click(save);
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
  const [first, second] = sent(calls, CHANGE);
  expect(second.body).toEqual(first.body);
});

test("removing the amount shown removes the exact balance", async () => {
  const user = userEvent.setup();
  const pound = {
    ...butter,
    balances: [{ ...butter.balances[0], value: "45359237/100000" }],
  };
  const calls = serve({
    [AVAILABLE]: { foods: [pound] },
    [HISTORY]: { changes: [] },
    [CHANGE]: { id: "change" },
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: /^Butter/ }));
  await user.click(await screen.findByRole("button", { name: /^Edit 454 g/ }));
  const remove = async (amount: string) => {
    await user.selectOptions(screen.getByLabelText("Change type"), "remove");
    await user.type(screen.getByLabelText("Quantity"), amount);
    await user.type(screen.getByLabelText("Reason"), "Used");
    await user.click(screen.getByRole("button", { name: "Save stock change" }));
    await screen.findByText("Stock change saved.");
    return sent(calls, CHANGE).pop()!.body;
  };
  expect(await remove("454")).toMatchObject({ amount: "45359237/100000" });
  expect(await remove("400")).toMatchObject({ amount: "400" });
});

test("a refusal that a refresh cannot fix only gives its reason", async () => {
  const user = userEvent.setup();
  serve({
    [AVAILABLE]: { foods: [butter] },
    [HISTORY]: { changes: [] },
    [CHANGE]: refuse(409, "Count this stock before using it again"),
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(screen.getByLabelText("Quantity"), "5");
  await user.type(screen.getByLabelText("Reason"), "Used some");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Count this stock before using it again",
  );
  expect(
    screen.queryByRole("button", { name: "Refresh stock balance" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Save stock change" }),
  ).toBeEnabled();
  expect(screen.getByLabelText("Reason")).toHaveValue("Used some");
});

test("a food whose tracking changed elsewhere is shown as it is now", async () => {
  const user = userEvent.setup();
  serve({
    [AVAILABLE]: inTurn(
      { foods: [butter] },
      { foods: [{ ...butter, mode: "presence", balances: [] }] },
    ),
    [HISTORY]: { changes: [] },
    [CHANGE]: refuse(409, "This food does not track a balance"),
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(screen.getByLabelText("Quantity"), "5");
  await user.type(screen.getByLabelText("Reason"), "Used some");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This food does not track a balance",
  );
  expect(screen.getByText(/Tracking presence/)).toBeVisible();
  expect(screen.getByLabelText("Reason")).toHaveValue("Used some");
});

const SALT_HISTORY = "GET /stock/history/food%3Asalt";
const salt = (value: string, version = 3, changes: object = {}) => ({
  ...butter,
  id: "food:salt",
  name: "Salt",
  mode: "presence",
  balances: [
    {
      unit: "presence",
      state: "",
      basis: "",
      value,
      estimated: 0,
      version,
      stale: 0,
      ...changes,
    },
  ],
});
const saltChange = {
  id: "set",
  action: "recalibrate",
  unit: "presence",
  state: "",
  basis: "",
  before_value: "low",
  after_value: "available",
  reason: "Set to Plenty",
  actor: "alice",
  created_at: "2026-12-23",
  estimated: 0,
  reversed_by: null,
};
async function openSalt(routes: Record<string, unknown>) {
  const user = userEvent.setup();
  const calls = serve({
    [AVAILABLE]: { foods: [salt("half")] },
    [SALT_HISTORY]: { changes: [saltChange] },
    ...routes,
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: /^Salt/ }));
  await screen.findByText(/Set to Plenty/);
  return { user, calls };
}
const optionsOf = (label: string) =>
  within(screen.getByLabelText(label))
    .getAllByRole("option")
    .map((option) => option.textContent);

test("levels read as words", async () => {
  await openSalt({ [AVAILABLE]: { foods: [salt("low", 3, { stale: 1 })] } });
  const [listed, changed] = screen.getAllByRole("listitem");
  expect(listed).toHaveTextContent(
    /^Salt · presence · A little \(count required\)$/,
  );
  expect(changed).toHaveTextContent(
    /^recalibrate · A little → Plenty · alice · 2026-12-23 · Set to Plenty/,
  );
  expect(
    screen.getByRole("button", { name: "Edit A little (count required)" }),
  ).toBeVisible();
  expect(optionsOf("Level")).toEqual([
    "Out",
    "A little",
    "Half",
    "Plenty",
    "Full",
    "Unknown",
  ]);
  // The form starts at what is saved, so a stray Save says nothing new.
  expect(screen.getByLabelText("Level")).toHaveDisplayValue("A little");
});

test("the filter has words", async () => {
  const { user, calls } = await openSalt({
    "GET /stock?q=&view=low": { foods: [] },
  });
  expect(optionsOf("Stock filter")).toEqual([
    "On hand",
    "A little",
    "Out",
    "Unknown",
    "All",
  ]);
  await user.selectOptions(screen.getByLabelText("Stock filter"), "A little");
  await user.click(screen.getByRole("button", { name: "Search stock" }));
  await waitFor(() =>
    expect(sent(calls, "GET /stock?q=&view=low")).toHaveLength(1),
  );
});

test("saves and undoes without a reason", async () => {
  const { user, calls } = await openSalt({ [CHANGE]: { id: "change" } });
  await user.selectOptions(screen.getByLabelText("Level"), "Full");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByText("Stock change saved.");
  const undo = () => screen.getByRole("button", { name: "Reverse change" });
  await waitFor(() => expect(undo()).toBeEnabled());
  await user.click(undo());
  await waitFor(() => expect(sent(calls, CHANGE)).toHaveLength(2));
  await waitFor(() => expect(undo()).toBeEnabled());
  await user.type(screen.getByLabelText("Reason"), "Wrong jar");
  await user.click(undo());
  await waitFor(() => expect(sent(calls, CHANGE)).toHaveLength(3));
  const [saved, undone, told] = sent(calls, CHANGE).map(({ body }) => body);
  expect(saved).toMatchObject({
    action: "recalibrate",
    version: 3,
    amount: null,
    presence: "full",
    reason: null,
  });
  expect(undone).toMatchObject({
    action: "reverse",
    reverse_id: "set",
    presence: null,
    reason: null,
  });
  expect(told.reason).toBe("Wrong jar");
});

test("a count saves without a reason", async () => {
  const user = userEvent.setup();
  const calls = serve({
    [AVAILABLE]: { foods: [butter] },
    [HISTORY]: { changes: [] },
    [CHANGE]: { id: "change" },
  });
  renderPanel(<StockPanel onClose={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: /^Butter/ }));
  await user.type(screen.getByLabelText("Quantity"), "0");
  await user.type(screen.getByLabelText("Reason"), "  ");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByText("Stock change saved.");
  expect(sent(calls, CHANGE)[0].body).toMatchObject({
    amount: "0",
    presence: null,
    reason: null,
  });
});

test("a conflict keeps the level and reason", async () => {
  const { user, calls } = await openSalt({
    [AVAILABLE]: inTurn({ foods: [salt("half")] }, { foods: [salt("low", 4)] }),
    [CHANGE]: inTurn(
      refuse(409, {
        code: "stock_changed",
        message: "Stock changed. Reload the current balance.",
        version: 4,
      }),
      { id: "change" },
    ),
  });
  await user.selectOptions(screen.getByLabelText("Level"), "Full");
  await user.type(screen.getByLabelText("Reason"), "Shelf check");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Stock changed.");
  expect(screen.queryByText("Stock change saved.")).toBeNull();
  expect(screen.getByRole("button", { name: "Reverse change" })).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Refresh stock balance" }),
  );
  await screen.findByRole("button", { name: "Edit A little" });
  expect(screen.getByLabelText("Level")).toHaveDisplayValue("Full");
  expect(screen.getByLabelText("Reason")).toHaveValue("Shelf check");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByText("Stock change saved.");
  expect(sent(calls, CHANGE)[1].body).toMatchObject({
    version: 4,
    presence: "full",
    reason: "Shelf check",
  });
});

test("a lost reply is not shown as saved", async () => {
  const { user, calls } = await openSalt({
    [CHANGE]: inTurn(lost, { id: "change" }),
  });
  await user.selectOptions(screen.getByLabelText("Level"), "Full");
  const save = screen.getByRole("button", { name: "Save stock change" });
  await user.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("unconfirmed");
  expect(screen.queryByText("Stock change saved.")).toBeNull();
  expect(screen.getByRole("button", { name: "Edit Half" })).toBeVisible();
  await user.click(save);
  await screen.findByText("Stock change saved.");
  const [first, again] = sent(calls, CHANGE);
  expect(again.body).toEqual(first.body);
});

test("a conflict keeps the level that was already shown, also when the food left the list", async () => {
  const CONFLICT = refuse(409, {
    code: "stock_changed",
    message: "Stock changed. Reload the current balance.",
    version: 4,
  });
  const { user, calls } = await openSalt({
    [AVAILABLE]: inTurn({ foods: [salt("half")] }, { foods: [] }),
    "GET /stock?q=&view=all": { foods: [salt("out", 4)] },
    [CHANGE]: inTurn(CONFLICT, { id: "change" }),
  });
  await user.type(screen.getByLabelText("Reason"), "Shelf check");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await user.click(
    await screen.findByRole("button", { name: "Refresh stock balance" }),
  );
  await screen.findByRole("button", { name: "Edit Out" });
  expect(screen.getByLabelText("Stock filter")).toHaveDisplayValue("All");
  expect(screen.getByLabelText("Level")).toHaveDisplayValue("Half");
  expect(screen.getByLabelText("Reason")).toHaveValue("Shelf check");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByText("Stock change saved.");
  expect(sent(calls, CHANGE)[1].body).toMatchObject({
    version: 4,
    presence: "half",
  });
});

test("a saved level stays on screen when the list cannot be read again", async () => {
  const { user } = await openSalt({
    [AVAILABLE]: inTurn({ foods: [salt("half")] }, refuse(500, "No list")),
    [CHANGE]: { id: "change" },
  });
  await user.selectOptions(screen.getByLabelText("Level"), "Full");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("No list");
  expect(screen.getByText("Stock change saved.")).toBeVisible();
  expect(screen.getByLabelText("Level")).toHaveDisplayValue("Full");
});

test("a food saved as Out stays open, so it can be undone", async () => {
  const { user } = await openSalt({
    [AVAILABLE]: inTurn({ foods: [salt("half")] }, { foods: [] }),
    "GET /stock?q=&view=all": { foods: [salt("out", 4)] },
    [CHANGE]: { id: "change" },
  });
  await user.selectOptions(screen.getByLabelText("Level"), "Out");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByRole("button", { name: "Edit Out" });
  expect(screen.getByText("Stock change saved.")).toBeVisible();
  expect(screen.getByLabelText("Stock filter")).toHaveDisplayValue("All");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Reverse change" }),
    ).toBeEnabled(),
  );
});

test("a conflict while adding picks no level", async () => {
  const { user } = await openSalt({
    [AVAILABLE]: inTurn({ foods: [salt("half")] }, { foods: [salt("low", 4)] }),
    [CHANGE]: refuse(409, {
      code: "stock_changed",
      message: "Stock changed. Reload the current balance.",
      version: 4,
    }),
  });
  await user.selectOptions(screen.getByLabelText("Change type"), "Add");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await user.click(
    await screen.findByRole("button", { name: "Refresh stock balance" }),
  );
  await screen.findByRole("button", { name: "Edit A little" });
  await user.selectOptions(
    screen.getByLabelText("Change type"),
    "Physical check",
  );
  expect(screen.getByLabelText("Level")).toHaveDisplayValue("A little");
});
