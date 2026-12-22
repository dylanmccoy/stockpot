import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { StockPanel } from "./StockPanel";
import * as Api from "./api";
import { request } from "./api";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  request: vi.fn(),
}));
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
beforeEach(() => {
  vi.resetAllMocks();
});

test("physical check uses the current balance version and refreshes history", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path === "/stock?include_empty=true") return [butter];
    if (path === "/catalog/categories") return [];
    if (path.startsWith("/stock/history")) return [];
    if (path === "/stock/change" && method === "POST") return { id: "change" };
    if (path.startsWith("/stock?")) return [butter];
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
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
  expect(request).toHaveBeenCalledWith(
    "/stock/change",
    "POST",
    expect.objectContaining({
      food_id: "food:butter",
      action: "recalibrate",
      expected_version: 3,
      amount: "400",
      estimated: true,
    }),
  );
});

test("category changes require a preview and explicit confirmation", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === "/catalog/categories")
      return [{ id: "category:dairy", name: "Dairy" }];
    if (path === "/stock/settings/preview")
      return {
        token: "snapshot",
        affected: [
          { id: "food:butter", name: "Butter", mode: "quantity", balances: 1 },
        ],
      };
    if (path === "/stock/settings") return {};
    if (path.startsWith("/stock?")) return [butter];
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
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
  expect(request).toHaveBeenCalledWith(
    "/stock/settings",
    "POST",
    expect.objectContaining({
      scope: "category",
      target: "category:dairy",
      mode: "untracked",
      preview_token: "snapshot",
    }),
  );
});

test("switching foods clears the draft and ignores delayed history", async () => {
  const user = userEvent.setup();
  const milk = { ...butter, id: "food:milk", name: "Milk" };
  let resolveButter: (value: unknown) => void = () => {};
  const delayed = new Promise((resolve) => {
    resolveButter = resolve;
  });
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/stock?")) return [butter, milk];
    if (path.includes("/history/") && path.includes("butter")) return delayed;
    if (path.includes("/history/")) return [];
    if (path === "/catalog/categories") return [];
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(screen.getByLabelText("Quantity", { exact: true }), "600");
  await user.type(screen.getByLabelText("Reason"), "Butter count");
  await user.click(screen.getByRole("button", { name: /Milk.*quantity/ }));
  expect(screen.getByLabelText("Quantity", { exact: true })).toHaveValue("");
  expect(screen.getByLabelText("Reason")).toHaveValue("");
  resolveButter([{ id: "old", action: "add", reason: "Butter history" }]);
  await waitFor(() =>
    expect(screen.queryByText(/Butter history/)).not.toBeInTheDocument(),
  );
});

test("fractional package checks retain exact decimal quantities", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/stock?")) return [butter];
    if (path.includes("/history/")) return [];
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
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
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path.startsWith("/stock?")) return [remembered];
    if (path.includes("/history/")) return [];
    if (path === "/stock/recalibrate-package" && method === "POST")
      return { id: "change", fraction: "1/2" };
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.click(screen.getByRole("button", { name: "Half package" }));
  await screen.findByText("Half package check saved.");
  expect(request).toHaveBeenCalledWith(
    "/stock/recalibrate-package",
    "POST",
    expect.objectContaining({
      food_id: "food:butter",
      unit: "g",
      state: "",
      basis: "",
      fraction: "1/2",
      expected_version: 3,
      expected_default_version: 1,
    }),
  );
});

test("a confirmed package check stays confirmed when history refresh fails", async () => {
  const user = userEvent.setup();
  const remembered = {
    ...butter,
    package_sizes: [
      { unit: "g", state: "", basis: "", size: "500", version: 1 },
    ],
  };
  let saved = false;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/stock?")) return [remembered];
    if (path.includes("/history/")) {
      if (saved) throw new Error("History unavailable");
      return [];
    }
    if (path === "/stock/recalibrate-package") {
      saved = true;
      return { id: "change" };
    }
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.click(screen.getByRole("button", { name: "Half package" }));
  await screen.findByText("Half package check saved.");
  await screen.findByText(/History unavailable/);
  expect(
    vi
      .mocked(request)
      .mock.calls.filter(([path]) => path === "/stock/recalibrate-package"),
  ).toHaveLength(1);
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
  let refreshed = false;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/stock?")) return refreshed ? [next] : [old];
    if (path.includes("/history/")) return [];
    if (path === "/stock/recalibrate-package") {
      if (!refreshed) {
        refreshed = true;
        throw new Api.RequestError("Remembered package size changed.", 409);
      }
      return { id: "change" };
    }
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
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
  expect(request).toHaveBeenLastCalledWith("/stock/history/food%3Abutter");
  expect(request).toHaveBeenCalledWith(
    "/stock/recalibrate-package",
    "POST",
    expect.objectContaining({
      expected_version: 3,
      expected_default_version: 2,
    }),
  );
});

test("fraction checks are unavailable without a remembered size", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/stock?")) return [butter];
    if (path.includes("/history/")) return [];
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  expect(
    screen.queryByRole("button", { name: "Half package" }),
  ).not.toBeInTheDocument();
});

test("removing the amount shown removes the exact balance", async () => {
  const user = userEvent.setup();
  const pound = {
    ...butter,
    balances: [{ ...butter.balances[0], value: "45359237/100000" }],
  };
  vi.mocked(request).mockImplementation(async (path) =>
    path.startsWith("/stock?") ? [pound] : [],
  );
  render(<StockPanel onClose={vi.fn()} />);
  await user.click(await screen.findByRole("button", { name: /^Butter/ }));
  await user.click(await screen.findByRole("button", { name: /^Edit 454 g/ }));
  const remove = async (amount: string) => {
    await user.selectOptions(screen.getByLabelText("Change type"), "remove");
    await user.type(screen.getByLabelText("Quantity"), amount);
    await user.type(screen.getByLabelText("Reason"), "Used");
    await user.click(screen.getByRole("button", { name: "Save stock change" }));
    await screen.findByText("Stock change saved.");
    return vi
      .mocked(request)
      .mock.calls.filter(([path]) => path === "/stock/change")
      .pop()![2];
  };
  expect(await remove("454")).toMatchObject({ amount: "45359237/100000" });
  expect(await remove("400")).toMatchObject({ amount: "400" });
});
