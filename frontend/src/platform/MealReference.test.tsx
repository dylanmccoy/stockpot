import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { refuse, renderPanel, serve } from "./fakeServer";
import type { Totals } from "./mealApi";
import {
  batchOf,
  dishOf,
  lasagna,
  needOf,
  planOf,
  previewOf,
  recipeOf,
  rowOf,
  shareOf,
  linkOf,
} from "./mealGraph.fixture";
import { MealReference } from "./MealReference";

const names = { a: "dish 1: Steak", b: "dish 2: Mash", c: "dish 3: Sauce" };

let format: string;
beforeEach(() => {
  format = "engineering";
  serve({ "GET /preferences/recipe-view": () => ({ version: 0, format }) });
});
const inFormat = (name: string) =>
  waitFor(() =>
    expect(screen.getByRole("button", { name })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );

/** Reads a dinner in Engineering, or in what `format` names. */
async function read(plan: Totals, called: Record<string, string> = names) {
  renderPanel(
    <MealReference
      title="Dinner"
      unsaved=""
      result={previewOf(plan)}
      names={called}
      problems={[]}
      error=""
      onRetry={() => undefined}
    />,
  );
  await inFormat(format === "engineering" ? "Diagram" : "Recipe");
  return userEvent.setup();
}
const row = (text: string | RegExp) =>
  screen.getByRole("rowheader", { name: text });
const card = (name: string) => screen.getByRole("article", { name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const showStock = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(button("Show availability"));

const meal = { a: "dish 1: Lasagna" };

test("a simple dish opens unified", async () => {
  await read(
    planOf([dishOf("a", recipeOf("Steak", { beef: "200 g beef" }, ["Sear"]))]),
  );
  expect(screen.getAllByRole("table")).toHaveLength(1);
  expect(screen.queryByRole("group", { name: "Dishes" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Group/ })).toBeNull();
});

test("the diagram and its …", async () => {
  const plan = previewOf(planOf([lasagna()]));
  const view = (mode: "chef" | "dev") =>
    renderPanel(
      <MealReference
        {...{ title: "Dinner", unsaved: "", result: plan, names: meal }}
        {...{ problems: [], error: "", onRetry: () => undefined }}
      />,
      undefined,
      mode,
    );
  const group = () => screen.queryByRole("button", { name: /^Group/ });
  const options = () => button("Diagram options");
  const user = userEvent.setup();
  view("chef");
  await inFormat("Diagram");
  const table = screen.getByRole("table");
  // An old box would keep it light on a dark device.
  expect(table.closest("[data-old]")).toBeNull();
  expect(table.closest("[data-ui]")).not.toBeNull();
  expect(options()).toHaveAttribute("aria-expanded", "false");
  expect(group()).toBeNull();
  await user.click(options());
  expect(group()).toBeVisible();
  await user.click(options());
  expect(group()).toBeNull();
  await user.click(button("Recipe"));
  expect(screen.queryByRole("button", { name: "Diagram options" })).toBeNull();
  cleanup();

  view("dev");
  await inFormat("Diagram");
  expect(options()).toHaveAttribute("aria-expanded", "true");
  expect(group()).toBeVisible();
});

test("linked lasagna opens by component and collapses each one", async () => {
  const user = await read(planOf([lasagna()]), meal);
  const groups = within(screen.getByRole("group", { name: "Linked recipes" }));
  expect(groups.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Ragù (1)",
    "Béchamel (1)",
    "Grated cheese (1)",
    "Fresh pasta (1)",
    "Lasagna (1)",
  ]);
  for (const name of ["Ragù (1)", "Béchamel (1)", "Fresh pasta (1)"]) {
    await user.click(button(name));
    expect(button(name)).toHaveAttribute("aria-expanded", "false");
    expect(card("Layer (dish 1: Lasagna)")).toBeVisible();
    expect(card("Bake (dish 1: Lasagna)")).toBeVisible();
    await user.click(button(name));
    expect(button(name)).toHaveAttribute("aria-expanded", "true");
  }
  await user.click(button("Ragù (1)"));
  await user.click(button("Fresh pasta (1)"));
  expect(button("Béchamel (1)")).toHaveAttribute("aria-expanded", "true");
  expect(row(/Ragù \(1 ingredients\)/)).toBeVisible();
  expect(card("Simmer (Ragù for dish 1: Lasagna)")).toBeVisible();
});

test("a shared batch shows each portion at the action that takes it", async () => {
  await read(planOf([lasagna()]), meal);
  const whisk = card("Whisk sauce (Béchamel for dish 1: Lasagna)");
  expect(whisk).toHaveTextContent("· 60 g");
  expect(card("Bake (dish 1: Lasagna)")).toHaveTextContent("· 40 g");
  const grate = card("Grate (Grated cheese for dish 1: Lasagna)");
  expect(within(grate).getAllByRole("button")).toHaveLength(2);
});

test("tracing cheese opens the collapsed béchamel", async () => {
  const user = await read(planOf([lasagna()]), meal);
  const sauce = () => button("Béchamel (1)");
  await user.click(sauce());
  await user.click(button(/^Trace 50 g parmesan/));
  expect(sauce()).toHaveAttribute("aria-expanded", "true");
  expect(card("Whisk sauce (Béchamel for dish 1: Lasagna)")).toHaveTextContent(
    "In trace",
  );

  await user.click(sauce());
  await user.click(
    button("[Grated cheese] to Whisk sauce (Béchamel for dish 1: Lasagna)"),
  );
  expect(sauce()).toHaveAttribute("aria-expanded", "true");
  await waitFor(() =>
    expect(
      within(card("Whisk sauce (Béchamel for dish 1: Lasagna)")).getByRole(
        "button",
        { name: /^\[Grated cheese\] from Grate/ },
      ),
    ).toHaveFocus(),
  );
});

/** Pasta that reserves 150 ml of its water. */
function carbonara() {
  const document = recipeOf("Carbonara", { pasta: "200 g pasta" }, [
    "Boil",
    "Emulsify",
  ]);
  const [boil, emulsify] = document.engineering!.actions;
  boil.outputs.push({
    id: "water",
    label: "Pasta water",
    quantity: "150",
    unit: "ml",
    reference: "A",
  });
  emulsify.inputs.push({
    source: "output",
    source_id: "water",
    quantity: "150",
    reference: "A",
  });
  document.steps.push({ id: "loose", text: "Warm the bowls." });
  return document;
}
const twice = () => {
  const second = dishOf("b", carbonara(), "2");
  second.engineering_inputs!.push({
    action_id: "a1",
    source: "output",
    source_id: "water",
    resolved_quantity: "300",
  });
  return planOf([dishOf("a", carbonara()), second]);
};
const pair = { a: "dish 1: Carbonara", b: "dish 2: Carbonara" };

test("two dishes with [A] keep their own endpoints and names", async () => {
  const user = await read(twice(), pair);
  await user.click(button("[A] to Emulsify (dish 2: Carbonara)"));
  const end = button("[A] from Boil (dish 2: Carbonara)");
  await waitFor(() => expect(end).toHaveFocus());
  expect(card("Emulsify (dish 2: Carbonara)")).toContainElement(end);
  await user.click(button("[A] to Emulsify (dish 1: Carbonara)"));
  await waitFor(() =>
    expect(button("[A] from Boil (dish 1: Carbonara)")).toHaveFocus(),
  );

  await user.click(button(/^Trace 200 g pasta .*dish 2: Carbonara/));
  expect(card("Boil (dish 2: Carbonara)")).toHaveTextContent("In trace");
  expect(card("Boil (dish 1: Carbonara)")).not.toHaveTextContent("In trace");
  expect(card("Emulsify (dish 1: Carbonara)")).not.toHaveTextContent(
    "In trace",
  );
  expect(screen.getByText(/^Tracing 200 g pasta/)).toHaveTextContent(
    "Tracing 200 g pasta (dish 2: Carbonara) · Boil (dish 2: Carbonara), Emulsify (dish 2: Carbonara), Serving point",
  );

  for (const layout of ["Table", "Vertical"]) {
    await user.click(button(layout));
    const found = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(found.every(Boolean)).toBe(true);
    expect(new Set(found).size).toBe(found.length);
    const loose = screen.getAllByText("Warm the bowls.");
    expect(loose.map((step) => step.textContent)).toEqual([
      "Warm the bowls.dish 1: Carbonara",
      "Warm the bowls.dish 2: Carbonara",
    ]);
  }
});

test("a divided line names its dish at every control", async () => {
  const cheesy = () => {
    const document = recipeOf("Bake", { parmesan: "50 g parmesan" }, [
      "Whisk",
      "Top",
    ]);
    const [whisk, top] = document.engineering!.actions;
    const half = { ...whisk.inputs[0], quantity: "25", reference: "C" };
    whisk.inputs = [half];
    top.inputs.push({ ...half });
    return document;
  };
  const user = await read(
    planOf([dishOf("a", cheesy()), dishOf("b", cheesy())]),
    {
      a: "dish 1: Bake",
      b: "dish 2: Bake",
    },
  );
  expect(
    within(card("Top (dish 2: Bake)")).getByRole("button", {
      name: "[C] from 50 g parmesan (dish 2: Bake)",
    }),
  ).toBeVisible();
  for (const layout of ["Table", "Vertical"]) {
    await user.click(button(layout));
    const named = (dish: string) =>
      [...document.querySelectorAll("button, summary")]
        .map((c) => c.getAttribute("aria-label") ?? c.textContent!)
        .filter((name) => !name.includes(dish));
    // Without the controls that name dish 1, none is left that dish 2 repeats.
    const rest = named("dish 1: Bake").filter((n) => !n.includes("dish 2"));
    expect(new Set(rest).size).toBe(rest.length);
    expect(rest.join()).not.toMatch(/parmesan|Full step/);
  }
});

test("each reserve reads at its own scale", async () => {
  await read(twice(), pair);
  for (const [name, amount] of [
    ["dish 1: Carbonara", "150 ml"],
    ["dish 2: Carbonara", "300 ml"],
  ]) {
    expect(card(`Boil (${name})`)).toHaveTextContent("Pasta water · " + amount);
    expect(card(`Emulsify (${name})`)).toHaveTextContent(
      "Pasta water from Boil · " + amount,
    );
  }
});

test("a changed dish keeps its results as written beside one that only scales", async () => {
  const plan = twice();
  plan.dishes[1].changed_results = ["water"];
  plan.dishes[1].engineering_inputs = plan.dishes[1].engineering_inputs!.map(
    (i) => (i.source === "output" ? { ...i, resolved_quantity: null } : i),
  );
  plan.dishes[0].scale = "3";
  plan.dishes[0].engineering_inputs = plan.dishes[0].engineering_inputs!.map(
    (i) =>
      i.source_id === "water" ? { ...i, resolved_quantity: "450" } : { ...i },
  );
  const user = await read(plan, pair);
  const said =
    "Plan: Not worked out, because the plan does not simply scale the whole recipe";
  for (const layout of ["Table", "Vertical"]) {
    await user.click(button(layout));
    const [first, second] = ["dish 1: Carbonara", "dish 2: Carbonara"];
    expect(card(`Boil (${first})`)).toHaveTextContent("Pasta water · 450 ml");
    expect(card(`Boil (${first})`)).not.toHaveTextContent(said);
    expect(card(`Boil (${second})`)).toHaveTextContent(
      "Pasta water · 150 ml" + said,
    );
    expect(card(`Emulsify (${second})`)).toHaveTextContent(
      "Pasta water from Boil · 150 ml" + said,
    );
  }
  await user.click(button("Recipe"));
  expect(screen.getAllByText(said).length).toBe(2);
});

const buttered = (title: string, value: string, step: string) =>
  recipeOf(title, { butter: value + " g butter" }, [step]);
const plain = (title: string, value: string) =>
  recipeOf(title, { butter: value + " g butter" }, ["Melt", "Stir"], [], false);

test("the serving point names each dish and invents nothing", async () => {
  await read(
    planOf([
      dishOf("a", buttered("Steak", "10", "Sear")),
      dishOf("b", plain("Mash", "10")),
    ]),
  );
  const serving = card("Serving point");
  expect(serving).toHaveTextContent("dish 1: Steak from Sear");
  expect(serving).toHaveTextContent(
    "dish 2: Mash from Follow the written method",
  );
  expect(serving).not.toHaveTextContent(/time|step|min/i);
  expect(within(serving).queryByRole("group")).toBeNull();
});

test("a plain dish keeps its prose and shows its scaled amounts", async () => {
  await read(
    planOf([
      dishOf("a", buttered("Steak", "10", "Sear")),
      dishOf("b", plain("Mash", "10"), "4"),
    ]),
  );
  const mash = card("Written recipe: dish 2: Mash");
  expect(
    within(mash)
      .getAllByRole("listitem")
      .map((l) => l.textContent),
  ).toEqual([
    "10 g butterPlan: 40 g butter",
    "Melt with care.",
    "Stir with care.",
  ]);
  expect(card("Sear (dish 1: Steak)")).toBeVisible();
});

test("groups and the continuous table switch both ways", async () => {
  const user = await read(
    planOf([
      dishOf("a", buttered("Steak", "10", "Sear")),
      dishOf("b", buttered("Mash", "20", "Boil")),
    ]),
  );
  const toggle = button("Group dishes");
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  await user.click(button("dish 1: Steak (1)"));
  expect(row(/dish 1: Steak \(1 ingredients\)/)).toBeVisible();
  await user.click(toggle);
  expect(screen.queryByRole("group", { name: "Dishes" })).toBeNull();
  expect(row(/^10 g butter/)).toHaveTextContent("dish 1: Steak");
  expect(row(/^20 g butter/)).toHaveTextContent("dish 2: Mash");
  await user.click(toggle);
  expect(button("dish 1: Steak (1)")).toHaveAttribute("aria-expanded", "false");
});

/** 130 g butter against 100 g: the sauce goes without. */
const dinner = () =>
  planOf(
    [
      dishOf("a", buttered("Steak", "10", "Sear"), "4"),
      dishOf("b", buttered("Mash", "10", "Boil"), "6"),
      dishOf("c", buttered("Sauce", "30", "Whisk")),
    ],
    {
      required: "short",
      rows: [
        rowOf("a", "butter", "sufficient"),
        rowOf("b", "butter", "sufficient"),
        rowOf("c", "butter", "short", { stock_detail: [{ value: "100" }] }),
      ],
      needs: [
        needOf(
          "Butter",
          [
            shareOf("a", "butter", "40"),
            shareOf("b", "butter", "60"),
            shareOf("c", "butter", "30", {
              shortfall: "30",
              shortfall_min: "30",
              status: "short",
            }),
          ],
          { status: "short", shortfall: "30", shortfall_min: "30" },
        ),
      ],
    },
  );
const availability = () => screen.getByRole("region", { name: "Availability" });

test("the butter shortfall is shared by its dishes", async () => {
  const user = await read(dinner());
  await showStock(user);
  expect(availability()).toHaveTextContent("Butter · Short 30 g");
  expect(
    within(availability())
      .getAllByRole("listitem")
      .slice(1)
      .map((l) => l.textContent),
  ).toEqual([
    "dish 1: Steak · 40 g",
    "dish 2: Mash · 60 g",
    "dish 3: Sauce · 30 g · 30 g not covered",
  ]);
  const covered = row(/^10 g butter .*dish 1: Steak/);
  expect(covered).toHaveTextContent("Sufficient");
  expect(covered).toHaveTextContent("Butter for every dish: Short 30 g");
  const sauce = row(/^30 g butter/);
  expect(sauce).toHaveTextContent("Short · 30 g not covered");
  expect(sauce).not.toHaveTextContent("Missing");
});

test("availability starts off and leaves nothing behind", async () => {
  const user = await read(dinner());
  const before = document.body.innerHTML;
  expect(document.body).not.toHaveTextContent(/Sufficient|Short|Missing/);
  await showStock(user);
  expect(document.body).toHaveTextContent("Sufficient");
  await showStock(user);
  expect(document.body.innerHTML).toBe(before);
});

const oneLine = (
  status: string,
  over: {
    row?: Parameters<typeof rowOf>[3];
    share?: Parameters<typeof shareOf>[3];
    counted?: boolean;
  } = {},
) =>
  planOf([dishOf("a", buttered("Steak", "10", "Sear"))], {
    rows: [rowOf("a", "butter", status, over.row)],
    needs:
      over.counted === false
        ? []
        : [
            needOf("Butter", [
              shareOf("a", "butter", "10", { status, ...over.share }),
            ]),
          ],
  });
const gone = { shortfall: "10", shortfall_min: "10" };

test.each([
  ["sufficient", {}, /Sufficient$/],
  [
    "sufficient",
    { row: { approximate: true } },
    /Sufficient, going by an estimate$/,
  ],
  // The server marks a covered range as estimated too, though nothing is.
  ["sufficient", { row: { estimated: true } }, /Sufficient$/],
  ["always", {}, /Sufficient$/],
  ["out", { share: gone }, /Missing · 10 g not covered$/],
  ["short", { share: gone }, /Missing · 10 g not covered$/],
  [
    "short",
    { share: gone, row: { stock_detail: [{ value: "0" }] } },
    /Missing · 10 g not covered$/,
  ],
  [
    "short",
    { share: gone, row: { stock_detail: [{ value: "1/2" }] } },
    /Short · 10 g not covered$/,
  ],
  ["available", {}, /Uncertain, amount not checked$/],
  ["low", {}, /Uncertain, amount not checked$/],
  [
    "unknown",
    { share: { shortfall: "10", shortfall_min: "0" } },
    /Uncertain · up to 10 g not covered$/,
  ],
  ["unknown", { share: { shortfall: null } }, /Uncertain · stock unknown$/],
  // A mention with no linked food.
  ["unresolved", { share: { shortfall: null } }, /Uncertain · stock unknown$/],
  // No total counts these, whatever stock says about them.
  ["out", { counted: false }, /Unmeasured, out$/],
  ["low", { counted: false }, /Unmeasured, running low$/],
  ["available", { counted: false }, /Unmeasured, on hand$/],
  ["always", { counted: false }, /Unmeasured, always on hand$/],
  ["unknown", { counted: false }, /Unmeasured$/],
  ["unresolved", { counted: false }, /Unmeasured$/],
] as const)(
  "each stock status has one word: %s %j",
  async (status, over, said) => {
    const user = await read(oneLine(status, over as never));
    await showStock(user);
    const words = row(/^10 g butter/).querySelectorAll(".reading-stock");
    expect([...words].map((w) => w.textContent)).toEqual([
      expect.stringMatching(new RegExp("^" + said.source)),
    ]);
  },
);

const unsalted = {
  food_id: "food:butter",
  options: [
    { choice_id: "c-butter", food_id: "food:butter" },
    { choice_id: "c-butter", food_id: "food:unsalted" },
  ],
};
test("a line whose satisfying food went to another dish is short, not missing", async () => {
  const lost = { shortfall: "50", shortfall_min: "50", status: "short" };
  const plan = (taken: object) =>
    planOf(
      [
        dishOf("a", buttered("Steak", "50", "Sear")),
        dishOf("b", buttered("Mash", "50", "Boil")),
      ],
      {
        rows: [
          rowOf("a", "butter", "sufficient", { ...unsalted, ...taken }),
          rowOf("b", "butter", "short", unsalted),
        ],
        needs: [
          needOf(
            "Butter",
            [shareOf("a", "butter", "50"), shareOf("b", "butter", "50", lost)],
            { status: "short", shortfall: "50", shortfall_min: "50" },
          ),
        ],
      },
    );
  const mash = () => row(/^50 g butter .*dish 2: Mash/);
  let user = await read(
    plan({ food_id: "food:unsalted", stock_detail: [{ value: "50" }] }),
  );
  await showStock(user);
  expect(mash()).toHaveTextContent("Short · 50 g not covered");
  expect(mash()).not.toHaveTextContent("Missing");
  cleanup();
  // A food that would not do for this line makes no difference to it.
  user = await read(
    plan({ food_id: "food:oil", stock_detail: [{ value: "50" }] }),
  );
  await showStock(user);
  expect(mash()).toHaveTextContent("Missing · 50 g not covered");
});

test("a line pinned to one food goes by that food alone", async () => {
  const pinned = (over: object = {}) => {
    const dish = dishOf("b", buttered("Mash", "50", "Boil"));
    const [line] = dish.requirements!;
    line.explicit = true;
    line.selection.stock_food_id = "food:butter";
    const lost = { shortfall: "50", shortfall_min: "50", status: "short" };
    return planOf([dishOf("a", buttered("Steak", "50", "Sear")), dish], {
      rows: [
        rowOf("a", "butter", "sufficient", {
          ...unsalted,
          food_id: "food:unsalted",
          stock_detail: [{ value: "50" }],
        }),
        rowOf("b", "butter", "short", { ...unsalted, ...over }),
      ],
      needs: [needOf("Butter", [shareOf("b", "butter", "50", lost)])],
    });
  };
  const mash = () => row(/^50 g butter .*dish 2: Mash/);
  let user = await read(pinned());
  await showStock(user);
  expect(mash()).toHaveTextContent("Missing · 50 g not covered");
  cleanup();
  user = await read(pinned({ stock_detail: [{ value: "50" }] }));
  await showStock(user);
  expect(mash()).toHaveTextContent("Short · 50 g not covered");
});

test("a line with alternatives names the food its state is about", async () => {
  const plan = oneLine("short", {
    share: { shortfall: "10", shortfall_min: "10" },
  });
  const [line] = plan.dishes[0].requirements!;
  line.explicit = true;
  line.choices.push({ id: "c-oil", food: "olive oil" });
  const user = await read(plan);
  await showStock(user);
  expect(row(/^10 g butter/)).toHaveTextContent("butter: Missing");
});

test("a line that was only partly read never reads as covered in full", async () => {
  const plan = oneLine("sufficient");
  plan.required = "uncertain";
  plan.warnings = [
    {
      code: "unread_part",
      dish_id: "a",
      batch_id: null,
      ingredient_id: "butter",
      fragments: ["plus some for greasing"],
      text: "10 g butter, plus some for greasing",
    },
  ];
  const user = await read(plan);
  await showStock(user);
  expect(row(/^10 g butter/)).toHaveTextContent(
    "Sufficient for the part that was read",
  );
});

test("a line left out has no state, and one nobody read is not counted", async () => {
  const dish = dishOf("a", {
    ...buttered("Steak", "10", "Sear"),
  });
  dish.requirements[0].included = false;
  dish.document.ingredients.push({ id: "herbs", text: "Some herbs" });
  const user = await read(
    planOf([dish], {
      rows: [rowOf("a", "butter", "omitted", { included: false })],
    }),
  );
  await showStock(user);
  expect(row(/^10 g butter/).querySelector(".reading-stock")).toBeNull();
  expect(row(/^Some herbs/)).toHaveTextContent("Uncertain, not counted");
});

test("a line in cups keeps cups beside stock in grams", async () => {
  const document = recipeOf("Cake", { flour: "2 cups flour" }, ["Mix"]);
  const user = await read(
    planOf([dishOf("a", document)], {
      rows: [
        rowOf("a", "flour", "short", { stock_detail: [{ value: "100" }] }),
      ],
      needs: [
        needOf(
          "Flour",
          [
            shareOf("a", "flour", "240", {
              shortfall: "140",
              shortfall_min: "140",
              status: "short",
            }),
          ],
          { status: "short", shortfall: "140", shortfall_min: "140" },
        ),
      ],
    }),
  );
  await showStock(user);
  const flour = row(/^2 cups flour/);
  expect(flour).toHaveTextContent("2 cups · Mix");
  expect(flour).toHaveTextContent("Short · 140 g not covered");
});

test("doubt never reads as a definite shortage", async () => {
  const doubt = { shortfall: "30", shortfall_min: "0", status: "unknown" };
  const user = await read(
    planOf(
      [
        dishOf("a", buttered("Steak", "40", "Sear")),
        dishOf("b", buttered("Mash", "60", "Boil")),
      ],
      {
        required: "short",
        rows: [
          rowOf("a", "butter", "unknown", { stock_detail: [{ value: "70" }] }),
          rowOf("b", "butter", "unknown", { stock_detail: [{ value: "70" }] }),
        ],
        needs: [
          needOf(
            "Butter",
            [
              shareOf("a", "butter", "40", doubt),
              shareOf("b", "butter", "60", doubt),
            ],
            { status: "unknown", shortfall: "30", shortfall_min: "0" },
          ),
        ],
      },
    ),
  );
  await showStock(user);
  expect(availability()).toHaveTextContent(
    "Short: some of what is needed is missing.",
  );
  expect(availability()).toHaveTextContent(
    "Nobody can tell which needed line goes without.",
  );
  expect(availability()).toHaveTextContent("Butter · Uncertain, up to 30 g");
  for (const header of screen.getAllByRole("rowheader"))
    expect(header).not.toHaveTextContent(/Short|Missing/);
});

test("a need is missing only when every line of it is", async () => {
  const plan = dinner();
  plan.rows = plan.rows.map((r) => ({ ...r, status: "out", stock_detail: [] }));
  plan.needs[0].shortfall = plan.needs[0].shortfall_min = "130";
  const user = await read(plan);
  await showStock(user);
  expect(availability()).toHaveTextContent("Butter · Missing 130 g");
});

test("a collapsed group keeps its stock states", async () => {
  const user = await read(dinner());
  await showStock(user);
  await user.click(button("dish 3: Sauce (1)"));
  expect(row(/dish 3: Sauce \(1 ingredients\)/)).toHaveTextContent(
    "Short · 30 g not covered",
  );
});

test("a portion made here has no stock state", async () => {
  const plan = planOf([lasagna()]);
  plan.dishes[0].uses![4] = linkOf(
    ["topping"],
    null,
    { needed: "40", bought: "40" },
    { label: "Topping" },
  );
  const user = await read(plan, meal);
  expect(card("Bake (dish 1: Lasagna)")).toHaveTextContent(
    /Topping: 40 g to buy(?! ·)/,
  );
  await showStock(user);
  expect(card("Bake (dish 1: Lasagna)")).toHaveTextContent(
    "Topping: 40 g to buy · Short",
  );
  expect(
    card("Whisk sauce (Béchamel for dish 1: Lasagna)"),
  ).not.toHaveTextContent(/Sufficient|Short|Missing|Uncertain/);
});

const linking = (
  use: ReturnType<typeof linkOf>,
  batches: Array<ReturnType<typeof batchOf>>,
  over: Partial<Totals> = {},
) =>
  planOf(
    [
      dishOf(
        "a",
        recipeOf(
          "Pasta",
          { basil: "5 g basil" },
          ["Toss"],
          [{ id: "sauce", label: "Sauce", recipe_id: "sauce", into: "Toss" }],
        ),
        "1",
        { uses: [use], batches },
      ),
    ],
    over,
  );
const sauce = (graph = true) =>
  recipeOf("Red sauce", { tomato: "200 g tomato" }, ["Stew"], [], graph);

test("changed uses, batch problems, waiting lines and the use limit say so", async () => {
  const lost = { needed: "50", unresolved: "50" };
  const named = { label: "Sauce" };
  const show = (plan: Totals) => {
    cleanup();
    return read(plan);
  };
  await show(
    linking(
      linkOf(["sauce"], null, lost, { ...named, flags: ["changed"] }),
      [],
    ),
  );
  const toss = card("Toss (dish 1: Steak)");
  expect(toss).toHaveTextContent(
    "Sauce: not worked out. Changed since last review.",
  );
  expect(toss).not.toHaveTextContent("50 g");

  await show(
    linking(linkOf(["sauce"], "b", lost, named), [
      batchOf("b", sauce(), [["sauce"]], "50", "1", {
        problem: "scale_conflict",
      }),
    ]),
  );
  expect(card("Toss (dish 1: Steak)")).toHaveTextContent(
    "Sauce: not worked out. The recipe's fixed amounts exceed this batch size.",
  );
  expect(card("Written recipe: Red sauce for dish 1: Steak")).toHaveTextContent(
    "Amounts are as the recipe writes them, not what to use here.",
  );
  expect(
    screen.getByRole("list", { name: "Planned amounts" }),
  ).toHaveTextContent("Red sauce for dish 1: Steak · amount not worked out");

  const waiting = batchOf("b", sauce(), [["sauce"]], "100", "2", {
    inputs: [{ requirement_id: "r-tomato", pending: "custom_scale" } as never],
  });
  await show(
    linking(linkOf(["sauce"], "b", { needed: "100", made: "100" }, named), [
      waiting,
    ]),
  );
  const tomato = row(/^200 g tomato/);
  expect(tomato).toHaveTextContent("Plan: waits for you to confirm its amount");
  expect(tomato).toHaveTextContent("amount unknown · Stew");
  expect(tomato).not.toHaveTextContent("400 g");

  await show(
    linking(linkOf(["sauce"], null, lost), [], {
      expansion: { complete: false, problem: "too_many_paths" },
    }),
  );
  expect(screen.getByText(/^Too many recipes/)).toHaveTextContent(
    "no linked recipe is drawn",
  );
});

test("a linked recipe without a graph keeps its prose", async () => {
  await read(
    linking(
      linkOf(["sauce"], "b", { needed: "50", made: "50" }, { label: "Sauce" }),
      [batchOf("b", sauce(false), [["sauce"]], "50")],
    ),
  );
  expect(card("Written recipe: Red sauce for dish 1: Steak")).toHaveTextContent(
    "Stew with care.",
  );
  expect(card("Toss (dish 1: Steak)")).toHaveTextContent(
    "Red sauce from Follow the written method (Red sauce for dish 1: Steak) · 50 g",
  );
  expect(row(/^Ingredients with the written method/)).toHaveTextContent(
    "Red sauce for dish 1: Steak",
  );
});

test("nothing is drawn while a preview is missing, refused or not ready", async () => {
  const show = (
    props: Partial<Omit<Parameters<typeof MealReference>[0], "title">>,
  ) => {
    cleanup();
    renderPanel(
      <MealReference
        title="Dinner"
        unsaved=""
        result={null}
        names={names}
        problems={[]}
        error=""
        onRetry={() => undefined}
        {...props}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
  };
  // Print says that it waits, just above.
  const said = () => screen.getAllByRole("status").slice(-1)[0];
  show({});
  expect(said()).toHaveTextContent("Working out the meal");
  show({ error: "No.", result: previewOf(dinner()) });
  expect(screen.getByRole("alert")).toHaveTextContent("No.");
  expect(button("Try again")).toBeVisible();
  show({
    result: previewOf(null),
    problems: ["dish 1: Steak needs replacing"],
  });
  expect(said()).toHaveTextContent("dish 1: Steak needs replacing");
});

/** Two dishes of one recipe, and one that links to two others. */
const feast = () => planOf([lasagna(), dishOf("b", carbonara(), "2")]);
const feastNames = { a: "dish 1: Lasagna", b: "dish 2: Carbonara" };
const pressed = (name: string) => button(name).getAttribute("aria-pressed");

test("a round trip keeps layout, trace, collapsed groups, grouping and availability", async () => {
  const user = await read(feast(), feastNames);
  await user.click(button("Vertical"));
  await user.click(button("dish 1: Lasagna (5)"));
  await user.click(button(/^Trace 200 g pasta .*Carbonara\)$/));
  await showStock(user);
  await user.click(button("Recipe"));
  expect(screen.queryByRole("group", { name: "Layout" })).toBeNull();
  expect(availability()).toBeVisible();
  // It clears a trace only where the reader can see one.
  await user.keyboard("{Escape}");
  await user.click(button("Diagram"));
  expect(pressed("Vertical")).toBe("true");
  expect(
    screen.getByRole("region", { name: "Steps from top to bottom" }),
  ).toBeVisible();
  expect(button("dish 1: Lasagna (5)")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(screen.getByText(/^Tracing 200 g pasta/)).toBeVisible();
  expect(pressed("Show availability")).toBe("true");

  await user.click(button("Table"));
  await user.click(button("Auto"));
  await user.click(button("Table"));
  await user.click(button("Group dishes"));
  await user.click(button("Recipe"));
  await user.click(button("Diagram"));
  expect(pressed("Table")).toBe("true");
  expect(pressed("Group dishes")).toBe("false");
  await user.click(button("Group dishes"));
  expect(button("dish 1: Lasagna (5)")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
});

test("a meal opens in the default format, or as the recipe without one", async () => {
  format = "traditional";
  let user = await read(dinner());
  expect(screen.queryByRole("table")).toBeNull();
  await user.click(button("Diagram"));
  expect(screen.getByRole("table")).toBeVisible();
  cleanup();

  serve({ "GET /preferences/recipe-view": () => refuse(503) });
  user = await read(dinner());
  expect(
    await screen.findByText(/default format could not load/),
  ).toBeVisible();
  expect(pressed("Recipe")).toBe("true");
  await user.click(button("Diagram"));
  expect(screen.getByRole("table")).toBeVisible();
  expect(screen.queryByText(/could not load/)).toBeNull();
});

const written = (owner: string) => card("Written recipe: " + owner);

test("the recipe shows each dish and batch once with all its prose", async () => {
  format = "traditional";
  await read(planOf([lasagna(), dishOf("b", carbonara())]), feastNames);
  const parts = screen.getAllByRole("article");
  expect(parts.map((part) => within(part).getAllByRole("heading")[0])).toEqual(
    [
      "Ragù for dish 1: Lasagna",
      "Béchamel for dish 1: Lasagna",
      "Grated cheese for dish 1: Lasagna",
      "Fresh pasta for dish 1: Lasagna",
      "dish 1: Lasagna",
      "dish 2: Carbonara",
    ].map((name) => screen.getByRole("heading", { name })),
  );
  const pasta = written("Fresh pasta for dish 1: Lasagna");
  for (const text of ["100 g flour", "Knead with care.", "Roll with care."])
    expect(within(pasta).getByText(text)).toBeVisible();
  // A step without an action is part of the method too.
  expect(written("dish 2: Carbonara")).toHaveTextContent("Warm the bowls.");
  expect(document.body).not.toHaveTextContent("no complete diagram");
});

/** A plain dish at 4×: planned butter, parsley left out, and salt that nobody read. */
function buttery() {
  const document = recipeOf(
    "Mash",
    { butter: "10 g butter", parsley: "5 g parsley", cream: "20 g cream" },
    ["Melt the butter", "Scatter the parsley", "Serve"],
    [],
    false,
  );
  const mash = dishOf("b", document, "4");
  mash.requirements[1].included = false;
  return mash;
}
const lines = (part: HTMLElement) =>
  within(part)
    .getAllByRole("listitem")
    .map((item) => item.textContent);

test("the recipe tells scaled, omitted and reserved amounts at lines and steps", async () => {
  format = "traditional";
  const reserved = twice();
  await read(planOf([reserved.dishes[1], buttery()]), {
    b: "dish 1: Carbonara",
  });
  cleanup();
  await read(planOf([{ ...buttery(), dish_id: "a" }, reserved.dishes[1]]), {
    a: "dish 1: Mash",
    b: "dish 2: Carbonara",
  });
  expect(lines(written("dish 1: Mash"))).toEqual([
    "10 g butterPlan: 40 g butter",
    "5 g parsleyPlan: Omitted",
    "20 g creamPlan: 80 g cream",
    "Melt the butter with care.Plan: “10 g butter”, in total for this recipe: 40 g butter",
    "Scatter the parsley with care.Plan: Omit parsley, “5 g parsley”",
    "Serve with care.",
  ]);
  const [, boil, emulsify] = lines(written("dish 2: Carbonara"));
  expect(boil).toContain("[A] Pasta water · 300 ml to Emulsify");
  expect(emulsify).toContain("[A] Pasta water · 300 ml from Boil");
});

const AS_WRITTEN =
  "Steps are as the author wrote them. Their amounts leave out your plan's changes, even where no note says so.";
const total = (line: string, amount: string) =>
  `“${line}”, in total for this recipe: ${amount}`;
/**
 * What the plan says under one step at 4×, with each line's food beside its text. Lines
 * without a food are those nobody read.
 */
async function notesOf(
  step: string,
  foods: Array<[text: string, food?: string]>,
  change: (plan: ReturnType<typeof dishOf>) => void = () => undefined,
) {
  cleanup();
  format = "traditional";
  const document = recipeOf(
    "Mash",
    Object.fromEntries(foods.map(([text], i) => ["l" + i, text])),
    ["Cook"],
    [],
    false,
  );
  document.steps[0].text = step;
  const dish = dishOf("b", document, "4");
  dish.requirements = dish.requirements.flatMap((req, i) => {
    const food = foods[i][1];
    return food
      ? [{ ...req, food, choices: [{ ...req.choices[0], food }] }]
      : [];
  });
  change(dish);
  await read(planOf([dish]), { b: "dish 1: Mash" });
  const [told] = lines(written("dish 1: Mash")).slice(-1);
  expect(told!.startsWith(step)).toBe(true);
  return told!.slice(step.length).split("Plan: ").slice(1);
}

test("a step note speaks only for the line it quotes", async () => {
  expect(
    await notesOf("Heat the oil.", [
      ["30 ml oil", "oil"],
      ["200 ml boiling water plus 20 ml more"],
    ]),
  ).toEqual([total("30 ml oil", "120 ml oil")]);
  expect(
    await notesOf("Add the salt.", [
      ["5 g salt", "salt"],
      ["10 g unsalted butter", "unsalted butter"],
    ]),
  ).toEqual([total("5 g salt", "20 g salt")]);
  // What a line takes beside its own amount is part of its total.
  expect(
    await notesOf("Melt the butter.", [["10 g butter", "butter"]], (dish) => {
      dish.requirements[0].details = ["Additional 8 g for greasing"];
    }),
  ).toEqual([total("10 g butter", "40 g butter, plus 8 g for greasing")]);
  // The food that stock settled on, for a step that names the author's.
  expect(
    await notesOf("Melt the butter.", [["10 g butter", "butter"]], (dish) => {
      dish.requirements[0].food = "margarine";
    }),
  ).toEqual([total("10 g butter", "40 g margarine")]);
  expect(await notesOf("Season.", [["10 g butter", "butter"]])).toEqual([]);
});

test("every line of a food is noted", async () => {
  expect(
    await notesOf("Rub in the butter.", [
      ["50 g cold butter", "cold butter"],
      ["10 g butter", "butter"],
      ["20 g Butter", "Butter"],
      ["10 g butter", "butter"],
    ]),
  ).toEqual([
    total("50 g cold butter", "200 g cold butter"),
    total("10 g butter", "40 g butter"),
    total("20 g Butter", "80 g Butter"),
    total("10 g butter", "40 g butter"),
  ]);
  // The author keeps the second line at 5 g whatever the scale.
  expect(
    await notesOf(
      "Melt the butter.",
      [
        ["10 g butter", "butter"],
        ["5 g butter", "butter"],
      ],
      (dish) => {
        Object.assign(dish.requirements[1], {
          display: "5 g",
          scale_factor: "1",
        });
      },
    ),
  ).toEqual([total("10 g butter", "40 g butter"), "“5 g butter”: as written"]);
  // Two foods in one line are told apart, and a taste does not scale.
  expect(
    await notesOf(
      "Season with salt and pepper.",
      [
        ["1 g salt and pepper", "salt"],
        ["1 g pepper", "pepper"],
      ],
      ({ requirements: [salt, pepper] }) => {
        Object.assign(pepper, {
          ingredient_id: salt.ingredient_id,
          display: "to taste",
        });
      },
    ),
  ).toEqual(["salt in " + total("1 g salt and pepper", "4 g salt")]);
});

test("a line without an amount or only partly read claims no more than is known", async () => {
  const salt = "Salt to taste, plus 1 tsp for the pasta water";
  const taste =
    (over: object, unresolved: string[] = []) =>
    ({ requirements, document }: ReturnType<typeof dishOf>) => {
      Object.assign(requirements[0], { display: "to taste" }, over);
      document.ingredients[0].interpretation!.unresolved = unresolved;
    };
  const line = () => lines(written("dish 1: Mash"))[0];
  const cases: Array<[text: string, Parameters<typeof taste>, said: string]> = [
    [
      salt,
      [{ details: ["Additional 4 tsp for the pasta water"] }],
      "to taste salt, plus 4 tsp for the pasta water",
    ],
    // The parser leaves out what it cannot read, so nobody scaled it.
    [
      salt,
      [{}, ["plus 1 tsp for the pasta water"]],
      "to taste salt, “plus 1 tsp for the pasta water” is not scaled",
    ],
    [
      "10 g salt, plus 1 tbsp for the crust",
      [{ display: "40 g" }, ["plus 1 tbsp for the crust"]],
      "40 g salt, “plus 1 tbsp for the crust” is not scaled",
    ],
    [
      "10 g salt, and 1 tbsp for the crust",
      [{ display: "40 g" }, ["and 1 tbsp for the crust"]],
      "40 g salt",
    ],
  ];
  for (const [text, change, said] of cases) {
    const unresolved = change[1];
    expect(
      await notesOf("Add the salt.", [[text, "salt"]], taste(...change)),
    ).toEqual([
      unresolved?.length
        ? total(text, said).replace(":", " as far as the line was read:")
        : total(text, said),
    ]);
    expect(line()!.replace(" (partial interpretation)", "")).toBe(
      text + "Plan: " + said,
    );
  }
  expect(
    await notesOf("Add the salt.", [["1 pinch of salt", "salt"]], taste({})),
  ).toEqual([]);
  expect(line()).toBe("1 pinch of salt");
});

test("a scaled recipe says that its steps are as written, whatever its lines", async () => {
  const document = recipeOf(
    "Lasagna",
    {},
    ["Layer"],
    [{ id: "ragu", label: "Ragù", recipe_id: "ragu", into: "Layer" }],
  );
  document.steps[0].text = "Spread 300 g ragù in the dish.";
  const assembled = (scale: string) => planOf([dishOf("b", document, scale)]);
  let user = await read(assembled("2"), { b: "dish 1: Lasagna" });
  expect(card("Layer (dish 1: Lasagna)")).toHaveTextContent(AS_WRITTEN);
  await user.click(button("Recipe"));
  expect(written("dish 1: Lasagna")).toHaveTextContent(AS_WRITTEN);
  cleanup();
  await read(assembled("1"), { b: "dish 1: Lasagna" });
  expect(card("Layer (dish 1: Lasagna)")).not.toHaveTextContent(AS_WRITTEN);

  // The author keeps the only line at one amount.
  await notesOf("Melt the butter.", [["5 g butter", "butter"]], (dish) => {
    Object.assign(dish.requirements[0], { display: "5 g", scale_factor: "1" });
  });
  expect(written("dish 1: Mash")).toHaveTextContent(AS_WRITTEN);

  // Neither a batch made as written nor one that was not worked out says it.
  for (const [scale, over] of [
    ["1", {}],
    ["2", { problem: "scale_conflict", requirements: undefined }],
  ] as const) {
    cleanup();
    user = await read(
      linking(linkOf(["sauce"], "b", { needed: "100", made: "100" }), [
        batchOf("b", sauce(), [["sauce"]], "100", scale, over),
      ]),
    );
    await user.click(button("Recipe"));
    expect(written("Red sauce for dish 1: Steak")).not.toHaveTextContent(
      AS_WRITTEN,
    );
  }
});

test("a step finds a food by its last word, singular or plural", async () => {
  expect(
    await notesOf("Beat 1 egg into 50 g flour.", [
      ["2 g eggs", "eggs"],
      ["100 g plain flour", "plain flour"],
      ["10 g cherry tomatoes", "cherry tomatoes"],
    ]),
  ).toEqual([
    total("2 g eggs", "8 g eggs"),
    total("100 g plain flour", "400 g plain flour"),
  ]);
  for (const [step, food] of [
    ["Grate 1 potato.", "potatoes"],
    ["Crush the berries.", "berry"],
    ["Stone the olives.", "green olive, pitted"],
    ["Chop an anchovy.", "anchovies"],
  ])
    expect(await notesOf(step, [["1 g x", food]])).toHaveLength(1);
  for (const [step, food] of [
    ["Boil the water.", "oil"],
    ["Peel the eggplant.", "egg"],
    ["Grind the peppercorns.", "corn"],
    ["Follow stage 1.", "spice 1"],
  ])
    expect(await notesOf(step, [["1 g x", food]])).toEqual([]);
});

test("a changed recipe says that its steps are as written, and one that waits gives no amount", async () => {
  format = "traditional";
  const batch = batchOf("b", sauce(), [["sauce"]], "100", "2", {
    inputs: [{ requirement_id: "r-tomato", pending: "custom_scale" } as never],
  });
  batch.document.steps[0].text = "Stew the tomatoes.";
  batch.document.steps.push({ id: "loose", text: "Rest." });
  const user = await read(
    linking(
      linkOf(
        ["sauce"],
        "b",
        { needed: "100", made: "100" },
        { label: "Sauce" },
      ),
      [batch],
    ),
  );
  const said = "Plan: “200 g tomato” waits for you to confirm its amount";
  const red = written("Red sauce for dish 1: Steak");
  expect(red).toHaveTextContent(said);
  expect(red).toHaveTextContent(AS_WRITTEN);
  // The pasta is made as written, so nothing needs saying.
  expect(written("dish 1: Steak")).not.toHaveTextContent(AS_WRITTEN);
  expect(document.body).not.toHaveTextContent("400 g");
  await user.click(button("Diagram"));
  const stew = card("Stew (Red sauce for dish 1: Steak)");
  expect(stew).toHaveTextContent(said);
  expect(stew).toHaveTextContent(AS_WRITTEN);
  expect(card("Toss (dish 1: Steak)")).not.toHaveTextContent(AS_WRITTEN);
  expect(screen.getByRole("region", { name: "Other steps" })).toHaveTextContent(
    AS_WRITTEN,
  );
});

test("a linked portion reads the same at both ends in the recipe", async () => {
  format = "traditional";
  await read(planOf([lasagna()]), meal);
  const cheese = written("Grated cheese for dish 1: Lasagna");
  expect(cheese).toHaveTextContent(
    "60 g to Béchamel for dish 1: Lasagna, as its Cheese · for Whisk sauce",
  );
  expect(cheese).toHaveTextContent(
    "40 g to dish 1: Lasagna, as its Topping · for Bake",
  );
  expect(written("Béchamel for dish 1: Lasagna")).toHaveTextContent(
    "Cheese: 60 g from Grated cheese for dish 1: Lasagna · for Whisk sauce",
  );
  expect(written("dish 1: Lasagna")).toHaveTextContent(
    "Topping: 40 g from Grated cheese for dish 1: Lasagna · for Bake",
  );
});

test("a batch problem says why in both formats", async () => {
  const user = await read(
    linking(
      linkOf(
        ["sauce"],
        "b",
        { needed: "50", unresolved: "50" },
        { label: "Sauce" },
      ),
      [
        batchOf("b", sauce(), [["sauce"]], "50", "1", {
          problem: "scale_conflict",
          requirements: undefined,
        }),
      ],
    ),
  );
  for (const name of ["Diagram", "Recipe"]) {
    await user.click(button(name));
    expect(written("Red sauce for dish 1: Steak")).toHaveTextContent(
      "Not worked out. The recipe's fixed amounts exceed this batch size. Amounts are as the recipe writes them, not what to use here.",
    );
    expect(document.body).toHaveTextContent(
      "Sauce: not worked out. The recipe's fixed amounts exceed this batch size.",
    );
  }
});

test("two dishes of one recipe share no control name in either format", async () => {
  const user = await read(twice(), pair);
  await showStock(user);
  for (const name of ["Diagram", "Recipe"]) {
    await user.click(button(name));
    const found = [
      ...document.querySelectorAll("button, summary, select, [role=article]"),
    ].map(
      (control) =>
        control.getAttribute("aria-label") ??
        (control as HTMLSelectElement).labels?.[0]?.textContent ??
        control.textContent!,
    );
    expect(found.every(Boolean)).toBe(true);
    expect(new Set(found).size).toBe(found.length);
  }
});

test("a reserve of a line that waits shows no authored amount", async () => {
  format = "traditional";
  const document = recipeOf("Mash", { cream: "100 g cream" }, ["Warm", "Stir"]);
  const [warm, stir] = document.engineering!.actions;
  warm.inputs = [{ ...warm.inputs[0], quantity: "60", reference: "A" }];
  stir.inputs = [
    ...stir.inputs,
    { ...warm.inputs[0], quantity: "40", reference: "A" },
  ];
  const mash = dishOf("a", document, "2");
  mash.engineering_inputs = mash.engineering_inputs!.map((input) => ({
    ...input,
    resolved_quantity: null,
  }));
  const user = await read(planOf([mash]), { a: "dish 1: Mash" });
  for (const name of ["Recipe", "Diagram"]) {
    await user.click(button(name));
    expect(screen.queryByText(/80 g|40 g|120 g/)).toBeNull();
  }
});

test("the two formats have the names of the tabs", async () => {
  await read(dinner());
  expect(button("Recipe")).toBeVisible();
  expect(button("Diagram")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /Traditional|Engineering/ }),
  ).toBeNull();
});
