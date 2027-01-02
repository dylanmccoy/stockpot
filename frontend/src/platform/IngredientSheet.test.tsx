import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";
import type { Line, Recipe } from "./api";
import {
  held,
  inTurn,
  job,
  lost,
  refuse,
  renderPanel,
  sent,
  serve,
} from "./fakeServer";
import type { Choice } from "./IngredientReview";
import { VisitProvider } from "./pages/visit";
import { Toaster } from "./parts/Toast";
import { IngredientSheet } from "./recipe/IngredientSheet";
import type { LineChoice, LineFoods } from "./recipe/line/useLineFood";
import { useSettling } from "./recipe/line/useSettling";
import type { Reason } from "./recipe/marks";
import {
  balance,
  food,
  kitchen,
  presence,
  type Kitchen,
} from "./stock/stockKitchen";
import type { Comparison } from "./recipe/line/useRanking";
import { LateSaveContext } from "./usePanelRequest";

const TEXT = "200 g cooking onion";
const wanted = (over: Partial<Choice> = {}): Choice => ({
  ...{ id: "c1", food: "cooking onion", food_id: null, package: null },
  ...{ size: null, preparation: [], form_constraint: null, purpose: null },
  notes: null,
  amount: {
    ...{ kind: "measured", value: "200", min: null, max: null, unit: "g" },
    approximate: false,
  },
  ...over,
});
const lineWith = (choice = wanted(), over: Partial<Line> = {}): Line => ({
  ...{ id: "l1", text: TEXT },
  interpretation: {
    source_text: TEXT,
    requirements: [
      { id: "n1", choices: [choice], optional: false, divided: false },
    ],
    unresolved: [],
  } as Line["interpretation"],
  ...over,
});
const recipeWith = (
  revision_id = "v1",
  line: Line | null = lineWith(),
  over: Partial<Recipe> = {},
): Recipe => ({
  ...{ id: "r", revision_id, number: 1 },
  document: {
    ...{ version: 1, title: "Soup", servings: 4, steps: [] },
    ingredients: line ? [line] : [],
  },
  ...over,
});
const offered = (slug: string, name: string) => ({
  ...{ food_id: "food:" + slug, name, form: "fresh" },
  ...{ match: "similar" as const, state: "curated", relation_id: null },
});
const choiceWith = (over: Partial<LineChoice> = {}): LineChoice => ({
  ...{ requirement: 0, choice: 0, wanted: "cooking onion" },
  ...{ food: null, stock: null, excluded: [], substitutes: [] },
  candidates: [
    offered("yellow-onion", "Yellow onion"),
    offered("onion", "Onion"),
  ],
  ...{ unread_amount: null, can_rank: true, ranking_blocked: null },
  proposal_id: null,
  ...over,
});
const foodsWith = (
  over: Partial<LineFoods> = {},
  choice: Partial<LineChoice> = {},
): LineFoods => ({
  ...{ revision_id: "v1", ingredient_id: "l1", problem: null, unsure: false },
  ...{ conflict: null, reading: null, configured: true },
  worker: { alive: true },
  choices: [choiceWith(choice)],
  ...over,
});
const KEPT = { id: "food:yellow-onion", name: "Yellow onion" };
const COUNTED: LineChoice["stock"] = {
  mode: "quantity",
  stock: [
    {
      ...{ unit: "g", state: "", basis: "", value: "500", version: 1 },
      ...{ estimated: false, stale: false },
    },
  ],
  counted: [],
};
const savedLine = lineWith(wanted({ food_id: KEPT.id, food: KEPT.name }));
const afterSave = (revision_id = "v2") =>
  foodsWith({ revision_id }, { food: KEPT, stock: COUNTED, can_rank: false });

const LOOK = "GET /recipes/r/line-food?ingredient_id=l1";
const SAVE = "POST /recipes/r/line-food";
const UNDO = "POST /recipes/r/restore";
const UNITS = "POST /recipes/r/measurements";
const measured = ({ mode, scale }: Record<string, unknown>) => ({
  ...{ version: "1", convention: "us_customary", basis: "fallback" },
  lines: {
    l1: [
      {
        ...{ id: "c1", food: "cooking onion", requirement_id: "n1" },
        ...{ optional: false, additional: [], units: ["g", "oz"] },
        display_subjects: { food: "cooking onion" },
        text:
          mode === "metric" ? String(200 * Number(scale)) + " g" : "7.0548 oz",
        estimated: mode === "us",
      },
    ],
  },
});

/** The page around the sheet: it shows whichever recipe a save returned. */
function Page({
  start,
  late = () => {},
  why = () => [],
  ...over
}: { start: Recipe } & Over) {
  const [recipe, setRecipe] = useState(start);
  const [reasons, setReasons] = useState(why);
  const settling = useSettling(() => setReasons(why()));
  const line = recipe.document.ingredients.find((each) => each.id === "l1");
  return (
    <LateSaveContext.Provider value={late}>
      <MemoryRouter>
        <p>Page shows {recipe.revision_id}</p>
        <IngredientSheet
          open
          recipe={recipe}
          line={line ?? start.document.ingredients[0]}
          gone={!line}
          plan={null}
          scale="1"
          waiting={false}
          reading={false}
          cooking={false}
          onChange={setRecipe}
          onRefresh={vi.fn()}
          onEdit={vi.fn()}
          onClose={vi.fn()}
          reasons={reasons}
          settling={settling}
          onLeave={vi.fn()}
          returnTo={() => null}
          {...over}
        />
      </MemoryRouter>
    </LateSaveContext.Provider>
  );
}
type Over = Partial<Parameters<typeof IngredientSheet>[0]> & {
  /** Reads the page again, for a reply that comes after the sheet closed. */
  late?: () => void;
  /** What the server says of the line, read again after each change of the stock. */
  why?: () => Reason[];
};
function open(
  routes: Record<string, unknown>,
  over: Over = {},
  start = recipeWith(),
) {
  const calls = serve({ [UNITS]: measured, [LOOK]: foodsWith(), ...routes });
  const view = renderPanel(
    <VisitProvider signOut={vi.fn()}>
      <Page start={start} {...over} />
      <Toaster />
    </VisitProvider>,
    undefined,
    "chef",
  );
  return { calls, user: userEvent.setup(), ...view };
}
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const gone = (name: string | RegExp) =>
  expect(screen.queryByRole("button", { name })).toBeNull();
const YELLOW = "Choose Yellow onion (fresh) for " + TEXT;

test("one press saves the food, and the sheet says so", async () => {
  const saved = recipeWith("v2", savedLine);
  const { calls, user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave()),
    [SAVE]: saved,
  });
  await user.click(await button(YELLOW));
  expect(await screen.findByText("Saved: Yellow onion")).toBeVisible();
  expect(sent(calls, SAVE)[0].body).toMatchObject({
    ...{ base_revision: "v1", ingredient_id: "l1", requirement: 0, choice: 0 },
    ...{ food_id: "food:yellow-onion", reviewed_line: false },
    reviewed_amount: false,
  });
  expect(screen.getByText("Page shows v2")).toBeInTheDocument();
  expect(
    await screen.findByRole("link", { name: "Yellow onion" }),
  ).toHaveAttribute("href", "/foods/food%3Ayellow-onion");
  expect(await button(/^Change food/)).toBeVisible();
  expect(screen.getByRole("dialog")).toContainElement(
    document.activeElement as HTMLElement,
  );
  gone(YELLOW);
});

test("loading, empty, not loaded and offline", async () => {
  const look = held();
  const { user } = open({ [LOOK]: look.route });
  expect(await screen.findByText("Looking up its food…")).toBeVisible();
  await look.answer(refuse(503, "The server is busy."));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The server is busy.",
  );
  await user.click(await button("Try again"));
  const why = "Onion is fresh. This line needs dried.";
  await look.answer(
    foodsWith(
      {},
      {
        ...{ candidates: [], can_rank: false },
        excluded: [
          {
            ...{ food_id: "food:onion", name: "Onion", form: "fresh" },
            ...{ message: why, reason: "form" as const },
          },
        ],
      },
    ),
  );
  // "Not suitable" lists one that has the name, and a search can find others.
  expect(
    await screen.findByText("Stockpot found no food for “cooking onion”."),
  ).toBeVisible();
  expect(screen.getByText("Onion (fresh). " + why)).toBeInTheDocument();
  expect(await button("Search all foods for cooking onion")).toBeEnabled();
  gone(/^Rank/);

  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("offline")));
  expect(await screen.findByText(/^You are offline/)).toBeVisible();
  vi.restoreAllMocks();
});

test("offline no food can be pressed", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { unmount } = open({});
  expect(await button(YELLOW)).toBeDisabled();
  expect(screen.getByText(/A food can be saved once/)).toBeVisible();
  unmount();
  // In kitchen view there is nothing to save.
  open({}, { reading: true });
  expect(await screen.findByText("You are offline.")).toBeVisible();
  vi.restoreAllMocks();
});

test("a question before the save", async () => {
  const conflict = { visible: TEXT, structured: ["100 g cooking onion"] };
  const { calls, user } = open({
    [LOOK]: inTurn(
      foodsWith({ unsure: true, conflict }, { unread_amount: "1 cooking" }),
      afterSave(),
    ),
    [SAVE]: recipeWith("v2", savedLine),
  });
  await user.click(await button(YELLOW));
  const question = screen.getByRole("group", { name: "Save Yellow onion?" });
  expect(question).toHaveFocus();
  expect(question).toHaveTextContent(`The page says “${TEXT}”`);
  expect(question).toHaveTextContent("Its data says “100 g cooking onion”");
  // It is also asked of a cook who answered it before.
  expect(question).not.toHaveTextContent("nobody has looked");
  expect(question).toHaveTextContent("Nobody was sure about this line");
  expect(question).toHaveTextContent(
    "“1 cooking” is not an amount Stockpot can read",
  );
  await user.click(within(question).getByRole("button", { name: "Cancel" }));
  expect(sent(calls, SAVE)).toEqual([]);
  await user.click(await button(YELLOW));
  await user.click(await button("Save Yellow onion"));
  expect(await screen.findByText("Saved: Yellow onion")).toBeVisible();
  expect(sent(calls, SAVE)[0].body).toMatchObject({
    reviewed_line: true,
    reviewed_amount: true,
  });
});

test("the food that an unsure line has already can be confirmed", async () => {
  const unsure = foodsWith({ unsure: true }, { food: KEPT, stock: COUNTED });
  const { calls, user } = open(
    {
      [LOOK]: inTurn(unsure, afterSave()),
      [SAVE]: recipeWith("v2", savedLine),
    },
    {},
    recipeWith("v1", { ...savedLine, unresolved: true }),
  );
  await user.click(await button(/^Change food/));
  await user.click(await button(YELLOW));
  const question = screen.getByRole("group", { name: "Save Yellow onion?" });
  expect(question).toHaveTextContent(
    "Nobody was sure about this line. Saving the food says that the line is right.",
  );
  await user.click(await button("Save Yellow onion"));
  expect(await screen.findByText("Saved: Yellow onion")).toBeVisible();
  expect(sent(calls, SAVE)[0].body).toMatchObject({
    food_id: KEPT.id,
    reviewed_line: true,
  });
});

test("only what was shown is answered", async () => {
  const { calls, user } = open({
    [LOOK]: foodsWith({}, { unread_amount: "1 cooking" }),
    [SAVE]: inTurn(
      refuse(422, {
        ...{ code: "review_required", message: "Look at this line first." },
        ...{ unsure: true, conflict: null, unread_amount: "1 cooking" },
      }),
      recipeWith("v2", savedLine),
    ),
  });
  await user.click(await button(YELLOW));
  await user.click(await button("Save Yellow onion"));
  expect(
    await screen.findByText(/^Nobody was sure about this line. Saving/),
  ).toBeVisible();
  await user.click(await button("Save Yellow onion"));
  await screen.findByText("Saved: Yellow onion");
  expect(
    sent(calls, SAVE).map(({ body }) => [
      body.reviewed_line,
      body.reviewed_amount,
    ]),
  ).toEqual([
    [false, true],
    [true, true],
  ]);
});

test("a refused food and a substitute", async () => {
  const onEdit = vi.fn();
  const why = "Green onion is a different food from the one this line names.";
  const { calls, user } = open(
    {
      [LOOK]: foodsWith(
        {},
        {
          excluded: [
            {
              ...{ food_id: "food:green-onion", name: "Green onion" },
              ...{ form: "fresh", message: why, reason: "different" },
            },
          ],
          substitutes: [
            {
              ...{ food_id: "food:powder", name: "Onion powder", form: "" },
              ...{ quantity_factor: "1/8", requested_unit: "onion" },
              substitute_unit: "tsp",
            } as LineChoice["substitutes"][number],
          ],
        },
      ),
      "GET /catalog/search?q=cooking%20onion": {
        foods: [
          {
            ...{ id: "food:green-onion", name: "Green onion", form: "fresh" },
            ...{ state: "curated", category_id: null, household_id: null },
          },
        ],
        foods_truncated: false,
      },
      [SAVE]: refuse(422, why),
    },
    { onEdit },
  );
  await user.click(await button("Search all foods for cooking onion"));
  await user.click(await button("Select Green onion fresh"));
  expect(await screen.findByRole("alert")).toHaveTextContent(why);
  expect(screen.getByText("Green onion is not saved yet")).toBeVisible();
  await user.click(await button("Cancel"));
  await user.click(screen.getByText("Not suitable"));
  expect(screen.getByText("Green onion (fresh). " + why)).toBeVisible();
  await user.click(
    await button(
      "Review in the ingredient editor: Onion powder as a substitute for " +
        TEXT,
    ),
  );
  expect(onEdit).toHaveBeenCalledWith(0);
  expect(sent(calls, SAVE)).toHaveLength(1);
});

test("the diagram refuses the food", async () => {
  const onEdit = vi.fn();
  const { user } = open(
    {
      [SAVE]: refuse(422, {
        code: "diagram_does_not_fit",
        message: "The diagram does not add up with this food.",
      }),
    },
    { onEdit },
  );
  await user.click(await button(YELLOW));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The diagram does not add up with this food.",
  );
  await user.click(await button("Open the editor"));
  expect(onEdit).toHaveBeenCalledWith(0);
});

const changed = refuse(409, {
  code: "recipe_changed",
  message: "The recipe changed.",
  current_revision: "v2",
});
test("someone else saved first, and the food stays chosen", async () => {
  const { calls, user } = open({
    [LOOK]: inTurn(
      foodsWith(),
      foodsWith({ revision_id: "v2" }),
      afterSave("v3"),
    ),
    "GET /recipes/r": recipeWith("v2"),
    [SAVE]: inTurn(changed, recipeWith("v3", savedLine)),
  });
  await user.click(await button(YELLOW));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Someone else changed this recipe, so nothing was saved.",
  );
  expect(screen.getByText("Page shows v2")).toBeInTheDocument();
  await user.click(await button("Save Yellow onion"));
  expect(await screen.findByText("Saved: Yellow onion")).toBeVisible();
  const [first, second] = sent(calls, SAVE).map(({ body }) => body);
  expect(second.base_revision).toBe("v2");
  expect(second.operation_id).not.toBe(first.operation_id);
});

test.each([
  ["is gone", null, /^Someone took this ingredient out/],
  [
    "has other words",
    lineWith(undefined, { text: "2 onions" }),
    /^Someone changed this ingredient in the meantime, so nothing was saved/,
  ],
  ["got a food", savedLine, /^Someone changed this ingredient/],
  [
    "got a food at another place",
    lineWith(undefined, {
      interpretation: {
        ...lineWith().interpretation!,
        requirements: [
          {
            ...lineWith().interpretation!.requirements[0],
            choices: [wanted(), wanted({ id: "c2", food_id: "food:zaatar" })],
          },
        ],
      },
    }),
    /^Someone changed this ingredient/,
  ],
  [
    "is marked not sure",
    lineWith(undefined, { unresolved: true }),
    /^Someone changed this ingredient/,
  ],
])("the line changed meanwhile: it %s", async (_, line, words) => {
  const { calls, user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave()),
    "GET /recipes/r": recipeWith("v2", line),
    [SAVE]: changed,
  });
  await user.click(await button(YELLOW));
  expect(await screen.findByText(words)).toBeVisible();
  gone("Save Yellow onion");
  expect(sent(calls, SAVE)).toHaveLength(1);
});

test("a lost reply is sent again as it was, and then the newest recipe shows", async () => {
  const { calls, user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave("v3")),
    "GET /recipes/r": recipeWith("v3", savedLine),
    [SAVE]: inTurn(lost, recipeWith("v2", savedLine)),
  });
  await user.click(await button(YELLOW));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Yellow onion may be saved already",
  );
  expect(screen.queryByText("Saved: Yellow onion")).toBeNull();
  expect(screen.queryByText("Yellow onion is not saved yet")).toBeNull();
  await user.click(await button("Save Yellow onion"));
  expect(await screen.findByText("Saved: Yellow onion")).toBeVisible();
  const [first, second] = sent(calls, SAVE).map(({ body }) => body);
  expect(second).toEqual(first);
  expect(screen.getByText("Page shows v3")).toBeInTheDocument();
});

test("a second press sends nothing", async () => {
  const save = held();
  const { calls, user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave()),
    [SAVE]: save.route,
  });
  await user.click(await button(YELLOW));
  const pressed = await button("Saving Yellow onion…");
  expect(pressed).toHaveFocus();
  await user.click(pressed);
  await user.keyboard("{Enter}");
  await user.click(await button("Choose Onion (fresh) for " + TEXT));
  // It is not said before the server confirmed it.
  expect(screen.queryByText(/^Saved/)).toBeNull();
  await save.answer(recipeWith("v2", savedLine));
  expect(await screen.findByText("Saved: Yellow onion")).toBeVisible();
  expect(sent(calls, SAVE)).toHaveLength(1);
});

test("Undo restores the revision before the save", async () => {
  const { calls, user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave(), foodsWith({ revision_id: "v3" })),
    [SAVE]: recipeWith("v2", savedLine),
    [UNDO]: recipeWith("v3"),
  });
  await user.click(await button(YELLOW));
  await user.click(await button("Undo"));
  expect(await screen.findByText(/^Undone/)).toBeVisible();
  expect(sent(calls, UNDO)[0].body).toMatchObject({
    ...{ base_revision: "v2", revision_id: "v1" },
  });
  gone("Undo");
  expect(await button(YELLOW)).toBeEnabled();
});

test("Undo after a lost reply and after someone else's change", async () => {
  const { calls, user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave(), afterSave("v3")),
    [SAVE]: recipeWith("v2", savedLine),
    [UNDO]: inTurn(lost, changed),
    "GET /recipes/r": recipeWith("v3", savedLine),
  });
  await user.click(await button(YELLOW));
  await user.click(await button("Undo"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "it may be undone already",
  );
  await user.click(await button("Undo"));
  expect(await screen.findByText(/so Undo changed nothing/)).toBeVisible();
  const [first, second] = sent(calls, UNDO).map(({ body }) => body);
  expect(second).toEqual(first);
  expect(screen.getByText("Page shows v3")).toBeInTheDocument();
});

test("an Undo sent again does not say how the line is", async () => {
  // Someone changed the line after the first try, which had arrived.
  const theirs = lineWith(undefined, { text: "2 onions" });
  const { user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave(), foodsWith({ revision_id: "v4" })),
    [SAVE]: recipeWith("v2", savedLine),
    [UNDO]: inTurn(lost, recipeWith("v3")),
    "GET /recipes/r": recipeWith("v4", theirs),
  });
  await user.click(await button(YELLOW));
  await user.click(await button("Undo"));
  await screen.findByText(/it may be undone already/);
  await user.click(await button("Undo"));
  expect(await screen.findByText("Undone.")).toBeVisible();
  expect(screen.getByText("Page shows v4")).toBeInTheDocument();
});

test("another food for a line that has one", async () => {
  const start = recipeWith("v1", savedLine);
  const { calls, user } = open(
    {
      [LOOK]: inTurn(afterSave("v1"), afterSave("v2")),
      [SAVE]: recipeWith("v2", savedLine),
    },
    {},
    start,
  );
  gone(YELLOW);
  await user.click(await button(/^Change food/));
  expect(await button(YELLOW)).toBeVisible();
  // The food that it has already needs no save.
  await user.click(await button(YELLOW));
  gone(YELLOW);
  expect(sent(calls, SAVE)).toEqual([]);
  await user.click(await button(/^Change food/));
  await user.click(await button("Choose Onion (fresh) for " + TEXT));
  expect(await screen.findByText("Saved: Onion")).toBeVisible();
});

const RANK = "POST /recipes/r/food-proposals";
const OPEN = "GET /food-proposals/p";
const comparison = (
  ranking: Partial<Comparison["ranking"]> | null,
  over: Partial<Comparison> = {},
) =>
  ({
    ...{ id: "p", recipe_id: "r", revision_id: "v1", ingredient_id: "l1" },
    ...{ state: "open", stale: false, unavailable: {}, can_rank: false },
    worker: { alive: true },
    frozen: { candidates: choiceWith().candidates },
    ranking: ranking && { ...job(ranking.state!), result: null, ...ranking },
    ...over,
  }) as Comparison;
const answered = comparison({
  state: "complete",
  result: { decision: "ranked", food_ids: ["food:onion", "food:yellow-onion"] },
});

test("asking the local AI", async () => {
  const { calls, user } = open({
    [RANK]: comparison({ state: "queued" }),
    [OPEN]: inTurn(comparison({ state: "submitted" }), answered),
  });
  const ask = await button("Rank with local AI: " + TEXT);
  const about = screen.getByText(/^Ranking sends this line/);
  expect(about).toHaveTextContent("local AI queue on this computer");
  expect(
    about.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(sent(calls, RANK)).toEqual([]);
  await user.click(ask);
  expect(
    await screen.findByText(/^The local AI is looking at it/),
  ).toBeVisible();
  expect(await screen.findByText("Ranked 1st", {}, { timeout: 9000 })).toBe(
    within(
      (await button("Choose Onion (fresh) for " + TEXT)).closest("li")!,
    ).getByText("Ranked 1st"),
  );
  expect(sent(calls, SAVE)).toEqual([]);
  gone(/^Rank with/);
}, 12000);

test.each([
  ["the server says no", {}, { can_rank: false }],
  ["the worker is not running", { worker: { alive: false } }, {}],
])("it cannot be asked when %s", async (_, foods, choice) => {
  open({ [LOOK]: foodsWith(foods, choice) });
  expect(await button(YELLOW)).toBeEnabled();
  gone(/^Rank/);
  expect(screen.queryByText(/^Ranking sends/)).toBeNull();
});

test.each([
  [{ state: "queued" as const }, false, "the ranking waits"],
  [
    { state: "complete" as const, result: { decision: "none" as const } },
    true,
    "found no matching food",
  ],
  [
    { state: "complete" as const, result: { decision: "unknown" as const } },
    true,
    "could not tell which food",
  ],
  [
    { state: "failed" as const, reason: "out of memory" },
    true,
    "The ranking failed. out of memory",
  ],
  [
    { state: "failed" as const, problem: "invalid_result" },
    true,
    "was not usable",
  ],
  [{ state: "uncertain" as const }, true, "may run it twice"],
])("an earlier ranking still shows %#", async (ranking, alive, words) => {
  open({
    [LOOK]: foodsWith({}, { proposal_id: "p", can_rank: false }),
    [OPEN]: comparison(ranking, { worker: { alive } }),
  });
  expect(await screen.findByText(new RegExp(words))).toBeVisible();
  expect(await button(YELLOW)).toBeEnabled();
});

test("a failed ranking is asked again, and the line can be kept open", async () => {
  const { calls, user } = open({
    [LOOK]: foodsWith({}, { proposal_id: "p", can_rank: false }),
    [OPEN]: comparison({ state: "failed", job_id: "j" }, { can_rank: true }),
    "POST /food-proposals/p/rank": answered,
    "POST /food-proposals/p/cancel": { ...answered, state: "cancelled" },
  });
  await user.click(await button("Retry ranking: " + TEXT));
  await screen.findByText("Ranked 1st");
  expect(sent(calls, "POST /food-proposals/p/rank")[0].body).toMatchObject({
    job_id: "j",
  });
  await user.click(await button("Keep unresolved: " + TEXT));
  await waitFor(() => expect(screen.queryByText("Ranked 1st")).toBeNull());
  expect(await button(YELLOW)).toBeEnabled();
  expect(screen.getByRole("dialog")).toContainElement(
    document.activeElement as HTMLElement,
  );
});

test.each([
  ["quantity", [{ unit: "g", value: "500" }], "500 g"],
  ["quantity", [], "Nothing recorded"],
  [
    "quantity",
    [{ unit: "g", value: "20", stale: true }],
    "20 g, needs a count",
  ],
  ["quantity", [{ unit: "g", value: "9", estimated: true }], "about 9 g"],
  ["presence", [{ unit: "presence", value: "available" }], "Plenty"],
  ["presence", [{ unit: "presence", value: "out" }], "Out"],
  ["presence", [], "Nothing recorded"],
  ["untracked", [], "Not tracked"],
  ["always", [], "Always there, so it is not counted"],
] as const)("what is in the kitchen: %s %j", async (mode, stock, words) => {
  open({
    [LOOK]: foodsWith(
      {},
      {
        food: KEPT,
        stock: {
          mode,
          stock: stock.map((row) => ({ ...COUNTED!.stock[0], ...row })),
          counted: [],
        },
      },
    ),
  });
  const kitchen = await screen.findByRole("region", {
    name: "In your kitchen",
  });
  expect(within(kitchen).getByText(words)).toBeVisible();
});

test("a late reply", async () => {
  const look = held();
  const { calls, user } = open({
    [LOOK]: inTurn(foodsWith(), look.route),
    [SAVE]: recipeWith("v2", savedLine),
    "GET /recipes/r": recipeWith("v2", savedLine),
  });
  await user.click(await button(YELLOW));
  await screen.findByText("Saved: Yellow onion");
  // The answer for the new revision is not in, so nothing of the old one shows.
  gone(YELLOW);
  expect(screen.getByText("Looking up its food…")).toBeVisible();
  // Another cook signed in on this tab.
  sessionStorage.setItem("platform-token", "bob");
  await look.answer(afterSave());
  expect(screen.queryByRole("link", { name: "Yellow onion" })).toBeNull();
  expect(sent(calls, SAVE)).toHaveLength(1);
});

test("told in words, after the server confirmed", async () => {
  const unread = lineWith(undefined, {
    text: "some bits",
    interpretation: null,
  });
  const onEdit = vi.fn();
  const { user } = open(
    { [LOOK]: foodsWith({ choices: [], problem: "Nothing was read." }) },
    { onEdit },
    recipeWith("v1", unread),
  );
  expect(
    await screen.findByText(/^Nobody could read an amount and a food/),
  ).toBeVisible();
  expect(screen.getByText(/^Other units come with its food/)).toBeVisible();
  await user.click(await button("Review ingredient"));
  expect(onEdit).toHaveBeenCalledWith(0);
});

test("the units of the servings on the page", async () => {
  const plan = {
    scale: "2",
    requirements: [
      {
        ...{ id: "n1", ingredient_id: "l1", scale_factor: "2" },
        selection: { substitute: null, substitution_factor: "1" },
      },
    ],
  } as unknown as Over["plan"];
  const { calls, user } = open({}, { scale: "2", plan });
  expect(await screen.findByText("400 g · about 7.05 oz")).toBeVisible();
  expect(
    screen.getByRole("heading", { name: "How much for 8 servings" }),
  ).toBeVisible();
  await user.selectOptions(
    screen.getByLabelText("Unit for cooking onion"),
    "oz",
  );
  await waitFor(() =>
    expect(sent(calls, UNITS).pop()!.body.units).toEqual({ c1: "oz" }),
  );
  expect(calls.every(({ path }) => /measurements|line-food\?/.test(path))).toBe(
    true,
  );
});

test("units that could not be worked out", async () => {
  const onRefresh = vi.fn();
  const { user } = open(
    { [UNITS]: inTurn(refuse(503, "Busy."), measured, changed) },
    { onRefresh },
  );
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Busy.");
  await user.click(within(alert).getByRole("button", { name: "Try again" }));
  // The third reply says that the recipe is older than the server's.
  await user.click(await button("Refresh recipe"));
  expect(onRefresh).toHaveBeenCalled();
});

test("while the recipe cooks, a change is for the next time", async () => {
  const words = /^This recipe is cooking now. The cook that runs keeps/;
  const { unmount } = open({}, { cooking: true });
  await button(YELLOW);
  // Only about the food. Finish reads the rules under "More" as they are then.
  expect(
    within(screen.getByRole("region", { name: "Which food" })).getByText(words),
  ).toHaveTextContent(/so a food you choose here is for the next time\.$/);
  expect(screen.queryByText(/What you change here|stays as it is/)).toBeNull();
  unmount();
  // Kitchen view changes nothing, so there is nothing to say.
  open({}, { cooking: true, reading: true });
  await screen.findByText("No food is chosen yet.");
  expect(screen.queryByText(words)).toBeNull();
});

test("one level deeper", async () => {
  const { calls, user } = open({
    [LOOK]: foodsWith({
      reading: {
        ...lineWith().interpretation,
        unresolved: ["sifted twice"],
      } as unknown as LineFoods["reading"],
    }),
    "GET /preferences/trusted-estimates": { enabled: false },
    "POST /preferences/trusted-estimates": { enabled: true },
  });
  await button(YELLOW);
  expect(screen.queryByText(/^Nobody has saved a reading/)).toBeNull();
  await user.click(screen.getByText("More"));
  expect(
    await screen.findByText(/saves this one: 200 g cooking onion$/),
  ).toBeVisible();
  expect(screen.getByText("It does not count “sifted twice”.")).toBeVisible();
  expect(
    screen.getByText("This line is read as 200 g of cooking onion."),
  ).toBeVisible();
  expect(
    screen.getByText(/^This check is only for words that were left out/),
  ).toBeVisible();
  const trust = await screen.findByLabelText("Trust estimated deductions");
  await user.click(trust);
  expect(screen.queryByText("Estimate policy saved.")).toBeNull();
  await user.click(await button("Save estimate policy"));
  expect(await screen.findByText("Estimate policy saved.")).toBeVisible();
  expect(
    sent(calls, "POST /preferences/trusted-estimates")[0].body,
  ).toMatchObject({ enabled: true });
});

/** What the local AI made of the words of the line. */
const terms = [
  {
    id: 0,
    field: "food",
    start: 6,
    end: 19,
    text: "cooking onion",
    state: "accepted",
    value: null,
    reason: null,
    code: null,
    message: null,
    kind: "",
    opaque: false,
    can_retry: false,
  },
];

test("what a save keeps names the amount that it leaves out", async () => {
  const { user } = open({
    [LOOK]: foodsWith(
      { reading: lineWith().interpretation as unknown as LineFoods["reading"] },
      { unread_amount: "1 cooking" },
    ),
  });
  await button(YELLOW);
  await user.click(screen.getByText("More"));
  expect(
    await screen.findByText(
      /^“1 cooking” is left out once its own food is chosen/,
    ),
  ).toBeVisible();
});

test("a change of the tracking shows in the kitchen part at once", async () => {
  const tracking = {
    ...{ food_id: KEPT.id, name: KEPT.name, mode: "presence" },
  };
  const review = {
    ...{ id: "w", recipe_id: "r", revision_id: "v1", ingredient_id: "l1" },
    ...{ state: "open", stale: false, frozen: { text: TEXT, conflict: null } },
    ...{ review: { terms }, suggestions: { knowledge: null, tracking } },
    ...{ worker: { alive: true }, can_rank: false, ranking_blocked: null },
    ranking: { job_id: "j", state: "complete", done: true },
    challenge: null,
  };
  const start = lineWith(wanted({ food_id: KEPT.id, food: KEPT.name }));
  start.interpretation!.unresolved = ["sifted twice"];
  const presence = afterSave("v1");
  presence.choices[0].stock = {
    mode: "presence",
    ...{ stock: [], counted: [] },
  };
  const { user } = open(
    {
      [LOOK]: inTurn(afterSave("v1"), presence),
      "GET /recipes/r/food-proposals?task=measurement-spans&ingredient_id=l1": {
        proposals: [review],
        line: { blocked: null, problem: null },
      },
      "GET /food-proposals/w": review,
      "GET /preferences/trusted-estimates": { enabled: false },
      "POST /stock/settings/preview": {
        preview_digest: "t",
        affected: [{ mode: "quantity", next_mode: "presence" }],
      },
      "POST /stock/settings": {},
    },
    {},
    recipeWith("v1", start),
  );
  expect(await screen.findByText("500 g")).toBeVisible();
  await user.click(screen.getByText("More"));
  await user.click(await button(/^Preview tracking change/));
  await user.click(await button(/^Confirm tracking change/));
  await screen.findByText("Tracking changed.");
  expect(await screen.findByText("Nothing recorded")).toBeVisible();
  expect(screen.queryByText("500 g")).toBeNull();
});

test("a newer recipe that cannot be loaded is not shown as the newest", async () => {
  const { user, unmount } = open({
    [LOOK]: inTurn(foodsWith(), afterSave()),
    [SAVE]: recipeWith("v2", savedLine),
    [UNDO]: changed,
    "GET /recipes/r": refuse(503, "Busy."),
  });
  await user.click(await button(YELLOW));
  await user.click(await button("Undo"));
  expect(
    await screen.findByText(
      /so Undo changed nothing. The newest version could not be loaded.$/,
    ),
  ).toBeVisible();
  unmount();
  // A save without an answer can be what made it newer.
  open({
    [SAVE]: inTurn(lost, changed),
    "GET /recipes/r": refuse(503, "Busy."),
  });
  await user.click(await button(YELLOW));
  await screen.findByText(/may be saved already/);
  await user.click(await button("Cancel"));
  await user.click(await button("Choose Onion (fresh) for " + TEXT));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The recipe is newer than this page, so Onion is not saved. The newest version could not be loaded.",
  );
  expect(screen.queryByText(/Someone else|nothing was saved/)).toBeNull();
});

test("where an amount comes from with a substitute and without an amount", async () => {
  const amount = (value: string | null) => ({
    ...wanted().amount,
    ...(value
      ? { value }
      : { kind: "unspecified" as const, value, unit: null }),
  });
  const butter = lineWith(
    wanted({
      food: "Margarine",
      amount: amount("75"),
      substitution: {
        ...{ relation_id: null, requested_food: "Butter" },
        ...{ requested_amount: amount("100"), quantity_factor: "3/4" },
      },
    }),
  );
  const { lines, ...rest } = measured({ mode: "original", scale: "1" });
  const margarine = { ...lines.l1[0], food: "Margarine", text: "75 g" };
  const { user, unmount } = open(
    { [UNITS]: { ...rest, lines: { l1: [margarine] } } },
    {},
    recipeWith("v1", butter),
  );
  await button(YELLOW);
  await user.click(screen.getByText("More"));
  expect(
    await screen.findByText(
      "The recipe asks for 100 g of Butter. This line uses 75 g of Margarine instead.",
    ),
  ).toBeVisible();
  unmount();
  open({}, {}, recipeWith("v1", lineWith(wanted({ amount: amount(null) }))));
  await button(YELLOW);
  await user.click(screen.getByText("More"));
  expect(
    await screen.findByText(
      "No amount of cooking onion is saved for this line.",
    ),
  ).toBeVisible();
});

test.each([
  ["kitchen view", { reading: true }, {}],
  ["an archived recipe", {}, { archived: true }],
])("%s changes nothing", async (name, over, more) => {
  const { calls, user } = open(
    { [LOOK]: foodsWith({}, { food: KEPT, stock: COUNTED }) },
    over,
    recipeWith("v1", savedLine, more as Partial<Recipe>),
  );
  expect(
    await screen.findByRole("link", { name: "Yellow onion" }),
  ).toBeVisible();
  expect(await screen.findByText("200 g · about 7.05 oz")).toBeVisible();
  expect(screen.getByText("500 g")).toBeVisible();
  await user.click(screen.getByText("More"));
  gone(/^Change food|^Choose|^Save|^Rank|^Search|with local AI/);
  if (name === "kitchen view") gone("Review ingredient");
  else {
    expect(screen.getByText(/^Unarchive the recipe first/)).toBeVisible();
    expect(await button("Review ingredient")).toBeDisabled();
  }
  expect(calls.filter(({ path }) => path.includes("trusted"))).toEqual([]);
});

const RECIPE = "GET /recipes/r";
const refused = () =>
  refuse(422, "Green onion is a different food from the one this line names.");

test("Undo stays while another food is refused or left", async () => {
  const { user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave()),
    [SAVE]: inTurn(recipeWith("v2", savedLine), refused),
  });
  await user.click(await button(YELLOW));
  await screen.findByText("Saved: Yellow onion");
  await user.click(await button(/^Change food/));
  await user.click(await button("Choose Onion (fresh) for " + TEXT));
  await screen.findByText(/^Green onion is a different food/);
  await user.click(await button("Cancel"));
  expect(await button("Undo")).toBeVisible();
  expect(screen.getByText("Saved: Yellow onion")).toBeVisible();
});

test("an Undo without an answer is forgotten after the next save", async () => {
  const { user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave(), afterSave("v3")),
    [SAVE]: inTurn(recipeWith("v2", savedLine), recipeWith("v3", savedLine)),
    [UNDO]: lost,
  });
  await user.click(await button(YELLOW));
  await user.click(await button("Undo"));
  await screen.findByText(/it may be undone already/);
  await user.click(await button(/^Change food/));
  await user.click(await button("Choose Onion (fresh) for " + TEXT));
  await screen.findByText("Saved: Onion");
  expect(screen.queryByText(/it may be undone already/)).toBeNull();
});

test("an answer counts after a repeated save was refused", async () => {
  const review = () =>
    refuse(422, {
      code: "review_required",
      message: "Look at this line before its food is saved.",
      conflict: { visible: "page words", structured: ["data words"] },
      unsure: false,
      unread_amount: null,
    });
  const { calls, user } = open({
    [SAVE]: inTurn(lost, (body: { reviewed_line: boolean }) =>
      body.reviewed_line ? recipeWith("v2", savedLine) : review(),
    ),
    [RECIPE]: recipeWith(),
  });
  await user.click(await button(YELLOW));
  await screen.findByText(/may be saved already/);
  await user.click(await button("Save Yellow onion"));
  await screen.findByText(/page words/);
  await user.click(await button("Save Yellow onion"));
  expect(await screen.findByText("Saved: Yellow onion")).toBeVisible();
  expect(sent(calls, SAVE).map(({ body }) => body.reviewed_line)).toEqual([
    false,
    false,
    true,
  ]);
});

test("closing the sheet while the newest recipe loads leaves that to the page", async () => {
  const latest = held();
  const onChange = vi.fn();
  const late = vi.fn();
  const { calls, user, unmount } = open(
    {
      [SAVE]: inTurn(lost, recipeWith("v2", savedLine)),
      [RECIPE]: latest.route,
    },
    { onChange, late },
  );
  await user.click(await button(YELLOW));
  await user.click(await button("Save Yellow onion"));
  await waitFor(() => expect(sent(calls, RECIPE)).toHaveLength(1));
  unmount();
  await latest.answer(recipeWith("v3", savedLine));
  await waitFor(() => expect(late).toHaveBeenCalled());
  expect(onChange).not.toHaveBeenCalled();
});

test("a save without an answer is not blamed on someone else", async () => {
  const two = lineWith(wanted(), {});
  two.interpretation!.requirements[0].choices.push(
    wanted({ id: "c2", food: "zaatar" }),
  );
  const saved = lineWith(wanted({ food_id: KEPT.id, food: KEPT.name }), {});
  saved.interpretation!.requirements[0].choices.push(
    wanted({ id: "c2", food: "zaatar" }),
  );
  const both = (revision_id: string) => {
    const f = foodsWith({ revision_id });
    f.choices.push(
      choiceWith({
        choice: 1,
        wanted: "zaatar",
        candidates: [offered("zaatar", "Zaatar")],
      }),
    );
    return f;
  };
  const { calls, user } = open(
    {
      [LOOK]: inTurn(both("v1"), both("v2")),
      [SAVE]: inTurn(
        lost,
        refuse(409, { code: "recipe_changed", message: "Changed." }),
      ),
      [RECIPE]: recipeWith("v2", saved),
    },
    {},
    recipeWith("v1", two),
  );
  await user.click(await button(YELLOW));
  await screen.findByText(/may be saved already/);
  await user.click(await button("Choose Zaatar (fresh) for " + TEXT));
  await screen.findByText("Page shows v2");
  expect(
    await screen.findByText(
      /^Yellow onion was saved after all\. Zaatar is not/,
    ),
  ).toBeVisible();
  expect(screen.queryByText(/Someone else/)).toBeNull();
  await user.click(await button("Save Zaatar"));
  expect(sent(calls, SAVE)[2].body).toMatchObject({
    base_revision: "v2",
    food_id: "food:zaatar",
  });
});

test.each([
  ["kitchen view", { reading: true }, {}],
  ["an archived recipe", {}, { archived: true }],
])("an unsure line in %s offers nothing to choose", async (_, over, more) => {
  open(
    { [LOOK]: foodsWith({ unsure: true }) },
    over,
    recipeWith(
      "v1",
      lineWith(undefined, { unresolved: true }),
      more as Partial<Recipe>,
    ),
  );
  expect(
    await screen.findByText(
      "Nobody was sure about this line, so it is not counted anywhere.",
    ),
  ).toBeVisible();
});

test("a measurement saved after a food is told", async () => {
  const unreadLine = lineWith(wanted({ food_id: KEPT.id, food: KEPT.name }));
  unreadLine.interpretation!.unresolved = ["1 cooking"];
  const review = (state = "open", revision_id = "v2") => ({
    id: "w",
    recipe_id: "r",
    revision_id,
    ingredient_id: "l1",
    state,
    stale: false,
    frozen: { text: TEXT, conflict: null },
    review: { terms },
    suggestions: { knowledge: null, tracking: null },
    worker: { alive: true },
    ranking: { job_id: "j", state: "complete", done: true },
    can_rank: false,
    ranking_blocked: null,
    challenge: null,
  });
  const read = lineWith(wanted({ food_id: KEPT.id, food: KEPT.name }));
  const { user } = open({
    [LOOK]: inTurn(foodsWith(), afterSave(), afterSave("v3")),
    [SAVE]: recipeWith("v2", unreadLine),
    "GET /recipes/r/food-proposals?task=measurement-spans&ingredient_id=l1": {
      proposals: [review()],
      line: { blocked: null, problem: null },
    },
    "GET /food-proposals/w": review(),
    "GET /preferences/trusted-estimates": { enabled: false },
    "POST /food-proposals/w/approve-terms": review("approved"),
    [RECIPE]: recipeWith("v3", read),
  });
  await user.click(await button(YELLOW));
  await screen.findByText("Saved: Yellow onion");
  await user.click(screen.getByText("More"));
  await user.click(
    await screen.findByRole("checkbox", { name: /Food “cooking onion”/ }),
  );
  await user.click(await button("Approve selected parts of " + TEXT));
  await screen.findByText("Page shows v3");
  expect(await screen.findByText("Measurement saved.")).toBeVisible();
  gone("Undo");
});

// Why a line is “Not sure”, and what settles it.

const reason = (
  cause: Reason["cause"],
  name: string | null = "Yellow onion",
  over: Partial<Reason> = {},
): Reason => ({
  cause,
  food: name ? { id: name.toLowerCase().replace(/ /g, "-"), name } : null,
  ...{ text: TEXT, remarks: [] },
  ...over,
});
const LIST = { name: "Why it is not sure" };
const whys = () => screen.findByRole("list", LIST);
/** The sheet of a line whose reasons follow the stock of this kitchen. */
function unsure(
  stocked: Kitchen,
  why: () => Reason[],
  routes: Record<string, unknown> = {},
  over: Over = {},
) {
  const all = stocked.routes["GET /stock?view=all"];
  const byName = ["Olive oil", "Butter"].map((name) => [
    "GET /stock?view=all&q=" + encodeURIComponent(name),
    all,
  ]);
  const view = open(
    {
      ...Object.fromEntries(byName),
      "POST /stock/change": stocked.change,
      [LOOK]: () => foodsWith({}, { food: KEPT, stock: COUNTED }),
      ...routes,
    },
    { why, ...over },
  );
  return { ...view, changes: () => sent(view.calls, "POST /stock/change") };
}
const oilIs = (stocked: Kitchen) => () =>
  stocked.now("olive-oil").balances.some(({ value }) => value !== "unknown")
    ? []
    : [reason("never_checked", "Olive oil")];
const levels = (name: string) =>
  screen.findByRole("group", { name: "How much there is: " + name });
const level = async (name: string, word: string) =>
  within(await levels(name)).getByRole("button", { name: word });
const goOffline = () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("offline")));
};
const goOnline = () => {
  vi.restoreAllMocks();
  act(() => void window.dispatchEvent(new Event("online")));
};

test.each<[Reason, string, string[]]>([
  [
    reason("never_checked", "Olive oil"),
    "Nobody has said yet whether there is olive oil.",
    ["Out", "A little", "Half", "Plenty", "Full"],
  ],
  [
    reason("needs_count", "Butter"),
    "What was recorded of butter is out of date.",
    ["Save", "None left"],
  ],
  [
    reason("too_close", "Butter"),
    "There is about as much butter as this line takes.",
    ["Save", "None left"],
  ],
  [
    reason("cannot_tell", "Butter"),
    "Stockpot cannot tell whether there is enough butter.",
    ["Save", "None left"],
  ],
  [
    reason("untracked", "Pasta water"),
    "Pasta water is not tracked, so nobody knows whether there is any.",
    ["By level", "By amount"],
  ],
  [
    reason("not_converted", "Butter"),
    "There is butter, but its amount cannot be compared with the one in this line.",
    ["Units and measurements", "Review ingredient"],
  ],
  [
    reason("other_kind", "Butter"),
    "There is butter, but it is recorded in another form or package than this line asks for.",
    ["Which food", "Review ingredient"],
  ],
  [
    reason("unread_line", null),
    "Nobody was sure about this line, so it is not counted anywhere. If it is right, choose its food here or say so in the editor.",
    ["Review ingredient"],
  ],
  [
    reason("remark", null, { remarks: ["for the rice", "warm"] }),
    "Stockpot does not know what “for the rice” and “warm” ask for.",
    ["Review ingredient"],
  ],
  [
    reason("no_food", null),
    "No food is chosen for cooking onion.",
    ["Which food"],
  ],
  [
    reason("typed", null, { text: "margarine" }),
    "Margarine was typed for this line, and stock does not know it.",
    ["Change what I use"],
  ],
  [
    reason("waits_for_amount", "Butter"),
    "The amount of butter waits for you to confirm it.",
    ["Change what I use"],
  ],
  [
    reason("maybe_made", "Red sauce"),
    "You may have red sauce, but it is not counted, so nobody knows whether this is needed.",
    ["More about Red sauce"],
  ],
  [
    reason("not_worked_out", null),
    "The amounts cannot be worked out for these servings.",
    ["Other servings"],
  ],
  [
    reason("cannot_tell", null),
    "Stockpot cannot tell whether there is enough for this line.",
    [],
  ],
])(
  "each cause has its sentence and what settles it: %j",
  async (why, sentence, controls) => {
    const stocked = kitchen(
      food("Olive oil", [], { mode: "presence" }),
      food("Butter", [balance("400", { stale: 1 })]),
      food("Pasta water", [], { mode: "untracked" }),
    );
    const line = lineWith();
    line.interpretation!.unresolved = why.remarks;
    if (why.cause === "unread_line") line.unresolved = true;
    const start = recipeWith("v1", line);
    const routes = {
      "GET /stock?view=all&q=Pasta%20water":
        stocked.routes["GET /stock?view=all"],
      ...Object.fromEntries(
        ["Olive%20oil", "Butter"].map((name) => [
          "GET /stock?view=all&q=" + name,
          stocked.routes["GET /stock?view=all"],
        ]),
      ),
    };
    open(routes, { why: () => [why] }, start);
    const list = await whys();
    expect(await within(list).findByText(sentence)).toBeVisible();
    // Nowhere else in the sheet either.
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    expect(
      screen.queryByText(/^A part of this line is not counted/),
    ).toBeNull();
    for (const name of controls)
      expect(
        await within(list).findByRole(
          name.startsWith("More about") ? "link" : "button",
          { name },
        ),
      ).toBeVisible();
    await waitFor(() =>
      expect(within(list).queryAllByRole("button")).toHaveLength(
        controls.filter((name) => !name.startsWith("More about")).length,
      ),
    );
    expect(
      screen.getAllByRole("button", { name: "Review ingredient" }),
    ).toHaveLength(1);
    // A cook never reads the name that the server has for it.
    if (why.cause.includes("_"))
      expect(screen.queryByText(new RegExp(why.cause))).toBeNull();
  },
);

test("a line that is sure has no list", async () => {
  open({ [LOOK]: foodsWith({}, { food: KEPT, stock: COUNTED }) });
  expect(await screen.findByText("500 g")).toBeVisible();
  expect(screen.queryByRole("list", LIST)).toBeNull();
});

test("two causes of one line, and Plenty settles only its own", async () => {
  const stocked = kitchen(food("Olive oil", [], { mode: "presence" }));
  const remark = reason("remark", null, { remarks: ["for the rice"] });
  const { user } = unsure(stocked, () => [...oilIs(stocked)(), remark]);
  const list = await whys();
  expect(list).toHaveTextContent(
    "Nobody has said yet whether there is olive oil.",
  );
  expect(list).toHaveTextContent(
    "Stockpot does not know what “for the rice” asks for.",
  );
  await user.click(await level("Olive oil", "Plenty"));
  await screen.findByText("Olive oil was set to Plenty.");
  await waitFor(() =>
    expect(list).not.toHaveTextContent("Nobody has said yet"),
  );
  expect(list).toHaveTextContent(
    "Stockpot does not know what “for the rice” asks for.",
  );
  const plenty = await level("Olive oil", "Plenty");
  expect(plenty).toHaveAttribute("aria-pressed", "true");
  expect(plenty).toHaveFocus();
});

test("the reason stays until the server confirmed", async () => {
  const stocked = kitchen(food("Olive oil", [], { mode: "presence" }));
  const reply = held();
  const { user, changes, calls } = unsure(stocked, oilIs(stocked), {
    "POST /stock/change": reply.route,
  });
  await user.click(await level("Olive oil", "Plenty"));
  expect(await screen.findByText("Saving…")).toBeVisible();
  expect(await whys()).toHaveTextContent("Nobody has said yet");
  expect(screen.queryByText(/was set to/)).toBeNull();
  expect(changes()[0].body).toMatchObject({
    ...{ food_id: "olive-oil", action: "recalibrate", presence: "available" },
    version: 0,
  });
  const looks = sent(calls, LOOK).length;
  await reply.answer(stocked.change);
  expect(await screen.findByText("Olive oil was set to Plenty.")).toBeVisible();
  // “In your kitchen” is read again.
  await waitFor(() => expect(sent(calls, LOOK)).toHaveLength(looks + 1));
  await user.click(await button("Undo"));
  await reply.answer(stocked.change);
  await waitFor(async () =>
    expect(await whys()).toHaveTextContent("Nobody has said yet"),
  );
  expect(stocked.now("olive-oil").balances[0].value).toBe("unknown");
});

test("someone else changed the stock", async () => {
  const stocked = kitchen(food("Olive oil", [], { mode: "presence" }));
  const { user, changes } = unsure(stocked, oilIs(stocked));
  await levels("Olive oil");
  stocked.set("olive-oil", { balances: [presence("out")], recorded: true });
  await user.click(await level("Olive oil", "Plenty"));
  expect(await screen.findByText(/Olive oil is Out now\./)).toBeVisible();
  // The line is Missing now, so no reason is left. The question stays.
  expect(screen.queryByText(/Nobody has said yet/)).toBeNull();
  expect(screen.queryByText(/was set to/)).toBeNull();
  expect(stocked.now("olive-oil").balances[0].value).toBe("out");
  await user.click(await button("Set to Plenty"));
  expect(await screen.findByText("Olive oil was set to Plenty.")).toBeVisible();
  expect(changes().map(({ body }) => body.version)).toEqual([0, 1]);
});

test("offline nothing takes a press, and it says so", async () => {
  const stocked = kitchen(
    food("Olive oil", [], { mode: "presence" }),
    food("Butter", [balance("400", { stale: 1 })]),
  );
  const { user, changes } = unsure(stocked, () => [
    reason("never_checked", "Olive oil"),
    reason("needs_count", "Butter"),
  ]);
  await user.type(await screen.findByLabelText("How much"), "40");
  goOffline();
  expect(
    await screen.findByText(
      "You are offline. A food and what there is of it can be saved once there is a connection.",
    ),
  ).toBeVisible();
  const plenty = await level("Olive oil", "Plenty");
  expect(plenty).toHaveAttribute("aria-disabled", "true");
  await user.click(plenty);
  for (const name of ["Save", "None left"])
    expect(await button(name)).toBeDisabled();
  await user.type(screen.getByLabelText("How much"), "0{Enter}");
  expect(changes()).toHaveLength(0);
  goOnline();
  await waitFor(() => expect(plenty).not.toHaveAttribute("aria-disabled"));
  // What was typed is still there.
  expect(screen.getByLabelText("How much")).toHaveValue("400");
});

test("a lost answer is sent again unchanged", async () => {
  const stocked = kitchen(food("Olive oil", [], { mode: "presence" }));
  const { user, changes } = unsure(stocked, oilIs(stocked), {
    // It arrives, and its answer does not.
    "POST /stock/change": inTurn((body: Record<string, unknown>) => {
      stocked.change(body);
      return lost();
    }, stocked.change),
  });
  await user.click(await level("Olive oil", "Plenty"));
  expect(
    await screen.findByText(
      /It is not certain that Olive oil was set to Plenty/,
    ),
  ).toBeVisible();
  expect(await whys()).toHaveTextContent("Nobody has said yet");
  await user.click(await button("Try again"));
  expect(await screen.findByText("Olive oil was set to Plenty.")).toBeVisible();
  const [first, second] = changes();
  expect(second.body).toEqual(first.body);
  expect(stocked.history).toHaveLength(1);
});

test("an amount in the sheet", async () => {
  const stocked = kitchen(food("Butter", [balance("250", { stale: 1 })]));
  const why = () =>
    stocked.now("butter").balances[0].stale
      ? [reason("needs_count", "Butter")]
      : [];
  const { user } = unsure(stocked, why);
  await user.type(await screen.findByLabelText("How much"), "400");
  await user.click(await button("Save"));
  expect(await screen.findByText("Butter was set to 400 g.")).toBeVisible();
  await waitFor(() => expect(screen.queryByText(/is out of date/)).toBeNull());
  await user.click(await button("Undo"));
  expect(await screen.findByText(/is out of date/)).toBeVisible();
});

test("a typed amount survives a conflict, and closing the sheet", async () => {
  const stocked = kitchen(food("Butter", [balance("250", { stale: 1 })]));
  const why = () => [reason("needs_count", "Butter")];
  const { user, rerender } = unsure(stocked, why);
  await user.type(await screen.findByLabelText("How much"), "400");
  stocked.set("butter", { balances: [balance("90", { version: 2 })] });
  await user.click(await button("Save"));
  expect(await screen.findByText(/There is 90 g now\./)).toBeVisible();
  expect(screen.getByLabelText("How much")).toHaveValue("400");
  const page = (open: boolean) => (
    <VisitProvider signOut={vi.fn()}>
      <Page start={recipeWith()} why={why} open={open} />
    </VisitProvider>
  );
  rerender(page(false));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  rerender(page(true));
  expect(await screen.findByLabelText("How much")).toHaveValue("400");
  expect(stocked.now("butter").balances[0].value).toBe("90");
});

test("an amount that was typed on Stock is no reason", async () => {
  const stocked = kitchen(food("Butter", [balance("250", { stale: 1 })]));
  const first = unsure(stocked, () => [reason("needs_count", "Butter")]);
  await first.user.type(await screen.findByLabelText("How much"), "400");
  first.unmount();
  // Another page with a line that has enough butter.
  unsure(stocked, () => []);
  await screen.findByText("500 g");
  expect(screen.queryByLabelText("How much")).toBeNull();
  expect(screen.queryByRole("list", LIST)).toBeNull();
});

test("a food that is not tracked", async () => {
  const stocked = kitchen(
    food("Butter", [balance("250")], { mode: "untracked" }),
  );
  const why = () => [
    reason(
      stocked.now("butter").mode === "untracked"
        ? "untracked"
        : "never_checked",
      "Butter",
    ),
  ];
  const { user, calls } = unsure(stocked, why, {
    "POST /stock/settings/preview": {
      preview_digest: "t",
      affected: [
        {
          ...{ id: "butter", name: "Butter", balance_count: 1 },
          ...{ mode: "untracked", next_mode: "presence", overridden: false },
        },
      ],
    },
    "POST /stock/settings": () => {
      stocked.set("butter", { mode: "presence" });
      return {};
    },
  });
  await user.click(await button("By level"));
  // It has a balance, which then needs a new count.
  expect(await screen.findByText(/Needs a new count/)).toBeVisible();
  expect(sent(calls, "POST /stock/settings")).toHaveLength(0);
  await user.click(await button("Confirm"));
  expect(await levels("Butter")).toBeVisible();
  expect(await whys()).toHaveTextContent(
    "Nobody has said yet whether there is butter.",
  );
  // The button that was pressed is gone.
  await waitFor(() =>
    expect(screen.getByRole("dialog")).toContainElement(
      document.activeElement as HTMLElement,
    ),
  );
});

test.each([
  ["kitchen view", { reading: true }, recipeWith()],
  ["an archived recipe", {}, recipeWith("v1", lineWith(), { archived: true })],
])("%s only says why", async (_, over, start) => {
  open(
    { [LOOK]: foodsWith({}, { food: KEPT, stock: COUNTED }) },
    {
      ...over,
      why: () => [
        reason("never_checked", "Olive oil"),
        reason("remark", null, { remarks: ["for the rice"] }),
      ],
    },
    start,
  );
  const list = await whys();
  expect(list).toHaveTextContent(
    "Nobody has said yet whether there is olive oil.",
  );
  expect(list).toHaveTextContent("“for the rice”");
  expect(within(list).queryAllByRole("button")).toHaveLength(0);
});

test.each([
  [[{ value: "500" }], "500 g, counted before it was tracked by level"],
  [
    [{ value: "0" }, { value: "20", stale: true }],
    "0 g, counted before it was tracked by level · 20 g, needs a count",
  ],
])("a count from before it was tracked by level: %j", async (rows, words) => {
  const counted = rows.map((row) => ({ ...COUNTED!.stock[0], ...row }));
  const stock = { mode: "presence" as const, stock: [], counted };
  open({ [LOOK]: foodsWith({}, { food: KEPT, stock }) });
  expect(await screen.findByText(words)).toBeVisible();
  expect(screen.queryByText("Nothing recorded")).toBeNull();
});
