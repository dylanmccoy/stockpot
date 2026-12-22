import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { QuickQuantity } from "./QuickQuantity";
import { CookPlanPanel } from "./CookPlanPanel";
import { GroceryDraftPanel } from "./GroceryDraftPanel";
import {
  clearPrivateDrafts,
  readPrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { StockPanel } from "./StockPanel";
import { RequestError, request, type Recipe } from "./api";
import type * as Api from "./api";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  request: vi.fn(),
}));
afterEach(() => {
  clearPrivateDrafts();
  sessionStorage.clear();
  vi.resetAllMocks();
});

const recipe: Recipe = {
  id: "r",
  revision_id: "v1",
  number: 1,
  document: {
    version: 1,
    title: "Soup",
    ingredients: [],
    steps: [],
  },
};

test("private drafts require the same session and revision and clear on sign-out", () => {
  sessionStorage.setItem("platform-token", "alice");
  writePrivateDraft("recipe:r", "v1", "alice", { title: "Private" });
  expect(readPrivateDraft("recipe:r", "v1", "alice")?.value).toEqual({
    title: "Private",
  });
  sessionStorage.setItem("platform-token", "bob");
  expect(readPrivateDraft("recipe:r", "v1", "bob")).toBeNull();
  writePrivateDraft("recipe:r", "v1", "alice", { title: "Late" });
  sessionStorage.setItem("platform-token", "alice");
  expect(readPrivateDraft("recipe:r", "v2", "alice")?.revision).toBe("v1");
  clearPrivateDrafts();
  expect(readPrivateDraft("recipe:r", "v1", "alice")).toBeNull();
});

test("quick conversion is a separate keyboard control and retains original evidence", async () => {
  sessionStorage.setItem("platform-token", "alice");
  vi.mocked(request).mockResolvedValue({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: true,
          resolution: { status: "estimated", reason: "Regional cup" },
        },
      ],
    },
  });
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  render(
    <QuickQuantity
      line={line}
      index={0}
      recipe={recipe}
      onRefresh={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  await user.tab();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Milk · Approximately 250 ml")).toBeVisible();
  expect(screen.getByText("Original · 1 cup milk")).toBeVisible();
  expect(screen.getByLabelText("Quick display units")).toHaveFocus();
  await user.selectOptions(
    screen.getByLabelText("Quick display units"),
    "metric",
  );
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/recipes/r/measurements",
      "POST",
      expect.objectContaining({ mode: "metric", revision_id: "v1" }),
    ),
  );
  expect(screen.getByText(/Conversion evidence/)).toBeVisible();
});

test("failed stock writes never appear confirmed and stale entries require review", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const food = {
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
        value: "100",
        estimated: 0,
        version: 1,
        stale: 0,
      },
    ],
  };
  let writes = 0;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/stock?")) return [food];
    if (path.includes("/history/")) return [];
    if (path === "/stock/change") {
      writes++;
      if (writes === 1) throw new Error("Connection lost");
      if (writes === 2) throw new RequestError("Changed", 409);
      return {};
    }
    throw new Error(path);
  });
  const user = userEvent.setup();
  render(<StockPanel onClose={vi.fn()} />);
  await user.click(
    await screen.findByRole("button", { name: /Butter.*quantity/ }),
  );
  await user.type(screen.getByLabelText("Quantity", { exact: true }), "120");
  await user.type(screen.getByLabelText("Reason"), "Count");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Connection lost");
  expect(screen.queryByText("Stock change saved.")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByRole("button", { name: "Refresh stock balance" });
  expect(screen.getByLabelText("Quantity", { exact: true })).toHaveValue("120");
  expect(
    screen.getByRole("button", { name: "Save stock change" }),
  ).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Refresh stock balance" }),
  );
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  expect(await screen.findByText("Stock change saved.")).toBeVisible();
});

test("stale cooking progress is kept until the user compares and retries", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const doc = {
    ...recipe.document,
    ingredients: [{ id: "i", text: "Milk" }],
    steps: [{ id: "s", text: "Simmer" }],
  };
  const plan = {
    version: 1,
    revision_id: "v1",
    current_revision: "v1",
    scale: "1",
    selections: {},
    requirements: [],
    steps: [],
    unresolved: [],
    checked: [],
    checklist: { ingredients: doc.ingredients, steps: doc.steps },
  };
  let saves = 0;
  vi.mocked(request).mockImplementation(async (_path, method) => {
    if (method === "PUT") {
      if (++saves === 1) throw new RequestError("Plan changed", 409);
      return { ...plan, version: 3, checked: ["step:s"] };
    }
    return {
      ...plan,
      version: saves ? 2 : 1,
      checked: saves ? ["ingredient:i"] : [],
    };
  });
  const user = userEvent.setup();
  render(
    <CookPlanPanel
      recipe={{ ...recipe, document: doc }}
      onUnauthorized={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await user.click(await screen.findByRole("checkbox", { name: "Simmer" }));
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await user.click(
    await screen.findByRole("button", { name: "Compare latest plan" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest plan",
    }),
  );
  expect(screen.getByRole("checkbox", { name: "Simmer" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Milk" })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await screen.findByText("Cooking plan saved.");
  expect(request).toHaveBeenLastCalledWith(
    "/recipes/r/cook-plan",
    "PUT",
    expect.objectContaining({
      version: 2,
      checked: expect.arrayContaining(["step:s", "ingredient:i"]),
    }),
  );
});

test("same-requirement edits merge and competing values require acknowledgment after reload", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const selection = {
    choice_id: "c",
    included: true,
    inclusion_explicit: false,
    explicit: false,
    stock_food_id: null,
    substitute: null,
    substitution_factor: "1",
    scale_mode: "normal",
    custom_factor: "1",
  };
  const requirement = {
    id: "q",
    line_id: "i",
    original: "Milk",
    food: "Milk",
    choices: [{ id: "c", food: "Milk" }],
    optional: false,
    included: true,
    explicit: false,
    stock: "unknown",
    display: "1 cup",
    estimated: false,
    practical: null,
    details: [],
    selection,
  };
  const plan = {
    version: 1,
    revision_id: "v1",
    current_revision: "v1",
    scale: "1",
    selections: { q: selection },
    requirements: [requirement],
    steps: [],
    unresolved: [],
    checked: [],
    checklist: { ingredients: [], steps: [] },
  };
  let reads = 0;
  const remote = {
    ...plan,
    version: 2,
    selections: {
      q: {
        ...selection,
        explicit: true,
        stock_food_id: "food:milk",
        measurement_context: "remote context",
      },
    },
  };
  vi.mocked(request).mockImplementation(async (_path, method) => {
    if (method === "PUT") throw new RequestError("Plan changed", 409);
    return ++reads === 1 ? plan : remote;
  });
  const user = userEvent.setup();
  const view = render(
    <CookPlanPanel recipe={recipe} onUnauthorized={vi.fn()} />,
  );
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  const context = await screen.findByLabelText(
    "Measurement context (optional)",
  );
  await user.type(context, "local context");
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await user.click(
    await screen.findByRole("button", { name: "Compare latest plan" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest plan",
    }),
  );
  expect(context).toHaveValue("local context");
  expect(screen.getByLabelText("Merged plan conflicts")).toHaveTextContent(
    "Latest remote context",
  );
  expect(
    screen.getByRole("button", { name: "Save cooking plan" }),
  ).toBeDisabled();
  view.unmount();
  render(<CookPlanPanel recipe={recipe} onUnauthorized={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByLabelText("Merged plan conflicts");
  expect(
    screen.getByRole("button", { name: "Save cooking plan" }),
  ).toBeDisabled();
  await user.click(
    screen.getByRole("button", { name: "Acknowledge conflict summary" }),
  );
  expect(
    screen.getByRole("button", { name: "Save cooking plan" }),
  ).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  expect(request).toHaveBeenLastCalledWith(
    "/recipes/r/cook-plan",
    "PUT",
    expect.objectContaining({
      selections: {
        q: expect.objectContaining({
          explicit: true,
          stock_food_id: "food:milk",
          measurement_context: "local context",
        }),
      },
    }),
  );
});

test("stale grocery edits require an explicit comparison before a new save", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const draft = {
    id: "g",
    recipe_id: "r",
    revision_id: "v1",
    plan_version: 1,
    version: 1,
    lines: [
      {
        id: "l",
        food_id: null,
        food: "Milk",
        original: "1 cup milk",
        unit: "ml",
        shortfall: "250",
        package_size: null,
        packages: null,
        purchase_amount: "250",
        selected: true,
        optional: false,
        estimated: false,
        uncertain: false,
      },
    ],
  };
  let saves = 0;
  vi.mocked(request).mockImplementation(async (_path, method) => {
    if (method === "PUT") {
      if (++saves === 1) throw new RequestError("Draft changed", 409);
      return { ...draft, version: 3 };
    }
    return {
      ...draft,
      version: 2,
      lines: [{ ...draft.lines[0], selected: false }],
    };
  });
  const user = userEvent.setup();
  render(
    <GroceryDraftPanel
      initial={draft}
      onClose={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  await user.clear(screen.getByLabelText("Purchase amount (ml)"));
  await user.type(screen.getByLabelText("Purchase amount (ml)"), "300");
  await user.click(screen.getByRole("button", { name: "Save grocery draft" }));
  await user.click(
    await screen.findByRole("button", { name: "Compare latest draft" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest draft",
    }),
  );
  expect(screen.getByLabelText("Purchase amount (ml)")).toHaveValue("300");
  expect(
    screen.getByRole("checkbox", { name: "Mark for purchase" }),
  ).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Save grocery draft" }));
  await screen.findByText("Grocery draft saved.");
  expect(request).toHaveBeenLastCalledWith(
    "/groceries/g",
    "PUT",
    expect.objectContaining({
      version: 2,
      lines: [
        expect.objectContaining({ purchase_amount: "300", selected: false }),
      ],
    }),
  );
});

test("closing quantity details with Escape returns focus to the quantity control", async () => {
  sessionStorage.setItem("platform-token", "alice");
  vi.mocked(request).mockResolvedValue({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: false,
        },
      ],
    },
  });
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  render(
    <QuickQuantity
      line={line}
      index={0}
      recipe={recipe}
      onRefresh={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  const control = screen.getByRole("button", {
    name: "Convert quantity for 1 cup milk (ingredient 1)",
  });
  await user.click(control);
  expect(await screen.findByText("Milk · 250 ml")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(control).toHaveFocus());
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
});

test("a second Escape after closing quantity details leaves it closed", async () => {
  sessionStorage.setItem("platform-token", "alice");
  vi.mocked(request).mockResolvedValue({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: false,
        },
      ],
    },
  });
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  render(
    <QuickQuantity
      line={line}
      index={0}
      recipe={recipe}
      onRefresh={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  const control = screen.getByRole("button", {
    name: "Convert quantity for 1 cup milk (ingredient 1)",
  });
  await user.click(control);
  expect(await screen.findByText("Milk · 250 ml")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(control).toHaveFocus());
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(control).toHaveFocus());
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
});

test("a late conversion from a previous session does not update the current one", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let resolveConversion!: (value: unknown) => void;
  vi.mocked(request).mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveConversion = resolve;
      }),
  );
  const line = {
    id: "i",
    text: "1 cup milk",
    interpretation: {
      requirements: [
        {
          optional: false,
          divided: false,
          choices: [
            {
              food: "Milk",
              amount: {
                kind: "measured" as const,
                value: "1",
                min: null,
                max: null,
                unit: "cup",
                approximate: false,
              },
              package: null,
              size: null,
              preparation: [],
              form_constraint: null,
              purpose: null,
              notes: null,
            },
          ],
        },
      ],
      unresolved: [],
    },
  };
  const user = userEvent.setup();
  render(
    <QuickQuantity
      line={line}
      index={0}
      recipe={recipe}
      onRefresh={vi.fn()}
      onUnauthorized={vi.fn()}
    />,
  );
  await user.click(
    screen.getByRole("button", {
      name: "Convert quantity for 1 cup milk (ingredient 1)",
    }),
  );
  sessionStorage.setItem("platform-token", "bob");
  resolveConversion({
    lines: {
      i: [
        {
          id: "c",
          food: "Milk",
          text: "250 ml",
          units: ["ml"],
          estimated: false,
        },
      ],
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.queryByText("Milk · 250 ml")).toBeNull();
});
