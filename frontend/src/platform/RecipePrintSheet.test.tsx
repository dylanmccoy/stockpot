import { act, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { request, type Recipe } from "./api";
import type * as Api from "./api";
import { RecipeFormat, type CookPlanView } from "./RecipeFormat";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  request: vi.fn(),
}));
beforeEach(() => {
  vi.resetAllMocks();
});

const noPlan: CookPlanView = {
  revision_id: "rev1",
  scale: "1",
  requirements: [],
};
const scaledTwice: CookPlanView = {
  revision_id: "rev1",
  scale: "2",
  engineering_inputs: [],
  requirements: [],
};

function mockServer(format: string, plan: CookPlanView = noPlan) {
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.startsWith("/preferences/recipe-view"))
      return { version: 0, format, effective: format };
    if (path.endsWith("/cook-plan")) return plan;
    throw new Error("unexpected " + path);
  });
}

function requirement(
  line_id: string,
  food: string,
  display: string,
  extra = {},
) {
  return {
    line_id,
    food,
    display,
    included: true,
    scale_factor: "2",
    selection: { choice_id: "c", substitute: null, substitution_factor: "1" },
    choices: [{ id: "c" }],
    ...extra,
  };
}

function plain(): Recipe {
  return {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Plain pancakes",
      ingredients: [
        { id: "flour", text: "125 g flour" },
        { id: "parsley", text: "5 g parsley", optional: true },
        { id: "secret", text: "a knob of butter", unresolved: true },
      ],
      steps: [
        { id: "mix", text: "Mix the flour." },
        { id: "serve", text: "Serve at once." },
      ],
    },
  };
}

function carbonara(): Recipe {
  const act = (id: string, label: string, step_id: string, extra: object) => ({
    id,
    step_id,
    label,
    prerequisites: [],
    inputs: [],
    outputs: [],
    ...extra,
  });
  return {
    id: "r1",
    revision_id: "rev1",
    number: 3,
    document: {
      version: 1,
      title: "Carbonara",
      ingredient_groups: [{ id: "sauce", title: "Sauce" }],
      ingredients: [
        { id: "spaghetti", text: "200 g spaghetti" },
        { id: "yolks", text: "80 g egg yolks", group: "sauce" },
        { id: "pepper", text: "black pepper", group: "sauce" },
      ],
      steps: [
        { id: "boil", text: "Boil the spaghetti. Reserve pasta water [A]." },
        { id: "whisk", text: "Whisk the yolks." },
        { id: "emulsify", text: "Emulsify with [A]." },
        { id: "serve", text: "Serve at once." },
      ],
      engineering: {
        complete: true,
        totals: [
          { ingredient_id: "spaghetti", quantity: "200", unit: "g" },
          { ingredient_id: "yolks", quantity: "80", unit: "g" },
        ],
        actions: [
          act("a-boil", "Boil pasta", "boil", {
            inputs: [
              { source: "ingredient", source_id: "spaghetti", remainder: true },
            ],
            outputs: [
              { id: "noodles", label: "Spaghetti" },
              {
                id: "water",
                label: "Pasta water",
                quantity: "150",
                unit: "ml",
                reference: "A",
              },
            ],
          }),
          act("a-whisk", "Whisk yolks", "whisk", {
            inputs: [
              { source: "ingredient", source_id: "yolks", remainder: true },
              { source: "ingredient", source_id: "pepper" },
            ],
            outputs: [{ id: "custard", label: "Custard" }],
          }),
          act("a-emulsify", "Emulsify", "emulsify", {
            passive_minutes: "2",
            inputs: [
              { source: "output", source_id: "noodles" },
              { source: "output", source_id: "custard" },
              { source: "output", source_id: "water" },
            ],
          }),
        ],
      },
    },
  };
}

/** Render the recipe page's format area and print it the way the browser does. */
async function printed(recipe: Recipe, plan?: CookPlanView) {
  const view = render(
    <RecipeFormat recipe={recipe} plan={plan} onUnauthorized={() => {}}>
      {() => <p>Prose</p>}
    </RecipeFormat>,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Print" })).toBeEnabled(),
  );
  if (recipe.document.engineering?.complete)
    await screen.findByText(/Your default/);
  act(() => void window.dispatchEvent(new Event("beforeprint")));
  const sheet = document.querySelector<HTMLElement>("[data-print-sheet]")!;
  return { sheet, view };
}

test("a plain recipe prints its title, every line and the last step", async () => {
  mockServer("traditional");
  const { sheet } = await printed(plain());
  expect(within(sheet).getByRole("heading", { level: 1 })).toHaveTextContent(
    "Plain pancakes",
  );
  expect(sheet).toHaveTextContent("125 g flour");
  expect(sheet).toHaveTextContent("Serve at once.");
  expect(sheet).toHaveTextContent("unresolved — excluded from calculations");
  expect(
    sheet.querySelectorAll("button, input, select, a, summary"),
  ).toHaveLength(0);
});

test("a plain recipe prints the 2× amount, a substitute and no planned amount when omitted", async () => {
  mockServer("traditional", {
    revision_id: "rev1",
    scale: "2",
    requirements: [
      requirement("flour", "oat flour", "250 g", {
        selection: {
          choice_id: "c",
          substitute: "oat flour",
          substitution_factor: "1",
        },
      }),
      requirement("parsley", "parsley", "10 g", { included: false }),
    ],
  });
  const { sheet } = await printed(plain());
  expect(sheet).toHaveTextContent("Plan: 250 g oat flour (substitute)");
  expect(sheet).toHaveTextContent("Plan: Omitted");
  expect(sheet).not.toHaveTextContent("10 g");
  expect(within(sheet).getByText("5 g parsley")).toHaveAttribute(
    "data-omitted",
    "true",
  );
});

test("a previewed plan prints over the saved one", async () => {
  mockServer("traditional");
  const { sheet } = await printed(plain(), {
    revision_id: "rev1",
    scale: "2",
    requirements: [requirement("flour", "flour", "250 g")],
  });
  expect(sheet).toHaveTextContent("Plan: 250 g flour");
});

test("a plan for an earlier revision is not applied and the sheet says so", async () => {
  mockServer("traditional", {
    revision_id: "old",
    scale: "2",
    requirements: [requirement("flour", "flour", "250 g")],
  });
  const { sheet } = await printed(plain());
  expect(sheet).not.toHaveTextContent("250 g");
  expect(sheet).toHaveTextContent("saved plan is for an earlier revision");
});

test("engineering print keeps stage labels, both [A] ends at 300 ml and every step", async () => {
  mockServer("engineering", scaledTwice);
  const { sheet } = await printed(carbonara());
  expect(
    within(sheet).getByRole("columnheader", { name: "Stage 1" }),
  ).toBeInTheDocument();
  expect(
    within(sheet).getByRole("columnheader", { name: "Stage 2" }),
  ).toBeInTheDocument();
  expect(sheet).toHaveTextContent("Pasta water · 300 ml[A] to Emulsify");
  expect(sheet).toHaveTextContent(
    "Pasta water from Boil pasta · 300 ml[A] from Boil pasta",
  );
  expect(sheet).toHaveTextContent("Serve at once.");
  expect(sheet).toHaveTextContent("80 g egg yolks");
  expect(sheet).toHaveTextContent("Amount unresolved · Whisk yolks");
  expect(sheet).not.toHaveTextContent("amount unknown");
  expect(sheet).toHaveTextContent("Wait 2 min");
  expect(
    sheet.querySelectorAll("button, input, select, a, summary"),
  ).toHaveLength(0);
  expect(sheet).toHaveAttribute("data-orientation", "portrait");
});

test("traditional print of a graph lists the reference at its source and use steps", async () => {
  mockServer("traditional", scaledTwice);
  const { sheet } = await printed(carbonara());
  expect(
    within(sheet)
      .getByText(/Boil the spaghetti/)
      .closest("li"),
  ).toHaveTextContent("[A] Pasta water · 300 ml to Emulsify");
  expect(
    within(sheet)
      .getByText(/Emulsify with/)
      .closest("li"),
  ).toHaveTextContent("[A] Pasta water · 300 ml from Boil pasta");
  expect(sheet).toHaveTextContent("Amount unresolved · Whisk yolks");
});

test("a draft graph prints all prose with the unresolved label", async () => {
  mockServer("engineering");
  const draft = carbonara();
  draft.document.engineering!.complete = false;
  const { sheet } = await printed(draft);
  expect(sheet).toHaveTextContent("Serve at once.");
  expect(sheet).toHaveTextContent("Amount unresolved · Whisk yolks");
  expect(within(sheet).queryByRole("table")).toBeNull();
});

test("a wide graph splits into parts that repeat ingredient labels, in landscape", async () => {
  mockServer("engineering");
  const recipe = carbonara();
  const graph = recipe.document.engineering!;
  for (let n = 1; n <= 3; n++)
    graph.actions.push({
      ...graph.actions[2],
      id: "more" + n,
      label: "Finish " + n,
      inputs: [],
      prerequisites: [n === 1 ? "a-emulsify" : "more" + (n - 1)],
      outputs: [],
    });
  const { sheet } = await printed(recipe);
  const tables = within(sheet).getAllByRole("table");
  expect(tables).toHaveLength(2);
  for (const table of tables)
    expect(table).toHaveTextContent("200 g spaghetti");
  expect(
    within(tables[1]).getByRole("columnheader", { name: "Stage 5" }),
  ).toBeInTheDocument();
  expect(sheet).toHaveAttribute("data-orientation", "landscape");
});

test("a linked use prints its scaled amount", async () => {
  mockServer("traditional", scaledTwice);
  const recipe = plain();
  recipe.document.components = [
    { id: "u", label: "Ragù · sauce", amount: "400", unit: "g" },
  ];
  const { sheet } = await printed(recipe);
  expect(sheet).toHaveTextContent("800 g · Ragù · sauce");
});

test("engineering print names an omission, a rest and a linked use without color", async () => {
  mockServer("engineering", {
    ...scaledTwice,
    requirements: [
      requirement("pepper", "pepper", "pepper", { included: false }),
    ],
    engineering_inputs: [
      {
        action_id: "a-whisk",
        source: "ingredient",
        source_id: "pepper",
        resolved_quantity: null,
        omitted: true,
      },
    ],
  });
  const recipe = carbonara();
  recipe.document.engineering!.actions[1].passive_minutes = "5";
  recipe.document.engineering!.actions[1].label = "Rest custard";
  recipe.document.engineering!.actions[1].cue =
    "Rest the custard for 5 minutes.";
  recipe.document.components = [
    { id: "u", label: "Ragù · sauce", amount: "400", unit: "g" },
  ];
  const { sheet } = await printed(recipe);
  expect(sheet).toHaveTextContent("Plan: Omitted");
  expect(sheet).toHaveTextContent("omitted · Rest custard");
  expect(sheet).toHaveTextContent("Rest 5 min");
  expect(
    within(sheet).getByText("black pepper").closest("[data-omitted]"),
  ).not.toBeNull();
  expect(sheet).toHaveTextContent("800 g · Ragù · sauce");
});

test("the sheet is gone when printing ends", async () => {
  mockServer("traditional");
  await printed(plain());
  act(() => void window.dispatchEvent(new Event("afterprint")));
  expect(document.querySelector("[data-print-sheet]")).toBeNull();
});
