import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { request, RequestError, type Recipe } from "./api";
import type * as Api from "./api";
import { RecipeFormat } from "./RecipeFormat";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  request: vi.fn(),
}));
beforeEach(() => {
  vi.resetAllMocks();
});

function recipe(complete = true): Recipe {
  return {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Pancakes",
      ingredients: [{ id: "flour", text: "100 g flour" }],
      steps: [{ id: "mix", text: "Mix flour." }],
      engineering: complete
        ? {
            complete: true,
            totals: [{ ingredient_id: "flour", quantity: "100", unit: "g" }],
            actions: [
              {
                id: "a",
                step_id: "mix",
                label: "Mix",
                prerequisites: [],
                active_minutes: "1",
                inputs: [
                  { source: "ingredient", source_id: "flour", quantity: "60" },
                ],
                outputs: [],
              },
            ],
          }
        : { complete: false, totals: [], actions: [] },
    },
  };
}

function mockServer(
  options: {
    view?: Record<string, unknown>;
    plan?: unknown;
    putError?: unknown;
  } = {},
) {
  const view = { version: 0, format: "traditional", ...options.view };
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path.startsWith("/preferences/recipe-view") && method === "PUT") {
      if (options.putError) throw options.putError;
      return {
        version: 1,
        format: "traditional",
        recipe_id: "r1",
        recipe_override: "traditional",
        effective: "traditional",
      };
    }
    if (path.startsWith("/preferences/recipe-view")) {
      const override =
        (view as { recipe_override?: string }).recipe_override ?? null;
      return {
        ...view,
        recipe_id: "r1",
        recipe_override: override,
        effective: override ?? view.format,
      };
    }
    if (path === "/recipes/r1/cook-plan")
      return (
        options.plan ?? {
          scale: "2",
          engineering_inputs: [
            {
              action_id: "a",
              source: "ingredient",
              source_id: "flour",
              resolved_quantity: "120",
            },
          ],
        }
      );
    throw new Error("unexpected " + path);
  });
}

test("a plain recipe renders its prose without a format switch", async () => {
  mockServer();
  const plain = recipe(false);
  plain.document.engineering = null;
  render(
    <RecipeFormat recipe={plain} planTick={0} onUnauthorized={() => {}}>
      <p>Prose</p>
    </RecipeFormat>,
  );
  expect(screen.getByText("Prose")).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Recipe format" })).toBeNull();
});

test("a draft graph keeps prose and explains the repair", async () => {
  mockServer();
  render(
    <RecipeFormat recipe={recipe(false)} planTick={0} onUnauthorized={() => {}}>
      <p>Prose</p>
    </RecipeFormat>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Draft graph");
  expect(
    screen.getByRole("link", { name: /Repair the links/ }),
  ).toHaveAttribute("href", "#engineering-actions");
  expect(screen.getByText("Prose")).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Recipe format" })).toBeNull();
});

test("switching formats changes only presentation and keeps the saved plan scale", async () => {
  mockServer({ view: { version: 0, format: "engineering" } });
  const user = userEvent.setup();
  render(
    <RecipeFormat recipe={recipe()} planTick={0} onUnauthorized={() => {}}>
      <p>Prose</p>
    </RecipeFormat>,
  );
  expect(await screen.findByRole("table")).toBeInTheDocument();
  expect(screen.queryByText("Prose")).toBeNull();
  expect(screen.getByText("Amounts for scale 2.")).toBeInTheDocument();
  expect(screen.getAllByText("100 g flour · 120 g").length).toBeGreaterThan(0);
  await user.click(screen.getByRole("button", { name: "Traditional" }));
  await waitFor(() => expect(screen.getByText("Prose")).toBeInTheDocument());
  expect(screen.queryByRole("table")).toBeNull();
  expect(request).toHaveBeenCalledWith(
    "/preferences/recipe-view",
    "PUT",
    expect.objectContaining({
      version: 0,
      recipe_id: "r1",
      recipe_format: "traditional",
    }),
  );
  expect(request).not.toHaveBeenCalledWith(
    "/recipes/r1/cook-plan",
    "PUT",
    expect.anything(),
  );
});

test("a stale preference write reloads the latest view and says so", async () => {
  mockServer({
    putError: new RequestError(
      "View preferences changed. Reload before saving.",
      409,
    ),
  });
  const user = userEvent.setup();
  render(
    <RecipeFormat recipe={recipe()} planTick={0} onUnauthorized={() => {}}>
      <p>Prose</p>
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await waitFor(() =>
    expect(
      screen.getByText(/Preferences changed elsewhere/),
    ).toBeInTheDocument(),
  );
});

test("a lost response keeps the operation key for an identical retry", async () => {
  mockServer({ putError: new TypeError("network down") });
  const user = userEvent.setup();
  render(
    <RecipeFormat recipe={recipe()} planTick={0} onUnauthorized={() => {}}>
      <p>Prose</p>
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  const retry = await screen.findByRole("button", { name: "Retry save" });
  const firstKey = vi
    .mocked(request)
    .mock.calls.find((c) => c[1] === "PUT")![2] as { operation_id: string };
  await user.click(retry);
  const keys = vi
    .mocked(request)
    .mock.calls.filter((c) => c[1] === "PUT")
    .map((c) => (c[2] as { operation_id: string }).operation_id);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(firstKey.operation_id).toBe(keys[0]);
});

test("a response for a previous recipe cannot overwrite the current view", async () => {
  let resolvePut!: (value: unknown) => void;
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path.startsWith("/preferences/recipe-view") && method === "PUT")
      return new Promise((resolve) => {
        resolvePut = resolve;
      });
    if (path.startsWith("/preferences/recipe-view")) {
      const id = decodeURIComponent(path.split("recipe_id=")[1]);
      return {
        version: 0,
        format: "traditional",
        recipe_id: id,
        recipe_override: null,
        effective: "traditional",
      };
    }
    if (path.endsWith("/cook-plan"))
      return { scale: "1", engineering_inputs: [] };
    throw new Error("unexpected " + path);
  });
  const user = userEvent.setup();
  const first = recipe();
  const second = { ...recipe(), id: "r2", revision_id: "rev2" };
  const { rerender } = render(
    <RecipeFormat recipe={first} planTick={0} onUnauthorized={() => {}}>
      <p>Prose</p>
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  rerender(
    <RecipeFormat recipe={second} planTick={0} onUnauthorized={() => {}}>
      <p>Prose</p>
    </RecipeFormat>,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Traditional" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );
  resolvePut({
    version: 1,
    format: "engineering",
    recipe_id: "r1",
    recipe_override: "engineering",
    effective: "engineering",
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByRole("button", { name: "Traditional" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.queryByRole("table")).toBeNull();
});
