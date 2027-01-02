import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { RequestError, type Recipe, type StepDetails } from "./api";
import { drawnBy, listOf, reviewOf } from "./diagramCheck/review.fixture";
import { renderPanel, scripted } from "./fakeServer";
import {
  batchOf,
  dishOf,
  linkOf,
  planOf,
  previewOf,
  recipeOf,
} from "./mealGraph.fixture";
import type { Mode } from "./mode";
import { Toaster } from "./parts/Toast";
import type { Summary } from "./recipe/useAmounts";
import { food, kitchen } from "./stock/stockKitchen";
import {
  pageOpened,
  recipePage,
  summaryOf,
  tab,
  savedPlan,
} from "./recipePage.fixture";

/** Butter toast for 4 servings. Its first step names the butter. */
function toast(over: Partial<Recipe> = {}): Recipe {
  const document = recipeOf(
    "Butter toast",
    { butter: "100 g butter", bread: "200 g bread" },
    ["Melt", "Toast"],
    [],
    false,
  );
  document.servings = 4;
  for (const { id, interpretation } of document.ingredients)
    interpretation!.requirements[0].choices[0].food_id = "f-" + id;
  document.steps[0].text = "Melt 100 g butter for 5 minutes.";
  return {
    ...{ id: "r1", revision_id: "rev1", number: 1, document },
    ...{ last_note: null, step_details: steps("100"), ...over },
  };
}
const steps = (grams: string): StepDetails[] => [
  {
    step_id: "s0",
    times: [{ start: 22, end: 31, min_seconds: 300, max_seconds: 300 }],
    written_amounts: [
      {
        ...{ start: 5, end: 10, as_written: false, ingredient_id: "butter" },
        amount: {
          ...{ kind: "measured", value: grams, unit: "g" },
          ...{ min: null, max: null, approximate: false },
        },
      },
    ],
    ingredients: [{ ingredient_id: "butter", food_ids: [] }] as never,
  },
];

const at = (ingredient_id: string | null, path: string[] = []) => ({
  path,
  ingredient_id,
});
const KEPT = { id: "f-butter", name: "Butter" };
const butter = { food_id: "f-butter", name: "Butter", lines: [at("butter")] };
const lacksButter: Partial<Summary> = {
  ...{ status: "missing", food_count: 2 },
  ...{ missing: [butter], missing_count: 1 },
};

type Sent = { path: string; method: string; body: Record<string, unknown> };
/** What the server holds in a test. `answer` may take over any reply. */
let world: {
  recipe: Recipe;
  plan: object;
  view: string;
  summary: (scale: string) => Partial<Summary>;
  uses: Parameters<typeof dishOf>[3];
  answer: (asked: Sent) => unknown;
};
let calls: Sent[];
const request = scripted();
const number = (scale: string) => {
  const [over, under = "1"] = scale.split("/");
  return String(Number(over) / Number(under));
};
beforeEach(() => {
  sessionStorage.setItem("platform-token", "alice");
  calls = [];
  world = {
    ...{ recipe: toast(), plan: { version: 0, revision_id: "rev1" } },
    ...{ view: "traditional", summary: () => ({}), uses: {} },
    answer: () => undefined,
  };
  request.mockImplementation(async (path, method = "GET", body) => {
    const asked = { path, method, body: body as Sent["body"] };
    calls.push(asked);
    const own = await world.answer(asked);
    if (own !== undefined) return own;
    const { recipe } = world;
    const scale = new URLSearchParams(path.split("?")[1]).get("scale") ?? "1";
    if (path.startsWith("/recipe-summaries/"))
      return summaryOf({
        plan_version: path.includes("plan=true")
          ? (world.plan as { version: number }).version
          : null,
        ...{ scale, ...world.summary(scale) },
      });
    if (path.includes("?scale="))
      return { ...recipe, step_details: steps(String(100 * +number(scale))) };
    if (path.endsWith("/cooking-plan")) return savedPlan(world.plan);
    if (path === "/meals/preview") {
      const { factor } = (body as { dishes: Array<{ factor: string }> })
        .dishes[0];
      return previewOf(
        planOf([
          {
            ...dishOf(
              "temp:recipe",
              recipe.document,
              number(factor),
              world.uses,
            ),
            scale: factor,
          },
        ]),
      );
    }
    if (path.startsWith("/preferences/recipe-view"))
      return {
        ...{ version: 0, format: "traditional", recipe_override: null },
        effective: world.view,
      };
    if (path.startsWith("/preferences/diagram-layout"))
      return {
        ...{ recipe_id: "r1", version: 0, source_revision: null },
        ...{ rows: [], widths: {}, labels: {} },
      };
    if (path === "/components/review")
      return {
        links: (body as { components: Array<{ id: string }> }).components.map(
          ({ id }) => ({ id, flags: [], reviewed: null, current: null }),
        ),
      };
    return undefined;
  });
});

type Props = Partial<Parameters<typeof recipePage>[0]>;
async function open(over: Props = {}, mode: Mode = "chef") {
  const draw = (props: Props = {}) => (
    <>
      {recipePage({ recipe: world.recipe, ...over, ...props })}
      <Toaster />
    </>
  );
  const view = renderPanel(draw(), undefined, mode);
  await pageOpened();
  return {
    ...view,
    user: userEvent.setup(),
    again: (props: Props) => view.rerender(draw(props)),
  };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const region = (name: string) => within(screen.getByRole("region", { name }));
const words = (name: "Ingredients" | "Steps") =>
  region(name)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
const strip = () => screen.getByRole("region", { name: "What is missing" });
const scalesAsked = () =>
  calls.flatMap(({ path }) =>
    path.startsWith("/recipe-summaries/")
      ? [decodeURIComponent(path.split("scale=")[1])]
      : [],
  );
/** Holds back every reply that `which` picks, until the test sends it. */
function hold(which: (asked: Sent) => boolean) {
  const waiting: Array<() => void> = [];
  const others = world.answer;
  world.answer = (asked) =>
    which(asked)
      ? new Promise((resolve) => waiting.push(() => resolve(others(asked))))
      : others(asked);
  return { waiting, send: (i: number) => act(async () => waiting[i]()) };
}

/** Opens the menu, which is there a moment after the press. */
const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(button("More actions"));
  await screen.findAllByRole("menuitem");
};
test("the menu in chef and dev mode", async () => {
  const names = () =>
    screen.getAllByRole("menuitem").map((item) => item.textContent);
  const { user, unmount } = await open();
  await openMenu(user);
  expect(names()).toEqual([
    ...["Edit recipe", "Print", "Kitchen view", "Change what I use"],
    ...["Units and measurements", "Past cooks", "History"],
    ...["Change picture", "Make a variant", "Archive"],
  ]);
  unmount();

  world.recipe = toast({ source_import_id: "i" });
  world.recipe.document.engineering = {
    ...{ complete: true, totals: [], actions: [] },
  };
  const dev = await open({}, "dev");
  await openMenu(dev.user);
  expect(names()).toEqual([
    ...["Edit recipe", "Print", "Kitchen view", "Change what I use"],
    ...[
      "Units and measurements",
      "How this recipe opens",
      "Past cooks",
      "History",
      "Change picture",
      "Make a variant",
    ],
    ...["Check the web page again", "Where it came from", "Archive"],
    ...["Convert to engineering", "Prompt exchange", "Edit YAML / JSON"],
    ...["Export YAML", "Export JSON"],
  ]);
});

test.each(["chef", "dev"] as const)(
  "nothing stands below a recipe until it is chosen in the menu: %s mode",
  async (mode) => {
    world.recipe = toast({ source_import_id: "i", number: 3 });
    world.recipe.document.engineering = {
      ...{ complete: true, totals: [], actions: [] },
    };
    const { user } = await open({}, mode);
    const tools = () =>
      screen
        .queryAllByRole("group")
        .filter((each) => each.id.startsWith("recipe-tool-"));
    expect(tools()).toEqual([]);
    expect(screen.queryByText(/^Revision \d/)).toBeNull();
    for (const name of [/History and life/, /Edit recipe/, "Library"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    for (const name of [
      ...["Change what I use", "Print", "Units and measurements"],
      ...["How this recipe opens", "Check the web page again"],
      "Where it came from",
    ]) {
      await openMenu(user);
      await user.click(screen.getByRole("menuitem", { name }));
      const [tool, ...others] = tools();
      expect(others).toEqual([]);
      expect(tool).toHaveAccessibleName(name);
      await waitFor(() =>
        expect(tool).toContainElement(document.activeElement as HTMLElement),
      );
      expect(tool.querySelector("[data-old]")).toBeNull();
      if (name === "Check the web page again") {
        await screen.findByText(/^This fetches the web page/);
        // Reading the saved copy again is for dev mode.
        expect(
          screen.queryAllByText("Preview extraction regeneration"),
        ).toHaveLength(mode === "dev" ? 1 : 0);
      }
      await user.click(within(tool).getByRole("button", { name: "Close" }));
      expect(tools()).toEqual([]);
      expect(button("More actions")).toHaveFocus();
    }
  },
);

test.each(["chef", "dev"] as const)(
  "the browser's own print command needs no tool: %s mode",
  async (mode) => {
    await open({}, mode);
    act(() => void window.dispatchEvent(new Event("beforeprint")));
    expect(document.querySelector("[data-print-sheet]")).toHaveTextContent(
      world.recipe.document.ingredients[0].text,
    );
    act(() => void window.dispatchEvent(new Event("afterprint")));
  },
);

test("a tool from the menu opens alone and takes the focus", async () => {
  const { user } = await open();
  expect(screen.queryByRole("group", { name: "Print" })).toBeNull();
  await openMenu(user);
  await user.click(screen.getByRole("menuitem", { name: "Print" }));
  const print = screen.getByRole("group", { name: "Print" });
  await waitFor(() => expect(print).toHaveFocus());
  await openMenu(user);
  await user.click(
    screen.getByRole("menuitem", { name: "Units and measurements" }),
  );
  const units = screen.getByRole("group", { name: "Units and measurements" });
  await waitFor(() => expect(units).toHaveFocus());
  expect(print).not.toBeVisible();
  await user.click(within(units).getByRole("button", { name: "Close" }));
  expect(units).not.toBeVisible();
  expect(button("More actions")).toHaveFocus();
});

test("each state of the page", async () => {
  world.recipe = toast({ last_note: "Less salt next time" });
  const summaries = hold(({ path }) => path.startsWith("/recipe-summaries/"));
  const { user } = await (async () => {
    const view = renderPanel(
      recipePage({ recipe: world.recipe }),
      vi.fn(),
      "chef",
    );
    return { ...view, user: userEvent.setup() };
  })();
  // It reads before anything has arrived.
  expect(words("Ingredients")).toEqual(["100 g butter", "200 g bread"]);
  expect(screen.getByText("Looking at what you have…")).toBeVisible();
  await waitFor(() => expect(summaries.waiting).toHaveLength(1));
  world.answer = () => {
    throw new RequestError("Too busy.", 503);
  };
  await summaries.send(0);
  await pageOpened();
  expect(screen.getByText("“Less salt next time”")).toBeVisible();
  expect(strip()).toHaveTextContent("You have everything");

  await user.click(button("More servings"));
  expect(
    await screen.findByText(
      "The amounts for 5 servings could not be worked out. They are still for 4 servings.",
    ),
  ).toBeVisible();
});

test("what is missing can be asked again after an error", async () => {
  let down = true;
  world.answer = ({ path }) => {
    if (down && path.startsWith("/recipe-summaries/"))
      throw new RequestError("Too busy.", 503);
  };
  const { user } = await open();
  expect(
    await screen.findByText("What is missing could not be worked out."),
  ).toBeVisible();
  expect(screen.getByText("Too busy.")).toBeVisible();
  down = false;
  await user.click(button("Try again"));
  await waitFor(() => expect(strip()).toHaveTextContent("You have everything"));
});

test("no note shows when there is none", async () => {
  await open();
  expect(screen.queryByText("Last time")).toBeNull();
});

test("servings and batches", async () => {
  const { user, unmount } = await open();
  for (const [name, shown, butter] of [
    ["Fewer servings", "3 servings", "75 g butter"],
    ["More servings", "4 servings", "100 g butter"],
    ["More servings", "5 servings", "125 g butter"],
    ["More servings", "6 servings", "150 g butter"],
  ]) {
    await user.click(button(name));
    expect(screen.getByText(shown.split(" ")[0])).toBeVisible();
    await waitFor(() => expect(words("Ingredients")[0]).toBe(butter));
  }
  expect(words("Steps")[0]).toContain("Melt 150 g butter for 5 minutes.");
  expect(scalesAsked()).toEqual(["1", "3/4", "1", "5/4", "3/2"]);
  unmount();

  calls = [];
  world.recipe = toast();
  delete world.recipe.document.servings;
  const batch = await open();
  const amount = () => button("More batches").parentElement!.textContent;
  expect(amount()).toBe("−1 batch+");
  await batch.user.click(button("Fewer batches"));
  expect(amount()).toBe("−½ batch+");
  expect(button("Fewer batches")).toHaveAttribute("aria-disabled", "true");
  await batch.user.click(button("More batches"));
  await batch.user.click(button("More batches"));
  expect(amount()).toBe("−1½ batches+");
  await batch.user.click(button("More batches"));
  expect(amount()).toBe("−2 batches+");
  await waitFor(() => expect(words("Ingredients")[0]).toBe("200 g butter"));
  expect(new Set(scalesAsked())).toEqual(new Set(["1", "1/2", "3/2", "2"]));
});

test("a refused scale keeps the old amounts", async () => {
  let refuses = true;
  world.answer = ({ path }) => {
    if (refuses && path === "/meals/preview")
      throw new RequestError("Scaled allocations exceed the total", 422);
  };
  const { user } = await open();
  await user.click(button("Fewer servings"));
  expect(
    await screen.findByText(
      "The amounts for 3 servings could not be worked out. They are still for 4 servings.",
    ),
  ).toBeVisible();
  expect(words("Ingredients")).toEqual(["100 g butter", "200 g bread"]);
  expect(words("Steps")[0]).toContain("Melt 100 g butter");
  refuses = false;
  await user.click(button("Try again"));
  await waitFor(() => expect(words("Ingredients")[0]).toBe("75 g butter"));
  expect(screen.queryByText(/could not be worked out/)).toBeNull();
});

test("the last press wins", async () => {
  world.summary = (scale) => (scale === "1" ? {} : lacksButter);
  const { user } = await open();
  const late = hold(({ path }) => path === "/meals/preview");
  await user.click(button("More servings"));
  await user.click(button("More servings"));
  expect(screen.getByText("Amounts are still for 4 servings")).toBeVisible();
  expect(words("Ingredients")[0]).toBe("100 g butter");
  expect(words("Steps")[0]).toContain("Melt 100 g butter");
  expect(strip()).toHaveTextContent("You have everything");
  await late.send(1);
  expect(words("Ingredients")[0]).toBe("150 g butterMissing");
  expect(words("Steps")[0]).toContain("Melt 150 g butter");
  expect(strip()).toHaveTextContent("Missing butter");
  await late.send(0);
  expect(words("Ingredients")[0]).toBe("150 g butterMissing");
  expect(screen.queryByText(/Amounts are still for/)).toBeNull();
});

test("a press goes by the servings that the page says, not by the amounts still on it", async () => {
  world.summary = () => lacksButter;
  const { user } = await open();
  hold(({ path }) => path === "/meals/preview");
  await user.click(button("More servings"));
  expect(screen.getByText("Amounts are still for 4 servings")).toBeVisible();
  await user.click(button("Add to Shopping"));
  const added = calls.find(({ path }) => path === "/shopping-list/recipes")!;
  expect(added.body.recipes).toEqual([{ recipe_id: "r1", scale: "5/4" }]);
});

test("a late reply for another recipe", async () => {
  const { user, again } = await open();
  const late = hold(({ path }) => path.includes("/r1?scale="));
  await user.click(button("More servings"));
  world.recipe = toast({ id: "r2", revision_id: "rev2" });
  world.recipe.document.title = "Garlic toast";
  world.summary = () => ({ id: "r2", revision_id: "rev2" });
  again({ recipe: world.recipe });
  await pageOpened();
  world.answer = () => undefined;
  world.summary = () => lacksButter;
  for (const i of late.waiting.keys()) await late.send(i);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Garlic toast",
  );
  expect(words("Ingredients")).toEqual(["100 g butter", "200 g bread"]);
  expect(strip()).toHaveTextContent("You have everything");
});

/** The cook's plan for a scale, with changes to its two lines. */
const planned = (scale: string, over: object = {}, revision_id = "rev1") => ({
  ...dishOf("d", world.recipe.document, scale),
  ...{ version: 1, revision_id, ...over },
});

test("opens at the plan, and one press goes back", async () => {
  world.plan = planned("2");
  const { user } = await open();
  expect(words("Ingredients")).toEqual(["200 g butter", "400 g bread"]);
  expect(screen.getByText(/^From your cooking plan/)).toBeVisible();
  await user.click(button("Back to 4 servings"));
  await waitFor(() => expect(words("Ingredients")[0]).toBe("100 g butter"));
  expect(screen.queryByText(/^From your cooking plan/)).toBeNull();
  expect(
    screen.getByText("Your cooking plan is for 8 servings."),
  ).toBeVisible();
  expect(calls.filter(({ method }) => method !== "GET")).toEqual([
    expect.objectContaining({ path: "/meals/preview" }),
  ]);
});

test("an archived recipe goes back from its plan too", async () => {
  world.recipe = toast({ archived: true });
  world.plan = planned("2");
  const { user } = await open();
  expect(words("Ingredients")).toEqual(["200 g butter", "400 g bread"]);
  await user.click(button("Back to 4 servings"));
  await waitFor(() => expect(words("Ingredients")[0]).toBe("100 g butter"));
  expect(screen.queryByText(/could not be worked out/)).toBeNull();
  expect(calls.some(({ path }) => path === "/meals/preview")).toBe(false);
});

test("a save by someone else never mixes two revisions", async () => {
  const onReload = vi.fn();
  const { user } = await open({ onReload });
  await user.click(button("More servings"));
  await waitFor(() => expect(words("Ingredients")[0]).toBe("125 g butter"));
  // The other revision needs saffron, which the lines on this page do not have.
  world.summary = () => ({ ...lacksButter, revision_id: "rev2" });
  await user.click(button("Fewer servings"));
  expect(
    await screen.findByText(
      "Someone changed this recipe. This page still shows the earlier one, for 5 servings.",
    ),
  ).toBeVisible();
  expect(strip()).toHaveTextContent("You have everything");
  await user.click(button("Load the latest recipe"));
  expect(onReload).toHaveBeenCalled();
});

test("a recipe that changed while it opened", async () => {
  const onReload = vi.fn();
  world.summary = () => ({ ...lacksButter, revision_id: "rev2" });
  await open({ onReload });
  expect(screen.queryByRole("region", { name: "What is missing" })).toBeNull();
  expect(screen.getByText(/^Someone changed this recipe/)).toBeVisible();
  expect(screen.queryByText(/could not be worked out/)).toBeNull();
});

test("a late plan", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    world.plan = planned("2");
    const late = hold(({ path }) => path.endsWith("/cooking-plan"));
    renderPanel(recipePage({ recipe: world.recipe }), undefined, "chef");
    await act(async () => vi.advanceTimersByTime(2100));
    await pageOpened();
    await late.send(0);
    expect(words("Ingredients")[0]).toBe("100 g butter");
    expect(
      await screen.findByText("Your cooking plan is for 8 servings."),
    ).toBeVisible();
    fireEvent.click(button("Show 8 servings"));
    await waitFor(() => expect(words("Ingredients")[0]).toBe("200 g butter"));
    expect(screen.queryByText(/^Your cooking plan is for/)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("a plan of an earlier revision", async () => {
  world.plan = planned("2", {}, "rev0");
  await open();
  expect(words("Ingredients")).toEqual(["100 g butter", "200 g bread"]);
  expect(
    screen.getByText(/The recipe changed after you saved your cooking plan/),
  ).toBeVisible();
});

/** What the browser prints now. */
function printed() {
  act(() => void window.dispatchEvent(new Event("beforeprint")));
  const sheet = document.querySelector("[data-print-sheet]")!.textContent;
  act(() => void window.dispatchEvent(new Event("afterprint")));
  return sheet;
}

test("print follows the servings on the page, beside a plan of an earlier revision too", async () => {
  world.recipe.document.steps[1].text = "Toast in 2 glugs oil.";
  world.plan = planned("3", {}, "rev0");
  const { user } = await open();
  await user.click(button("More servings"));
  await waitFor(() => expect(scalesAsked()).toContain("5/4"));
  await user.click(button("Fewer servings"));
  await waitFor(() => expect(scalesAsked()).toContain("1"));
  expect(printed()).toContain("For 4 servings");
  for (let n = 0; n < 4; n++) await user.click(button("More servings"));
  await waitFor(() => expect(words("Ingredients")[0]).toBe("200 g butter"));
  const sheet = printed();
  expect(sheet).toContain("For 8 servings");
  expect(sheet).toContain(
    "The recipe changed after you saved your cooking plan",
  );
  expect(sheet).toContain("Plan: 200 g");
  expect(sheet).toContain("Melt 200 g butter for 5 minutes.");
  expect(sheet).toContain("Toast in 2 glugs (not scaled) oil.");
});

test("each step in the diagram follows the servings on the page", async () => {
  world.recipe.document = {
    ...recipeOf("Butter toast", { butter: "100 g butter" }, ["Melt"]),
    ...{ servings: 4 },
  };
  world.recipe.document.steps[0].text = "Melt 100 g butter for 5 minutes.";
  world.recipe.document.steps.push({ id: "loose", text: "Add 2 glugs oil." });
  world.plan = planned("2");
  const { user } = await open();
  await user.click(tab("Diagram"));
  const diagram = screen.getByRole("tabpanel", { name: "Diagram" });
  expect(within(diagram).queryByText(/Melt 100 g butter/)).toBeNull();
  expect(within(diagram).getAllByText(/Melt 200 g butter/)).toHaveLength(1);
  // The list of actions has it too.
  await user.click(button("Diagram options"));
  expect(within(diagram).getAllByText(/Melt 200 g butter/)).toHaveLength(2);
  expect(diagram).toHaveTextContent("Add 2 glugs (not scaled) oil.");
});

test("a step keeps the amount of a line that keeps its own", async () => {
  const [, bread] = planned("2").requirements;
  world.recipe.document.ingredients[0] = {
    ...{ id: "butter", text: "100 dl butter", interpretation: null },
  };
  world.plan = planned("2", { requirements: [bread] });
  await open();
  expect(words("Ingredients")[0]).toBe("100 dl butter (not scaled)");
  expect(words("Steps")[0]).toContain("Melt 100 g (not scaled) butter");
});

test("the page waits for what is above it", async () => {
  const { again } = await open();
  again({ waiting: true });
  expect(screen.getByRole("article")).toHaveClass("controls-later");
  again({ waiting: false });
  expect(screen.getByRole("article")).not.toHaveClass("controls-later");
});

test("servings between two whole numbers", async () => {
  world.plan = { ...planned("2"), scale: "1/3" };
  const { user } = await open();
  const shown = () => button("More servings").parentElement!.textContent;
  expect(shown()).toBe("−1⅓ servings+");
  await user.click(button("Fewer servings"));
  expect(shown()).toBe("−1 serving+");
  await waitFor(() => expect(scalesAsked()).toContain("1/4&plan=true"));
  expect(button("Fewer servings")).toHaveAttribute("aria-disabled", "true");
  expect(await screen.findByText("1 serving is the least.")).toBeVisible();
});

test("the limits of the servings", async () => {
  world.plan = { ...planned("1000") };
  await open();
  expect(button("More servings")).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText("4000 servings is the most.")).toBeVisible();
});

test("a step with a food that the plan changes", async () => {
  const [first, second] = planned("2").requirements;
  const kept = {
    ...first,
    ...{ display: "100 g", scale_factor: "1" },
    selection: { ...first.selection, scale_mode: "fixed" },
  };
  world.plan = planned("2", { requirements: [kept, second] });
  await open();
  expect(words("Ingredients")[0]).toBe("100 g butterPlan: 100 g butter");
  expect(words("Steps")[0]).toContain("Melt 100 g (not scaled) butter");
  expect(words("Steps")[0]).toContain("Plan: 100 g butter in all");
  expect(document.body).not.toHaveTextContent("200 g butter");
});

test("the strip beside a changed plan", async () => {
  const [first, second] = planned("1").requirements;
  world.plan = planned("1", {
    requirements: [{ ...first, included: false }, second],
  });
  // The server judges what the plan takes, and that is without the butter.
  world.summary = () => ({});
  await open();
  expect(scalesAsked()).toContain("1&plan=true");
  expect(strip()).toHaveTextContent("You have everything");
  expect(strip()).not.toHaveTextContent("as written");
  expect(words("Ingredients")[0]).toBe("100 g butterPlan: Omitted");
});

const doubt = {
  ...{ text: "200 g bread, plus 2 cups broth", lines: [at("bread")] },
  remarks: ["plus 2 cups broth"],
  causes: [{ cause: "remark" as const, food: null }],
};
test.each<[string, Partial<Summary>, string, boolean]>([
  ["ready", {}, "You have everything", false],
  [
    "one missing",
    lacksButter,
    "Missing butterYou have the other oneAdd to Shopping",
    true,
  ],
  [
    "missing and unsure",
    {
      ...{ ...lacksButter, food_count: 3 },
      ...{ unsure: [doubt], unsure_count: 1 },
    },
    "Missing butterYou have 2 othersNot sure about “200 g bread, plus 2 cups broth”Add to Shopping",
    true,
  ],
  [
    "all missing",
    {
      ...lacksButter,
      missing: [
        butter,
        { food_id: "f-bread", name: "Bread", lines: [at("bread")] },
      ],
      missing_count: 2,
    },
    "Missing butter and breadAdd to Shopping",
    true,
  ],
  [
    "unsure",
    { status: "unsure", unsure: [doubt], unsure_count: 1 },
    "Not sure you have everythingNot sure about “200 g bread, plus 2 cups broth”Add to Shopping",
    true,
  ],
  [
    "nothing to check",
    { status: "unsure", food_count: 0 },
    "No ingredients to check",
    false,
  ],
])("the strip for each status: %s", async (_, summary, text, adds) => {
  world.summary = () => summary;
  await open();
  expect(strip().textContent).toBe(text);
  expect(
    screen.queryAllByRole("button", { name: "Add to Shopping" }),
  ).toHaveLength(adds ? 1 : 0);
});

test("marks on lines and links", async () => {
  world.recipe = toast();
  world.recipe.document.components = [
    { id: "u", label: "Red sauce", recipe_id: "sauce", amount: "1", unit: "g" },
  ] as never;
  const supply = {
    ...{ needed: "5", coverage: "unknown", review: ["untracked"] },
    food: { id: "f", name: "Red sauce" },
  };
  world.uses = { uses: [linkOf(["u"], null, supply as never)] };
  world.summary = () => ({
    ...lacksButter,
    unsure: [
      {
        ...{ text: "100 g butter", lines: [at("butter")], remarks: [] },
        causes: [{ cause: "needs_count", food: KEPT }],
      },
      {
        ...{ text: "Red sauce", lines: [at(null, ["u"])], remarks: [] },
        causes: [{ cause: "cannot_tell", food: null }],
      },
    ],
    unsure_count: 2,
  });
  await open();
  expect(words("Ingredients")).toEqual([
    "100 g butterMissingNot sure",
    "200 g bread",
  ]);
  const links = region("Outputs and linked recipes");
  expect(await links.findByText("Not sure")).toBeVisible();
  const maybe = "You may have Red sauce, but it is not counted";
  expect(links.getByText(maybe)).toBeVisible();
  expect(strip()).toHaveTextContent(maybe);
});

const item = (name: string, over: object = {}) => ({
  ...{ id: name, name, status: "missing", optional: false, result: "added" },
  ...{ amount: "100", unit: "g", earlier_amount: null, earlier_unit: null },
  ...over,
});
/** Answers adding with these items, one list for each press. */
const adds = (...presses: object[][]) => {
  const before = world.answer;
  let press = 0;
  world.answer = (asked) =>
    asked.path === "/shopping-list/recipes"
      ? { items: presses[Math.min(press++, presses.length - 1)] }
      : before(asked);
};
const add = () => button("Add to Shopping");

test("what one press says", async () => {
  world.summary = () => ({
    ...{ ...lacksButter, unsure: [doubt], unsure_count: 1 },
  });
  adds(
    [
      item("Butter"),
      item("Bread", { status: "unsure" }),
      item("Oil", { status: "low" }),
      item("Parsley", { optional: true }),
    ],
    [item("Butter", { result: "kept" })],
    [
      item("Butter", {
        ...{ result: "changed", amount: "200" },
        ...{ earlier_amount: "100", earlier_unit: "g" },
      }),
    ],
  );
  const { user, unmount } = await open();
  await user.click(add());
  expect(
    await screen.findByText(
      "Added Butter. Not sure about Bread. Running low: Oil. Optional: Parsley. Not on the list: plus 2 cups broth",
    ),
  ).toBeVisible();
  expect(strip()).toHaveTextContent("Not on the list: plus 2 cups broth");
  expect(strip()).toHaveTextContent("On the shopping list");
  expect(words("Ingredients")[0]).toBe("100 g butterMissing");
  expect(calls.find(({ path }) => path === "/shopping-list/recipes")).toEqual(
    expect.objectContaining({
      body: {
        operation_id: expect.any(String),
        recipes: [{ recipe_id: "r1", scale: "1" }],
      },
    }),
  );
  unmount();

  const second = await open();
  await second.user.click(add());
  expect(await screen.findByText(/^Already on the list: Butter/)).toBeVisible();
  await second.user.click(button("More servings"));
  await second.user.click(add());
  expect(
    await screen.findByText(/^Butter: now 200 g, was 100 g/),
  ).toBeVisible();
});

test("nothing added is not called added", async () => {
  world.summary = () => ({
    ...{ status: "unsure", unsure: [doubt], unsure_count: 1 },
  });
  adds([]);
  const { user } = await open();
  await user.click(add());
  expect(
    await screen.findByText(
      "Nothing was added. Not on the list: plus 2 cups broth",
    ),
  ).toBeVisible();
  expect(strip()).toHaveTextContent("Nothing was added");
  expect(strip()).not.toHaveTextContent("On the shopping list");
});

test("a lost reply", async () => {
  world.summary = () => lacksButter;
  let lost = true;
  adds([item("Butter")]);
  const answers = world.answer;
  world.answer = (asked) => {
    if (lost && asked.path === "/shopping-list/recipes")
      throw new TypeError("Failed to fetch");
    return answers(asked);
  };
  const { user } = await open();
  await user.click(add());
  expect(await screen.findByText(/adds nothing twice/)).toBeVisible();
  lost = false;
  await user.click(button("Try again"));
  expect(await screen.findByText("Added Butter")).toBeVisible();
  const ids = calls
    .filter(({ path }) => path === "/shopping-list/recipes")
    .map(({ body }) => body.operation_id);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

test("kitchen view keeps what a press did", async () => {
  world.summary = () => lacksButter;
  let lost = true;
  adds([item("Butter")]);
  const answers = world.answer;
  world.answer = (asked) => {
    if (lost && asked.path === "/shopping-list/recipes")
      throw new TypeError("Failed to fetch");
    return answers(asked);
  };
  const { user, again } = await open();
  await user.click(add());
  expect(await screen.findByText(/adds nothing twice/)).toBeVisible();
  lost = false;
  again({ kitchen: true });
  expect(screen.queryByRole("region", { name: "What is missing" })).toBeNull();
  again({ kitchen: false });
  await user.click(button("Try again"));
  expect(await screen.findByText("Added Butter")).toBeVisible();
  const ids = calls
    .filter(({ path }) => path === "/shopping-list/recipes")
    .map(({ body }) => body.operation_id);
  expect(ids).toEqual([ids[0], ids[0]]);
});

test("a refused Undo", async () => {
  world.summary = () => lacksButter;
  adds([item("Butter")]);
  const answers = world.answer;
  const refusal =
    "Someone changed what this added, so it cannot be undone. Change the items themselves.";
  world.answer = (asked) => {
    if (asked.path.endsWith("/undo"))
      throw new RequestError(refusal, 409, { code: "add_changed" });
    return answers(asked);
  };
  const { user } = await open();
  await user.click(add());
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(strip()).toHaveTextContent(refusal));
  expect(strip()).toHaveTextContent("On the shopping list");
});

test("an Undo brings the button back", async () => {
  world.summary = () => lacksButter;
  adds([item("Butter")]);
  const answers = world.answer;
  world.answer = (asked) =>
    asked.path.endsWith("/undo")
      ? { removed: [], restored: [] }
      : answers(asked);
  const { user } = await open();
  await user.click(add());
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(add()).toBeEnabled());
  const [first, undo] = calls.filter(({ path }) =>
    path.startsWith("/shopping-list/"),
  );
  expect(undo.body.add_operation_id).toBe(first.body.operation_id);
});

test("an archived recipe says what it cannot do", async () => {
  world.recipe = toast({ archived: true });
  world.summary = () => lacksButter;
  const { user } = await open();
  expect(screen.getByText("This recipe is archived")).toBeVisible();
  expect(screen.getByText(/^Unarchive the recipe first/)).toBeVisible();
  expect(button("Cook")).toBeDisabled();
  expect(add()).toBeDisabled();
  expect(button("More servings")).toHaveAttribute("aria-disabled", "true");
  await openMenu(user);
  for (const name of ["Edit recipe", "Make a variant"])
    expect(screen.getByRole("menuitem", { name })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  expect(screen.queryByRole("menuitem", { name: "Archive" })).toBeNull();
  expect(screen.getByRole("menuitem", { name: "Unarchive" })).toBeVisible();
});

test("archiving names what uses the recipe and can be undone", async () => {
  const onChange = vi.fn();
  const archived = toast({ archived: true, revision_id: "rev1" });
  world.answer = ({ path }) =>
    path.endsWith("/dependencies")
      ? {
          dependent_recipes: [{ title: "Lasagna" }],
          dependent_meals: [{ name: "Friday" }, { name: "Sunday" }],
          dependent_prompt_exchanges: [],
        }
      : path.endsWith("/archive")
        ? archived
        : path.endsWith("/unarchive")
          ? toast()
          : undefined;
  const { user } = await open({ onChange });
  await openMenu(user);
  await user.click(screen.getByRole("menuitem", { name: "Archive" }));
  expect(await screen.findByText(/^Lasagna links to it/)).toBeVisible();
  expect(screen.getByText(/^Friday and Sunday use it/)).toBeVisible();
  await user.click(button("Archive"));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(archived));
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
});

test("a variant gets its name and opens", async () => {
  const onOpen = vi.fn();
  world.answer = ({ path }) =>
    path.endsWith("/variants") ? toast({ id: "r9" }) : undefined;
  const { user } = await open({ onOpen });
  await openMenu(user);
  await user.click(screen.getByRole("menuitem", { name: "Make a variant" }));
  await user.type(await screen.findByLabelText("Its name"), "Vegan toast");
  await user.click(button("Make a variant"));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith("r9"));
  expect(calls[calls.length - 1].body).toMatchObject({
    ...{ base_revision: "rev1", revision_id: "rev1", title: "Vegan toast" },
  });
});

test("Recipe and Diagram switch in place and save nothing", async () => {
  const { user } = await open();
  await user.click(tab("Diagram"));
  expect(screen.getByText("This recipe has no diagram yet.")).toBeVisible();
  expect(strip()).toBeVisible();
  await user.click(tab("Recipe"));
  expect(words("Ingredients")).toHaveLength(2);
  expect(calls.filter(({ method }) => method !== "GET")).toEqual([]);
});

test("the line about a diagram", async () => {
  const ready = reviewOf();
  let list = listOf([ready]);
  const onCheckDiagram = vi.fn();
  const serveList = () => {
    world.answer = ({ path }) =>
      path === "/recipes/r1/engineering-conversions" ? list : undefined;
  };
  serveList();
  const words = "A diagram is ready to check";
  const { user, again, unmount } = await open({ onCheckDiagram });
  // Above both tabs.
  const line = screen.getByText(words);
  expect(
    line.compareDocumentPosition(screen.getByRole("tabpanel")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await user.click(tab("Diagram"));
  expect(screen.getByText(words)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Make a diagram" })).toBeNull();
  await user.click(button("Check it"));
  expect(onCheckDiagram).toHaveBeenCalledWith("d1");
  again({ kitchen: true, onCheckDiagram });
  expect(screen.queryByText(words)).toBeNull();
  unmount();
  // A draft that a transfer opened has no answer of its own.
  list = listOf([
    reviewOf({ id: "d3", answer_ready: false }),
    reviewOf({
      ...{ id: "d2", answer_ready: false, stale: true },
      origin_engineering_conversion_id: "d0",
    }),
    ready,
  ]);
  const stale = await open({ onCheckDiagram });
  expect(
    screen.getByText("The recipe changed after someone worked on its diagram"),
  ).toBeVisible();
  await stale.user.click(button("Look at it"));
  expect(onCheckDiagram).toHaveBeenLastCalledWith("d2");
  stale.unmount();
  world.recipe = toast({ archived: true });
  await open();
  expect(screen.queryByRole("button", { name: "Look at it" })).toBeNull();
});

test("without the list of diagrams only the Diagram tab says so", async () => {
  world.answer = ({ path }) => {
    if (path === "/recipes/r1/engineering-conversions")
      throw new RequestError("Out of order", 500);
  };
  const { user, unmount } = await open();
  expect(screen.queryByText("Out of order")).toBeNull();
  await user.click(tab("Diagram"));
  expect(screen.getByText("Out of order")).toBeVisible();
  unmount();
  // Also below a diagram that the recipe has, where it moves nothing.
  world.recipe.document.engineering = drawnBy().engineering;
  world.recipe.document.ingredients = drawnBy().ingredients;
  world.recipe.document.steps = drawnBy().steps;
  world.recipe.document.engineering!.complete = true;
  renderPanel(
    recipePage({ recipe: world.recipe, onDiagram: true }),
    undefined,
    "chef",
  );
  expect(await screen.findByText("Out of order")).toBeVisible();
  expect(screen.getByRole("article", { name: "Melt" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Make a diagram" })).toBeNull();
});

test("a recipe opens on the diagram that was just accepted", async () => {
  world.recipe.document.engineering = drawnBy([]).engineering;
  world.recipe.document.engineering!.complete = true;
  const { user } = await open({ onDiagram: true });
  expect(tab("Diagram")).toHaveAttribute("aria-selected", "true");
  await user.click(tab("Recipe"));
  expect(tab("Recipe")).toHaveAttribute("aria-selected", "true");
});

test("a line that comes late waits for a press on a tab", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    world.answer = ({ path }) =>
      path === "/recipes/r1/engineering-conversions"
        ? listOf([reviewOf()])
        : undefined;
    const list = hold(({ path }) => path.endsWith("/engineering-conversions"));
    const words = "A diagram is ready to check";
    renderPanel(recipePage({ recipe: world.recipe }), undefined, "chef");
    await act(() => vi.advanceTimersByTimeAsync(2100));
    await list.send(0);
    expect(screen.queryByText(words)).toBeNull();
    fireEvent.click(tab("Diagram"));
    expect(await screen.findByText(words)).toBeVisible();
    fireEvent.click(tab("Recipe"));
    expect(screen.getByText(words)).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

/** The page after the cook removed the photo of a recipe in the sheet. */
async function photoRemoved() {
  const none = summaryOf().picture;
  let there: Summary["picture"] = {
    ...{ ...none, kind: "photo", version: 41 },
    photo: { media_type: "image/jpeg", width: 1600, height: 900, origin: null },
  };
  Object.assign(URL, {
    createObjectURL: () => "blob:photo",
    revokeObjectURL: vi.fn(),
  });
  world.summary = () => ({ picture: there, drawing: null });
  const { user, again } = await open();
  await openMenu(user);
  await user.click(screen.getByRole("menuitem", { name: "Change picture" }));
  return {
    ...{ user, again },
    /** What the server has from the next save on. */
    next: (picture: Partial<typeof there>) => {
      there = { ...none, ...picture };
      return there;
    },
  };
}

test("a saved picture that cannot be read again", async () => {
  const { user, next } = await photoRemoved();
  world.answer = ({ path, method }) => {
    if (path.endsWith("/picture") && method === "DELETE") return next({});
    if (path.startsWith("/recipe-summaries/r1?") && !broken.over)
      throw new RequestError("The server is busy.", 503);
  };
  const broken = { over: false };
  await user.click(await screen.findByRole("button", { name: "Remove photo" }));
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  await screen.findByText("Photo removed");
  await screen.findByText("What is missing could not be worked out.");
  const band = screen.getByRole("article").querySelector("header")!;
  expect(band.querySelector("img")).toBeNull();
  expect(within(band).getByText("servings")).toBeInTheDocument();
  broken.over = true;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("You have everything");
});

test("a save counts no more once the page has read a newer picture", async () => {
  const { user, again, next } = await photoRemoved();
  const photo = {
    media_type: "image/jpeg",
    ...{ width: 1600, height: 900, origin: null },
  };
  let broken = false;
  world.answer = ({ path, method }) => {
    if (path.endsWith("/picture/photo")) return "photo";
    if (path.endsWith("/picture") && method === "DELETE") return next({});
    if (path.startsWith("/recipe-summaries/r1?") && broken)
      throw new RequestError("The server is busy.", 503);
  };
  await user.click(await screen.findByRole("button", { name: "Remove photo" }));
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  await screen.findByText("Photo removed");
  const band = screen.getByRole("article").querySelector("header")!;
  await waitFor(() => expect(band.querySelector("svg")).not.toBeNull());
  // Somebody else saves a photo, and other servings read it.
  next({ kind: "photo", version: 97, photo });
  await user.click(screen.getByRole("button", { name: "More servings" }));
  await waitFor(() => expect(band.querySelector("img")).not.toBeNull());
  // Then the recipe changes, and what it lacks cannot be read. The removal is long out of date.
  broken = true;
  again({ recipe: toast({ revision_id: "rev2", number: 2 }) });
  await screen.findByText("What is missing could not be worked out.");
  expect(band.querySelector("img")).toBeNull();
  expect(band.querySelector("svg")).toBeNull();
});

test("a new photo that does not load", async () => {
  const photo = {
    media_type: "image/jpeg",
    ...{ width: 1600, height: 900, origin: null },
  };
  const page = (version: number) => ({
    picture: {
      ...{ kind: "photo" as const, version, drawing: null, photo },
      updated_at: null,
    },
  });
  Object.assign(URL, {
    createObjectURL: () => "blob:photo",
    revokeObjectURL: vi.fn(),
  });
  let version = 41;
  world.summary = () => page(version);
  world.answer = ({ path }) => {
    if (path.endsWith("/picture/photo") && version === 97)
      throw new RequestError("Gone", 404);
    if (path.endsWith("/picture/photo")) return "photo";
  };
  const { user } = await open();
  const band = screen.getByRole("article").querySelector("header")!;
  await waitFor(() => expect(band.querySelector("img")).not.toBeNull());
  // Somebody else saved another one, and other servings read that.
  version = 97;
  await user.click(screen.getByRole("button", { name: "More servings" }));
  await waitFor(() => expect(band.querySelector("img")).toBeNull());
  expect(band.querySelector("svg")).not.toBeNull();
});

/** Butter toast with a red sauce that takes olive oil, which nobody checked. */
function saucy(more: object = {}) {
  const sauce = recipeOf(
    "Red sauce",
    { oil: "2 tbsp olive oil", salt: "1 g salt" },
    ["Simmer"],
    [],
    false,
  );
  world.recipe = toast();
  world.recipe.document.components = [
    { id: "u", label: "Red sauce", recipe_id: "sauce", amount: "1", unit: "g" },
  ] as never;
  world.uses = {
    uses: [linkOf(["u"], "b", { needed: "1", made: "1" })],
    batches: [batchOf("b", sauce, [["u"]], "1", "1", { recipe_id: "sauce" })],
  };
  const stocked = kitchen(food("Olive oil", [], { mode: "presence" }));
  const unsure = () =>
    !stocked.now("olive-oil").balances.some(({ value }) => value !== "unknown");
  world.summary = () =>
    unsure()
      ? {
          status: "unsure",
          unsure: [
            {
              ...{ text: "2 tbsp olive oil", remarks: [] },
              lines: [at("oil", ["u"])],
              causes: [
                {
                  cause: "never_checked",
                  food: { id: "olive-oil", name: "Olive oil" },
                },
              ],
            },
          ],
          unsure_count: 1,
          ...more,
        }
      : {};
  world.answer = ({ path, body }) =>
    path.startsWith("/stock?")
      ? { foods: [stocked.now("olive-oil")] }
      : path === "/stock/change"
        ? stocked.change(body)
        : undefined;
  return stocked;
}
const ofLinks = () => region("Outputs and linked recipes");

test("a line that is not sure opens its reasons", async () => {
  saucy();
  const onOpen = vi.fn();
  const { user } = await open({ onOpen });
  const links = ofLinks();
  // Any other line there is only words.
  await links.findByText("salt", { exact: false });
  expect(links.queryByRole("button", { name: /salt/ })).toBeNull();
  await user.click(links.getByRole("button", { name: /olive oil/ }));
  const sheet = within(
    await screen.findByRole("dialog", { name: "2 tbsp olive oil" }),
  );
  expect(
    await sheet.findByText("Nobody has said yet whether there is olive oil."),
  ).toBeVisible();
  expect(sheet.queryByRole("button", { name: "Review ingredient" })).toBeNull();
  await user.click(await sheet.findByRole("button", { name: "Plenty" }));
  expect(await screen.findByText("Olive oil was set to Plenty.")).toBeVisible();
  await waitFor(() =>
    expect(sheet.queryByText(/Nobody has said yet/)).toBeNull(),
  );
  expect(sheet.getByRole("button", { name: "Plenty" })).toHaveFocus();
  await user.click(sheet.getByRole("button", { name: "Open Red sauce" }));
  expect(onOpen).toHaveBeenCalledWith("sauce");
});

test("the focus goes to the line when its sheet closes", async () => {
  saucy();
  const { user } = await open();
  await user.click(ofLinks().getByRole("button", { name: /olive oil/ }));
  await user.click(await screen.findByRole("button", { name: "Plenty" }));
  await screen.findByText("Olive oil was set to Plenty.");
  await waitFor(() =>
    expect(screen.queryByText(/Nobody has said yet/)).toBeNull(),
  );
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: /olive oil/ })).toBeNull(),
  );
  expect(ofLinks().queryByRole("button", { name: /olive oil/ })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toHaveTextContent("2 tbsp olive oil"),
  );
});

test("a level whose answer comes after the sheet was closed", async () => {
  const stocked = saucy();
  const change = hold(({ path }) => path === "/stock/change");
  const { user } = await open();
  await user.click(ofLinks().getByRole("button", { name: /olive oil/ }));
  await user.click(await screen.findByRole("button", { name: "Plenty" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Nothing is confirmed, so nothing changes.
  expect(ofLinks().getByText("Not sure")).toBeVisible();
  expect(screen.queryByText(/was set to/)).toBeNull();
  await change.send(0);
  expect(await screen.findByText("Olive oil was set to Plenty.")).toBeVisible();
  await waitFor(() => expect(strip()).toHaveTextContent("You have everything"));
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await change.send(1);
  expect(
    await screen.findByText("The change to Olive oil was taken back."),
  ).toBeVisible();
  await waitFor(() => expect(ofLinks().getByText("Not sure")).toBeVisible());
  expect(stocked.now("olive-oil").balances[0].value).toBe("unknown");
});

test("another person gets no late answer of a level", async () => {
  saucy();
  const change = hold(({ path }) => path === "/stock/change");
  const { user } = await open();
  await user.click(ofLinks().getByRole("button", { name: /olive oil/ }));
  await user.click(await screen.findByRole("button", { name: "Plenty" }));
  sessionStorage.setItem("platform-token", "bob");
  const before = scalesAsked().length;
  await change.send(0);
  expect(screen.queryByText(/^Olive oil was set to/)).toBeNull();
  expect(scalesAsked()).toHaveLength(before);
});

test("a whole linked recipe that is not sure says why in its card", async () => {
  saucy();
  world.summary = () => ({
    status: "unsure",
    unsure: [
      {
        ...{ text: "Red sauce", remarks: [], lines: [at(null, ["u"])] },
        causes: [{ cause: "asks_for_nothing", food: null }],
      },
    ],
    unsure_count: 1,
  });
  await open();
  expect(
    await ofLinks().findByText(
      "Red sauce asks for no ingredients, so nobody knows what it takes.",
    ),
  ).toBeVisible();
});

test("a reason leads to the tool that settles it", async () => {
  world.summary = () => ({
    ...{ status: "unsure", unsure: [doubt], unsure_count: 1 },
    unsure: [{ ...doubt, causes: [{ cause: "waits_for_amount", food: KEPT }] }],
  });
  const { user } = await open();
  await user.click(
    region("Ingredients").getByRole("button", { name: /bread/ }),
  );
  const sheet = within(await screen.findByRole("dialog"));
  await user.click(sheet.getByRole("button", { name: "Change what I use" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const tool = screen.getByRole("group", { name: "Change what I use" });
  await waitFor(() =>
    expect(tool).toContainElement(document.activeElement as HTMLElement),
  );
});

test("a line of a linked recipe leads to the choices of this one", async () => {
  saucy();
  world.summary = () => ({
    status: "unsure",
    unsure: [
      {
        ...{ text: "2 tbsp olive oil", remarks: [], lines: [at("oil", ["u"])] },
        causes: [{ cause: "waits_for_amount", food: KEPT }],
      },
    ],
    unsure_count: 1,
  });
  const { user } = await open();
  await user.click(ofLinks().getByRole("button", { name: /olive oil/ }));
  const sheet = within(await screen.findByRole("dialog"));
  await user.click(sheet.getByRole("button", { name: "Change what I use" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const tool = screen.getByRole("group", { name: "Change what I use" });
  await waitFor(() =>
    expect(tool).toContainElement(document.activeElement as HTMLElement),
  );
});

test("a plan for an earlier revision does not keep the old marks", async () => {
  saucy();
  world.plan = planned("2", {}, "rev0");
  const { user } = await open();
  await user.click(ofLinks().getByRole("button", { name: /olive oil/ }));
  await user.click(await screen.findByRole("button", { name: "Plenty" }));
  await screen.findByText("Olive oil was set to Plenty.");
  await waitFor(() =>
    expect(screen.queryByText(/Nobody has said yet/)).toBeNull(),
  );
});

test("no mark goes away when what is missing cannot be read again", async () => {
  saucy({
    ...{ status: "missing", missing_count: 1 },
    missing: [{ ...butter, lines: [at("salt", ["u"])] }],
  });
  const { user } = await open();
  await user.click(ofLinks().getByRole("button", { name: /olive oil/ }));
  const answer = world.answer;
  let fails = true;
  world.answer = (asked) => {
    if (fails && asked.path.startsWith("/recipe-summaries/"))
      throw new Error("No answer");
    return answer(asked);
  };
  await user.click(await screen.findByRole("button", { name: "Plenty" }));
  await screen.findByText("Olive oil was set to Plenty.");
  await user.keyboard("{Escape}");
  expect(
    await screen.findByText("What is missing could not be worked out."),
  ).toBeVisible();
  expect(ofLinks().getByText("Missing")).toBeVisible();
  expect(ofLinks().getByText("Not sure")).toBeVisible();
  fails = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(ofLinks().queryByText("Not sure")).toBeNull());
});
