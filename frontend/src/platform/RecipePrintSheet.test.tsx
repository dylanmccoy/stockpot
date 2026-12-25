import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { type Recipe } from "./api";
import { alice, pancakes } from "./placements.fixture";
import { renderPanel, scripted } from "./fakeServer";
import type { CookPlanView } from "./recipe/planView";
import { pageReply, recipePage } from "./recipePage.fixture";

const request = scripted();
beforeEach(() => {});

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

function mockServer(
  format: string,
  plan: CookPlanView = noPlan,
  layout: { rows: string[]; widths: Record<string, number> } = {
    rows: [],
    widths: {},
  },
) {
  request.mockImplementation(async (path, _, body) => {
    if (path.startsWith("/preferences/diagram-layout"))
      return {
        recipe_id: "r1",
        version: 1,
        source_revision: "rev1",
        labels: {},
        ...layout,
      };
    if (path.startsWith("/preferences/recipe-view"))
      return { version: 0, format, effective: format };
    if (path.endsWith("/cooking-plan")) return plan;
    return pageReply(path, body);
  });
}

function requirement(
  ingredient_id: string,
  food: string,
  display: string,
  extra = {},
) {
  return {
    ingredient_id,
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
  const view = renderPanel(recipePage({ recipe, plan: plan ?? null }));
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

test("a further amount and a second food print once each", async () => {
  const recipe = plain();
  recipe.document.ingredients = [
    { id: "butter", text: "100 g butter, plus 200 g butter" },
    { id: "both", text: "1 lb chicken breast, plus 2 cups chicken broth" },
  ];
  mockServer("traditional", {
    revision_id: "rev1",
    scale: "2",
    requirements: [
      requirement("butter", "butter", "200 g + 400 g"),
      requirement("both", "chicken breast", "2 lb"),
      requirement("both", "chicken broth", "4 cups"),
    ],
  });
  const { sheet } = await printed(recipe);
  for (const amount of [
    "Plan: 200 g + 400 g butter",
    "2 lb chicken breast",
    "4 cups chicken broth",
  ])
    expect(sheet.textContent!.split(amount)).toHaveLength(2);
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
    within(sheet).getByRole("columnheader", { name: "Phase 1" }),
  ).toBeInTheDocument();
  expect(
    within(sheet).getByRole("columnheader", { name: "Phase 2" }),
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

test.each(["engineering", "traditional"])(
  "%s print keeps a changed plan's results as written and says why",
  async (format) => {
    mockServer(format, { ...scaledTwice, changed_results: ["water"] });
    const { sheet } = await printed(carbonara());
    const said =
      "Plan: Not worked out, because the plan does not simply scale the whole recipe";
    const ends =
      format === "engineering"
        ? ["Pasta water · 150 ml", "Pasta water from Boil pasta · 150 ml"]
        : [
            "[A] Pasta water · 150 ml to Emulsify",
            "[A] Pasta water · 150 ml from Boil pasta",
          ];
    for (const end of ends) expect(sheet).toHaveTextContent(end + said);
    expect(sheet).not.toHaveTextContent("300 ml");
  },
);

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
    within(tables[1]).getByRole("columnheader", { name: "Phase 5" }),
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

/** The draft carbonara's flour-like line, with the remainder uses given. */
function draftRemainders(uses: number, total: boolean) {
  const draft = carbonara();
  const graph = draft.document.engineering!;
  graph.complete = false;
  graph.totals = total ? graph.totals : [];
  if (uses > 1)
    graph.actions[1].inputs.push({
      source: "ingredient",
      source_id: "spaghetti",
      remainder: true,
    });
  return draft;
}

test.each([
  ["two remainder uses", 2, true],
  ["no declared total", 1, false],
])("a draft graph labels a remainder with %s", async (_name, uses, total) => {
  mockServer("traditional");
  const { sheet } = await printed(draftRemainders(uses, total));
  expect(
    within(sheet).getByText("200 g spaghetti").closest("li"),
  ).toHaveTextContent("Amount unresolved · Boil pasta");
});

test("a draft remainder whose other uses exceed the total is labelled", async () => {
  mockServer("traditional");
  const draft = draftRemainders(1, true);
  draft.document.engineering!.actions[1].inputs.push({
    source: "ingredient",
    source_id: "spaghetti",
    quantity: "300",
  });
  const { sheet } = await printed(draft);
  expect(
    within(sheet).getByText("200 g spaghetti").closest("li"),
  ).toHaveTextContent("Amount unresolved · Boil pasta");
});

test("a draft remainder beside an unknown use resolves, as on the server", async () => {
  mockServer("traditional");
  const draft = draftRemainders(1, true);
  draft.document.engineering!.actions[1].inputs.push({
    source: "ingredient",
    source_id: "spaghetti",
  });
  const { sheet } = await printed(draft);
  const line = within(sheet).getByText("200 g spaghetti").closest("li");
  expect(line).toHaveTextContent("Amount unresolved · Whisk yolks");
  expect(line).not.toHaveTextContent("Amount unresolved · Boil pasta");
});

test("a draft remainder the plan cannot resolve is labelled", async () => {
  mockServer("traditional", {
    ...scaledTwice,
    engineering_inputs: [
      {
        action_id: "a-boil",
        source: "ingredient",
        source_id: "spaghetti",
        resolved_quantity: null,
      },
    ],
  });
  const { sheet } = await printed(draftRemainders(1, true));
  expect(
    within(sheet).getByText("200 g spaghetti").closest("li"),
  ).toHaveTextContent("Amount unresolved · Boil pasta");
});

test("a resolvable single remainder carries no unresolved label", async () => {
  mockServer("traditional");
  const { sheet } = await printed(draftRemainders(1, true));
  expect(
    within(sheet).getByText("200 g spaghetti").closest("li"),
  ).not.toHaveTextContent("unresolved");
});

test("an unresolved line prints the label with no number beside it", async () => {
  mockServer("traditional");
  const { sheet } = await printed(carbonara());
  expect(
    within(sheet).getByText("black pepper").closest("li"),
  ).toHaveTextContent(/^black pepperAmount unresolved · Whisk yolks$/);
  expect(request.mock.calls.every((c) => !c[1] || c[1] === "GET")).toBe(true);
});

test("an omitted ingredient is not called unresolved", async () => {
  mockServer("traditional", {
    ...scaledTwice,
    requirements: [
      requirement("pepper", "pepper", "pepper", { included: false }),
    ],
  });
  const { sheet } = await printed(carbonara());
  const line = within(sheet).getByText("black pepper").closest("li");
  expect(line).toHaveTextContent("Plan: Omitted");
  expect(line).not.toHaveTextContent("unresolved");
});

test("printing before the plan arrives does not claim it failed", async () => {
  request.mockImplementation(() => new Promise(() => {}));
  renderPanel(recipePage({ recipe: plain() }));
  act(() => void window.dispatchEvent(new Event("beforeprint")));
  const sheet = document.querySelector("[data-print-sheet]");
  expect(sheet).toHaveTextContent("has not loaded yet");
  expect(sheet).not.toHaveTextContent("could not load");
});

test("the sheet is gone when printing ends", async () => {
  mockServer("traditional");
  await printed(plain());
  act(() => void window.dispatchEvent(new Event("afterprint")));
  expect(document.querySelector("[data-print-sheet]")).toBeNull();
});

test("engineering print follows the saved row order and ignores saved widths", async () => {
  mockServer("engineering", noPlan, { ...alice() });
  const { sheet } = await printed({
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: pancakes(),
  });
  const rows = within(sheet)
    .getAllByRole("rowheader")
    .map((th) => th.querySelector("strong")!.textContent);
  expect(rows).toEqual([
    "No ingredients",
    "125 g flour",
    "20 g sugar",
    "1 egg",
    "250 ml milk",
    "1 lemon",
  ]);
  expect(sheet.querySelector(".sized-stage")).toBeNull();
  expect(sheet.querySelector("[data-sized]")).toBeNull();
  // The page behind the sheet does use the widths.
  expect(document.querySelector("[data-sized]")).not.toBeNull();
  expect(request.mock.calls.filter((c) => c[1] === "PUT")).toHaveLength(0);
});

/** A pie whose crust was read as nine pieces, from a flat line or beside one that is. */
function pie(): Recipe {
  const read = (id: string, text: string, value: string, food: string) => ({
    ...{ id, text },
    interpretation: {
      parser_version: "1",
      needs_review: false,
      unresolved: [],
      requirements: [
        {
          ...{ id: "need-" + id, optional: false, divided: false },
          choices: [
            {
              ...{ id: "c", food, preparation: [], equivalents: [] },
              amount: { kind: "measured", value, unit: "unit" },
            },
          ],
        },
      ],
    },
  });
  const recipe = plain();
  recipe.document.ingredients = [
    read("crust", "9-inch pie crust", "9", "pie crust"),
    read("small", "2 9-inch pie crusts", "2", "small crust"),
    { id: "pasta", text: "200 g spaghetti" },
  ] as unknown as Recipe["document"]["ingredients"];
  recipe.document.engineering = {
    complete: true,
    totals: [
      { ingredient_id: "crust", quantity: "9", unit: "unit" },
      { ingredient_id: "small", quantity: "2", unit: "unit" },
      { ingredient_id: "pasta", quantity: "200", unit: "g" },
    ],
    actions: [
      {
        ...{ id: "fill", step_id: "mix", label: "Fill the crusts" },
        prerequisites: [],
        inputs: ["crust", "small", "pasta"].map((source_id) => ({
          ...{ source: "ingredient", source_id, remainder: true },
        })),
        outputs: [],
      },
    ],
  } as unknown as Recipe["document"]["engineering"];
  return recipe;
}
const doubledPie: CookPlanView = {
  ...scaledTwice,
  requirements: [
    requirement("crust", "pie crust", "18"),
    requirement("small", "small crust", "4"),
    requirement("pasta", "spaghetti", "400 g"),
  ].map((each) => ({ ...each, id: "need-" + each.ingredient_id })),
  engineering_inputs: [
    ["crust", "18"],
    ["small", "4"],
    ["pasta", "400"],
  ].map(([source_id, resolved_quantity]) => ({
    ...{ action_id: "fill", source: "ingredient", source_id },
    resolved_quantity,
  })) as CookPlanView["engineering_inputs"],
};

test.each(["traditional", "engineering"])(
  "the size of a crust is no amount: %s",
  async (format) => {
    mockServer(format, doubledPie);
    const twice = await printed(pie(), doubledPie);
    const words = twice.sheet.textContent!;
    expect(words).toContain("9-inch pie crust (not scaled)");
    expect(words).not.toMatch(/18|9(?!-inch)/);
    // What was read as a number of pieces, and any other amount, is as before.
    expect(words).toMatch(/Plan: 4 (unit )?small crust/);
    expect(words).toContain("Plan: 400 g spaghetti");
    twice.view.unmount();

    mockServer(format);
    const { sheet } = await printed(pie());
    expect(sheet).toHaveTextContent("9-inch pie crust");
    expect(sheet).not.toHaveTextContent("not scaled");
    expect(sheet.textContent).not.toMatch(/9(?!-inch)/);
  },
);

test("a crust that the plan swaps or leaves out says so without a number", async () => {
  const swapped = (extra: object) => ({
    ...doubledPie,
    requirements: [
      {
        ...requirement("crust", "puff pastry", "18", extra),
        id: "need-crust",
      },
    ],
  });
  const substitute = {
    selection: {
      ...{ choice_id: "c", substitute: "puff", substitution_factor: "1" },
    },
  };
  mockServer("engineering", swapped(substitute));
  const other = await printed(pie(), swapped(substitute));
  expect(other.sheet).toHaveTextContent("Plan: puff pastry (substitute)");
  expect(other.sheet).not.toHaveTextContent("18");
  other.view.unmount();
  mockServer("engineering", swapped({ included: false }));
  const { sheet } = await printed(pie(), swapped({ included: false }));
  expect(sheet).toHaveTextContent("Plan: Omitted");
});

test("the two formats have the names of the tabs", async () => {
  mockServer("engineering");
  const { sheet } = await printed(carbonara());
  expect(within(sheet).getByRole("heading", { name: "Diagram" })).toBeVisible();
  expect(sheet).not.toHaveTextContent(/Engineering|Traditional/);
  const formats = within(screen.getByLabelText("Print format"));
  expect(
    formats.getAllByRole("option").map((each) => each.textContent),
  ).toEqual(["Recipe", "Diagram"]);
});

test("the other food of a line that names a size keeps its amount", async () => {
  const recipe = pie();
  const [crust] = recipe.document.ingredients;
  crust.text = "9-inch pie crust and 1 egg";
  crust.interpretation!.requirements.push({
    ...{ id: "need-egg", optional: false, divided: false },
    choices: [
      {
        ...{ id: "e", food: "egg", preparation: [], equivalents: [] },
        amount: { kind: "measured", value: "1", unit: "unit" },
      },
    ],
  } as never);
  const plan = {
    ...doubledPie,
    requirements: [
      { ...requirement("crust", "pie crust", "18"), id: "need-crust" },
      { ...requirement("crust", "egg", "2"), id: "need-egg" },
    ],
  };
  mockServer("traditional", plan);
  const { sheet } = await printed(recipe, plan);
  expect(sheet).toHaveTextContent(
    "9-inch pie crust and 1 egg (only partly scaled)",
  );
  expect(sheet).toHaveTextContent(/2 (unit )?egg/);
  expect(sheet).not.toHaveTextContent("18");
});
