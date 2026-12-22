import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { request, RequestError, type Recipe } from "./api";
import type * as Api from "./api";
import { RecipeFormat, type CookPlanView } from "./RecipeFormat";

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
      ingredients: [{ id: "flour", text: "125 g flour" }],
      steps: [{ id: "mix", text: "Mix flour." }],
      engineering: complete
        ? {
            complete: true,
            totals: [{ ingredient_id: "flour", quantity: "125", unit: "g" }],
            actions: [
              {
                id: "a",
                step_id: "mix",
                label: "Mix",
                prerequisites: [],
                inputs: [
                  {
                    source: "ingredient",
                    source_id: "flour",
                    remainder: true,
                  },
                ],
                outputs: [],
              },
            ],
          }
        : { complete: false, totals: [], actions: [] },
    },
  };
}

const plan = (revision_id = "rev1"): CookPlanView => ({
  revision_id,
  scale: "2",
  engineering_inputs: [
    {
      action_id: "a",
      source: "ingredient",
      source_id: "flour",
      resolved_quantity: "250",
      remainder: true,
    },
  ],
  requirements: [
    {
      line_id: "flour",
      food: "flour",
      display: "250 g",
      included: true,
      scale_factor: "2",
      selection: { choice_id: "c", substitute: null, substitution_factor: "1" },
      choices: [{ id: "c" }],
    },
  ],
});

type Options = {
  view?: { version?: number; format?: string; recipe_override?: string | null };
  plan?: CookPlanView;
  putError?: unknown;
};

function mockServer(options: Options = {}) {
  const view = {
    version: 0,
    format: "traditional",
    recipe_override: null as string | null,
    ...options.view,
  };
  vi.mocked(request).mockImplementation(async (path, method, body) => {
    if (path.startsWith("/preferences/recipe-view") && method === "PUT") {
      if (options.putError) throw options.putError;
      const write = body as {
        format?: string;
        recipe_id?: string;
        recipe_format?: string | null;
      };
      view.version += 1;
      if (write.format) view.format = write.format;
      if (write.recipe_id) view.recipe_override = write.recipe_format ?? null;
    }
    if (path.startsWith("/preferences/recipe-view"))
      return {
        ...view,
        recipe_id: "r1",
        effective: view.recipe_override ?? view.format,
      };
    if (path.startsWith("/preferences/diagram-layout"))
      return {
        recipe_id: "r1",
        version: 0,
        source_revision: null,
        rows: [],
        widths: {},
        labels: {},
      };
    if (path === "/recipes/r1/cook-plan") return options.plan ?? plan();
    throw new Error("unexpected " + path);
  });
}

const prose = (note: (lineId: string) => React.ReactNode) => (
  <p>Prose {note("flour")}</p>
);

function show(props: Partial<Parameters<typeof RecipeFormat>[0]> = {}) {
  return render(
    <RecipeFormat recipe={recipe()} onUnauthorized={() => {}} {...props}>
      {prose}
    </RecipeFormat>,
  );
}

const puts = () => vi.mocked(request).mock.calls.filter((c) => c[1] === "PUT");
const pressed = (name: string) =>
  screen.getByRole("button", { name }).getAttribute("aria-pressed");

test("a plain recipe renders its prose without a format switch", () => {
  mockServer();
  const plain = recipe(false);
  plain.document.engineering = null;
  show({ recipe: plain });
  expect(screen.getByText(/Prose/)).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Recipe format" })).toBeNull();
});

test("a draft graph keeps prose and links to a repair", async () => {
  mockServer();
  const onRepair = vi.fn();
  const user = userEvent.setup();
  show({ recipe: recipe(false), onRepair });
  await user.click(screen.getByRole("link", { name: /Repair the links/ }));
  expect(onRepair).toHaveBeenCalled();
  expect(screen.getByText(/Prose/)).toBeInTheDocument();
});

test("a temporary switch overrides the saved view without writing", async () => {
  mockServer({ view: { recipe_override: "engineering" } });
  const user = userEvent.setup();
  show();
  expect(await screen.findByRole("table")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Traditional" }));
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("this reading only");
  await user.click(screen.getByRole("button", { name: "Engineering" }));
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(puts()).toHaveLength(0);
});

test("both formats show the plan's scaled amount", async () => {
  mockServer();
  const user = userEvent.setup();
  show();
  expect(await screen.findByText("Plan: 250 g flour")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Engineering" }));
  expect(screen.getByRole("rowheader")).toHaveTextContent("250 g flour");
});

test("a plan for an earlier revision is not applied", async () => {
  mockServer({ plan: plan("rev0") });
  show();
  expect(
    await screen.findByText(/plan is for an earlier revision/),
  ).toBeInTheDocument();
  expect(screen.queryByText("Plan: 250 g flour")).toBeNull();
});

test("the open cooking plan's choices show before they are saved", async () => {
  mockServer();
  const preview = plan();
  preview.requirements![0] = {
    ...preview.requirements![0],
    included: false,
  };
  show({ plan: preview });
  expect(await screen.findByText("Plan: Omitted")).toBeInTheDocument();
});

test("explicit saves write one override, default or clear", async () => {
  mockServer();
  const user = userEvent.setup();
  show();
  const engineering = await screen.findByRole("button", {
    name: "Engineering",
  });
  await waitFor(() => expect(engineering).toBeEnabled());
  await user.click(engineering);
  await user.click(
    screen.getByRole("button", { name: "Save for this recipe" }),
  );
  expect(puts()[0][2]).toMatchObject({
    version: 0,
    recipe_id: "r1",
    recipe_format: "engineering",
  });
  await user.click(
    await screen.findByRole("button", { name: "Make this my default" }),
  );
  expect(puts()[1][2]).toMatchObject({ version: 1, format: "engineering" });
  expect(puts()[1][2]).not.toHaveProperty("recipe_id");
  await user.click(
    screen.getByRole("button", { name: "Clear saved view for this recipe" }),
  );
  expect(puts()[2][2]).toMatchObject({ recipe_format: null });
  expect(pressed("Engineering")).toBe("true");
});

test("a disabled save says why", async () => {
  mockServer({ view: { recipe_override: "traditional" } });
  show();
  expect(
    await screen.findByText(/Traditional is already saved for this recipe/),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Traditional is already your default/),
  ).toBeInTheDocument();
});

test("a stale save keeps the reader's current view and says so", async () => {
  mockServer({
    putError: new RequestError("View preferences changed.", 409),
  });
  const user = userEvent.setup();
  show();
  const engineering = await screen.findByRole("button", {
    name: "Engineering",
  });
  await waitFor(() => expect(engineering).toBeEnabled());
  await user.click(engineering);
  await user.click(
    screen.getByRole("button", { name: "Save for this recipe" }),
  );
  expect(
    await screen.findByText(/Preferences changed elsewhere/),
  ).toBeInTheDocument();
  expect(pressed("Engineering")).toBe("true");
});

test("a lost response keeps the operation key for an identical retry", async () => {
  mockServer({ putError: new TypeError("network down") });
  const user = userEvent.setup();
  show();
  const save = await screen.findByRole("button", {
    name: "Make this my default",
  });
  const engineering = screen.getByRole("button", { name: "Engineering" });
  await waitFor(() => expect(engineering).toBeEnabled());
  await user.click(engineering);
  await user.click(save);
  await user.click(await screen.findByRole("button", { name: "Retry save" }));
  const keys = puts().map(
    (c) => (c[2] as { operation_id: string }).operation_id,
  );
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

test("a late response for a previous recipe is dropped", async () => {
  let resolvePut!: (value: unknown) => void;
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path.startsWith("/preferences/recipe-view") && method === "PUT")
      return new Promise((resolve) => {
        resolvePut = resolve;
      });
    if (path.startsWith("/preferences/recipe-view"))
      return {
        version: 0,
        format: "traditional",
        recipe_override: null,
        effective: "traditional",
      };
    if (path.endsWith("/cook-plan")) return plan();
    throw new Error("unexpected " + path);
  });
  const user = userEvent.setup();
  const { rerender } = show();
  const engineering = await screen.findByRole("button", {
    name: "Engineering",
  });
  await waitFor(() => expect(engineering).toBeEnabled());
  await user.click(engineering);
  await user.click(
    screen.getByRole("button", { name: "Save for this recipe" }),
  );
  rerender(
    <RecipeFormat
      recipe={{ ...recipe(), id: "r2", revision_id: "rev2" }}
      onUnauthorized={() => {}}
    >
      {prose}
    </RecipeFormat>,
  );
  await waitFor(() => expect(pressed("Traditional")).toBe("true"));
  resolvePut({
    version: 1,
    format: "engineering",
    recipe_override: "engineering",
    effective: "engineering",
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(pressed("Traditional")).toBe("true");
  expect(screen.queryByRole("table")).toBeNull();
});

test("a scaled total shows in prose when the line has no interpretation", async () => {
  mockServer({ plan: { ...plan(), requirements: [] } });
  show();
  expect(await screen.findByText("Plan: 250 g")).toBeInTheDocument();
});

test("a late failure from a signed-out session is ignored", async () => {
  sessionStorage.setItem("platform-token", "first");
  let reject!: (error: unknown) => void;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/preferences/recipe-view"))
      return new Promise((_, fail) => {
        reject = fail;
      });
    return plan();
  });
  const onUnauthorized = vi.fn();
  show({ onUnauthorized });
  sessionStorage.setItem("platform-token", "second");
  reject(new RequestError("Sign in required", 401));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onUnauthorized).not.toHaveBeenCalled();
  sessionStorage.clear();
});

test.each([
  { scale: "2", quantity: "125", note: "125 g" },
  { scale: "1", quantity: "375", note: "375 g" },
])(
  "uninterpreted lines display the resolved allocation at scale $scale",
  async ({ scale, quantity, note }) => {
    const resolved = plan();
    resolved.requirements = [];
    resolved.scale = scale;
    resolved.engineering_inputs![0].resolved_quantity = quantity;
    mockServer({ plan: resolved });
    show();
    expect(await screen.findByText("Plan: " + note)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Engineering" }));
    expect(screen.getByRole("rowheader")).toHaveTextContent("Plan: " + note);
  },
);

test("the reader's selection stays intact until a conflicting save has refreshed", async () => {
  let rejectPut!: (error: unknown) => void;
  let resolveRefresh!: (value: unknown) => void;
  let reads = 0;
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path.startsWith("/preferences/recipe-view") && method === "PUT")
      return new Promise((_, reject) => {
        rejectPut = reject;
      });
    if (path.startsWith("/preferences/recipe-view"))
      return ++reads === 1
        ? {
            version: 0,
            format: "traditional",
            recipe_override: null,
            effective: "traditional",
          }
        : new Promise((resolve) => {
            resolveRefresh = resolve;
          });
    return plan();
  });
  const user = userEvent.setup();
  show();
  const engineering = screen.getByRole("button", { name: "Engineering" });
  await waitFor(() => expect(engineering).toBeEnabled());
  await user.click(engineering);
  const save = screen.getByRole("button", { name: "Save for this recipe" });
  await user.click(save);
  expect(screen.getByRole("button", { name: "Traditional" })).toBeDisabled();
  rejectPut(new RequestError("View preferences changed.", 409));
  await screen.findByText(/Preferences changed elsewhere/);
  expect(save).toBeDisabled();
  resolveRefresh({
    version: 1,
    format: "traditional",
    recipe_override: null,
    effective: "traditional",
  });
  await waitFor(() => expect(save).toBeEnabled());
  expect(pressed("Engineering")).toBe("true");
});

test("both reader formats retain the plan's estimated amount cue", async () => {
  const estimated = plan();
  estimated.requirements![0] = {
    ...estimated.requirements![0],
    estimated: true,
  };
  mockServer({ plan: estimated });
  show();
  expect(
    await screen.findByText("Plan: Approximately 250 g flour"),
  ).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Engineering" }));
  expect(screen.getByRole("rowheader")).toHaveTextContent(
    "Plan: Approximately 250 g flour",
  );
});

function carbonaraRecipe(): Recipe {
  return {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Carbonara",
      ingredient_groups: [
        { id: "pasta", title: "Pasta" },
        { id: "sauce", title: "Sauce" },
        { id: "topping", title: "Topping" },
      ],
      ingredients: [
        { id: "pancetta", text: "100 g pancetta", group: "pasta" },
        { id: "spaghetti", text: "200 g spaghetti", group: "pasta" },
        { id: "yolks", text: "80 g egg yolks", group: "sauce" },
        { id: "parm1", text: "50 g parmesan", group: "sauce" },
        { id: "parm2", text: "50 g parmesan", group: "topping" },
      ],
      steps: [
        { id: "s-crisp", text: "Crisp the pancetta. Reserve the fat [B]." },
        { id: "s-boil", text: "Boil the spaghetti. Reserve pasta water [A]." },
        { id: "s-toss", text: "Toss the spaghetti with the pancetta and [B]." },
        { id: "s-whisk", text: "Whisk the yolks and parmesan." },
        { id: "s-emulsify", text: "Emulsify with [A]." },
        { id: "s-bake", text: "Bake the remaining parmesan." },
        { id: "s-serve", text: "Serve at once." },
      ],
      engineering: {
        complete: true,
        totals: [
          { ingredient_id: "pancetta", quantity: "100", unit: "g" },
          { ingredient_id: "spaghetti", quantity: "200", unit: "g" },
          { ingredient_id: "yolks", quantity: "80", unit: "g" },
          { ingredient_id: "parm1", quantity: "50", unit: "g" },
          { ingredient_id: "parm2", quantity: "50", unit: "g" },
        ],
        actions: [
          {
            id: "crisp",
            step_id: "s-crisp",
            label: "Crisp pancetta",
            prerequisites: [],
            inputs: [
              { source: "ingredient", source_id: "pancetta", quantity: "100" },
            ],
            outputs: [
              { id: "bits", label: "Crisped pancetta" },
              {
                id: "fat",
                label: "Pancetta fat",
                quantity: "30",
                unit: "g",
                reference: "B",
              },
            ],
          },
          {
            id: "boil",
            step_id: "s-boil",
            label: "Boil spaghetti",
            prerequisites: [],
            inputs: [
              { source: "ingredient", source_id: "spaghetti", quantity: "200" },
            ],
            outputs: [
              { id: "drained", label: "Drained spaghetti" },
              {
                id: "water",
                label: "Pasta water",
                quantity: "150",
                unit: "ml",
                reference: "A",
              },
            ],
          },
          {
            id: "toss",
            step_id: "s-toss",
            label: "Toss spaghetti",
            prerequisites: [],
            inputs: [
              { source: "output", source_id: "drained" },
              { source: "output", source_id: "bits" },
              {
                source: "output",
                source_id: "fat",
                quantity: "30",
                reference: "B",
              },
            ],
            outputs: [{ id: "toss-out", label: "Tossed spaghetti" }],
          },
          {
            id: "whisk",
            step_id: "s-whisk",
            label: "Whisk sauce",
            prerequisites: [],
            inputs: [
              { source: "ingredient", source_id: "yolks", quantity: "80" },
              { source: "ingredient", source_id: "parm1", quantity: "50" },
            ],
            outputs: [{ id: "sauce", label: "Sauce" }],
          },
          {
            id: "emulsify",
            step_id: "s-emulsify",
            label: "Emulsify sauce",
            prerequisites: [],
            inputs: [
              { source: "output", source_id: "toss-out" },
              { source: "output", source_id: "sauce" },
              {
                source: "output",
                source_id: "water",
                quantity: "150",
                reference: "A",
              },
            ],
            outputs: [],
          },
          {
            id: "bake",
            step_id: "s-bake",
            label: "Bake crisps",
            prerequisites: ["whisk"],
            inputs: [
              { source: "ingredient", source_id: "parm2", quantity: "50" },
            ],
            outputs: [],
          },
        ],
      },
    },
  };
}

const carbonaraPlan = (revision_id = "rev1"): CookPlanView => ({
  revision_id,
  scale: "2",
  engineering_inputs: [
    {
      action_id: "boil",
      source: "ingredient",
      source_id: "spaghetti",
      resolved_quantity: "400",
    },
    {
      action_id: "emulsify",
      source: "output",
      source_id: "water",
      resolved_quantity: "300",
    },
  ],
  requirements: [],
});

test("layout switch shows vertical stages and retains the trace", async () => {
  mockServer({ plan: carbonaraPlan() });
  const user = userEvent.setup();
  show({ recipe: carbonaraRecipe() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  expect(await screen.findByRole("table")).toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" }),
  );
  expect(screen.getByText(/Tracing 50 g parmesan/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^Vertical$/ }));
  expect(screen.queryByRole("table")).toBeNull();
  expect(
    screen.getByRole("region", { name: "Vertical stages" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: /^Whisk sauce/ }).closest("article"),
  ).toHaveTextContent("In trace");
  expect(screen.getByRole("button", { name: /^Vertical$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await user.click(screen.getByRole("button", { name: /^Table$/ }));
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: /^Whisk sauce/ }).closest("article"),
  ).toHaveTextContent("In trace");
});

test("collapsing a group keeps every action visible and Escape clears the trace", async () => {
  mockServer({ plan: carbonaraPlan() });
  const user = userEvent.setup();
  show({ recipe: carbonaraRecipe() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(
    screen.getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" }),
  );
  expect(screen.getByText(/Tracing 50 g parmesan/)).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByText(/Tracing 50 g parmesan/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Sauce (2)" }));
  expect(screen.getByRole("button", { name: "Sauce (2)" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getAllByRole("rowheader")).toHaveLength(4);
  for (const label of [
    "Crisp pancetta",
    "Boil spaghetti",
    "Toss spaghetti",
    "Whisk sauce",
    "Emulsify sauce",
    "Bake crisps",
  ]) {
    expect(
      screen.getByRole("heading", { name: new RegExp("^" + label) }),
    ).toBeInTheDocument();
  }
});

test("a stale plan leaves the reserve as written at both ends", async () => {
  mockServer({ plan: carbonaraPlan("rev0") });
  const user = userEvent.setup();
  show({ recipe: carbonaraRecipe() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  expect(
    await screen.findByText(/plan is for an earlier revision/),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: /^Boil spaghetti/ }).closest("article"),
  ).toHaveTextContent("Pasta water · 150 ml");
  expect(
    screen.getByRole("heading", { name: /^Emulsify sauce/ }).closest("article"),
  ).toHaveTextContent("Pasta water from Boil spaghetti · 150 ml");
});

test("switching formats retains the trace and layout", async () => {
  mockServer({ plan: carbonaraPlan() });
  const user = userEvent.setup();
  show({ recipe: carbonaraRecipe() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(screen.getByRole("button", { name: /^Vertical$/ }));
  await user.click(
    screen.getByRole("button", {
      name: "Trace 50 g parmesan (ingredient 4) from Whisk sauce",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Traditional" }));
  await user.click(screen.getByRole("button", { name: "Engineering" }));
  expect(
    screen.getByRole("region", { name: "Vertical stages" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: /^Whisk sauce/ }).closest("article"),
  ).toHaveTextContent("In trace");
});

test("rests and waits survive switching layouts", async () => {
  const restRecipe: Recipe = {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Pancakes",
      ingredients: [
        { id: "milk", text: "200 ml milk" },
        { id: "flour", text: "125 g flour" },
        { id: "butter", text: "50 g butter" },
      ],
      steps: [
        { id: "s-whisk", text: "Whisk the milk." },
        { id: "s-sift", text: "Sift the flour." },
        { id: "s-combine", text: "Combine both." },
        { id: "s-rest", text: "Rest batter 5 minutes." },
        { id: "s-fry", text: "Fry in the pan." },
      ],
      engineering: {
        complete: true,
        totals: [
          { ingredient_id: "milk", quantity: "200", unit: "ml" },
          { ingredient_id: "flour", quantity: "125", unit: "g" },
          { ingredient_id: "butter", quantity: "50", unit: "g" },
        ],
        actions: [
          {
            id: "whisk",
            step_id: "s-whisk",
            label: "Whisk milk",
            prerequisites: [],
            inputs: [
              { source: "ingredient", source_id: "milk", remainder: true },
            ],
            outputs: [{ id: "wet", label: "Wet" }],
          },
          {
            id: "sift",
            step_id: "s-sift",
            label: "Sift flour",
            prerequisites: [],
            inputs: [
              { source: "ingredient", source_id: "flour", remainder: true },
            ],
            outputs: [{ id: "dry", label: "Dry" }],
          },
          {
            id: "combine",
            step_id: "s-combine",
            label: "Combine",
            prerequisites: [],
            inputs: [
              { source: "output", source_id: "wet" },
              { source: "output", source_id: "dry" },
            ],
            outputs: [{ id: "batter", label: "Batter" }],
          },
          {
            id: "rest",
            step_id: "s-rest",
            label: "Rest batter",
            prerequisites: [],
            passive_minutes: "5",
            inputs: [{ source: "output", source_id: "batter" }],
            outputs: [{ id: "rested", label: "Rested batter" }],
          },
          {
            id: "fry",
            step_id: "s-fry",
            label: "Fry",
            prerequisites: [],
            inputs: [
              { source: "output", source_id: "rested" },
              { source: "ingredient", source_id: "butter" },
            ],
            outputs: [],
          },
        ],
      },
    },
  };
  mockServer({
    plan: {
      revision_id: "rev1",
      scale: "1",
      engineering_inputs: [],
      requirements: [],
    },
  });
  const user = userEvent.setup();
  show({ recipe: restRecipe });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  const table = await screen.findByRole("table");
  expect(table).toHaveTextContent("Rest batter 5 minutes.");
  expect(table.querySelectorAll(".engineering-idle")).toHaveLength(3);
  await user.click(screen.getByRole("button", { name: /^Vertical$/ }));
  expect(
    screen.getByRole("region", { name: "Vertical stages" }),
  ).toHaveTextContent("Rest batter 5 minutes.");
  await user.click(screen.getByRole("button", { name: /^Table$/ }));
  expect(await screen.findByRole("table")).toHaveTextContent(
    "Rest batter 5 minutes.",
  );
});

test("format switch retains a collapsed group", async () => {
  mockServer({ plan: carbonaraPlan() });
  const user = userEvent.setup();
  show({ recipe: carbonaraRecipe() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(screen.getByRole("button", { name: "Sauce (2)" }));
  expect(screen.getByRole("button", { name: "Sauce (2)" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await user.click(screen.getByRole("button", { name: "Traditional" }));
  await user.click(screen.getByRole("button", { name: "Engineering" }));
  expect(screen.getByRole("button", { name: "Sauce (2)" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("remounting resets trace, layout and collapsed groups", async () => {
  mockServer({ plan: carbonaraPlan() });
  const user = userEvent.setup();
  const first = show({ recipe: carbonaraRecipe() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(screen.getByRole("button", { name: /^Vertical$/ }));
  await user.click(
    screen.getByRole("button", {
      name: "Trace 50 g parmesan (ingredient 4) from Whisk sauce",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Sauce (2)" }));
  expect(screen.getByText(/Tracing 50 g parmesan/)).toBeInTheDocument();
  first.unmount();
  show({ recipe: carbonaraRecipe() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  expect(screen.getByRole("table")).toBeInTheDocument();
  expect(screen.queryByText(/Tracing/)).toBeNull();
  expect(screen.getByRole("button", { name: "Sauce (2)" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("opening a different recipe starts with no trace and every group expanded", async () => {
  mockServer({ plan: carbonaraPlan() });
  const user = userEvent.setup();
  const { rerender } = render(
    <RecipeFormat recipe={carbonaraRecipe()} onUnauthorized={() => {}}>
      {prose}
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(
    screen.getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" }),
  );
  await user.click(screen.getByRole("button", { name: "Sauce (2)" }));
  expect(screen.getByText(/Tracing 50 g parmesan/)).toBeInTheDocument();
  const other = carbonaraRecipe();
  other.id = "r2";
  rerender(
    <RecipeFormat recipe={other} onUnauthorized={() => {}}>
      {prose}
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  expect(screen.queryByText(/Tracing/)).toBeNull();
  expect(screen.getByRole("button", { name: "Sauce (2)" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

function convertibleRecipe(revision_id = "rev1"): Recipe {
  const r = recipe();
  r.revision_id = revision_id;
  r.document.ingredients[0] = {
    id: "flour",
    text: "125 g flour",
    interpretation: {
      requirements: [
        {
          id: "req1",
          optional: false,
          divided: false,
          choices: [
            {
              id: "c",
              food: "Flour",
              amount: {
                kind: "measured",
                value: "125",
                min: null,
                max: null,
                unit: "g",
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
  return r;
}

const measurementResult = {
  convention: "metric",
  basis: "consumption",
  lines: {
    flour: [
      {
        id: "c",
        food: "Flour",
        text: "125 g",
        units: ["g"],
        estimated: false,
        requirement_id: "req1",
      },
    ],
  },
};

function mockWithMeasurements() {
  mockServer();
  const impl = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, method, body) => {
    if (path === "/recipes/r1/measurements") return measurementResult;
    return impl(path, method, body);
  });
}

test("a second Escape after closing quantity details clears the trace", async () => {
  sessionStorage.setItem("platform-token", "alice");
  mockWithMeasurements();
  const user = userEvent.setup();
  show({ recipe: convertibleRecipe(), onRecipeRefresh: vi.fn() });
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(
    screen.getByRole("button", { name: "Trace 125 g flour (ingredient 1)" }),
  );
  expect(screen.getByText(/Tracing 125 g flour/)).toBeInTheDocument();
  const convert = screen.getByRole("button", {
    name: "Convert quantity for 125 g flour (ingredient 1)",
  });
  await user.click(convert);
  expect(await screen.findByText("Flour · 125 g")).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(convert).toHaveFocus());
  expect(screen.getByText(/Tracing 125 g flour/)).toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByText(/Tracing 125 g flour/)).toBeNull(),
  );
});

test("a late conversion from a previous revision does not appear in the new one", async () => {
  sessionStorage.setItem("platform-token", "alice");
  mockServer();
  let resolveConversion!: (value: unknown) => void;
  const base = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, method, body) => {
    if (path === "/recipes/r1/measurements")
      return new Promise((resolve) => {
        resolveConversion = resolve;
      });
    return base(path, method, body);
  });
  const user = userEvent.setup();
  const { rerender } = render(
    <RecipeFormat
      recipe={convertibleRecipe("rev1")}
      onUnauthorized={() => {}}
      onRecipeRefresh={vi.fn()}
    >
      {prose}
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(
    screen.getByRole("button", {
      name: "Convert quantity for 125 g flour (ingredient 1)",
    }),
  );
  rerender(
    <RecipeFormat
      recipe={convertibleRecipe("rev2")}
      onUnauthorized={() => {}}
      onRecipeRefresh={vi.fn()}
    >
      {prose}
    </RecipeFormat>,
  );
  resolveConversion(measurementResult);
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.queryByText("Flour · 125 g")).toBeNull();
});

test("opening a different recipe returns layout to Auto", async () => {
  mockServer({ plan: carbonaraPlan() });
  const user = userEvent.setup();
  const { rerender } = render(
    <RecipeFormat recipe={carbonaraRecipe()} onUnauthorized={() => {}}>
      {prose}
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  await user.click(screen.getByRole("button", { name: /^Vertical$/ }));
  expect(
    screen.getByRole("region", { name: "Vertical stages" }),
  ).toBeInTheDocument();
  const other = carbonaraRecipe();
  other.id = "r2";
  rerender(
    <RecipeFormat recipe={other} onUnauthorized={() => {}}>
      {prose}
    </RecipeFormat>,
  );
  await user.click(await screen.findByRole("button", { name: "Engineering" }));
  expect(screen.getByRole("button", { name: /^Auto$/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("table")).toBeInTheDocument();
});

const printEvent = (name: "beforeprint" | "afterprint") =>
  act(() => void window.dispatchEvent(new Event(name)));
const sheet = () => document.querySelector<HTMLElement>("[data-print-sheet]");
const printButton = () => screen.getByRole("button", { name: "Print" });

function grouped(): Recipe {
  const r = recipe();
  r.document.ingredient_groups = [{ id: "dry", title: "Dry" }];
  r.document.ingredients[0].group = "dry";
  return r;
}

test("printing the other format and cancelling keeps format, layout, trace and collapse", async () => {
  mockServer({ view: { format: "engineering" } });
  const user = userEvent.setup();
  show({ recipe: grouped() });
  const group = await screen.findByRole("button", { name: "Dry (1)" });
  await user.click(screen.getByRole("button", { name: "Table" }));
  await user.click(screen.getByRole("button", { name: /^Trace 125 g flour/ }));
  await user.click(group);
  await waitFor(() => expect(printButton()).toBeEnabled());
  await user.selectOptions(
    screen.getByLabelText("Print format"),
    "traditional",
  );
  printEvent("beforeprint");
  expect(within(sheet()!).queryByRole("table")).toBeNull();
  printEvent("afterprint");
  expect(sheet()).toBeNull();
  expect(pressed("Engineering")).toBe("true");
  expect(pressed("Table")).toBe("true");
  expect(screen.getByRole("button", { name: "Dry (1)" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getByRole("status", { name: "" })).toHaveTextContent(
    "Tracing 125 g flour",
  );
  expect(screen.getByText("Amounts for scale 2.")).toBeInTheDocument();
  expect(puts()).toEqual([]);
  expect(
    vi.mocked(request).mock.calls.filter((c) => c[1] && c[1] !== "GET"),
  ).toEqual([]);
});

test("print expands collapsed groups and leaves out the trace highlight", async () => {
  mockServer({ view: { format: "engineering" } });
  const user = userEvent.setup();
  show({ recipe: grouped() });
  await user.click(await screen.findByRole("button", { name: "Table" }));
  await user.click(screen.getByRole("button", { name: /^Trace 125 g flour/ }));
  await user.click(screen.getByRole("button", { name: "Dry (1)" }));
  await waitFor(() => expect(printButton()).toBeEnabled());
  printEvent("beforeprint");
  expect(sheet()).toHaveTextContent("125 g flour");
  expect(sheet()).not.toHaveTextContent("Collapsed");
  expect(
    sheet()!.querySelector(".in-trace, [data-traced], [aria-pressed]"),
  ).toBeNull();
});

test("a plan that cannot load is explained on the sheet", async () => {
  mockServer();
  const served = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, ...rest) => {
    if (path.endsWith("/cook-plan")) throw new Error("offline");
    return served(path, ...rest);
  });
  const plain = recipe();
  plain.document.engineering = null;
  show({ recipe: plain });
  await waitFor(() => expect(printButton()).toBeEnabled());
  printEvent("beforeprint");
  expect(sheet()).toHaveTextContent("plan is not applied");
});

test("a plain recipe explains why engineering print is unavailable", async () => {
  mockServer();
  const plain = recipe();
  plain.document.engineering = null;
  show({ recipe: plain });
  expect(screen.getByRole("option", { name: "Engineering" })).toBeDisabled();
  expect(
    screen.getByText(/needs a complete engineering graph/),
  ).toBeInTheDocument();
  await waitFor(() => expect(printButton()).toBeEnabled());
});

test("a late plan for an earlier revision never reaches the printed sheet", async () => {
  mockServer();
  const served = vi.mocked(request).getMockImplementation()!;
  let late!: (value: CookPlanView) => void;
  let calls = 0;
  vi.mocked(request).mockImplementation(async (path, ...rest) => {
    if (!path.endsWith("/cook-plan")) return served(path, ...rest);
    if (calls++ === 0) return new Promise((resolve) => (late = resolve));
    return { revision_id: "rev2", scale: "1", requirements: [] };
  });
  const { rerender } = show();
  rerender(
    <RecipeFormat
      recipe={{ ...recipe(), revision_id: "rev2" }}
      onUnauthorized={() => {}}
    >
      {prose}
    </RecipeFormat>,
  );
  await waitFor(() => expect(printButton()).toBeEnabled());
  await act(async () => late(plan("rev2")));
  printEvent("beforeprint");
  expect(sheet()).not.toHaveTextContent("250");
});

test("a late plan for another account never reaches the printed sheet", async () => {
  sessionStorage.setItem("platform-token", "alice");
  mockServer();
  const served = vi.mocked(request).getMockImplementation()!;
  let late!: (value: CookPlanView) => void;
  vi.mocked(request).mockImplementation(async (path, ...rest) =>
    path.endsWith("/cook-plan")
      ? new Promise((resolve) => (late = resolve))
      : served(path, ...rest),
  );
  show();
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => late(plan()));
  printEvent("beforeprint");
  expect(sheet()).not.toHaveTextContent("250");
  sessionStorage.clear();
});
