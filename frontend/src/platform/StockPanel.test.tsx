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
