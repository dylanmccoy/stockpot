import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { renderPanel, serve } from "./fakeServer";
import type { Totals } from "./mealApi";
import {
  batchOf,
  dishOf,
  lasagna,
  linkOf,
  needOf,
  planOf,
  previewOf,
  recipeOf,
  rowOf,
  shareOf,
} from "./mealGraph.fixture";
import { MealReference } from "./MealReference";

const names = { a: "dish 1: Lasagna", b: "dish 3: Mash" };
type Props = Parameters<typeof MealReference>[0];

let format: string;
beforeEach(() => {
  format = "traditional";
  serve({ "GET /preferences/recipe-view": () => ({ version: 0, format }) });
});

async function open(plan: Totals | null, over: Partial<Props> = {}) {
  cleanup();
  renderPanel(
    <MealReference
      title="Sunday dinner"
      unsaved=""
      result={plan && previewOf(plan)}
      names={names}
      problems={[]}
      error=""
      onRetry={() => undefined}
      {...over}
    />,
  );
  // The default format has arrived.
  await act(async () => undefined);
  await act(async () => undefined);
  return userEvent.setup();
}
const list = () => screen.getByLabelText("Print format");
/** The sheet as the browser prints it, by whichever command. */
function sheet(kind?: string) {
  if (kind) {
    act(() => void window.dispatchEvent(new Event("afterprint")));
    const select = list() as HTMLSelectElement;
    act(() => {
      select.value = kind;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  act(() => void window.dispatchEvent(new Event("beforeprint")));
  return document.querySelector<HTMLElement>("[data-print-sheet]")!;
}
const both = ["traditional", "engineering"];
const count = (text: string | null, word: string) =>
  text!.split(word).length - 1;
const headings = (page: HTMLElement) =>
  within(page)
    .getAllByRole("heading", { level: 2 })
    .map((h) => h.textContent);
const plainMash = (scale = "4") =>
  dishOf(
    "b",
    recipeOf("Mash", { butter: "10 g butter" }, ["Melt", "Stir"], [], false),
    scale,
  );

test("collapsed pasta prints, and a shared batch prints once", async () => {
  format = "engineering";
  const user = await open(planOf([lasagna()]));
  await user.click(screen.getByRole("button", { name: "Fresh pasta (1)" }));
  for (const kind of both) {
    const page = sheet(kind);
    expect(page).toHaveTextContent("100 g flour");
    expect(page).toHaveTextContent("Roll with care.");
    expect(headings(page)).toEqual([
      "Ragù for dish 1: Lasagna",
      "Béchamel for dish 1: Lasagna",
      "Grated cheese for dish 1: Lasagna",
      "Fresh pasta for dish 1: Lasagna",
      "dish 1: Lasagna",
    ]);
    expect(count(page.textContent, "Grate with care.")).toBe(1);
    // A table split by phases repeats its ingredient column, but no action.
    const grate = within(page).queryAllByRole("article", { name: /^Grate / });
    expect(grate).toHaveLength(kind === "engineering" ? 1 : 0);
    if (kind === "traditional")
      expect(count(page.textContent, "50 g parmesan")).toBe(1);
  }
  // Both ends name their recipe, whichever page they land on.
  const page = sheet("engineering");
  expect(page).toHaveTextContent(
    "[Grated cheese] to Whisk sauce (Béchamel for dish 1: Lasagna)",
  );
  expect(page).toHaveTextContent(
    "[Grated cheese] from Grate (Grated cheese for dish 1: Lasagna)",
  );
  for (const table of page.querySelectorAll(".engineering-table"))
    expect(table.querySelector("thead")).toHaveTextContent("dish 1: Lasagna");
});

test("an omitted dish is absent from the sheet", async () => {
  // The server plans only what the meal includes. The review still lists the rest.
  await open(planOf([lasagna(), plainMash()]), {
    names: { ...names, c: "dish 2: Asparagus" },
  });
  for (const kind of both)
    expect(sheet(kind)).not.toHaveTextContent("Asparagus");
});

test("an unresolved allocation prints its warning in both formats", async () => {
  const document = recipeOf("Steak", { pepper: "5 g pepper" }, ["Sear"]);
  document.ingredients[0].text = "black pepper";
  document.engineering!.totals = [];
  delete document.engineering!.actions[0].inputs[0].quantity;
  const steak = dishOf("a", { ...document, ingredients: [] });
  steak.document = document;
  steak.engineering_inputs![0].resolved_quantity = null;
  await open(planOf([steak]), { names: { a: "dish 1: Steak" } });
  for (const kind of both)
    expect(sheet(kind)).toHaveTextContent("Amount unresolved · Sear");
});

test("the sheet names the meal, its amounts and unsaved changes", async () => {
  format = "engineering";
  const unsaved = "Not saved to the household · unsaved changes.";
  await open(planOf([lasagna(), plainMash()]), { unsaved });
  expect(list()).toHaveValue("engineering");
  const page = sheet();
  expect(page.querySelector(".engineering-table")).not.toBeNull();
  expect(within(page).getByRole("heading", { level: 1 })).toHaveTextContent(
    "Sunday dinner",
  );
  expect(page).toHaveTextContent(unsaved);
  expect(
    [...page.querySelector("ul")!.children].map((li) => li.textContent),
  ).toEqual([
    "Ragù for dish 1: Lasagna · makes 600 g",
    "Béchamel for dish 1: Lasagna · makes 400 g",
    "Grated cheese for dish 1: Lasagna · makes 100 g",
    "Fresh pasta for dish 1: Lasagna · makes 200 g",
    "dish 1: Lasagna · 2×",
    "dish 3: Mash · 4×",
  ]);
  expect(page).toHaveTextContent("10 g butterPlan: 40 g butter");
  await open(planOf([lasagna()]));
  expect(sheet()).not.toHaveTextContent("Not saved");
});

test("print waits for the plan on screen, and the browser command never prints an older one", async () => {
  const print = () => screen.getByRole("button", { name: "Print" });
  for (const [over, why] of [
    [{}, "Nothing to print until the meal is worked out."],
    [
      { error: "No.", result: previewOf(planOf([lasagna()])) },
      "Nothing to print, because the meal could not be worked out.",
    ],
    [{ result: previewOf(null) }, "Nothing to print until the meal is ready."],
  ] as Array<[Partial<Props>, string]>) {
    await open(null, over);
    expect(print()).toBeDisabled();
    expect(screen.getByText(why)).toBeVisible();
    expect(sheet().textContent).toBe("Sunday dinner" + why);
  }
  await open(planOf([lasagna()]));
  const asked = vi.fn();
  vi.stubGlobal("print", asked);
  await userEvent.click(print());
  expect(asked).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[data-print-sheet]")).toBeNull();
});

test("a printed diagram keeps plain dishes and every step", async () => {
  const main = lasagna();
  main.document.steps.push({ id: "loose", text: "Warm the plates." });
  const mash = plainMash();
  mash.document.steps[0].text = "Melt the butter with care.";
  await open(planOf([main, mash]));
  const page = sheet("engineering");
  const all = [
    main.document,
    ...main.batches!.map((batch) => batch.document),
    mash.document,
  ].flatMap((document) => document.steps.map((step) => step.text));
  expect(all).toHaveLength(13);
  for (const text of new Set(all))
    expect(count(page.textContent, text)).toBe(
      all.filter((other) => other === text).length,
    );
  expect(page).toHaveTextContent("10 g butterPlan: 40 g butter");
  const said =
    "Melt the butter with care.Plan: “10 g butter”, in total for this recipe: 40 g butter";
  expect(page).toHaveTextContent(said);
  expect(sheet("traditional")).toHaveTextContent(said);
  for (const kind of both) {
    const printed = sheet(kind).textContent;
    // Once for each recipe that the plan changes, which here is every one.
    expect(count(printed, "Steps are as the author wrote them.")).toBe(6);
  }
});

test("one recipe as two dishes prints two sets of amounts", async () => {
  const steak = recipeOf("Steak", { butter: "10 g butter" }, ["Sear"]);
  await open(planOf([dishOf("a", steak), dishOf("b", steak, "2")]), {
    names: { a: "dish 1: Steak", b: "dish 2: Steak" },
  });
  const page = sheet("traditional");
  expect(headings(page)).toEqual(["dish 1: Steak", "dish 2: Steak"]);
  const [first, second] = page.querySelectorAll(".print-section");
  expect(first).not.toHaveTextContent("Plan:");
  expect(second).toHaveTextContent("Plan: 20 g butter");
  const [one, two] =
    sheet("engineering").querySelectorAll(".engineering-table");
  expect(one).toHaveTextContent("dish 1: Steak");
  expect(one).not.toHaveTextContent("20 g");
  expect(two).toHaveTextContent("dish 2: Steak");
  expect(two).toHaveTextContent("20 g · Sear");
});

const withSauce = (
  use: ReturnType<typeof linkOf> | null,
  over: Partial<Totals> = {},
  batches: Array<ReturnType<typeof batchOf>> = [],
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
        { uses: use ? [use] : [], batches },
      ),
    ],
    over,
  );

test("batch problems, unsettled uses and the use limit print their reason", async () => {
  const lost = { needed: "50", unresolved: "50" };
  const label = { label: "Sauce" };
  const red = recipeOf("Red sauce", { tomato: "200 g tomato" }, ["Stew"]);
  await open(
    withSauce(linkOf(["sauce"], "b", lost, label), {}, [
      batchOf("b", red, [["sauce"]], "50", "1", {
        problem: "scale_conflict",
        requirements: undefined,
      }),
    ]),
  );
  for (const kind of both) {
    const page = sheet(kind);
    expect(page).toHaveTextContent(
      "Not worked out. The recipe's fixed amounts exceed this batch size. Amounts are as the recipe writes them",
    );
    expect(page).toHaveTextContent(
      "Red sauce for dish 1: Lasagna · amount not worked out",
    );
  }
  await open(
    withSauce(linkOf(["sauce"], null, lost, { ...label, flags: ["changed"] })),
  );
  for (const kind of both)
    expect(sheet(kind)).toHaveTextContent(
      "Sauce: not worked out. Changed since last review.",
    );
  await open(
    // Over the limit the server works out no use at all.
    withSauce(null, {
      expansion: { complete: false, problem: "too_many_paths" },
    }),
  );
  for (const kind of both) {
    expect(sheet(kind)).toHaveTextContent("no linked recipe is printed");
    expect(sheet(kind)).toHaveTextContent("Sauce: not worked out.");
  }
  act(() => void window.dispatchEvent(new Event("afterprint")));
  for (const name of ["Recipe", "Diagram"]) {
    await userEvent.click(screen.getByRole("button", { name }));
    expect(
      screen.getByRole("article", { name: /Toss|Written recipe/ }),
    ).toHaveTextContent("Sauce: not worked out.");
  }
});

test("stock states stay off paper, and stored portions say nothing is taken", async () => {
  const user = await open(
    withSauce(
      linkOf(
        ["sauce"],
        null,
        { needed: "50", stored: "20", bought: "30" },
        { label: "Sauce" },
      ),
      {
        required: "short",
        rows: [rowOf("a", "basil", "out")],
        needs: [
          needOf("Basil", [shareOf("a", "basil", "5", { status: "out" })], {
            status: "short",
            shortfall: "5",
            shortfall_min: "5",
          }),
        ],
      },
    ),
  );
  await user.click(screen.getByRole("button", { name: "Show availability" }));
  expect(screen.getByRole("region", { name: "Availability" })).toBeVisible();
  for (const kind of both) {
    const page = sheet(kind);
    expect(page).not.toHaveTextContent(/Short|Missing|Sufficient|Uncertain/);
    expect(page).toHaveTextContent("Sauce: 20 g from stock");
    expect(page).toHaveTextContent("Sauce: 30 g to buy");
    expect(page).toHaveTextContent(
      "Portions from stock are planned only. Nothing is reserved or taken from stock.",
    );
    expect(page.querySelector("button, input, select, summary")).toBeNull();
  }
  await open(planOf([lasagna()]));
  expect(sheet()).not.toHaveTextContent("reserved");
});

test("print says that no dish has a finished diagram", async () => {
  format = "engineering";
  await open(planOf([plainMash()]));
  expect(list()).toHaveValue("traditional");
  expect(screen.getByRole("option", { name: "Diagram" })).toBeDisabled();
  expect(
    screen.getByText(
      "No dish has a finished diagram, so only the recipes can be printed.",
    ),
  ).toBeVisible();
});

test("the two formats have the names of the tabs", async () => {
  await open(planOf([lasagna()]));
  const formats = within(list()).getAllByRole("option");
  expect(formats.map((each) => each.textContent)).toEqual([
    "Recipe",
    "Diagram",
  ]);
});
