import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, test, vi } from "vitest";
import type { Document, Recipe, Reply } from "./api";
import { App } from "./App";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";
import { changesInWords } from "./recipe/changeWords";

const NOON = "2026-12-24T12:00:00+00:00";
const doc = (over: Partial<Document> = {}): Document => ({
  ...{ version: 1, title: "Soup", ingredients: [], steps: [] },
  ...over,
});
const line = (text: string, over: object = {}) => ({
  ...{ id: "l", text, unresolved: false, optional: false, ...over },
});
/** A version that a cook saved. */
const saved = (number: number, over: object = {}) => ({
  ...{ id: "v" + number, number, parent_id: null, actor: "alice" },
  ...{ created_at: NOON, reason: null, document: doc(), summary: [] },
  ...over,
});
const salt = {
  ...{ kind: "replaced", field: "ingredients", id: "l" },
  ...{ before: line("1 cup salt"), after: line("2 cups salt") },
};
const TWO = [saved(2, { reason: "More salt", summary: [salt] }), saved(1)];
const soup = (over: Partial<Recipe> = {}): Recipe => ({
  ...{ id: "r", revision_id: "v2", number: 2, document: doc(), ...over },
});
const nothing = {
  ...{ recipe_id: "r", head: "v2", variants: [], preserved_imports: [] },
  dependent_prompt_exchanges: [],
};
const preview = (over: object = {}, blocked: string | null = null) => ({
  ...{ ...nothing, blocked_reason: blocked, preview_digest: "one", ...over },
});

const family = [{ id: "r", title: "Soup", archived: false }];

/** Opens the history of a recipe, in chef mode. */
async function open(routes: Record<string, unknown> = {}) {
  window.history.replaceState(null, "", "/recipes/r/history");
  const calls = serve({
    "GET /preferences/interface": { version: 1, mode: "chef" },
    "GET /recipes/r": soup(),
    "GET /recipes/r/history": {
      current: "v2",
      revisions: TWO,
      related: family,
    },
    "GET /recipes/r/dependencies": nothing,
    "POST /recipes/r/purge/preview": preview(),
    "GET /recipe-summaries": { recipes: [] },
    ...routes,
  });
  const view = render(<App />);
  await screen.findByRole("heading", { name: "Versions" });
  return { calls, ...view };
}
const archived = {
  "GET /recipes/r": soup({ archived: true }),
};
const address = () => window.location.pathname;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const region = (name: string) => screen.getByRole("region", { name });
const words = (name: string) =>
  within(region(name))
    .queryAllByRole("listitem")
    .map((each) => each.textContent);
const removal = () => region("Remove for good");
/** The first version is at the end. */
const card = (number: number) =>
  screen.getByRole("heading", { name: new RegExp("^Version " + number) })
    .parentElement!;

afterEach(() => sessionStorage.clear());

const orange = (food: string, value = "200", unit = "g") => ({
  requirements: [{ choices: [{ food, amount: { value, unit } }] }],
});

test("versions in plain words", async () => {
  await open();
  expect(card(2)).toHaveTextContent("The recipe now");
  expect(card(2)).toHaveTextContent("More salt");
  expect(card(2)).toHaveTextContent("“1 cup salt” became “2 cups salt”");
  expect(card(2)).toHaveTextContent(/Saved by alice on .*2026/);
  expect(document.body).not.toHaveTextContent(NOON);
  expect(card(1)).toHaveTextContent("The first version");
  expect(card(1)).not.toHaveTextContent("The recipe now");
  expect(within(card(2)).queryByRole("button", { name: /Bring/ })).toBeNull();
});

const link = {
  ...{ id: "u", label: "Red sauce", recipe_id: "secret", revision_id: "a" },
  ...{ amount: "100", unit: "g" },
};
it.each([
  [
    { kind: "title", before: "Soup", after: "Broth" },
    "The name “Soup” became “Broth”",
  ],
  [
    { kind: "replaced", field: "servings", before: 4, after: 6 },
    "Servings: from 4 to 6",
  ],
  [
    { kind: "added", field: "total_minutes", after: 90 },
    "Total time: 90 min, new",
  ],
  [
    { kind: "removed", field: "servings", before: 6 },
    "Servings: no longer given",
  ],
  [
    { kind: "replaced", field: "engineering", before: {}, after: {} },
    "The diagram changed",
  ],
  [
    { kind: "replaced", field: "engineering", before: null, after: {} },
    "The diagram is new",
  ],
  [
    { kind: "moved", field: "steps", from: 2, to: 0, before: line("Stir") },
    "The step “Stir” moved from place 3 to 1",
  ],
  [{ kind: "added", field: "steps", after: line("Stir") }, "New step: “Stir”"],
  [
    { kind: "removed", field: "ingredients", before: line("1 egg") },
    "The ingredient “1 egg” is gone",
  ],
  [
    {
      ...{ kind: "replaced", field: "ingredients" },
      before: line("200 g cooking onion"),
      after: line("200 g cooking onion", {
        interpretation: orange("Yellow onion"),
      }),
    },
    "“200 g cooking onion” now counts as Yellow onion",
  ],
  [
    {
      ...{ kind: "replaced", field: "ingredients" },
      before: line("3 cans beans", {
        interpretation: orange("Beans", "3", ""),
      }),
      after: line("3 cans beans", { interpretation: orange("Beans", "720") }),
    },
    "“3 cans beans” is now read as 720 g Beans",
  ],
  [
    {
      ...{ kind: "replaced", field: "ingredients" },
      before: line("some eggs", { interpretation: orange("Egg", "2", "unit") }),
      after: line("some eggs", { interpretation: orange("Egg", "3", "unit") }),
    },
    "“some eggs” is now read as 3 Egg",
  ],
  [
    {
      ...{ kind: "replaced", field: "ingredients" },
      before: line("saffron", { interpretation: orange("Saffron", "1") }),
      after: line("saffron", { interpretation: orange("Saffron", "1/2") }),
    },
    "“saffron” is now read as 0.5 g Saffron",
  ],
  [
    {
      ...{ kind: "replaced", field: "steps" },
      ...{ before: line("Stir"), after: line("Stir", { optional: true }) },
    },
    "“Stir” is now optional",
  ],
  [
    {
      ...{ kind: "replaced", field: "ingredients" },
      ...{ before: line("1 egg"), after: line("1 egg", { group: "Sauce" }) },
    },
    "“1 egg” is now under “Sauce”",
  ],
  [
    {
      ...{ kind: "replaced", field: "ingredient_groups" },
      ...{ before: { id: "g", title: "A" }, after: { id: "g", title: "B" } },
    },
    "The group of ingredients “A” became “B”",
  ],
  [
    {
      kind: "added",
      field: "outputs",
      after: { id: "o", label: "Tray", yield: { amount: "2", unit: "kg" } },
    },
    "Now makes 2 kg of “Tray”",
  ],
  [
    {
      kind: "added",
      field: "outputs",
      after: { id: "o", label: "Cake", yield: { amount: "1", unit: "unit" } },
    },
    "Now makes 1 “Cake”",
  ],
  [
    {
      kind: "replaced",
      field: "components",
      before: link,
      after: { ...link, revision_id: "b" },
    },
    "100 g of “Red sauce” comes from another version of that recipe",
  ],
])("a change in plain words: %o", (change, said) => {
  const found = changesInWords([change as Reply<"RecipeChange">], doc(), doc());
  expect(found).toEqual([said]);
});

it("says what the recipe measures in, which the server leaves out", () => {
  expect(
    changesInWords([], doc(), doc({ convention: "us_customary" })),
  ).toEqual(["Measurements: from not given to US customary"]);
});

test("compare two versions", async () => {
  const three = [saved(3), ...TWO];
  const { calls } = await open({
    "GET /recipes/r/history": { current: "v3", revisions: three, related: [] },
    "GET /recipes/r/compare?before=v2&after=v3": { changes: [salt] },
    "GET /recipes/r/compare?before=v1&after=v3": { changes: [] },
  });
  await press("Compare");
  const found = await screen.findByRole("region", { name: "What changed" });
  expect(found).toHaveTextContent("From version 2 to version 3");
  expect(found).toHaveTextContent("“1 cup salt” became “2 cups salt”");
  await userEvent.selectOptions(screen.getByLabelText("From"), "v1");
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  await press("Compare");
  expect(
    await screen.findByRole("region", { name: "What changed" }),
  ).toHaveTextContent("Both are the same");
  await userEvent.selectOptions(screen.getByLabelText("To"), "v1");
  expect(button("Compare")).toHaveAccessibleDescription(
    "Choose two different versions.",
  );
  expect(calls.every(({ method }) => method !== "PUT")).toBe(true);
});

test("one version has nothing to compare", async () => {
  await open({
    "GET /recipes/r/history": {
      current: "v1",
      revisions: [saved(1)],
      related: [],
    },
  });
  expect(region("Compare two versions")).toHaveTextContent(
    "There is only one version, so there is nothing to compare.",
  );
});

test("a late reply", async () => {
  const slow = held();
  await open({
    "GET /recipes/r/history": {
      current: "v3",
      revisions: [saved(3), ...TWO],
      related: [],
    },
    "GET /recipes/r/compare?before=v2&after=v3": slow.route,
  });
  await press("Compare");
  await userEvent.selectOptions(screen.getByLabelText("From"), "v1");
  await slow.answer({ changes: [salt] });
  expect(screen.queryByRole("region", { name: "What changed" })).toBeNull();
  expect(button("Compare")).toBeEnabled();
});

test("related recipes and the archive", async () => {
  const related = [...family, { id: "s", title: "Stew", archived: true }];
  const { calls } = await open({
    "GET /recipes/r/history": { current: "v2", revisions: TWO, related },
    "GET /recipes/r/dependencies": {
      ...nothing,
      dependent_meals: [{ id: "m", name: "Steak dinner" }],
    },
    "POST /recipes/r/archive": soup({ archived: true }),
    "POST /recipes/r/unarchive": soup(),
  });
  expect(words("Related recipes")).toEqual(["StewArchived"]);
  expect(screen.getByRole("link", { name: "Stew" })).toHaveAttribute(
    "href",
    "/recipes/s",
  );
  expect(removal()).toHaveTextContent("Archive it first");
  await press("Archive");
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(/Steak dinner uses it/);
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Archive" }),
  );
  const unarchive = await screen.findByRole("button", { name: "Unarchive" });
  await waitFor(() => expect(unarchive).toHaveFocus());
  for (const name of [
    "Bring back version 1",
    "Make a variant from version 1",
  ]) {
    expect(button(name)).toHaveAttribute("aria-disabled", "true");
    expect(button(name)).toHaveAccessibleDescription(
      "Unarchive the recipe first",
    );
  }
  await userEvent.click(unarchive);
  await waitFor(() => expect(button("Bring back version 1")).toBeEnabled());
  expect(sent(calls, "POST /recipes/r/unarchive")).toHaveLength(1);
});

test("what goes, stays and needs a tick", async () => {
  const { calls } = await open({
    ...archived,
    "POST /recipes/r/purge/preview": preview({
      ...{ picture: { kind: "photo", version: 1 }, planned_meal_count: 2 },
      ...{ shopping_item_count: 3, abandoned_cook_session_count: 1 },
      ...{ food_proposal_count: 2, challenge_candidate_count: 1 },
      ...{ preserved_imports: ["i"], preserved_image_count: ["p"] },
    }),
    "POST /recipes/r/purge": { removed: "r" },
  });
  await within(removal()).findByText("What goes");
  expect(within(removal()).queryByText("In the way")).toBeNull();
  expect(words("Remove for good")).toEqual([
    "The recipe with its 2 versions",
    "Its photo",
    "2 planned meals",
    "1 dropped cook",
    "2 checks of its foods and measurements",
    "1 saved example of unknown wording",
    "3 shopping items, without their link to this recipe",
    "1 import that it came from",
    "1 picture that it was read from, until you remove it",
  ]);
  expect(button("Remove for good")).toHaveAccessibleDescription(
    "Tick the box first.",
  );
  await userEvent.click(
    screen.getByLabelText("I know that this cannot be undone"),
  );
  await press("Remove for good");
  await screen.findByText("“Soup” was removed");
  expect(address()).toBe("/recipes");
  expect(sent(calls, "POST /recipes/r/purge")[0].body).toMatchObject({
    ...{ base_revision: "v2", preview_digest: "one" },
  });
});

const LIST = {
  ...{ id: "g", version: 3, created_at: NOON, meal: null, received: false },
};
test("everything in the way says what to do", async () => {
  await open({
    ...archived,
    "GET /recipes/r/history": {
      ...{ current: "v2", revisions: TWO },
      related: [...family, { id: "s", title: "Stew", archived: false }],
    },
    "POST /recipes/r/purge/preview": preview(
      {
        ...{ variants: ["s"], dependent_cook_session_count: 1 },
        ...{ dependent_cook_record_count: 2, dependent_cook_review_count: 1 },
        ...{ dependent_cooking_plan_count: 1, private_grocery_list_count: 2 },
        dependent_recipes: [
          { id: "a", title: "Lasagna", current: true },
          { id: "b", title: "Pasta", current: false },
        ],
        dependent_meals: [{ id: "m", name: "Steak dinner" }],
        dependent_engineering_conversion_count: 1,
        dependent_prompt_exchanges: [{ id: "e", state: "exported" }],
        grocery_lists: [
          LIST,
          {
            ...LIST,
            ...{ id: "h", received: true },
            meal: { name: "Friday", dish_titles: ["Soup"] },
          },
          {
            ...LIST,
            id: "i",
            meal: { name: null, dish_titles: ["Soup", "Rice"] },
          },
        ],
      },
      "Variants still depend on this recipe",
    ),
  });
  await within(removal()).findByText("In the way");
  const said = words("Remove for good");
  for (const [i, part] of [
    /^1 cook going on\. Drop it in the bar .* the recipe stays for good/,
    /^2 recorded cooks\. The recipe stays in the archive/,
    /^1 unfinished review of a cook\. Whoever started it .* Past cooks/,
    /^1 saved cooking plan, of this recipe or of one that uses it.* press “Go back to the recipe” under “More”/,
    /^The variant Stew\. Remove it for good first/,
    /^Lasagna links to it\. .* removed for good first/,
    /^Pasta linked to it in an earlier version/,
    /^The saved meal Steak dinner\. Change or delete it in Meals/,
    /^2 pieces of open work .* Dev mode in Settings shows them/,
    /^The old grocery list for this recipe, made on December 24, 2026\./,
    /^The old grocery list for the dinner “Friday”.* stock history, so the list stays/,
    /^The old grocery list for Soup and Rice/,
    /^2 old grocery lists of someone else\. Whoever made them can remove them/,
  ].entries())
    expect(said[i]).toMatch(part);
  expect(
    screen.getAllByRole("button", { name: /^Remove the old/ }),
  ).toHaveLength(2);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(button("Remove for good")).toHaveAccessibleDescription(
    "First settle what is in the way.",
  );
});

const tick = () =>
  userEvent.click(screen.getByLabelText("I know that this cannot be undone"));
const CHANGED = /^Something changed meanwhile, so nothing was removed/;

test("a removal meets a change", async () => {
  const { calls } = await open({
    ...archived,
    "POST /recipes/r/purge/preview": inTurn(
      preview(),
      preview({ planned_meal_count: 1, preview_digest: "two" }),
    ),
    "POST /recipes/r/purge": refuse(409, {
      ...{ code: "preview_changed", message: "Dependencies changed." },
    }),
  });
  await within(removal()).findByText("What goes");
  await tick();
  await press("Remove for good");
  await screen.findByText(CHANGED);
  await screen.findByText("1 planned meal");
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(
    screen.getByRole("heading", { name: "Remove for good" }),
  ).toHaveFocus();
  expect(sent(calls, "POST /recipes/r/purge")).toHaveLength(1);
  expect(address()).toBe("/recipes/r/history");
});

test("a removal meets someone who unarchived the recipe", async () => {
  await open({
    "GET /recipes/r": inTurn(soup({ archived: true }), soup()),
    "POST /recipes/r/purge": refuse(409, "Archive the recipe first"),
  });
  await within(removal()).findByText("What goes");
  await tick();
  await press("Remove for good");
  await within(removal()).findByText(/^Archive it first/);
  expect(screen.getByText(CHANGED)).toBeVisible();
  expect(button("Archive")).toBeEnabled();
});

test("a removal without an answer", async () => {
  const { calls } = await open({
    ...archived,
    "POST /recipes/r/purge": inTurn(lost, { removed: "r" }),
  });
  await within(removal()).findByText("What goes");
  await tick();
  await press("Remove for good");
  await screen.findByText(/^The server gave no answer, so the recipe may be/);
  await press("Remove for good");
  await screen.findByText("“Soup” was removed");
  const [first, second] = sent(calls, "POST /recipes/r/purge");
  expect(second.body).toEqual(first.body);
});

test("somebody else removed it first", async () => {
  await open({ ...archived, "POST /recipes/r/purge": refuse(404) });
  await within(removal()).findByText("What goes");
  await tick();
  await press("Remove for good");
  await screen.findByText("“Soup” was gone already");
  expect(address()).toBe("/recipes");
});

test("a list that changed, is gone or gave no answer", async () => {
  const held = (version: number) =>
    preview(
      { grocery_lists: [{ ...LIST, version }], preview_digest: "d" + version },
      "Remove dependent grocery lists",
    );
  const { calls } = await open({
    ...archived,
    "POST /recipes/r/purge/preview": inTurn(
      held(3),
      held(4),
      held(5),
      preview(),
    ),
    "DELETE /groceries/g": inTurn(
      refuse(409, { code: "grocery_list_changed", message: "Changed" }),
      refuse(404),
      lost,
      { id: "g", deleted: true },
    ),
  });
  const ask = async () => {
    await userEvent.click(
      await screen.findByRole("button", { name: /^Remove the old list for/ }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "This cannot be undone. Shopping stays as it is.",
    );
    return userEvent.click(
      within(dialog).getByRole("button", { name: "Remove the old list" }),
    );
  };
  await ask();
  await screen.findByText(/^That list changed meanwhile, so it was not/);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(sent(calls, "POST /recipes/r/purge/preview")).toHaveLength(2),
  );
  await ask();
  await screen.findByText(/^That list was gone already/);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(sent(calls, "POST /recipes/r/purge/preview")).toHaveLength(3),
  );
  await ask();
  await screen.findByText(/^The server gave no answer, so the list may be/);
  await press("Remove the old list");
  await screen.findByText("Old grocery list removed");
  await screen.findByRole("checkbox");
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Remove for good" }),
    ).toHaveFocus(),
  );
  const [changed, , first, second] = sent(calls, "DELETE /groceries/g");
  expect(changed.body).toMatchObject({ version: 3 });
  expect(second.body).toEqual(first.body);
});

test("a reply after the next person signed in", async () => {
  const slow = held();
  await open({
    ...archived,
    "POST /recipes/r/purge/preview": slow.route,
  });
  await within(removal()).findByText("Looking at what goes with it…");
  sessionStorage.setItem("platform-token", "bob");
  await slow.answer(preview());
  expect(screen.queryByText("What goes")).toBeNull();
});

test("an old version shows after one more press", async () => {
  const many = Array.from({ length: 12 }, (_, i) => saved(12 - i));
  await open({
    "GET /recipes/r/history": { current: "v12", revisions: many, related: [] },
  });
  expect(screen.queryByRole("heading", { name: "Version 1" })).toBeNull();
  fireEvent.click(button("Show 2 earlier versions"));
  expect(screen.getByRole("heading", { name: "Version 1" })).toBeVisible();
  await act(async () => new Promise(requestAnimationFrame));
  expect(document.activeElement).toHaveTextContent("Version 2");
});

test("each state of the history", async () => {
  const slow = held();
  window.history.replaceState(null, "", "/recipes/r/history");
  serve({
    "GET /recipes/r": soup(),
    "GET /recipes/r/history": inTurn(slow.route, lost, {
      ...{ current: "v1", revisions: [saved(1)], related: [] },
    }),
  });
  render(<App />);
  expect(await screen.findByText("Loading the history…")).toBeVisible();
  await slow.answer(refuse(503, "The database is busy"));
  const failed = await screen.findByRole("alert");
  expect(failed).toHaveTextContent("The history could not load.");
  expect(failed).toHaveTextContent("The database is busy");
  await press("Try again");
  await waitFor(() =>
    expect(screen.getByRole("alert")).not.toHaveTextContent("database"),
  );
  await press("Try again");
  await screen.findByRole("heading", { name: "Versions" });
  expect(region("Related recipes")).toHaveTextContent(
    "It has no variants, and it is no variant of another recipe.",
  );
});

test("what goes asks again after an error", async () => {
  await open({
    ...archived,
    "POST /recipes/r/purge/preview": inTurn(refuse(503), preview()),
  });
  await within(removal()).findByRole("alert");
  await press("Try again");
  await within(removal()).findByText("What goes");
});

test("someone changed an archived recipe before it is unarchived", async () => {
  const { calls } = await open({
    "GET /recipes/r": inTurn(
      soup({ archived: true }),
      soup({ archived: true, revision_id: "v3", number: 3 }),
    ),
    "POST /recipes/r/unarchive": inTurn(
      refuse(409, { code: "recipe_changed", message: "Recipe changed" }),
      soup({ revision_id: "v3", number: 3 }),
    ),
  });
  await press("Unarchive");
  await screen.findByText(/^Someone changed this recipe meanwhile/);
  await waitFor(() => expect(sent(calls, "GET /recipes/r")).toHaveLength(2));
  await press("Unarchive");
  await screen.findByRole("button", { name: "Archive" });
  expect(
    sent(calls, "POST /recipes/r/unarchive").map(
      ({ body }) => (body as { base_revision: string }).base_revision,
    ),
  ).toEqual(["v2", "v3"]);
});

test("a removal that changed says when it may be out of date", async () => {
  await open({
    ...archived,
    "POST /recipes/r/purge/preview": inTurn(
      preview(),
      lost,
      preview({ planned_meal_count: 1, preview_digest: "two" }),
    ),
    "POST /recipes/r/purge": refuse(409, {
      ...{ code: "preview_changed", message: "Dependencies changed." },
    }),
  });
  await within(removal()).findByText("What goes");
  await tick();
  await press("Remove for good");
  await screen.findByText(/^This may be out of date/);
  await press("Try again");
  await screen.findByText("1 planned meal");
  expect(screen.queryByText(/^This may be out of date/)).toBeNull();
});

test("a question opened again says nothing of the last try", async () => {
  await open({
    "POST /recipes/r/restore": refuse(503, "The database is busy"),
  });
  await press("Bring back version 1");
  const dialog = () => within(screen.getByRole("dialog"));
  await userEvent.type(dialog().getByLabelText("Why (optional)"), "Less salt");
  await userEvent.click(dialog().getByRole("button", { name: "Bring back" }));
  await dialog().findByRole("alert");
  await userEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await press("Bring back version 1");
  expect(dialog().queryByRole("alert")).toBeNull();
  expect(dialog().getByLabelText("Why (optional)")).toHaveValue("Less salt");
});

test("the history of a recipe that is gone", async () => {
  window.history.replaceState(null, "", "/recipes/r/history");
  serve({
    "GET /recipes/r": soup(),
    "GET /recipes/r/history": refuse(404),
    "GET /recipe-summaries": { recipes: [] },
  });
  render(<App />);
  await screen.findByText("This recipe is gone already.");
  await press("Open Recipes");
  await waitFor(() => expect(address()).toBe("/recipes"));
});

test("a variant may use the recipe too", async () => {
  const problems = vi.spyOn(console, "error");
  await open({
    ...archived,
    "POST /recipes/r/purge/preview": preview(
      {
        variants: ["s"],
        dependent_recipes: [{ id: "s", title: "Stew", current: true }],
      },
      "Something needs it",
    ),
  });
  expect(await within(removal()).findByText(/^The variant/)).toBeVisible();
  expect(within(removal()).getByText(/links to it/)).toBeVisible();
  // React reports two items with one key.
  expect(problems).not.toHaveBeenCalled();
  problems.mockRestore();
});

test("a saved plan may be of a recipe that uses this one", async () => {
  await open({
    ...archived,
    "POST /recipes/r/purge/preview": preview(
      {
        dependent_cooking_plan_count: 1,
        dependent_recipes: [{ id: "d", title: "Dinner", current: true }],
      },
      "Something needs it",
    ),
  });
  expect(
    await within(removal()).findByText(/^1 saved cooking plan/),
  ).toHaveTextContent(
    "1 saved cooking plan, of this recipe or of one that uses it. Open “Change what I use” in the “…” menu of that recipe, unarchived, and press “Go back to the recipe” under “More”.",
  );
});

test("old news goes when the recipe is archived again", async () => {
  await open({
    "GET /recipes/r": inTurn(soup({ archived: true }), soup()),
    "POST /recipes/r/purge": refuse(409, "Archive the recipe first"),
    "POST /recipes/r/archive": soup({ archived: true }),
  });
  await within(removal()).findByText("What goes");
  await tick();
  await press("Remove for good");
  await within(removal()).findByText(/^Archive it first/);
  expect(screen.getByText(CHANGED)).toBeVisible();
  await press("Archive");
  const dialog = within(await screen.findByRole("dialog"));
  const archive = dialog.getByRole("button", { name: "Archive" });
  await waitFor(() => expect(archive).toBeEnabled());
  await userEvent.click(archive);
  await within(removal()).findByText("What goes");
  expect(screen.queryByText(CHANGED)).toBeNull();
});
