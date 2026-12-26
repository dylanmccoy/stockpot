import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { RequestError, type Recipe } from "../api";
import { renderPanel, scripted } from "../fakeServer";
import { curry } from "../lanes.fixture";
import { dishOf, recipeOf } from "../mealGraph.fixture";
import type { Mode } from "../mode";
import { pageReply, recipePage, tab, savedPlan } from "../recipePage.fixture";

const recipe = (over: Partial<Recipe> = {}): Recipe => ({
  ...{ id: "r1", revision_id: "rev1", number: 1, document: curry() },
  ...over,
});
/** 100 g of butter in two steps, and pasta water that goes past a step. */
function pasta(): Recipe {
  const document = recipeOf(
    "Buttered pasta",
    { butter: "100 g butter", salt: "8 g salt" },
    ["Boil", "Toss", "Emulsify"],
  );
  const [boil, toss, emulsify] = document.engineering!.actions;
  const butter = { source: "ingredient" as const, source_id: "butter" };
  boil.inputs = [{ ...butter, source_id: "salt", quantity: "8" }];
  boil.outputs.push({
    ...{ id: "water", label: "Pasta water", quantity: "150", unit: "ml" },
  });
  toss.inputs.push({ ...butter, quantity: "30" });
  emulsify.inputs.push(
    { source: "output", source_id: "water" },
    { ...butter, remainder: true },
  );
  document.steps[1].text = "Toss with 30 g butter.";
  return recipe({ document: { ...document, servings: 4 } });
}
/** The plan of `pasta` for eight servings. */
function eight() {
  const plan = dishOf("d", pasta().document, "2");
  const amounts: Record<string, string> = {
    ...{ "a0 salt": "16", "a1 butter": "60", "a2 butter": "140" },
    "a2 water": "300",
  };
  const engineering_inputs = pasta().document.engineering!.actions.flatMap(
    (action) =>
      action.inputs.map(({ source, source_id }) => ({
        ...{ action_id: action.id, source, source_id },
        resolved_quantity: amounts[action.id + " " + source_id] ?? null,
      })),
  );
  return { ...plan, engineering_inputs, version: 1, revision_id: "rev1" };
}

/** Step 2 for eight servings, as the server writes it. */
const written = {
  ...{ start: 10, end: 14, as_written: false, ingredient_id: "butter" },
  amount: {
    ...{ kind: "measured", value: "60", unit: "g" },
    ...{ min: null, max: null, approximate: false },
  },
};

type Reply = (path: string, method: string, body: unknown) => unknown;
let server: { view: string; plan: object; layout: object; answer: Reply };
let paths: string[];
const request = scripted();
beforeEach(() => {
  sessionStorage.setItem("platform-token", "alice");
  paths = [];
  server = {
    ...{ view: "engineering", plan: { version: 0, revision_id: "rev1" } },
    ...{ layout: {}, answer: () => undefined },
  };
  request.mockImplementation(async (path, method = "GET", body) => {
    paths.push(method + " " + path);
    const own = await server.answer(path, method, body);
    if (own !== undefined) return own;
    if (path.startsWith("/preferences/recipe-view"))
      return { version: 1, format: server.view, effective: server.view };
    if (path.startsWith("/preferences/diagram-layout"))
      return {
        recipe_id: new URLSearchParams(path.split("?")[1]).get("recipe_id"),
        ...{ version: 0, source_revision: null },
        ...{ rows: [], widths: {}, labels: {}, ...server.layout },
      };
    if (path.endsWith("/cooking-plan")) return savedPlan(server.plan);
    return pageReply(path, body);
  });
});

type Page = Parameters<typeof recipePage>[0];
async function open(mode: Mode = "chef", over: Partial<Page> = {}) {
  const page = (more: Partial<Page> = {}) =>
    recipePage({ recipe: recipe(), ...over, ...more });
  const { rerender } = renderPanel(page(), undefined, mode);
  await options();
  return {
    user: userEvent.setup(),
    again: (more: Partial<Page>) => rerender(page(more)),
  };
}
const options = () => screen.findByRole("button", { name: "Diagram options" });
const diagram = () => screen.getByRole("tabpanel", { name: "Diagram" });
const step = (name: string) => screen.getByRole("article", { name });
/** The names of the buttons in the diagram. */
const buttons = () =>
  within(diagram())
    .queryAllByRole("button")
    .map((each) => each.getAttribute("aria-label") ?? each.textContent);

test("what is under … in chef and dev mode", async () => {
  const { user } = await open("chef");
  expect(await options()).toHaveAttribute("aria-expanded", "false");
  expect(buttons()).toEqual(["Diagram options"]);
  expect(within(diagram()).queryByRole("region", { name: "Ingredients" })).toBe(
    null,
  );

  await user.click(await options());
  expect(await options()).toHaveAttribute("aria-expanded", "true");
  const chef = buttons();
  for (const name of [
    ...["Auto", "Table", "Vertical", "Adjust layout"],
    ...["Chicken (4)", "Sauce (6)"],
    "Trace 1 lb chicken (ingredient 1)",
  ])
    expect(chef).toContain(name);
  await user.click(await options());
  expect(buttons()).toEqual(["Diagram options"]);
});

test("“…” is open in dev mode", async () => {
  await open("dev");
  expect(await options()).toHaveAttribute("aria-expanded", "true");
  expect(buttons()).toContain("Adjust layout");
});

test("kitchen view does not arrange", async () => {
  await open("dev", { kitchen: true });
  expect(buttons()).toContain("Vertical");
  expect(buttons()).not.toContain("Adjust layout");
});

test("closing “…” keeps the reading", async () => {
  const { user } = await open("dev");
  const press = (name: string) =>
    user.click(within(diagram()).getByRole("button", { name }));
  await press("Vertical");
  await press("Sauce (6)");
  await press("Trace 1 lb chicken (ingredient 1)");
  const traced = () =>
    within(diagram())
      .getAllByRole("article")
      .filter((each) => each.closest("[data-traced]"))
      .map((each) => each.getAttribute("aria-label"));
  const before = traced();
  expect(before).toContain("Brown");
  expect(before).not.toContain("Stir");

  await user.click(await options());
  expect(diagram()).toHaveTextContent("Tracing 1 lb chicken");
  expect(buttons()).toEqual(["Diagram options", "Clear trace"]);
  expect(traced()).toEqual(before);
  await user.click(tab("Recipe"));
  await user.click(tab("Diagram"));
  await user.click(await options());
  expect(traced()).toEqual(before);
  const chosen = (name: string) =>
    within(diagram()).getByRole("button", { name });
  expect(chosen("Vertical")).toHaveAttribute("aria-pressed", "true");
  expect(chosen("Sauce (6)")).toHaveAttribute("aria-expanded", "false");
  expect(paths.filter((path) => !path.startsWith("GET"))).toEqual(
    paths.filter((path) => path === "POST /components/review"),
  );
});

test("each state of the diagram", async () => {
  // Failed, with “…” closed.
  server.answer = (path) => {
    if (path.startsWith("/preferences/diagram-layout"))
      throw new RequestError("No", 500);
  };
  const { user } = await open("chef");
  const failed =
    "Your saved layout could not load, so the automatic layout is shown.";
  await waitFor(() => expect(diagram()).toHaveTextContent(failed));
  server.answer = () => undefined;
  await user.click(screen.getByRole("button", { name: "Retry layout load" }));
  await waitFor(() => expect(diagram()).not.toHaveTextContent(failed));

  // Changed and not saved.
  await user.click(await options());
  await user.click(screen.getByRole("button", { name: "Adjust layout" }));
  await user.click(
    await screen.findByRole("button", { name: "Move branch Simmer up" }),
  );
  await user.click(await options());
  expect(diagram()).toHaveTextContent("Layout changes are not saved");
});

test("amounts for the servings on the page", async () => {
  server.plan = eight();
  server.answer = (path) =>
    path.startsWith("/recipes/r1?scale=")
      ? {
          ...pasta(),
          step_details: [
            {
              ...{ step_id: "s1", times: [], written_amounts: [written] },
              ingredients: [{ ingredient_id: "butter", food_ids: [] }],
            },
          ],
        }
      : undefined;
  await open("chef", { recipe: pasta() });
  const check = () => {
    expect(step("Toss")).toHaveTextContent("60 g of 200 g butter");
    expect(step("Emulsify")).toHaveTextContent("140 g of 200 g butter");
    expect(step("Emulsify")).toHaveTextContent(
      "Pasta water from Boil · 300 ml (step 1)",
    );
    // One step takes it whole.
    expect(diagram()).toHaveTextContent("16 g salt");
    expect(diagram()).not.toHaveTextContent("16 g of");
  };
  check();
  const user = userEvent.setup();
  await user.click(await options());
  await user.click(screen.getByRole("button", { name: "Vertical" }));
  await user.click(await options());
  check();
  // The words of the Recipe tab.
  expect(step("Toss")).toHaveTextContent("Toss with 60 g butter.");
});

test("what the plan changes", async () => {
  const plan = eight();
  const [butter, salt] = plan.requirements;
  Object.assign(butter, { display: "150 g", food: "oil" });
  butter.selection = {
    ...butter.selection,
    ...{ substitute: "oil", substitution_factor: "3/4" },
  };
  salt.included = false;
  Object.assign(plan.engineering_inputs[0], {
    ...{ omitted: true, resolved_quantity: null },
  });
  Object.assign(plan, { changed_results: ["water"] });
  const water = plan.engineering_inputs.find((i) => i.source_id === "water")!;
  Object.assign(water, { resolved_quantity: null });
  server.plan = plan;
  await open("chef", { recipe: pasta() });
  const table = screen.getByRole("table");
  const row = (text: string) =>
    within(table)
      .getAllByRole("rowheader")
      .find((each) => each.textContent!.includes(text))!;
  expect(row("salt")).toHaveTextContent("Omitted");
  expect(row("salt").querySelector("s")).toHaveTextContent("salt");
  expect(row("butter")).toHaveTextContent("Plan: 150 g oil (substitute)");
  expect(row("butter").querySelector("s")).toBeNull();
  expect(step("Emulsify")).toHaveTextContent(
    "Pasta water from Boil · 150 mlPlan: Not worked out",
  );
});

test("a share of a food that the plan only estimates", async () => {
  const plan = eight();
  const [butter] = plan.requirements;
  Object.assign(butter, { display: "150 g", food: "oil", estimated: true });
  butter.selection = {
    ...butter.selection,
    ...{ substitute: "oil", substitution_factor: "3/4" },
  };
  server.plan = plan;
  await open("chef", { recipe: pasta() });
  expect(step("Toss")).toHaveTextContent(
    "Plan: 45 g of approximately 150 g oil (substitute)",
  );
});

test("a conflict shows after “…” is closed", async () => {
  let answer!: (reason: unknown) => void;
  server.answer = (path, method) =>
    method === "PUT" && path.startsWith("/preferences/diagram-layout")
      ? new Promise((_, reject) => (answer = reject))
      : undefined;
  const { user } = await open("chef");
  await user.click(await options());
  const press = (name: string) =>
    user.click(within(diagram()).getByRole("button", { name }));
  await press("Adjust layout");
  await press("Move branch Simmer up");
  await press("Save layout");
  await user.click(await options());
  const detail = { code: "layout_changed", message: "Layout changed" };
  await act(async () => answer(new RequestError("Changed", 409, detail)));
  expect(within(diagram()).getByRole("alert")).toHaveTextContent(
    "Your layout was saved elsewhere. Your arrangement is kept here.",
  );
  expect(buttons()).toEqual([
    ...["Diagram options", "Load the saved layout", "Save mine instead"],
  ]);
  // It says so once, also where the arrangement is open.
  await user.click(await options());
  expect(within(diagram()).getAllByRole("alert")).toHaveLength(1);
});

test("a late reply for another recipe", async () => {
  let answer!: (reply: object) => void;
  server.answer = (path) =>
    path === "/recipes/r1/cooking-plan"
      ? new Promise((resolve) => (answer = resolve))
      : undefined;
  const page = (id: string, title: string) => {
    const made = pasta();
    return recipePage({
      recipe: { ...made, id, document: { ...made.document, title } },
    });
  };
  const { rerender } = renderPanel(page("r1", "First"), undefined, "chef");
  await waitFor(() => expect(answer).toBeDefined());
  rerender(page("r2", "Second"));
  await options();
  await act(async () => answer(savedPlan(eight())));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Second");
  expect(step("Toss")).toHaveTextContent("30 g of 100 g butter");
  expect(diagram()).not.toHaveTextContent("200 g");
});

test("no ID in chef mode", async () => {
  const { user } = await open("chef");
  await user.click(await options());
  for (const each of diagram().querySelectorAll("details")) each.open = true;
  const said = [
    diagram().textContent,
    ...buttons(),
    ...within(diagram())
      .getAllByRole("article")
      .map((each) => each.getAttribute("aria-label")),
  ].join("\n");
  expect(said).not.toMatch(/temp:|\ba\d\b|\bo\d\b|rev1|undefined|null/);
});
