import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import firstFood from "../../../backend/tests/fixtures/first_food.json";
import { App } from "./App";
import type { Line, Recipe } from "./api";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";
import { IngredientReview, type Interpretation } from "./IngredientReview";

const mint = {
  id: "mint",
  name: "Mint",
  form: "",
  state: "draft",
  category_id: null,
  household_id: "h",
  aliases: [],
  relations: [],
  recipes: [],
  merged_from: null,
  knowledge: {
    evidence: [],
    accounting: [],
    purchase_defaults: [],
    stock: [],
    history: [],
    history_truncated: false,
  },
};
const found = (...foods: object[]) => ({ foods, foods_truncated: false });
const BASE = {
  "GET /catalog/attention": { recipes: [] },
  "GET /catalog/categories": { categories: [{ id: "c", name: "Baking" }] },
  "GET /preferences/interface": { version: 0, mode: "chef" },
  "GET /catalog/foods/mint": mint,
  "GET /recipe-summaries": { recipes: [] },
};
/** Opens the app at an address. */
function visit(address: string, routes: Record<string, unknown> = {}) {
  window.history.replaceState(null, "", address);
  const calls = serve({ ...BASE, ...routes });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const title = (name: string) =>
  screen.findByRole("heading", { name, level: 1 });
const move = (by: () => void) => act(async () => by());

// Foods

test("Foods finds a food, and Back finds the search again", async () => {
  const { user } = visit("/foods", {
    "GET /catalog/search?q=min": inTurn(
      refuse(500, "Out of order"),
      { ...found(mint), foods_truncated: true },
      found({ ...mint, name: "Peppermint" }),
    ),
    "GET /catalog/search?q=xyz": found(),
  });
  await user.type(await screen.findByLabelText("Food name"), "min{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("Out of order");
  await user.click(button("Try again"));
  expect(await screen.findByText(/closest 1 foods/)).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Mint" }));
  expect(await title("Mint")).toBeVisible();
  expect(window.location.pathname).toBe("/foods/mint");
  // The address and the tab never say what a cook wrote.
  expect(document.title).toBe("Food · Stockpot");
  await move(() => window.history.back());
  expect(await screen.findByLabelText("Food name")).toHaveValue("min");
  expect(await screen.findByRole("link", { name: "Peppermint" })).toBeVisible();
  await user.clear(screen.getByLabelText("Food name"));
  await user.type(screen.getByLabelText("Food name"), "xyz");
  await user.click(button("Find food"));
  expect(
    await screen.findByText(/^No food has a name like that/),
  ).toBeVisible();
  expect(screen.queryByRole("link", { name: "Peppermint" })).toBeNull();
});

test("Foods adds a food and opens it, and adds a category", async () => {
  let answer!: () => void;
  const { user, calls } = visit("/foods", {
    "GET /catalog/categories": inTurn(
      { categories: [{ id: "c", name: "Baking" }] },
      { categories: [{ id: "d", name: "Snacks" }] },
    ),
    "POST /catalog/categories": { id: "d" },
    "POST /catalog/foods": () =>
      new Promise((resolve) => (answer = () => resolve(mint))),
  });
  await user.click(await screen.findByText("Categories"));
  expect(await screen.findByText("Baking")).toBeVisible();
  await user.type(screen.getByLabelText("New category"), "Snacks{Enter}");
  expect(await screen.findByText("Snacks")).toBeVisible();
  expect(screen.getByLabelText("New category")).toHaveValue("");
  await user.click(screen.getByText("Add a food"));
  await user.type(screen.getByLabelText("Name"), "Mint");
  await user.click(button("Save draft food"));
  expect(await screen.findByRole("button", { name: "Saving…" })).toHaveFocus();
  await act(async () => answer());
  expect(await title("Mint")).toBeVisible();
  expect(sent(calls, "POST /catalog/foods")[0].body).toMatchObject({
    name: "Mint",
    category_id: null,
  });
});

// Needs attention

const amount = (value: string, unit: string) => ({
  kind: "measured" as const,
  value,
  min: null,
  max: null,
  unit,
  approximate: false,
});
/** A reading as `/ingredients/interpret` gives it, with one requirement of these choices. */
const reading = (text: string, ...foods: string[]): Interpretation => ({
  parser_version: "rules",
  source_text: text,
  unresolved: [],
  requirements: [
    {
      id: null,
      optional: false,
      divided: false,
      choices: foods.map((food) => ({
        id: null,
        food,
        food_id: null,
        amount: amount("1", "tbsp"),
        package: null,
        size: "large",
        preparation: ["chopped"],
        form_constraint: null,
        purpose: null,
        notes: null,
      })),
    },
  ],
});
const line = (id: string, text: string, changes: Partial<Line> = {}): Line => ({
  id,
  text,
  ...changes,
});
const recipe = (id: string, name: string, ...ingredients: Line[]): Recipe => ({
  id,
  revision_id: id + "1",
  number: 1,
  document: { version: 1, title: name, ingredients, steps: [] },
});
const open = (
  id: string,
  name: string,
  ...lines: Array<[string, string[]]>
) => ({
  id,
  title: name,
  lines: lines.map(([text, foods], n) => ({
    id: id + n,
    text,
    foods: foods.map((food, choice) => ({ food, requirement: 0, choice })),
  })),
});
const LISTED = {
  recipes: [
    open(
      "stew",
      "Stew",
      ["2 tbsp Zaatar", ["Zaatar"]],
      ["11/2 cups buttermilk", []],
    ),
    open("bread", "Bread", ["1 cup emmer flour", ["emmer flour"]]),
    open(
      "soup",
      "Soup",
      ["1 tbsp zaatar", ["zaatar"]],
      ["1 tsp zaatar", ["zaatar"]],
    ),
    open("cake", "Cake", ["2 tsp amchur", ["amchur"]]),
  ],
};
const soup = recipe(
  "soup",
  "Soup",
  line("soup0", "1 tbsp zaatar"),
  line("soup1", "1 tsp zaatar"),
);
const zaatar = { ...mint, id: "z", name: "Zaatar", state: "approved" };
const SAVE = "PUT /recipes/soup";
/** The only save that leaves an amount out which nobody can read. */
const LEAVE_OUT = "POST /recipes/soup/line-food";
/** What the server says of a line at one revision of the recipe. */
const lineAt = (revision_id: string, doubts: object = {}) => {
  const { unread_amount = null, ...others } = doubts as {
    unread_amount?: string;
  };
  return {
    ...{ revision_id, conflict: null, unsure: false, ...others },
    choices: [{ requirement: 0, choice: 0, unread_amount }],
  };
};
const ASKED = "GET /recipes/soup/line-food?ingredient_id=soup0";
const CHOICE = {
  "GET /catalog/attention": LISTED,
  "GET /recipes/soup": soup,
  [ASKED]: lineAt("soup1"),
  "GET /recipes/soup/line-food?ingredient_id=soup1": lineAt("soup1"),
  "POST /ingredients/interpret": reading("1 tbsp zaatar", "zaatar"),
  "GET /catalog/search?q=zaatar": found(zaatar),
};
/** Opens the choice for zaatar in the first line of Soup, which searches for it at once. */
async function choosing(routes: Record<string, unknown> = {}) {
  const shown = visit("/foods", { ...CHOICE, ...routes });
  await shown.user.click(await screen.findByRole("button", { name: "zaatar" }));
  const sheet = await screen.findByRole("dialog", {
    name: "Choose a food for “zaatar”",
  });
  return { ...shown, sheet };
}
async function chosen(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: "Select Zaatar" }),
  );
}

test("lists the words without a food, most recipes first", async () => {
  visit("/foods", { "GET /catalog/attention": LISTED });
  const words = await screen.findByRole("list", {
    name: "Words without a food",
  });
  expect(
    within(words)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["zaatar2 recipes", "amchur1 recipe", "emmer flour1 recipe"]);
  // What nobody could read stands under its recipe.
  const check = screen.getByRole("region", { name: "To check in the recipe" });
  expect(within(check).getAllByRole("link")).toHaveLength(1);
  expect(check).toHaveTextContent("Stew11/2 cups buttermilk");
  expect(within(check).getByRole("link", { name: "Stew" })).toHaveAttribute(
    "href",
    "/recipes/stew",
  );
});

test("Needs attention shows its other states", async () => {
  const { user } = visit("/foods", {
    "GET /catalog/attention": inTurn(
      refuse(500, "Out of order"),
      { recipes: [] },
      {
        recipes: [
          open(
            "r",
            "R",
            ...Array.from(
              { length: 13 },
              (_, n) => ["line " + n, ["food " + n]] as [string, string[]],
            ),
          ),
        ],
      },
    ),
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("Out of order");
  await user.click(button("Try again"));
  expect(
    await screen.findByText("No ingredient is waiting for a food."),
  ).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Stockpot" }));
  await screen.findByRole("heading", { name: "Recipes" });
  await move(() => window.history.back());
  const words = await screen.findByRole("list", {
    name: "Words without a food",
  });
  expect(within(words).getAllByRole("listitem")).toHaveLength(12);
  await user.click(button("Show all 13"));
  expect(within(words).getAllByRole("listitem")).toHaveLength(13);
});

test("a food chosen for a line saves as the recipe editor saves it", async () => {
  const saved = { ...soup, revision_id: "soup2", number: 2 };
  const { user, calls, sheet } = await choosing({ [SAVE]: saved });
  // The first line by recipe and place, and the others of the word.
  const which = within(sheet).getByLabelText("Which of the 3 lines");
  expect(
    within(which)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual([
    "Soup · 1 tbsp zaatar",
    "Soup · 1 tsp zaatar",
    "Stew · 2 tbsp Zaatar",
  ]);
  expect(which).toHaveValue("0");
  expect(sent(calls, SAVE)).toHaveLength(0);
  await chosen(user);
  expect(
    await screen.findByText(
      "Zaatar is now the food for “1 tbsp zaatar” in Soup.",
    ),
  ).toBeVisible();
  // The message is a dialog of its own.
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: /^Choose a food/ })).toBeNull(),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Needs attention" }),
    ).toHaveFocus(),
  );
  // The list was read again.
  expect(sent(calls, "GET /catalog/attention")).toHaveLength(2);
  const [{ body }] = sent(calls, SAVE);
  expect(body.base_revision).toBe("soup1");
  const document = body.document as Recipe["document"];
  expect(document.ingredients[1]).toEqual(soup.document.ingredients[1]);

  const apply = vi.fn();
  serve(CHOICE);
  renderPanel(
    <IngredientReview line={soup.document.ingredients[0]} onApply={apply} />,
  );
  await user.click(button("Review interpretation"));
  await user.click(await screen.findByText("Choose from your foods"));
  await user.click(button("Find foods"));
  await chosen(user);
  await user.click(button("Apply interpretation"));
  expect(document.ingredients[0].interpretation).toEqual(
    apply.mock.calls[0][0],
  );
  expect(document.ingredients[0].interpretation).toMatchObject({
    needs_review: false,
    requirements: [{ choices: [{ food: "Zaatar", food_id: "z" }] }],
  });
});

test("a first food keeps what the line says of it, here and in the editor", async () => {
  // The server's tests save the same line and look at its stock.
  const { text, food, reading: read, saved } = firstFood;
  const [need] = read.requirements;
  const word = need.choices[0].food;
  const beans = line("soup0", text);
  const routes = {
    "GET /catalog/attention": {
      recipes: [open("soup", "Soup", [text, [word]])],
    },
    "GET /recipes/soup": recipe("soup", "Soup", beans),
    [ASKED]: lineAt("soup1"),
    "POST /ingredients/interpret": read,
    ["GET /catalog/search?q=" + encodeURIComponent(word)]: found({
      ...zaatar,
      ...food,
    }),
    [SAVE]: recipe("soup", "Soup", beans),
  };
  const { user, calls } = visit("/foods", routes);
  await user.click(await screen.findByRole("button", { name: word }));
  const select = { name: "Select " + food.name };
  await user.click(await screen.findByRole("button", select));
  await screen.findByText(/^Black beans is now the food for/);
  const [{ body }] = sent(calls, SAVE);
  const { ingredients } = body.document as Recipe["document"];
  expect(ingredients[0].interpretation).toMatchObject(saved);

  const apply = vi.fn();
  serve(routes);
  renderPanel(<IngredientReview line={beans} onApply={apply} />);
  await user.click(button("Review interpretation"));
  await user.click(await screen.findByText("Choose from your foods"));
  await user.click(button("Find foods"));
  await user.click(await screen.findByRole("button", select));
  expect(screen.queryByText(/The food or amount changed/)).toBeNull();
  await user.click(button("Apply interpretation"));
  expect(apply.mock.calls[0][0]).toEqual(ingredients[0].interpretation);
});

test("a substitution asks first and saves both amounts", async () => {
  const sumac = {
    ...zaatar,
    id: "s",
    name: "Sumac",
    relationships: [
      {
        id: "rel",
        kind: "substitute",
        target_name: "Zaatar",
        target_form: "",
        quantity_factor: "1/2",
        requested_unit: "tbsp",
        substitute_unit: "tsp",
        note: "Milder",
      },
    ],
  };
  const { user, calls } = await choosing({
    "GET /catalog/search?q=zaatar": found(sumac),
    [SAVE]: soup,
  });
  await user.click(
    await screen.findByRole("button", { name: "Substitute Sumac for Zaatar" }),
  );
  expect(sent(calls, SAVE)).toHaveLength(0);
  await user.click(button("Apply substitution"));
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  const { ingredients } = sent(calls, SAVE)[0].body
    .document as Recipe["document"];
  expect(
    ingredients[0].interpretation!.requirements[0].choices[0],
  ).toMatchObject({
    food_id: "s",
    amount: { value: "1/2", unit: "tsp" },
    substitution: {
      relation_id: "rel",
      requested_amount: { value: "1", unit: "tbsp" },
    },
  });
});

test("a substitute for an amount that nobody can read is not saved", async () => {
  const sumac = {
    ...zaatar,
    id: "s",
    name: "Sumac",
    relationships: [
      {
        id: "rel",
        kind: "substitute",
        target_name: "Zaatar",
        target_form: "",
        quantity_factor: "1/2",
        requested_unit: "tbsp",
        substitute_unit: "tsp",
        note: "Milder",
      },
    ],
  };
  const { user, calls, sheet } = await choosing({
    "GET /catalog/search?q=zaatar": found(sumac),
    [ASKED]: lineAt("soup1", UNREAD),
  });
  await user.click(
    await screen.findByRole("button", { name: "Substitute Sumac for Zaatar" }),
  );
  expect(sent(calls, SAVE)).toHaveLength(0);
  await user.click(button("Apply substitution"));
  expect(await within(sheet).findByRole("alert")).toHaveTextContent(
    "“1 cooking onion” is not an amount Stockpot can read, so nobody can say how much Sumac stands for it. Nothing was saved.",
  );
  expect(sent(calls, SAVE)).toHaveLength(0);
});

const UNREAD = { unread_amount: "1 cooking onion" };
const PAGES = { visible: "1 tbsp zaatar", structured: ["1 cup zaatar"] };

test("an amount that nobody can read is asked about before the food is saved", async () => {
  const { user, calls, sheet } = await choosing({
    [ASKED]: lineAt("soup1", UNREAD),
    [LEAVE_OUT]: inTurn(lost, soup),
  });
  await chosen(user);
  expect(
    await within(sheet).findByText(
      /“1 cooking onion” is not an amount Stockpot can read/,
    ),
  ).toBeVisible();
  expect(sheet).toHaveTextContent("Zaatar is not saved yet.");
  expect(button("Save Zaatar")).toHaveFocus();
  expect(sent(calls, LEAVE_OUT)).toHaveLength(0);
  // A yes without an answer is sent again as it was.
  await user.click(button("Save Zaatar"));
  await within(sheet).findByRole("alert");
  await user.click(button("Save Zaatar"));
  await screen.findByText(/^Zaatar is now the food/);
  const [first, second] = sent(calls, LEAVE_OUT).map(({ body }) => body);
  expect(first).toEqual({
    ...{ base_revision: "soup1", ingredient_id: "soup0", food_id: "z" },
    ...{ requirement: 0, choice: 0, operation_id: expect.any(String) },
    ...{ reviewed_amount: true, reviewed_line: false },
  });
  expect(second).toEqual(first);
  expect(sent(calls, SAVE)).toHaveLength(0);
});

test("a yes holds only for the food and the recipe that were asked about", async () => {
  const { user, calls, sheet } = await choosing({
    "GET /recipes/soup": inTurn(soup, { ...soup, revision_id: "soup2" }),
    [ASKED]: inTurn(
      lineAt("soup1", { conflict: PAGES }),
      lineAt("soup2", UNREAD),
    ),
    [SAVE]: refuse(409, { code: "recipe_changed", message: "Recipe changed" }),
    [LEAVE_OUT]: soup,
  });
  const told = /web page and its data disagree about this line/;
  await chosen(user);
  await within(sheet).findByText(told);
  await user.click(button("Choose another food"));
  await chosen(user);
  await within(sheet).findByText(told);
  expect(sent(calls, SAVE)).toHaveLength(0);
  await user.click(button("Save Zaatar"));
  await within(sheet).findByText(/^Someone else changed Soup/);
  // Their change left an amount that nobody can read.
  await user.click(button("Save Zaatar"));
  await within(sheet).findByText(/is not an amount Stockpot can read/);
  expect(within(sheet).queryByText(told)).toBeNull();
  expect(sent(calls, LEAVE_OUT)).toHaveLength(0);
  await user.click(button("Save Zaatar"));
  await screen.findByText(/^Zaatar is now the food/);
  expect(sent(calls, LEAVE_OUT)[0].body.base_revision).toBe("soup2");
});

test("a line that was read from another revision than the recipe is read again", async () => {
  const { user, calls } = await choosing({
    "GET /recipes/soup": inTurn(soup, { ...soup, revision_id: "soup2" }),
    [ASKED]: lineAt("soup2"),
    [SAVE]: soup,
  });
  await chosen(user);
  await screen.findByText(/^Zaatar is now the food/);
  expect(sent(calls, SAVE)[0].body.base_revision).toBe("soup2");
});

test("a food goes into what someone else saved meanwhile", async () => {
  const theirs = {
    ...soup,
    revision_id: "soup2",
    document: { ...soup.document, steps: [{ id: "s", text: "Stir." }] },
  };
  const { user, calls, sheet } = await choosing({
    "GET /recipes/soup": inTurn(soup, theirs),
    [ASKED]: inTurn(lineAt("soup1"), lineAt("soup2")),
    [SAVE]: inTurn(
      refuse(409, { code: "recipe_changed", message: "Recipe changed" }),
      theirs,
    ),
  });
  await chosen(user);
  expect(await within(sheet).findByRole("alert")).toHaveTextContent(
    "Someone else changed Soup in the meantime, so nothing was saved.",
  );
  await user.click(button("Save Zaatar"));
  await screen.findByText(/^Zaatar is now the food/);
  const [first, second] = sent(calls, SAVE).map(({ body }) => body);
  expect(first.base_revision).toBe("soup1");
  expect(second).toMatchObject({
    base_revision: "soup2",
    document: { steps: [{ text: "Stir." }] },
  });
  expect(second.operation_id).not.toBe(first.operation_id);
});

const has = (text: string, food_id: string | null = null) => {
  const read = reading(text, "zaatar");
  read.requirements[0].choices[0].food_id = food_id;
  return read;
};
test.each([
  ["is gone", { ...soup, document: { ...soup.document, ingredients: [] } }],
  ["has other words", recipe("soup", "Soup", line("soup0", "1 tbsp sumac"))],
  [
    "got a food",
    recipe(
      "soup",
      "Soup",
      line("soup0", "1 tbsp zaatar", {
        interpretation: has("1 tbsp zaatar", "z"),
      }),
    ),
  ],
  ["lost its recipe", refuse(404)],
])("a line that %s meanwhile saves nothing", async (_, now) => {
  const { user, calls, sheet } = await choosing({
    "GET /recipes/soup": inTurn(soup, now),
    [SAVE]: refuse(409, { code: "recipe_changed", message: "Recipe changed" }),
  });
  await chosen(user);
  await user.click(await screen.findByRole("button", { name: "Save Zaatar" }));
  expect(
    await within(sheet).findByText(/^This ingredient was changed/),
  ).toBeVisible();
  expect(sent(calls, SAVE)).toHaveLength(1);
  await waitFor(() =>
    expect(sent(calls, "GET /catalog/attention")).toHaveLength(2),
  );
  expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
});

test("a lost reply repeats the same save, and a refusal says why", async () => {
  const { user, calls, sheet } = await choosing({
    [SAVE]: inTurn(
      lost,
      refuse(422, "The cooking steps use this amount"),
      soup,
    ),
  });
  await chosen(user);
  await within(sheet).findByRole("alert");
  await user.click(button("Save Zaatar"));
  await waitFor(() =>
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      "The cooking steps use this amount",
    ),
  );
  expect(
    within(sheet).getByRole("link", { name: "Open recipe" }),
  ).toHaveAttribute("href", "/recipes/soup");
  const [first, second] = sent(calls, SAVE);
  expect(second.body).toEqual(first.body);
  await user.click(button("Choose another food"));
  expect(button("Find foods")).toBeVisible();
});

test("another food after a lost reply never says that nothing was saved", async () => {
  const sumac = { ...zaatar, id: "s", name: "Sumac" };
  const theirs = has("1 tbsp zaatar", "z");
  const { user, sheet } = await choosing({
    "GET /catalog/search?q=zaatar": found(zaatar, sumac),
    "GET /recipes/soup": inTurn(
      soup,
      recipe(
        "soup",
        "Soup",
        line("soup0", "1 tbsp zaatar", { interpretation: theirs }),
      ),
    ),
    [SAVE]: inTurn(
      lost,
      refuse(409, { code: "recipe_changed", message: "Recipe changed" }),
    ),
  });
  await chosen(user);
  expect(await within(sheet).findByRole("alert")).toHaveTextContent(
    "No answer came, so Zaatar may be saved already.",
  );
  await user.click(button("Choose another food"));
  await user.click(await screen.findByRole("button", { name: "Select Sumac" }));
  await waitFor(() =>
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      "Your choice of Zaatar may have been saved",
    ),
  );
  await user.click(button("Save Sumac"));
  expect(
    await within(sheet).findByText(/^This ingredient was changed/),
  ).toHaveTextContent("Your choice of Zaatar may have been saved");
  expect(sheet).not.toHaveTextContent(/nothing was saved/i);
});

test("a late reply for one line does not show on another", async () => {
  let answer!: (reply: unknown) => void;
  const { user, sheet } = await choosing({
    [SAVE]: () => new Promise((resolve) => (answer = resolve)),
  });
  await chosen(user);
  expect(await screen.findByRole("button", { name: "Saving…" })).toHaveFocus();
  await user.selectOptions(
    within(sheet).getByLabelText("Which of the 3 lines"),
    "Soup · 1 tsp zaatar",
  );
  await act(async () => answer(refuse(500, "Out of order")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(sheet).toBeVisible();
});

// One food

test("a food shows each of its states", async () => {
  const { user, unmount } = visit("/foods/mint", {
    "GET /catalog/foods/mint": inTurn(refuse(500, "Out of order"), mint),
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("Out of order");
  await user.click(button("Try again"));
  expect(await title("Mint")).toBeVisible();
  for (const words of [
    /^No stock/,
    /^No recipe uses it/,
    /^It has no other names/,
  ])
    expect(screen.getByText(words)).toBeVisible();
  unmount();
  visit("/foods/other", { "GET /catalog/foods/other": refuse(404) });
  expect(await title("Page not found")).toBeVisible();
});

test("approving a food shows its new state, and a refusal gets a new key", async () => {
  const approve = "POST /catalog/foods/mint/approve";
  const { user, calls } = visit("/foods/mint", {
    "GET /catalog/foods/mint": inTurn(mint, { ...mint, state: "approved" }),
    [approve]: inTurn(refuse(409, "Food changed"), {}),
  });
  await user.click(await screen.findByRole("button", { name: "Approve food" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/^Food changed$/);
  await user.click(button("Approve food"));
  expect(await screen.findByText("Approved")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve food" })).toBeNull();
  const [first, second] = sent(calls, approve);
  expect(second.body.operation_id).not.toBe(first.body.operation_id);
});

test("a food takes another name and says what it is used for", async () => {
  const { user, calls } = visit("/foods/mint", {
    "GET /catalog/foods/mint": inTurn(
      { ...mint, recipes: [{ id: "tea", title: "Mint tea" }] },
      { ...mint, aliases: [{ id: "n", name: "Pudina" }] },
    ),
    "POST /catalog/foods/mint/aliases": { food_id: "mint" },
  });
  expect(await screen.findByRole("link", { name: "Mint tea" })).toHaveAttribute(
    "href",
    "/recipes/tea",
  );
  await user.type(screen.getByLabelText("Another name"), "Pudina{Enter}");
  expect(await screen.findByText("Pudina")).toBeVisible();
  expect(screen.getByLabelText("Another name")).toHaveValue("");
  expect(sent(calls, "POST /catalog/foods/mint/aliases")[0].body.name).toBe(
    "Pudina",
  );
});

test("what was typed for a food never moves to another", async () => {
  const merged = { id: "old", name: "Old mint" };
  const { user } = visit("/foods/old", {
    "GET /catalog/foods/old": inTurn(
      { ...mint, merged_from: merged },
      { ...mint, ...merged },
    ),
    "GET /catalog/foods/mint": mint,
    "GET /foods/merges?food_id=mint": {
      merges: [
        {
          id: "m",
          created_at: "2026-12-23T10:00:00Z",
          actor: "alice",
          undone_at: null,
          split: false,
          source: merged,
          survivor: { id: "mint", name: "Mint" },
        },
      ],
      merges_truncated: false,
    },
    "POST /foods/merges/m/undo/preview": {
      id: "m",
      source: merged,
      survivor: { id: "mint", name: "Mint" },
      separable: true,
      balances: [],
      bindings: [],
      blockers: [],
      blocker_count: 0,
      preview_digest: "d",
    },
    "POST /foods/merges/m/undo": { source_id: "old", survivor_id: "mint" },
  });
  await user.type(await screen.findByLabelText("Another name"), "Pudina");
  await user.click(screen.getByText("Add a relationship"));
  await user.type(screen.getByLabelText("Reason"), "Same plant");
  await user.click(button("Past merges"));
  await user.click(
    await screen.findByRole("button", { name: /^Preview the undo/ }),
  );
  await user.click(
    await screen.findByRole("button", { name: "Undo this merge" }),
  );
  expect(await title("Old mint")).toBeVisible();
  expect(screen.getByLabelText("Another name")).toHaveValue("");
  await user.click(screen.getByText("Add a relationship"));
  expect(screen.getByLabelText("Reason")).toHaveValue("");
});

test("stock, units and history read as words", async () => {
  const place = { state: "", basis: "", estimated: 0, stale: 0 };
  const at = "2026-12-23T10:00:00Z";
  visit("/foods/mint", {
    "GET /catalog/foods/mint": {
      ...mint,
      knowledge: {
        ...mint.knowledge,
        accounting: [{ state: "", basis: "consumption", unit: "g" }],
        stock: [
          { ...place, unit: "presence", value: "available" },
          { ...place, unit: "g", value: "40" },
          { ...place, unit: "ml", value: "0", stale: 1 },
        ],
        history: [
          {
            id: "set",
            action: "recalibrate",
            unit: "presence",
            after_value: "low",
            after_said: true,
            created_at: at,
          },
          {
            id: "undo",
            action: "reverse",
            unit: "ml",
            after_value: "0",
            after_said: false,
            created_at: at,
          },
        ],
      },
    },
  });
  expect(await screen.findByText("Plenty")).toBeVisible();
  expect(screen.getByText("40 g")).toBeVisible();
  expect(screen.getByText("Needs a count")).toBeVisible();
  expect(
    screen.getByText(
      `Undid a change · needs a count · ${new Date(at).toLocaleString()}`,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/0 ml/)).toBeNull();
  expect(screen.getByText("Counted in g · as used")).toBeInTheDocument();
  expect(
    screen.getByText(
      `Counted · now A little · ${new Date(at).toLocaleString()}`,
    ),
  ).toBeInTheDocument();
});

test.each([
  ["always", "Always on hand."],
  ["untracked", "Not tracked."],
] as const)(
  "a food tracked as %s does not read as no stock",
  async (mode, is) => {
    visit("/foods/mint", { "GET /catalog/foods/mint": { ...mint, mode } });
    expect(await screen.findByText(is)).toBeVisible();
    expect(screen.queryByText(/^No stock/)).toBeNull();
  },
);

test("a relationship names the other food, and dev mode takes its ID", async () => {
  const RELATE = "POST /catalog/foods/mint/relations";
  const routes = {
    "GET /catalog/search?q=pepper": found({
      ...mint,
      id: "p",
      name: "Peppermint",
    }),
    [RELATE]: {},
  };
  const { user, calls, unmount } = visit("/foods/mint", routes);
  await user.click(await screen.findByText("Add a relationship"));
  expect(screen.queryByLabelText("Target food ID")).toBeNull();
  expect(button("Save relationship")).toBeDisabled();
  expect(
    screen.getByText("It still needs the other food and a reason."),
  ).toBeVisible();
  await user.type(
    screen.getByLabelText("Search foods for the other food"),
    "pepper{Enter}",
  );
  await user.click(
    await screen.findByRole("button", { name: "Select Peppermint" }),
  );
  await user.type(screen.getByLabelText("Reason"), "Same plant");
  await user.click(button("Save relationship"));
  await waitFor(() => expect(sent(calls, RELATE)).toHaveLength(1));
  expect(sent(calls, RELATE)[0].body).toMatchObject({
    target_id: "p",
    kind: "satisfies",
    note: "Same plant",
  });
  unmount();
  const dev = visit("/foods/mint", {
    ...routes,
    "GET /preferences/interface": { version: 1, mode: "dev" },
  });
  await user.click(await screen.findByText("Add a relationship"));
  await user.type(await screen.findByLabelText("Target food ID"), "food:onion");
  await user.selectOptions(screen.getByLabelText("Relationship"), "substitute");
  await user.type(
    screen.getByLabelText("How much of it replaces one unit"),
    "1/3",
  );
  await user.type(screen.getByLabelText("Unit of the other food"), "clove");
  await user.type(screen.getByLabelText("Unit of Mint"), "tsp");
  await user.type(screen.getByLabelText("Reason"), "Milder");
  await user.click(button("Save relationship"));
  await waitFor(() => expect(sent(dev.calls, RELATE)).toHaveLength(1));
  expect(sent(dev.calls, RELATE)[0].body).toMatchObject({
    target_id: "food:onion",
    kind: "substitute",
    quantity_factor: "1/3",
    requested_unit: "clove",
    substitute_unit: "tsp",
  });
});
