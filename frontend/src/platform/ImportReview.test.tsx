import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { readPrivateDraft, writePrivateDraft } from "./draftStorage";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";
import { ASKED, CURRY, curry, image, words } from "./image.fixture";
import {
  APPROVE,
  drawing,
  ONE as IMAGE,
  TEXT,
  visit as visitImage,
} from "./imagePage.fixture";
import type { Doubt, Import } from "./review/draft";
import {
  dal,
  doubt,
  FLOUR,
  HEAT,
  imported,
  lines,
  MILK,
  SALT,
} from "./review.fixture";

const ONE = "GET /imports/i";
const CHECK = "GET /imports/i/check";
const REASONS = "POST /imports/i/reasons";
const SAVE = "POST /imports/i/approve";
const QUIET = { check: null, notes: null, configured: false };
const STILL = (item: Import) => ({
  review_reasons: item.review_reasons,
  reason_lines: item.reason_lines,
  doubt_ids: item.doubts.map(({ id }) => id),
  doubt_lines: {},
});
const saved = (item: Import, changes: Partial<Import> = {}): Import => ({
  ...item,
  state: "approved",
  recipe_id: "r",
  doubts: [],
  review_reasons: [],
  ...changes,
});
const recipe = { id: "r", revision_id: "r1", number: 1, document: dal };

beforeEach(drawing);
afterEach(() => vi.useRealTimers());

/** Opens an import in the app, in chef mode unless told otherwise. */
function visit(
  item: Import,
  routes: Record<string, unknown> = {},
  mode = "chef",
) {
  window.history.replaceState(null, "", "/imports/i");
  const calls = serve({
    [ONE]: item,
    [CHECK]: QUIET,
    [REASONS]: STILL(item),
    [SAVE]: saved(item),
    "GET /preferences/interface": { version: 1, mode },
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    "GET /recipe-summaries": { recipes: [] },
    "GET /recipes/r": recipe,
    ...routes,
  });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
/** The button stands beside Save and after the steps. */
const showOriginal = () =>
  userEvent.click(screen.getAllByRole("button", { name: "Show original" })[0]);
const ready = () => screen.findByRole("button", { name: "Save recipe" });
const group = (name: string | RegExp) => screen.getByRole("group", { name });
const names = (box: HTMLElement) =>
  within(box)
    .getAllByRole("button")
    .map((each) => each.textContent);
const count = (words: string) =>
  screen.getByRole("button", { name: words + " to check" });

test("loading, missing and not loaded", async () => {
  const load = held();
  const first = visit(imported(), { [ONE]: load.route });
  expect(await screen.findByText("Loading the import…")).toBeVisible();
  await load.answer(refuse(503, "The database is busy."));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This import could not load.The database is busy.",
  );
  await press("Try again");
  await load.answer(imported());
  expect(
    await screen.findByRole("heading", { name: "Coconut dal", level: 1 }),
  ).toBeVisible();
  first.unmount();
  visit(imported(), { [ONE]: refuse(404, "Not found") });
  expect(
    await screen.findByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
});

test.each([
  [{ origin: "https://www.example.com/dal" }, "New recipe from example.com"],
  [
    { origin: null, method: "paste", media_type: "text/plain" },
    "New recipe from a pasted text",
  ],
  [
    { origin: null, method: "paste", media_type: "text/html" },
    "New recipe from a pasted page",
  ],
  [{ origin: null, method: "upload" }, "New recipe from a saved page"],
  [
    { origin: "javascript:alert(1)", method: "paste", media_type: "text/html" },
    "New recipe from a pasted page",
  ],
])("where it comes from · %o", async (source, words) => {
  visit(imported({ source: source as Import["source"] }));
  await ready();
  expect(screen.getByText(words)).toBeVisible();
  expect(screen.getByText("Serves 4 · 45 min")).toBeVisible();
  await showOriginal();
  const link = screen.queryByRole("link", { name: "Open the page" });
  if (words.endsWith(".com"))
    expect(link).toHaveAttribute("href", "https://www.example.com/dal");
  else expect(link).toBeNull();
});

test("words of a page are only text", async () => {
  const bad = "<img src=x onerror=alert(1)>";
  const document = {
    ...dal,
    title: bad,
    ingredients: lines("i", bad, "salt"),
  };
  visit(
    imported({
      document,
      doubts: [FLOUR, { ...HEAT, page_text: bad, data_text: "<b>b</b>" }],
    }),
  );
  await ready();
  await showOriginal();
  expect(screen.getAllByText(bad).length).toBeGreaterThanOrEqual(4);
  expect(window.document.querySelectorAll("img, q b")).toHaveLength(0);
});

test("the number is that of the card", async () => {
  visit(imported({ doubts: [FLOUR], review_reasons: ["no_amounts"] }));
  await ready();
  expect(count("2 things")).toBeVisible();
  await press("Keep it: 2 cups flour");
  expect(count("1 thing")).toBeVisible();
  await press(/^It is fine/);
  expect(screen.getByText("Nothing left to check")).toBeVisible();
  expect(screen.queryByRole("button", { name: /to check/ })).toBeNull();
});

const three = doubt({ ...SALT, id: "three", line_id: "i2" });
const CASES: Array<[Doubt, string, string[], string?]> = [
  [FLOUR, "No step uses it.", ["Remove it", "Keep it"]],
  [SALT, "Two ingredients on one line.", ["Split them", "Keep as one"]],
  [
    three,
    "Several ingredients on one line.",
    ["Split them", "Keep as one"],
    "Salt and pepper and oil",
  ],
  [HEAT, "The page gives this line in two ways.", ["Use this", "Use this"]],
  [
    { ...FLOUR, rule: "texts_differ", page_text: "2 cups flour" },
    "Only one part of the page has this line.",
    ["Remove it", "Keep it"],
  ],
  [
    MILK,
    "Only one part of the page has this line.",
    ["Add it", "Leave it out"],
  ],
  [
    { ...MILK, page_text: null, data_text: "3 cups milk" },
    "The page does not show this line.",
    ["Add it", "Leave it out"],
  ],
  [
    { ...FLOUR, rule: "local_check", page_text: "2 cups flour" },
    "A second look did not find this line.",
    ["Remove it", "Keep it"],
  ],
  [
    { ...MILK, rule: "local_check" },
    "A second look found this line.",
    ["Add it", "Leave it out"],
  ],
];
test.each(CASES)(
  "each doubt has its words, place and buttons · %#",
  async (asked, words, answers, text) => {
    const document = text
      ? { ...dal, ingredients: lines("i", "2 cups flour", text) }
      : dal;
    visit(imported({ document, doubts: [asked] }));
    await ready();
    const place = group(new RegExp("^" + words.replace(/\./g, "\\.")));
    expect(names(place).map((name) => name!.split(":")[0])).toEqual(answers);
    const row = place.closest("li")!;
    if (asked.line_id)
      expect(
        within(row).getByRole("button", { name: /^Edit/ }),
      ).toHaveTextContent(
        [...document.ingredients, ...document.steps].find(
          ({ id }) => id === asked.line_id,
        )!.text,
      );
    else {
      expect(within(row).getByText("Not in the recipe yet")).toBeVisible();
      expect(row.previousElementSibling).toHaveTextContent("2 cups flour");
    }
  },
);

test("both texts of a doubt show, and every line it is about", async () => {
  const document = { ...dal, steps: lines("s", "Mix.", "Bake", "at 375.") };
  const asked = { ...HEAT, more_line_ids: ["s3"] };
  visit(imported({ document, doubts: [asked] }));
  await ready();
  expect(button("Use this: Bake at 350 degrees.")).toBeVisible();
  expect(button("Use this: Bake at 375 degrees.")).toBeVisible();
  expect(button(/^Edit step 3/).closest("li")).toHaveTextContent(
    "This line belongs to the question above.",
  );
});

const TITLES = [{ title: "Dal" }, { title: "Rice" }];
const reasonCases: Array<
  [code: string, words: string, offers: string[], place: string]
> = [
  [
    "several_recipes",
    "This page holds 2 recipes. Save each one you want.",
    [],
    "Recipes on this page",
  ],
  ["title_missing", "This recipe has no name yet.", ["Write a name"], "banner"],
  ["ingredients_missing", "No ingredients were found.", ["Add"], "Ingredients"],
  ["steps_missing", "No steps were found.", ["Add"], "Steps"],
  [
    "refresh",
    "This is a new reading of a recipe you have. Saving it makes a second recipe.",
    ["Open the recipe"],
    "",
  ],
  [
    "regeneration",
    "This is a new reading of a recipe you have. Saving it makes a second recipe.",
    ["Open the recipe"],
    "",
  ],
  [
    "recheck",
    "You imported this page before. Saving it makes a second recipe.",
    ["Show the earlier one"],
    "",
  ],
  [
    "imported_before",
    "You imported this text before. Saving it makes a second recipe.",
    [],
    "",
  ],
  ["lines_cut", "Only the first 500 lines were read.", ["Show original"], ""],
  [
    "lines_left_out",
    "Something on the page is not in this recipe.",
    ["Show original"],
    "",
  ],
  [
    "no_page_data",
    "Nothing else on the page confirms these lines. Compare them with the original.",
    ["Show original"],
    "",
  ],
  ["no_amounts", "No ingredient has an amount.", [], "Ingredients"],
  [
    "line_without_words",
    "Part of this line seems to be missing.",
    ["Edit it", "Remove it"],
    "i2",
  ],
  [
    "heading_as_line",
    "This looks like a heading or a note.",
    ["Make it a section name", "Remove it"],
    "i2",
  ],
  [
    "tools_among_ingredients",
    "This may be a kitchen tool.",
    ["Remove it"],
    "i2",
  ],
  [
    "repeated_lines",
    "These lines are here twice.",
    ["Remove the repeats"],
    "i2",
  ],
  [
    "numbers_before_steps",
    "These numbers may count the steps, or be amounts.",
    ["Remove the numbers"],
    "s1",
  ],
  [
    "steps_run_together",
    "Several steps may stand in one.",
    ["Divide it"],
    "s1",
  ],
  [
    "something_new",
    "Something else needs a look. Compare the recipe with the original.",
    ["Show original"],
    "",
  ],
];
test.each(reasonCases)(
  "each reason has its words and place · %s",
  async (code, words, offers, place) => {
    const evidence = {
      ...(code === "several_recipes" && { candidates: TITLES }),
      refresh_of: "r",
      recheck_of: "earlier",
    } as unknown as Import["evidence"];
    const line = /^[is]\d$/.test(place);
    visit(
      imported({
        review_reasons: [code],
        reason_lines: line ? { [code]: [place] } : {},
        evidence,
      }),
    );
    await ready();
    expect(count("1 thing")).toBeVisible();
    const box = group(new RegExp("^" + words.replace(/\./g, "\\.")));
    expect(names(box).map((name) => name!.split(":")[0])).toEqual([
      ...offers,
      "It is fine",
    ]);
    if (line)
      expect(box.closest("li")).toHaveTextContent(
        [...dal.ingredients, ...dal.steps].find(({ id }) => id === place)!.text,
      );
    else if (place)
      expect(
        place === "banner"
          ? screen.getByRole("heading", { level: 1 }).closest("header")
          : screen.getByRole("region", { name: place }),
      ).toContainElement(box);
    else
      expect(
        box.compareDocumentPosition(
          screen.getByRole("heading", { name: "Ingredients" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    await userEvent.click(within(box).getByRole("button", { name: /^It is/ }));
    expect(screen.getByText("Nothing left to check")).toBeVisible();
  },
);

test("two recipes in one, where the page names only one", async () => {
  visit(imported({ review_reasons: ["several_recipes"] }));
  await ready();
  expect(
    screen.getByText("This may be two recipes in one. Keep the lines of one."),
  ).toBeVisible();
});

const shown = (list: string) =>
  within(screen.getByRole("region", { name: list }))
    .getAllByRole("button", { name: /^Edit/ })
    .map((each) => each.textContent!.replace(/^Edit (step \d\d)?/, ""));

test("what a reason offers", async () => {
  const document = {
    ...dal,
    ingredient_groups: [{ id: "g", title: "Icing" }],
    ingredients: lines("i", "For the dough:", "2 cups flour", "1 egg", [
      "1 cup sugar",
      "g",
    ]),
    steps: lines("s", "Mix.", "Bake.", "Mix.", "Bake.", "Eat."),
  };
  const item = imported({
    document,
    review_reasons: ["heading_as_line", "repeated_lines"],
    reason_lines: { heading_as_line: ["i1"], repeated_lines: ["s3", "s4"] },
  });
  visit(item);
  await ready();
  expect(
    screen.getAllByText("This line belongs to the question above."),
  ).toHaveLength(1);
  await press(/^Make it a section name/);
  expect(screen.getByRole("heading", { name: "For the dough" })).toBeVisible();
  expect(shown("Ingredients")).toEqual([
    "2 cups flour",
    "1 egg",
    "1 cup sugar",
  ]);
  await press(/^Remove the repeats/);
  expect(shown("Steps")).toEqual(["Mix.", "Bake.", "Eat."]);
  expect(screen.getByText("Nothing left to check")).toBeVisible();
});

test("numbers go, and a step is divided", async () => {
  const steps = lines("s", "1 Mix it", "2 Bake it", "Salt it.Eat it.");
  const { user } = visit(
    imported({
      document: { ...dal, steps },
      review_reasons: ["numbers_before_steps", "steps_run_together"],
      reason_lines: {
        numbers_before_steps: ["s1", "s2"],
        steps_run_together: ["s3"],
      },
    }),
  );
  await ready();
  await press(/^Remove the numbers/);
  expect(shown("Steps").slice(0, 2)).toEqual(["Mix it", "Bake it"]);
  await press(/^Divide it/);
  expect(screen.getByLabelText("Step")).toHaveValue("Salt it.\nEat it.");
  await press("Cancel");
  expect(shown("Steps")[2]).toBe("Salt it.Eat it.");
  await press(/^Divide it/);
  await user.click(button("Done"));
  expect(shown("Steps").slice(2)).toEqual(["Salt it.", "Eat it."]);
});

/** Opens a line, types in it and presses Done. */
async function edit(line: RegExp, text: string) {
  await press(line);
  const box = screen.getByLabelText(/^(Ingredient|Step)$/);
  fireEvent.change(box, { target: { value: text } });
  await press("Done");
}

test("a reason goes with its cause", async () => {
  const item = imported({
    review_reasons: ["no_amounts", "lines_left_out"],
    doubts: [FLOUR],
  });
  const { calls } = visit(item, {
    // It names a new one too, which the page does not show.
    [REASONS]: {
      review_reasons: ["lines_left_out", "heading_as_line"],
      reason_lines: { heading_as_line: ["i2"] },
      doubt_ids: [],
      doubt_lines: {},
    },
  });
  await ready();
  expect(count("3 things")).toBeVisible();
  await edit(/^Edit step 1/, "Mix in the flour.");
  await waitFor(() => expect(count("1 thing")).toBeVisible());
  expect(screen.getByText(/^Something on the page/)).toBeVisible();
  const [asked] = sent(calls, REASONS);
  expect(asked.body.document).toMatchObject({
    steps: [{ id: "s1", text: "Mix in the flour." }, { id: "s2" }],
  });
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(sent(calls, SAVE)[0].body.doubts).toEqual([
    { id: "flour", answer: "keep" },
  ]);
});

test("lines left out are named as text", async () => {
  const COOL = "Cool on a rack, then brush with melted butter.";
  const MARKUP = '<img src="https://evil.example/x.png" onerror="alert(1)">';
  const LONG = "Whisk " + "and whisk ".repeat(20) + "until smooth.";
  const lines = [COOL, "2 eggs", MARKUP, LONG, "Salt", "Rest it.", "Eat it."];
  visit(
    imported({ review_reasons: ["lines_left_out"], left_out_lines: lines }),
    {
      [REASONS]: {
        review_reasons: ["lines_left_out"],
        ...{ reason_lines: {}, doubt_ids: [], doubt_lines: {} },
      },
    },
  );
  await ready();
  const check = within(
    screen.getByRole("group", {
      name: "Something on the page is not in this recipe, such as",
    }),
  );
  const named = () =>
    check.getAllByRole("listitem").map(({ textContent }) => textContent);
  expect(named().slice(0, 3)).toEqual([COOL, "2 eggs", MARKUP]);
  expect(named()[3]).toMatch(/^Whisk and whisk .{60,}…$/);
  expect(named()[3].length).toBeLessThanOrEqual(80);
  expect(check.queryByRole("img")).toBeNull();
  expect(check.queryByRole("link")).toBeNull();
  // Five at once, and the rest behind one press.
  const rest = check.getByText("And 2 more lines").closest("details")!;
  expect(rest.open).toBe(false);
  expect(rest).toHaveTextContent("Rest it.Eat it.");
  expect(rest).not.toHaveTextContent("Salt");
  fireEvent.click(check.getByText("And 2 more lines"));
  expect(rest.open).toBe(true);
  expect(count("1 thing")).toBeVisible();

  // What the cook typed in since is no longer named.
  await edit(
    /^Edit step 1/,
    "1. cool on a rack, then brush with melted butter",
  );
  await waitFor(() => expect(named()).not.toContain(COOL));
  expect(named()).toHaveLength(6);
});

test("a line that is in the recipe in another way is not named", async () => {
  const lines = [
    "Red dal, by Ann",
    "200g flour",
    "Serve with rice.",
    "½ tsp cumin",
    "Salt",
  ];
  const document = {
    ...dal,
    ingredients: [
      { id: "i1", text: "1 tsp salt" },
      { id: "i2", text: "Rice" },
    ],
    steps: [{ id: "s1", text: "Rinse them." }],
  };
  visit(
    imported({
      document,
      ...{ review_reasons: ["lines_left_out"], left_out_lines: lines },
    }),
    {
      [REASONS]: {
        review_reasons: ["lines_left_out"],
        ...{ reason_lines: {}, doubt_ids: [], doubt_lines: {} },
      },
    },
  );
  await ready();
  const named = () =>
    within(screen.getByRole("group", { name: /^Something on the page/ }))
      .getAllByRole("listitem")
      .map(({ textContent }) => textContent);
  expect(named()).toEqual(lines);
  await press("Change the name");
  fireEvent.change(screen.getByLabelText("Name of the recipe"), {
    target: { value: "Red dal by Ann" },
  });
  await press("Done");
  await waitFor(() => expect(named()).toEqual(lines.slice(1)));
  await edit(/^Edit Rice/, "200 g flour");
  await waitFor(() => expect(named()).toEqual(lines.slice(2)));
  await edit(/^Edit step 1/, "Rinse them. Serve with rice.");
  await waitFor(() => expect(named()).toEqual(lines.slice(3)));
  // Another amount of what was there puts nothing in.
  await edit(/^Edit 1 tsp salt/, "2 tsp salt");
  await edit(/^Edit step 1/, "Rinse them. Serve with rice. 1/2 tsp cumin");
  await waitFor(() => expect(named()).toEqual(["Salt"]));
});

test("a reason that names no line says what it said", async () => {
  visit(imported({ review_reasons: ["lines_left_out"] }));
  await ready();
  const check = screen.getByRole("group", {
    name: "Something on the page is not in this recipe.",
  });
  expect(within(check).queryByRole("listitem")).toBeNull();
});

test("a late answer, or none, changes nothing", async () => {
  const item = imported({ review_reasons: ["no_amounts"] });
  const asked = held();
  visit(item, {
    [REASONS]: inTurn(asked.route, refuse(503, "The database is busy."), lost),
  });
  await ready();
  await edit(/^Edit 2 cups flour/, "flour");
  await edit(/^Edit flour/, "rye flour");
  // The answer about "flour".
  await asked.answer({
    review_reasons: [],
    reason_lines: {},
    doubt_ids: [],
    doubt_lines: {},
  });
  expect(count("1 thing")).toBeVisible();
  await edit(/^Edit rye flour/, "oats");
  expect(count("1 thing")).toBeVisible();
  // Without a change nothing has to be asked, and all is as it came.
  await edit(/^Edit oats/, "2 cups flour");
  expect(count("1 thing")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("splitting by hand", async () => {
  const { calls, user } = visit(
    imported({ doubts: [SALT], split_lines: { salt: null } }),
    {
      [REASONS]: {
        review_reasons: [],
        reason_lines: {},
        doubt_ids: [],
        doubt_lines: {},
      },
    },
  );
  await ready();
  await press(/^Split them/);
  const box = screen.getByLabelText("Ingredient");
  expect(box).toHaveValue("Salt and pepper, to taste");
  expect(box).toHaveFocus();
  expect(count("1 thing")).toBeVisible();
  await user.clear(box);
  await user.type(box, "Salt, to taste{enter}Pepper, to taste");
  await press("Done");
  expect(screen.getByText("Nothing left to check")).toBeVisible();
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  const { document, doubts } = sent(calls, SAVE)[0].body as {
    document: typeof dal;
    doubts: unknown;
  };
  expect(document.ingredients.map(({ text }) => text)).toEqual([
    "2 cups flour",
    "Salt, to taste",
    "Pepper, to taste",
  ]);
  expect(doubts).toEqual([{ id: "salt", answer: "keep" }]);
});

test("a recipe needs a name", async () => {
  const { calls, user } = visit(imported());
  await ready();
  await press("Change the name");
  const name = screen.getByLabelText("Name of the recipe");
  expect(name).toHaveFocus();
  await user.clear(name);
  await press("Save recipe");
  expect(
    screen.getByText("Give the recipe a name, then save it."),
  ).toBeVisible();
  expect(sent(calls, SAVE)).toEqual([]);
  await user.type(screen.getByLabelText("Name of the recipe"), "Red dal");
  // What is in an open box is saved too.
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(sent(calls, SAVE)[0].body.document).toMatchObject({
    title: "Red dal",
  });
});

test("one request holds the document and every doubt", async () => {
  const { calls, user } = visit(
    imported({
      doubts: [FLOUR, MILK, SALT, HEAT],
      split_lines: { salt: ["Salt, to taste", "Pepper, to taste"] },
    }),
  );
  await ready();
  await press("Add it: 3 cups milk");
  await press("Use this: Bake at 350 degrees.");
  await press(/^Edit step 1/);
  await user.type(screen.getByLabelText("Step"), " Twice.");
  await press("Save recipe");
  await waitFor(() => expect(window.location.pathname).toBe("/recipes/r"));
  expect(calls.filter(({ method }) => method === "PUT")).toEqual([]);
  const [save, ...others] = sent(calls, SAVE);
  expect(others).toEqual([]);
  expect(save.body).toEqual({
    operation_id: expect.any(String),
    draft_id: "one",
    document: {
      ...dal,
      ingredients: [
        dal.ingredients[0],
        { id: "temp:milk", text: "3 cups milk", group: null },
        dal.ingredients[1],
      ],
      steps: [
        {
          ...dal.steps[0],
          text: "Rinse the lentils. Twice.",
          unresolved: false,
        },
        { ...dal.steps[1], text: "Bake at 350 degrees.", unresolved: false },
      ],
    },
    doubts: [
      { id: "flour", answer: null },
      { id: "milk", answer: "add" },
      { id: "salt", answer: null },
      { id: "heat", answer: "page" },
    ],
  });
});

test("what saving does with open doubts", async () => {
  const only = { page_text: null, data_text: "Serve it." };
  visit(
    imported({
      doubts: [
        FLOUR,
        SALT,
        MILK,
        HEAT,
        { ...MILK, id: "a", field: "steps", after_line_id: "s1" },
        { ...MILK, id: "b", field: "steps", after_line_id: "s2", ...only },
      ],
    }),
  );
  await ready();
  const header = screen.getByRole("heading", { level: 1 }).closest("header")!;
  const said = () =>
    within(header)
      .queryAllByRole("listitem")
      .map((each) => each.textContent);
  expect(said()).toEqual([
    "2 ingredients you leave open are saved as not sure.",
    "1 line you leave open goes in as not sure.",
    "1 step you leave open gets the page’s words.",
    "1 step you leave open goes in.",
    "1 step that the page does not show stays out.",
  ]);
  await press("Keep it: 2 cups flour");
  await userEvent.click(
    screen.getAllByRole("button", { name: "Leave it out: 3 cups milk" })[0],
  );
  expect(said()[0]).toBe("1 ingredient you leave open is saved as not sure.");
}, 20_000);

test("lines left open are counted once each", async () => {
  visit(
    imported({
      doubts: [
        { ...SALT, id: "one" },
        { ...FLOUR, id: "two", line_id: "i2" },
      ],
    }),
  );
  await ready();
  const [said] = within(
    screen.getByRole("list", { name: "If you save now" }),
  ).getAllByRole("listitem");
  expect(said).toHaveTextContent(
    "1 ingredient you leave open is saved as not sure.",
  );
});

test("no Undo after a refresh", async () => {
  const evidence = { refresh_of: "old" } as Import["evidence"];
  const item = imported({ evidence });
  const first = visit(item);
  await ready();
  await press("Save recipe");
  expect(await screen.findByText("Coconut dal is saved")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  first.unmount();
  visit(imported());
  await ready();
  await press("Save recipe");
  expect(await screen.findByRole("button", { name: "Undo" })).toBeVisible();
});

test("new doubts keep the edits", async () => {
  const item = imported({ doubts: [FLOUR] });
  const newer = { ...item, doubts: [FLOUR, SALT] };
  const { calls } = visit(item, {
    [ONE]: inTurn(item, newer),
    [REASONS]: inTurn(STILL(item), STILL(newer)),
    [SAVE]: inTurn(
      refuse(409, {
        code: "doubts_changed",
        message: "Doubts changed",
        doubts: newer.doubts,
      }),
      saved(item),
    ),
  });
  await ready();
  await press("Keep it: 2 cups flour");
  await edit(/^Edit step 1/, "Rinse them.");
  await press("Save recipe");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^Something new to check came up/,
  );
  expect(count("1 thing")).toBeVisible();
  expect(shown("Steps")[0]).toBe("Rinse them.");
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(2));
  const [first, second] = sent(calls, SAVE);
  expect(second.body.draft_id).toBe(first.body.draft_id);
  expect(second.body.operation_id).not.toBe(first.body.operation_id);
  expect(second.body.doubts).toEqual([
    { id: "flour", answer: "keep" },
    { id: "salt", answer: null },
  ]);
});

test("a newer version shows beside the edits", async () => {
  const item = imported({ doubts: [FLOUR, SALT] });
  const newer = {
    ...item,
    draft_id: "two",
    doubts: [FLOUR],
    document: { ...dal, title: "Red dal" },
  };
  const { calls } = visit(item, {
    [ONE]: inTurn(item, newer),
    [SAVE]: inTurn(
      refuse(409, { code: "import_changed", message: "Import changed" }),
      saved(newer),
    ),
  });
  await ready();
  await press("Keep it: 2 cups flour");
  await edit(/^Edit step 1/, "Rinse them.");
  await press("Save recipe");
  const mine = await screen.findByRole("region", { name: "Your edits" });
  expect(mine).toHaveTextContent("Rinse them.");
  expect(
    screen.getByRole("region", { name: "The newer version" }),
  ).toHaveTextContent("Red dal");
  expect(screen.queryByRole("button", { name: "Save recipe" })).toBeNull();
  await press("Keep my edits");
  expect(screen.getByText("Nothing left to check")).toBeVisible();
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(2));
  expect(sent(calls, SAVE)[1].body).toMatchObject({
    draft_id: "two",
    // Nobody changed the title here, so it follows.
    document: { title: "Red dal", steps: [{ text: "Rinse them." }, {}] },
    doubts: [{ id: "flour", answer: "keep" }],
  });
});

test("a refused save keeps the edits", async () => {
  const { calls } = visit(imported(), {
    [SAVE]: refuse(422, "The recipe has too many steps."),
  });
  await ready();
  await edit(/^Edit step 1/, "Rinse them.");
  await press("Save recipe");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The recipe has too many steps.",
  );
  expect(shown("Steps")[0]).toBe("Rinse them.");
  expect(button("Save recipe")).toBeEnabled();
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(2));
});

test("a save that never arrived is not sent again without the later edits", async () => {
  const { calls } = visit(imported(), {
    [SAVE]: inTurn(lost, saved(imported())),
  });
  await ready();
  await press("Save recipe");
  await screen.findByRole("alert");
  await edit(/^Edit step 1/, "Rinse them.");
  await press("Save recipe");
  await waitFor(() => expect(window.location.pathname).toBe("/recipes/r"));
  const [first, second, ...others] = sent(calls, SAVE);
  expect(others).toEqual([]);
  expect(second.body.operation_id).not.toBe(first.body.operation_id);
  expect(second.body.document).toMatchObject({
    steps: [{ text: "Rinse them." }, {}],
  });
});

test("a save whose reply was lost says how it went", async () => {
  const item = imported();
  const done = saved(item);
  const first = visit(item, { [SAVE]: lost });
  await ready();
  await edit(/^Edit step 1/, "Rinse them.");
  await press("Save recipe");
  await screen.findByRole("alert");
  const again = first.calls;
  first.unmount();
  // The page loads again, and the recipe exists by now.
  const document = {
    ...dal,
    steps: [{ ...dal.steps[0], text: "Rinse them." }, dal.steps[1]],
  };
  const { calls } = visit(
    { ...done, document },
    {
      [SAVE]: { ...done, document },
    },
  );
  expect(await screen.findByText(/^This was saved before/)).toBeVisible();
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(sent(calls, SAVE)[0].body).toEqual(sent(again, SAVE)[0].body);
  await waitFor(() =>
    expect(screen.queryByText("Your edits that were not saved")).toBeNull(),
  );
});

test("a late reply cannot clear the next person's edits", async () => {
  const save = held();
  visit(imported(), { [SAVE]: save.route });
  await ready();
  await edit(/^Edit step 1/, "Alice’s step");
  await press("Save recipe");
  sessionStorage.setItem("platform-token", "bob");
  writePrivateDraft("import-review:i", "one", "bob", { value: "Bob’s" });
  await save.answer(saved(imported()));
  expect(readPrivateDraft("import-review:i", "one", "bob")?.value).toEqual({
    value: "Bob’s",
  });
  expect(window.location.pathname).toBe("/imports/i");
});

const RUNNING = { ...QUIET, check: { done: false } };
const DONE = { ...QUIET, check: { done: true } };
test("a check that finishes later", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const item = imported({ doubts: [FLOUR] });
  const checked = held();
  const { calls } = visit(item, {
    [ONE]: inTurn(item, { ...item, doubts: [FLOUR, SALT] }),
    [CHECK]: inTurn(RUNNING, RUNNING, checked.route, DONE),
  });
  await ready();
  const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await later(100);
  expect(sent(calls, CHECK)).toHaveLength(1);
  await later(2900);
  expect(sent(calls, CHECK)).toHaveLength(2);
  const hidden = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await later(9000);
  expect(sent(calls, CHECK)).toHaveLength(2);
  hidden.mockReturnValue("visible");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await later(10);
  expect(sent(calls, CHECK)).toHaveLength(3);
  // Meanwhile the cook answers one and types in a step.
  fireEvent.click(button("Keep it: 2 cups flour"));
  fireEvent.click(button(/^Edit step 1/));
  fireEvent.change(screen.getByLabelText("Step"), {
    target: { value: "Rinse" },
  });
  expect(screen.queryByText(/second look|local AI/i)).toBeNull();
  await checked.answer(DONE);
  await later(10);
  expect(count("1 thing")).toBeVisible();
  expect(button(/^Split them/)).toBeVisible();
  expect(screen.getByLabelText("Step")).toHaveValue("Rinse");
  await later(9000);
  expect(sent(calls, CHECK)).toHaveLength(3);
});

test("a check that ended before anyone looked", async () => {
  const item = imported();
  visit(item, {
    [ONE]: inTurn(item, { ...item, doubts: [FLOUR] }),
    [CHECK]: DONE,
  });
  await ready();
  await waitFor(() => expect(count("1 thing")).toBeVisible());
});

test("without local AI", async () => {
  visit(imported({ doubts: [FLOUR] }), {
    [CHECK]: refuse(503, "Not available"),
  });
  await ready();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/AI|check failed/)).toBeNull();
  expect(count("1 thing")).toBeVisible();
});

test("told in words, once", async () => {
  visit(
    imported({
      doubts: [MILK, HEAT],
      evidence: { candidates: TITLES } as unknown as Import["evidence"],
    }),
  );
  await ready();
  const status = screen
    .getAllByRole("status")
    .filter((each) => each.textContent);
  expect(status.map((each) => each.textContent)).toEqual(["2 things to check"]);
  expect(screen.getByText("Not in the recipe yet")).toBeVisible();
  const chosen = screen.getByText("Dal").closest("[aria-current]");
  expect(chosen).toHaveTextContent("✓Dal, shown below");
  await press(/^Edit step 2/);
  await showOriginal();
  expect(
    screen.getByText("The line you tapped").closest("li"),
  ).toHaveTextContent("Bake at 375 degrees.");
});

test("how an import ended", async () => {
  const ways: Array<[Partial<Import>, RegExp, boolean]> = [
    [{}, /^This was saved before\. Change the recipe/, true],
    [
      { recipe_removed: true },
      /^This was saved before, and its recipe was removed/,
      false,
    ],
    [
      { state: "rejected", recipe_id: null },
      /^This import was rejected/,
      false,
    ],
  ];
  for (const [changes, words, link] of ways) {
    const { unmount } = visit(saved(imported(), changes));
    expect(await screen.findByText(words)).toBeVisible();
    expect(!!screen.queryByRole("link", { name: "Open the recipe" })).toBe(
      link,
    );
    expect(screen.getByText("Rinse the lentils.")).toBeVisible();
    expect(
      screen.queryAllByRole("button", { name: /^Edit|Save|Reject/ }),
    ).toEqual([]);
    await showOriginal();
    expect(
      screen.getByRole("complementary", { name: "Original" }),
    ).toHaveTextContent("2 cups flour");
    unmount();
  }
});

test("rejecting and another title repeat their key after a lost reply", async () => {
  const evidence = { candidates: TITLES } as unknown as Import["evidence"];
  const item = imported({ evidence });
  const other = { ...item, id: "j" };
  const CHOOSE = "POST /imports/i/candidate";
  const { calls } = visit(item, {
    [CHOOSE]: inTurn(lost, other),
    "GET /imports/j": other,
    "GET /imports/j/check": QUIET,
    "POST /imports/j/reject": inTurn(lost, { ...other, state: "rejected" }),
  });
  await ready();
  await press("Rice");
  await screen.findByRole("alert");
  await press("Rice");
  await waitFor(() => expect(window.location.pathname).toBe("/imports/j"));
  const [first, second] = sent(calls, CHOOSE);
  expect(second.body).toEqual(first.body);
  await ready();
  await userEvent.selectOptions(
    screen.getByLabelText("Why (optional)"),
    "Something is missing",
  );
  await press("Reject");
  await screen.findByRole("alert");
  await press("Reject");
  await waitFor(() => expect(window.location.pathname).toBe("/recipes"));
  expect(await screen.findByText("Coconut dal was not saved")).toBeVisible();
  const [no, again] = sent(calls, "POST /imports/j/reject");
  expect(again.body).toEqual(no.body);
  expect(no.body).toMatchObject({
    draft_id: "one",
    reason: "missing_content",
  });
});

test("a session that ended signs out", async () => {
  visit(imported(), { [ONE]: refuse(401, "Sign in again") });
  expect(await screen.findByLabelText("Password")).toBeVisible();
});

test("Undo of an answer keeps later edits", async () => {
  const { calls } = visit(
    imported({
      doubts: [SALT],
      split_lines: { salt: ["Salt, to taste", "Pepper, to taste"] },
    }),
    {
      [REASONS]: (body: { document: typeof dal }) => ({
        review_reasons: [],
        reason_lines: {},
        doubt_ids: body.document.ingredients.length === 2 ? ["salt"] : [],
        doubt_lines: {},
      }),
    },
  );
  await ready();
  await press("Split them: Salt and pepper, to taste");
  await edit(/^Edit step 2/, "Bake it well.");
  await press("Undo");
  expect(shown("Ingredients")).toEqual([
    "2 cups flour",
    "Salt and pepper, to taste",
  ]);
  expect(count("1 thing")).toBeVisible();
  expect(shown("Steps")[1]).toBe("Bake it well.");
  await waitFor(() =>
    expect(sent(calls, REASONS).length).toBeGreaterThanOrEqual(2),
  );
  expect(count("1 thing")).toBeVisible();
});

test("a late reply about one import shows nothing on another", async () => {
  const save = held();
  const other = imported({
    id: "j",
    document: { ...dal, title: "Rice" },
    review_reasons: ["no_amounts"],
  });
  visit(imported({ doubts: [FLOUR] }), {
    [SAVE]: save.route,
    "GET /imports/j": other,
    "GET /imports/j/check": QUIET,
  });
  await ready();
  await edit(/^Edit step 1/, "Rinse them.");
  await waitFor(() => expect(count("1 thing")).toBeVisible());
  await press("Save recipe");
  act(() => {
    window.history.pushState(null, "", "/imports/j");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(
    await screen.findByRole("heading", { name: "Rice", level: 1 }),
  ).toBeVisible();
  await save.answer(
    refuse(409, { code: "import_changed", message: "Import changed" }),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(window.location.pathname).toBe("/imports/j");
  expect(count("1 thing")).toBeVisible();
  expect(screen.queryByText("Your edits")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

const documentOf = (calls: Parameters<typeof sent>[0], at = 0) =>
  sent(calls, SAVE)[at].body.document as typeof dal;
const textsOf = (all: Array<{ text: string }>) => all.map(({ text }) => text);

test("edits made while Save waits are saved with it", async () => {
  const item = imported();
  const reasons = held();
  const { calls } = visit(item, {
    // The page asks by itself, and so does Save.
    [REASONS]: inTurn(reasons.route, reasons.route, STILL(item)),
  });
  await ready();
  await edit(/^Edit step 1/, "Rinse them.");
  await press("Save recipe");
  await edit(/^Edit step 2/, "Bake it well.");
  await reasons.answer(STILL(item));
  await waitFor(() => expect(window.location.pathname).toBe("/recipes/r"));
  expect(sent(calls, SAVE)).toHaveLength(1);
  expect(textsOf(documentOf(calls).steps)).toEqual([
    "Rinse them.",
    "Bake it well.",
  ]);
});

test("a line opened while Save is on its way is no edit", async () => {
  const save = held();
  visit(imported(), { [SAVE]: save.route });
  await ready();
  await press("Save recipe");
  await press(/^Edit step 1/);
  await save.answer(saved(imported()));
  await waitFor(() => expect(window.location.pathname).toBe("/recipes/r"));
  expect(await screen.findByText("Coconut dal is saved")).toBeVisible();
});

test("a repeated save that is refused is not replaced by corrections", async () => {
  const save = held();
  const { calls } = visit(imported(), { [SAVE]: inTurn(lost, save.route) });
  await ready();
  await press("Save recipe");
  await screen.findByRole("alert");
  await press("Save recipe");
  await edit(/^Edit step 1/, "Rinse them.");
  await save.answer(refuse(422, "Something is not valid"));
  expect(await screen.findByText(/Something is not valid/)).toBeVisible();
  expect(sent(calls, SAVE)).toHaveLength(2);
  expect(calls.filter(({ method }) => method === "PUT")).toEqual([]);
  expect(screen.queryByText("Coconut dal is saved")).toBeNull();
  expect(shown("Steps")[0]).toBe("Rinse them.");
});

test("corrections after a lost save say what became of the recipe", async () => {
  const item = imported();
  const { calls } = visit(
    item,
    { [SAVE]: inTurn(lost, saved(item)), [ONE]: inTurn(item, saved(item)) },
    "dev",
  );
  await ready();
  await press("Save recipe");
  await screen.findByRole("alert");
  await userEvent.click(screen.getByText("Tools"));
  await press("Save corrections");
  await waitFor(() => expect(window.location.pathname).toBe("/recipes/r"));
  expect(sent(calls, SAVE)).toHaveLength(2);
  expect(screen.queryByText(/There is no recipe yet/)).toBeNull();
});

test("what a reason offers takes the open line along", async () => {
  const steps = lines("s", "1 Mix it", "2 Bake it", "3 Serve it");
  const { calls } = visit(
    imported({
      document: { ...dal, steps },
      review_reasons: ["numbers_before_steps"],
      reason_lines: { numbers_before_steps: ["s1", "s2", "s3"] },
    }),
  );
  await ready();
  await press(/^Edit step 2/);
  await press(/^Remove the numbers/);
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(textsOf(documentOf(calls).steps)).toEqual([
    "Mix it",
    "Bake it",
    "Serve it",
  ]);
});

test("Divide it keeps what was just typed", async () => {
  visit(
    imported({
      document: { ...dal, steps: lines("s", "Add the salt.Bake the bun.") },
      review_reasons: ["steps_run_together"],
      reason_lines: { steps_run_together: ["s1"] },
    }),
  );
  await ready();
  await press(/^Edit step 1/);
  fireEvent.change(screen.getByLabelText("Step"), {
    target: { value: "Add the sugar.Bake the bun." },
  });
  await press(/^Divide it/);
  expect(screen.getByLabelText("Step")).toHaveValue(
    "Add the sugar.\nBake the bun.",
  );
});

test("Undo goes once its line was changed again", async () => {
  visit(
    imported({
      doubts: [SALT],
      split_lines: { salt: ["Salt, to taste", "Pepper, to taste"] },
    }),
  );
  await ready();
  await press("Split them: Salt and pepper, to taste");
  expect(button("Undo")).toBeVisible();
  await edit(/^Edit Salt, to taste/, "Sea salt");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(),
  );
  expect(shown("Ingredients")).toEqual([
    "2 cups flour",
    "Sea salt",
    "Pepper, to taste",
  ]);
});

test("what was typed in an open line is not lost to a button under it", async () => {
  visit(
    imported({
      doubts: [FLOUR, SALT],
      split_lines: { salt: ["Salt, to taste", "Pepper, to taste"] },
    }),
  );
  await ready();
  const type = (value: string) =>
    fireEvent.change(screen.getByLabelText("Ingredient"), {
      target: { value },
    });
  await press(/^Edit 2 cups flour/);
  type("3 cups flour");
  await press(/^Keep it/);
  expect(await screen.findByText("Kept: 3 cups flour")).toBeVisible();
  expect(shown("Ingredients")[0]).toBe("3 cups flour");
  // The parts would be those of the old words, so the cook puts them on two rows.
  await press(/^Edit Salt and pepper/);
  type("Salt and cumin, to taste");
  await press(/^Split them/);
  expect(screen.getByLabelText("Ingredient")).toHaveValue(
    "Salt and cumin, to taste",
  );
  await press("Done");
  expect(shown("Ingredients")).toEqual([
    "3 cups flour",
    "Salt and cumin, to taste",
  ]);
});

test("the original says no more than it knows", async () => {
  const oil = "1 tbsp oil";
  const item = imported({
    document: { ...dal, ingredients: lines("i", "2 cups flour", oil) },
    doubts: [
      {
        ...MILK,
        id: "oil",
        line_id: "i2",
        page_text: null,
        data_text: oil,
        answers: ["keep", "remove"],
      },
    ],
  });
  item.evidence.spans = item.evidence.spans.slice(2);
  visit(item);
  await ready();
  await press(/^Edit 2 cups flour/);
  await showOriginal();
  expect(screen.getByText(/^This line was not found/)).toBeVisible();
  await press(/^Edit 1 tbsp oil/);
  // The doubt says it, and now the original does too.
  expect(screen.getAllByText("The page does not show this line.")).toHaveLength(
    2,
  );
});

test("the next person reads nothing of a refused Undo", async () => {
  visit(imported(), {
    "POST /imports/i/undo": refuse(401, "Sign in required"),
    "POST /login": { token: "bob" },
  });
  await ready();
  await press("Save recipe");
  await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await userEvent.type(await screen.findByLabelText("Username"), "bob");
  await userEvent.type(screen.getByLabelText("Password"), "password123");
  await press("Sign in");
  expect(await screen.findByRole("link", { name: "Settings" })).toBeVisible();
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.queryByText(/still be there|is saved/)).toBeNull();
});

/** An import with a reason that the server named these lines for, and its answer after an edit. */
const reasoned = (
  code: string,
  ids: string[],
  document: Partial<Import["document"]>,
) => {
  const item = imported({
    document: { ...dal, ...document },
    review_reasons: [code],
    reason_lines: { [code]: ids },
  });
  const names = (now: string[]) => ({
    ...STILL(item),
    review_reasons: now.length ? [code] : [],
    reason_lines: now.length ? { [code]: now } : {},
  });
  return { item, names };
};
const TWICE = {
  ingredients: lines(
    "i",
    "1 tsp salt",
    "2 cups flour",
    "1 teaspoon salt",
    "2 cups  flour",
  ),
};
const REPEATS = /^Remove the repeats/;
const ALL = ["1 tsp salt", "2 cups flour", "1 teaspoon salt", "2 cups flour"];
const spaces = (all: string[]) => all.map((text) => text.replace(/ +/g, " "));

test("the repeats are those that the server names", async () => {
  const { item } = reasoned("repeated_lines", ["i3", "i4"], TWICE);
  const { calls } = visit(item);
  await ready();
  await press(REPEATS);
  expect(await screen.findByText("Removed the repeats")).toBeVisible();
  expect(shown("Ingredients")).toEqual(["1 tsp salt", "2 cups flour"]);
  await press("Undo");
  expect(spaces(shown("Ingredients"))).toEqual(ALL);
  await press(REPEATS);
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(textsOf(documentOf(calls).ingredients)).toEqual([
    "1 tsp salt",
    "2 cups flour",
  ]);
});

test("a press waits for what the server says of the recipe as it is now", async () => {
  const { item, names } = reasoned("repeated_lines", ["i3", "i4"], TWICE);
  const late = held();
  visit(item, { [REASONS]: late.route });
  await ready();
  // The first salt goes, so the other one is no repeat.
  await press(/^Edit 1 tsp salt/);
  await press("Remove");
  await press(REPEATS);
  await press(REPEATS);
  expect(shown("Ingredients")).toHaveLength(3);
  await late.answer(names([]));
  expect(await screen.findByText(/^Nothing was changed\. This/)).toBeVisible();
  expect(spaces(shown("Ingredients"))).toEqual(ALL.slice(1));
});

test("a press with an open box asks about what stands in it", async () => {
  const { item, names } = reasoned("repeated_lines", ["i3", "i4"], TWICE);
  const late = held();
  const { calls } = visit(item, { [REASONS]: late.route });
  await ready();
  await press(/^Edit 1 teaspoon salt/);
  const field = () => screen.getByLabelText("Ingredient");
  fireEvent.change(field(), { target: { value: "1 tsp pepper" } });
  await press(REPEATS);
  const [asked] = sent(calls, REASONS).slice(-1);
  expect(textsOf((asked.body.document as typeof dal).ingredients)[2]).toBe(
    "1 tsp pepper",
  );
  // Nothing goes halfway, and the box stays as it is.
  await late.answer(refuse(503, "The database is busy."));
  expect(await screen.findByRole("alert")).toHaveTextContent("busy");
  expect(field()).toHaveValue("1 tsp pepper");
  await press(REPEATS);
  fireEvent.change(field(), { target: { value: "1 tsp paprika" } });
  await late.answer(names(["i4"]));
  expect(
    await screen.findByText(/because you made another change meanwhile/),
  ).toBeVisible();
  expect(field()).toHaveValue("1 tsp paprika");
  await press(REPEATS);
  await late.answer(names(["i4"]));
  await waitFor(() =>
    expect(shown("Ingredients")).toEqual([
      "1 tsp salt",
      "2 cups flour",
      "1 tsp paprika",
    ]),
  );
});

test("a line that was corrected becomes no section name", async () => {
  const { item, names } = reasoned("heading_as_line", ["i1"], {
    ingredients: lines("i", "For the dough:", "2 cups flour"),
  });
  const late = held();
  visit(item, { [REASONS]: late.route });
  await ready();
  const type = (value: string) =>
    fireEvent.change(screen.getByLabelText("Ingredient"), {
      target: { value },
    });
  await press(/^Edit For the dough/);
  type("1 cup milk");
  await press(/^Make it a section name/);
  await late.answer(names([]));
  await press("Done");
  expect(shown("Ingredients")).toEqual(["1 cup milk", "2 cups flour"]);
  await press(/^Edit 1 cup milk/);
  type("For the pizza dough:");
  await late.answer(names([]));
  await press("Done");
  await late.answer(names(["i1"]));
  await press(/^Make it a section name/);
  expect(
    await screen.findByRole("heading", { name: "For the pizza dough" }),
  ).toBeVisible();
  expect(
    screen.getByText("Now the name of a section: For the pizza dough:"),
  ).toBeVisible();
  expect(shown("Ingredients")).toEqual(["2 cups flour"]);
});

test("a press that asks as the session ends changes nothing", async () => {
  const { item } = reasoned("repeated_lines", ["i3", "i4"], TWICE);
  const late = held();
  const { calls } = visit(item, { [REASONS]: late.route });
  await ready();
  await press(/^Edit 1 tsp salt/);
  await press("Remove");
  await press(REPEATS);
  await late.answer(refuse(401, "Sign in required"));
  expect(await screen.findByLabelText("Username")).toBeVisible();
  expect(screen.queryByText(/Removed the repeats|Nothing was/)).toBeNull();
  expect(sent(calls, SAVE)).toHaveLength(0);
});

test("a number that may be an amount is named", async () => {
  const { item, names } = reasoned("numbers_before_steps", ["s1", "s2"], {
    steps: lines("s", "1 Mix it", "2 Bake it"),
  });
  visit(item, { [REASONS]: names(["s1", "s2"]) });
  await ready();
  await press(/^Edit step 1/);
  fireEvent.change(screen.getByLabelText("Step"), {
    target: { value: "1 cup milk goes in" },
  });
  await press(/^Remove the numbers/);
  expect(
    await screen.findByText(
      "Numbers that may be amounts are still there: 1 cup milk goes in",
    ),
  ).toBeVisible();
  expect(shown("Steps")).toEqual(["1 cup milk goes in", "Bake it"]);
});

test("Undo of what a reason offers brings back no box over a later edit", async () => {
  const egg = [...TWICE.ingredients, { id: "i5", text: "1 egg", group: null }];
  const { item, names } = reasoned("repeated_lines", ["i3", "i4"], {
    ingredients: egg,
  });
  const { calls } = visit(item, { [REASONS]: names(["i3", "i4"]) });
  await ready();
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  // The box closes with the press, and what was typed in it is an edit of its own.
  await press("Change the name");
  type("Name of the recipe", "Dal");
  await press(REPEATS);
  await screen.findByText("Removed the repeats");
  await press("Change the name");
  type("Name of the recipe", "Bread");
  await press("Done");
  await press("Undo");
  expect(spaces(shown("Ingredients"))).toEqual([...ALL, "1 egg"]);
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Bread");
  expect(screen.queryByLabelText("Name of the recipe")).toBeNull();

  await press("Edit 1 egg");
  await press(REPEATS);
  await waitFor(() => expect(shown("Ingredients")).toHaveLength(3));
  await press("Edit 1 egg");
  type("Ingredient", "2 eggs");
  await press("Done");
  await press("Undo");
  expect(screen.queryByLabelText("Ingredient")).toBeNull();
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(documentOf(calls).title).toBe("Bread");
  expect(spaces(textsOf(documentOf(calls).ingredients))).toEqual([
    ...ALL,
    "2 eggs",
  ]);
});

test("a line typed in while corrections are on their way is kept", async () => {
  const item = imported();
  const keeps = held();
  const { calls } = visit(item, { "PUT /imports/i": keeps.route }, "dev");
  await ready();
  const type = (value: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: /ingredient/i }), {
      target: { value },
    });
  await userEvent.click(
    screen.getAllByRole("button", { name: "Add an ingredient" })[0],
  );
  type("1 tbsp oil");
  await press("Done");
  await userEvent.click(screen.getByText("Tools"));
  await press("Save corrections");
  await press(/^Edit 1 tbsp oil/);
  type("2 tbsp oil");
  // The server gives the new line an ID of its own.
  const [put] = calls.filter(({ method }) => method === "PUT");
  const document = put.body.document as typeof dal;
  const kept = {
    ...document,
    ingredients: document.ingredients.map((line, at) => ({
      ...line,
      id: "i" + (at + 1),
    })),
  };
  await keeps.answer({ ...item, draft_id: "two", document: kept });
  await press("Keep my edits");
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(textsOf(documentOf(calls).ingredients)).toEqual([
    "2 cups flour",
    "Salt and pepper, to taste",
    "2 tbsp oil",
  ]);
});

test("a name that was only opened follows a newer version", async () => {
  const item = imported();
  const newer = {
    ...item,
    draft_id: "two",
    document: { ...dal, title: "Red dal" },
  };
  const saving = held();
  const { calls } = visit(item, {
    [ONE]: inTurn(item, newer),
    [SAVE]: inTurn(saving.route, saved(newer)),
  });
  await ready();
  await edit(/^Edit step 1/, "Rinse them.");
  await press("Save recipe");
  await press("Change the name");
  await saving.answer(
    refuse(409, { code: "import_changed", message: "Import changed" }),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Keep my edits" }),
  );
  expect(screen.getByLabelText("Name of the recipe")).toHaveValue("Red dal");
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(2));
  expect(documentOf(calls, 1)).toMatchObject({
    title: "Red dal",
    steps: [{ text: "Rinse them." }, {}],
  });
});

test("a recipe from an image", async () => {
  visitImage(
    {
      [TEXT]: words(CURRY, 2, ASKED),
      "POST /image-sources/s/reasons": {
        review_reasons: ["lines_left_out"],
        reason_lines: {},
        doubt_ids: ["salt"],
        doubt_lines: {},
      },
    },
    { mode: "dev" },
  );
  await ready();
  expect(
    screen.getByRole("heading", { name: "Weeknight curry", level: 1 }),
  ).toBeVisible();
  expect(screen.getByText("New recipe from an image")).toBeVisible();
  expect(count("3 things")).toBeVisible();
  expect(screen.getByLabelText("If you save now")).toHaveTextContent(
    "2 ingredients you leave open are saved as not sure.",
  );
  await userEvent.click(screen.getByText("Tools"));
  // An image has none of these.
  expect(screen.queryByText(/^Recipes on this page/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Local AI check" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Save corrections" })).toBeNull();
  expect(screen.queryByLabelText("Why (optional)")).toBeNull();
  await press("Remove it: 2 cups flour");
  await press(/^Split them/);
  expect(count("1 thing")).toBeVisible();
  await press(/^It is fine/);
  expect(screen.getByText("Nothing left to check")).toBeVisible();
  expect(shown("Ingredients")).toEqual([
    "1 lb chicken",
    "Salt, to taste",
    "Pepper, to taste",
  ]);
});

test("the original of an image", async () => {
  visitImage({ [TEXT]: words(CURRY, 2, ASKED) });
  await ready();
  await showOriginal();
  const original = screen.getByRole("complementary", { name: "Original" });
  expect(
    within(original).getByRole("img", { name: "The saved image" }),
  ).toBeVisible();
  expect(original).toHaveTextContent("From Nan’s card");
  const rows = within(original).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual(
    CURRY.split("\n").map((line) =>
      line === "Serves 4" ? line + "Not in the recipe" : line,
    ),
  );
  await press(/^Edit 1 lb chicken/);
  expect(
    within(original).getByText("The line you tapped").closest("li"),
  ).toHaveTextContent("1 lb chicken");
  expect(document.querySelector("[data-mark]")).toBeNull();
  // A text that the cook puts in the recipe is in it.
  await userEvent.click(
    within(original).getByRole("button", { name: "Serves 4" }),
  );
  await userEvent.click(
    within(original).getByRole("button", { name: "Add to steps" }),
  );
  expect(within(original).queryByText("Not in the recipe")).toBeNull();
});

test("Undo of “Keep it” puts the step back where it stood", async () => {
  const document = {
    ...dal,
    instruction_groups: [{ id: "g", title: "Glaze" }],
    steps: lines("s", "Mix it.", "Knead it.", "Bake it.", ["Whisk it.", "g"]),
  };
  const knead = doubt({
    ...{ id: "knead", rule: "local_check", field: "steps", line_id: "s2" },
    ...{ page_text: "Knead it.", answers: ["keep", "remove"] },
  });
  visit(imported({ document, doubts: [knead] }));
  await ready();
  const before = shown("Steps");
  await press(/^Edit step 2/);
  await userEvent.type(screen.getByLabelText("Section (optional)"), "Glaze");
  await press("Keep it: Knead it.");
  expect(shown("Steps")).not.toEqual(before);
  await press("Undo");
  await press("Cancel");
  expect(shown("Steps")).toEqual(before);
});

test("a long text of the original is added as lines that can be saved", async () => {
  const long = "Fold it over and let it rest. ".repeat(200).trim();
  const item = imported();
  item.evidence.spans = [{ locator: 7, kind: "li", text: long }];
  const { calls } = visit(item, { [SAVE]: held().route });
  await ready();
  await showOriginal();
  const original = screen.getByRole("complementary", { name: "Original" });
  await userEvent.click(within(original).getByRole("button", { name: long }));
  await userEvent.click(
    within(original).getByRole("button", { name: "Add to steps" }),
  );
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  const { steps } = sent(calls, SAVE)[0].body.document as typeof dal;
  const added = steps.slice(2).map(({ text }) => text);
  expect(added).toHaveLength(2);
  expect(added.join(" ")).toBe(long);
  expect(added[0].length).toBeLessThan(4001);
});

const done = {
  id: "s",
  state: "approved",
  version: 2,
  recipe_id: "r",
  revision_id: "r1",
};
test("one request saves an image, and there is no Undo", async () => {
  const { calls } = visitImage({
    [TEXT]: words(CURRY, 2, ASKED),
    [APPROVE]: done,
    "GET /recipes/r": recipe,
  });
  await ready();
  await press("Keep it: 2 cups flour");
  await press("Save recipe");
  await waitFor(() => expect(window.location.pathname).toBe("/recipes/r"));
  expect(await screen.findByText("Weeknight curry is saved")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  const writes = calls.filter(({ method }) => method !== "GET");
  expect(writes.map(({ path }) => path)).toEqual(["/image-sources/s/approve"]);
  expect(writes[0].body).toEqual({
    operation_id: expect.any(String),
    version: 2,
    document: curry,
    doubts: [
      { id: "flour", answer: "keep" },
      { id: "salt", answer: null },
    ],
  });
});

test.each([
  [refuse(422, "A recipe holds at most 500 steps."), /at most 500 steps/],
  [
    refuse(404, "Image source not found"),
    /^This image was removed on another device\. Your edits are still here, so copy what you need\.$/,
  ],
])("a refused save of an image keeps the edits · %#", async (reply, told) => {
  visitImage({ [TEXT]: words(), [APPROVE]: reply });
  await ready();
  await edit(/^Edit step 1/, "Brown it.");
  await press("Save recipe");
  expect(await screen.findByRole("alert")).toHaveTextContent(told);
  expect(shown("Steps")[0]).toBe("Brown it.");
  expect(button("Save recipe")).toBeEnabled();
});

test.each([
  [{}, /^This was saved before\. Change the recipe/, true],
  [
    { recipe_removed: true },
    /^This was saved before, and its recipe was removed/,
    false,
  ],
])("an image saved elsewhere · %#", async (changes, told, link) => {
  let closed = {};
  visitImage({
    [IMAGE]: () => image(closed),
    [TEXT]: words(),
    [APPROVE]: () => {
      closed = { state: "approved", recipe_id: "r", ...changes };
      return refuse(409, {
        code: link ? "already_closed" : "blocked",
        message: "Closed.",
      });
    },
  });
  await ready();
  await edit(/^Edit step 1/, "Brown it.");
  await press("Save recipe");
  expect(await screen.findByText(told)).toBeVisible();
  expect(
    screen.getByRole("region", { name: "Your edits that were not saved" }),
  ).toHaveTextContent("Brown it.");
  expect(!!screen.queryByRole("link", { name: "Open the recipe" })).toBe(link);
  expect(!!screen.queryByRole("button", { name: "Remove the image" })).toBe(
    !link,
  );
  // Its recipe can hold a text that was put in by hand.
  expect(screen.getByText("Serves 4", { exact: true })).toBeVisible();
  expect(screen.queryByText("Not in the recipe")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
});

/** An image whose text another device changes once the page is open. */
function changes(routes = {}) {
  let latest = words(CURRY, 2, ASKED);
  const { calls, unmount } = visitImage({
    [IMAGE]: () => image({ version: latest.version }),
    [TEXT]: () => latest,
    [APPROVE]: (body: { version: number }) =>
      body.version === latest.version
        ? { ...done, version: latest.version }
        : refuse(409, { code: "transcript_changed", message: "Changed." }),
    "GET /recipes/r": recipe,
    ...routes,
  });
  return {
    calls,
    unmount,
    change: () => (latest = words("Red curry", 3)),
    again: () =>
      visitImage({
        [IMAGE]: () => image({ version: latest.version }),
        [TEXT]: () => latest,
      }),
  };
}
test("a new text takes the place of a recipe without edits", async () => {
  const { calls, change } = changes();
  await ready();
  // That is no edit.
  await press(/^It is fine/);
  change();
  await press("Save recipe");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The text of this image was changed, so nothing was saved yet. Look at the new recipe, then save it.",
  );
  expect(
    screen.getByRole("heading", { name: "Red curry", level: 1 }),
  ).toBeVisible();
  expect(screen.queryByText("Your edits")).toBeNull();
  await press("Save recipe");
  await waitFor(() => expect(window.location.pathname).toBe("/recipes/r"));
  expect(sent(calls, APPROVE)).toHaveLength(2);
});

test("a new text takes that place after a reload too", async () => {
  const { change, unmount, again } = changes();
  await ready();
  await press(/^It is fine/);
  unmount();
  change();
  again();
  expect(
    await screen.findByRole("heading", { name: "Red curry", level: 1 }),
  ).toBeVisible();
  expect(screen.queryByText("Your edits")).toBeNull();
});

test("an open doubt stays with a line that the new text lacks", async () => {
  const { calls, change } = changes();
  await ready();
  await edit(/^Edit step 1/, "Brown it.");
  change();
  await press("Save recipe");
  await screen.findByText("Your edits");
  await press("Keep my edits");
  expect(count("2 things")).toBeVisible();
  expect(
    screen.getByText("2 ingredients you leave open are saved as not sure."),
  ).toBeVisible();
  await press("Keep as one: Salt and pepper, to taste");
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, APPROVE)).toHaveLength(2));
  const { document, doubts } = sent(calls, APPROVE)[1].body as {
    document: Import["document"];
    doubts: unknown;
  };
  expect(document.ingredients.map(({ unresolved }) => !!unresolved)).toEqual([
    true,
    false,
    false,
  ]);
  expect(doubts).toEqual([]);
});

test.each(["before", "after"])(
  "a step that uses the line settles its doubt · %s “Keep my edits”",
  async (when) => {
    const { calls, change } = changes({
      "POST /image-sources/s/reasons": ({
        document,
      }: {
        document: Import["document"];
      }) => ({
        review_reasons: [],
        reason_lines: {},
        doubt_ids: [],
        doubt_lines: {
          no_step_uses: document.steps.some(({ text }) => /flour/.test(text))
            ? []
            : [document.ingredients[0].id],
          two_foods: [document.ingredients[2].id],
        },
      }),
    });
    await ready();
    await edit(
      /^Edit step 1/,
      when === "before" ? "Mix in the flour." : "Brown it.",
    );
    change();
    await press("Save recipe");
    await screen.findByText("Your edits");
    await press("Keep my edits");
    if (when === "after") await edit(/^Edit step 1/, "Mix in the flour.");
    expect(
      await screen.findByRole("button", { name: "1 thing to check" }),
    ).toBeVisible();
    await press("Save recipe");
    await waitFor(() => expect(sent(calls, APPROVE)).toHaveLength(2));
    const { document } = sent(calls, APPROVE)[1].body as Pick<
      Import,
      "document"
    >;
    expect(document.ingredients.map(({ unresolved }) => !!unresolved)).toEqual([
      false,
      false,
      true,
    ]);
  },
);

test("an image that is gone after a lost save says so", async () => {
  let gone = false;
  const missing = refuse(404, "Image source not found");
  visitImage({
    [IMAGE]: () => (gone ? missing : image()),
    [TEXT]: () => (gone ? missing : words()),
    [APPROVE]: lost,
  });
  await ready();
  await press("Save recipe");
  await screen.findByRole("alert");
  await edit(/^Edit step 1/, "Brown it.");
  gone = true;
  await press("Save recipe");
  expect(
    await screen.findByText(
      "This image was removed on another device. Your edits are still here, so copy what you need.",
    ),
  ).toBeVisible();
  expect(shown("Steps")[0]).toBe("Brown it.");
});

test("a new text stands beside an answer", async () => {
  const { change } = changes();
  await ready();
  await press("Keep it: 2 cups flour");
  change();
  await press("Save recipe");
  expect(
    await screen.findByRole("region", { name: "The newer version" }),
  ).toHaveTextContent("Red curry");
  expect(screen.getByRole("region", { name: "Your edits" })).toBeVisible();
});

const ASK_PAGE = "GET /imports/i/chat-request";
const READ_ANSWER = "POST /imports/i/chat-answer/preview";
const REQUEST = { text: "Write down the recipe", cut: false, removed_count: 0 };
const NEW_CREAM = doubt({
  id: "cream",
  rule: "not_in_original",
  line_id: "temp:a1",
  page_text: "½ cup cream",
  answers: ["page", "keep"],
});
const NEW_SALT = doubt({
  id: "salted",
  rule: "not_in_original",
  line_id: "temp:a2",
  answers: ["keep", "remove"],
});
const LACKED = ["Rinse the lentils.", "Bake at 375 degrees."].map((text, at) =>
  doubt({
    id: "lacks" + at,
    rule: "answer_lacks",
    field: "steps",
    after_line_id: "temp:s1",
    page_text: text,
    answers: ["add", "leave_out"],
  }),
);
/** What the server makes of the answer. */
const reading = (doubts: Doubt[] = [], changes = {}) => ({
  document: {
    ...dal,
    ingredients: lines("temp:a", "3 cups cream", "5 cups salt"),
    steps: lines("temp:s", "Whip the cream."),
  },
  doubts,
  split_lines: {},
  review_reasons: [],
  reason_lines: {},
  left_out_lines: [],
  not_used: [],
  ...changes,
});
const withChat = (
  item: Import,
  made: unknown = reading(),
  routes = {},
  mode = "chef",
) => visit(item, { [ASK_PAGE]: REQUEST, [READ_ANSWER]: made, ...routes }, mode);
/** The line of the answer. */
const CREAM = { name: /^Edit\s*3 cups cream/ };
const HELP = "Let ChatGPT or Claude read it";
const openHelp = async () => {
  await ready();
  await showOriginal();
  await userEvent.click(screen.getByText(HELP));
};
async function useAnswer(text = "Recipe: Dal") {
  await openHelp();
  await userEvent.type(screen.getByLabelText("The answer of the chat"), text);
  await press("Use this answer");
}
const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
afterEach(() => {
  if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});
const written = (writeText: unknown) =>
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: writeText && { writeText },
  });

test("the request while it loads, refused and offline", async () => {
  const load = held();
  withChat(imported(), undefined, { [ASK_PAGE]: load.route });
  await openHelp();
  const copy = button("Copy the request");
  expect(copy).toHaveAttribute("aria-disabled", "true");
  expect(copy).toHaveAccessibleDescription("Loading the request…");
  await load.answer(refuse(503, "The database is busy."));
  expect(copy).toHaveAccessibleDescription(/busy.*Try again/);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("offline")));
  expect(copy).toHaveAccessibleDescription(/^You are offline/);
  online.mockRestore();
  act(() => void window.dispatchEvent(new Event("online")));
  // It loads again by itself then.
  await load.answer(refuse(503, "The database is busy."));
  await press("Try again");
  await load.answer({ ...REQUEST, cut: true, removed_count: 2 });
  expect(copy).not.toHaveAttribute("aria-disabled", "true");
  expect(screen.getByText(/its end is not in the request/)).toBeVisible();
  expect(screen.getByText(/^2 private things/)).toBeVisible();
});

test("told in words", async () => {
  const writeText = vi.fn(() => Promise.resolve());
  withChat(
    imported(),
    refuse(422, { code: "no_recipe", message: "This answer has no recipe." }),
  );
  await openHelp();
  expect(screen.getByText(/^Stockpot sends nothing itself/)).toHaveTextContent(
    "the chat you paste it into gets them",
  );
  written(writeText);
  await waitFor(() =>
    expect(button("Copy the request")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    ),
  );
  fireEvent.click(button("Copy the request"));
  // Inside the press.
  expect(writeText).toHaveBeenCalledWith(REQUEST.text);
  expect(await screen.findByText(/^Copied\./)).toBeVisible();
  for (const refused of [() => Promise.reject(new Error("no")), null]) {
    written(refused);
    fireEvent.click(button("Copy the request"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "copy them by hand",
    );
    const words = screen.getByLabelText<HTMLTextAreaElement>("The request");
    expect(words).toHaveFocus();
    expect([words.value, words.selectionEnd]).toEqual([
      REQUEST.text,
      REQUEST.text.length,
    ]);
  }
  await userEvent.type(screen.getByLabelText("The answer of the chat"), "No.");
  await press("Use this answer");
  expect(await screen.findByText("This answer has no recipe.")).toBeVisible();
  expect(screen.getByLabelText("The answer of the chat")).toHaveValue("No.");
  expect(button(/^Edit 2 cups flour/)).toBeVisible();
});

test("a closed import has no request", async () => {
  withChat(saved(imported()));
  await screen.findByText(/^This was saved before/);
  await showOriginal();
  expect(screen.queryByText(HELP)).toBeNull();
});

test("Save waits for the lines that the original lacks", async () => {
  const { calls } = withChat(imported(), reading([NEW_CREAM, NEW_SALT]));
  await useAnswer();
  expect(await screen.findByRole("button", CREAM)).toBeVisible();
  expect(
    screen.getByRole("list", { name: "If you save now" }),
  ).toHaveTextContent("2 lines need an answer first");
  await press("Save recipe");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "2 lines need an answer first",
  );
  await waitFor(() =>
    expect(group(/^No line of the original.*nearest/)).toHaveFocus(),
  );
  expect(sent(calls, SAVE)).toEqual([]);
  // Another place does not settle it.
  await press(/^Edit\s*5 cups salt/);
  await press("Move to steps");
  await press("Save recipe");
  expect(screen.getByRole("alert")).toHaveTextContent("2 lines need");
  await press("Use this: ½ cup cream");
  await press(/^Remove it: 5 cups salt/);
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(sent(calls, SAVE)[0].body).toMatchObject({
    chat_answer: "Recipe: Dal",
    document: {
      ingredients: [{ text: "½ cup cream" }],
      steps: [{ text: "Whip the cream." }],
    },
    doubts: [
      { id: "cream", answer: "page" },
      { id: "salted", answer: "remove" },
    ],
  });
});

test("one press leaves out all", async () => {
  const { calls } = withChat(imported(), reading(LACKED));
  await useAnswer();
  await userEvent.click(
    await screen.findByRole("button", { name: "Leave out all 2" }),
  );
  expect(screen.queryByText("Not in the recipe yet")).toBeNull();
  await press("Undo");
  expect(screen.getAllByText("Not in the recipe yet")).toHaveLength(2);
  await press("Leave out all 2");
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(1));
  expect(sent(calls, SAVE)[0].body.doubts).toEqual(
    LACKED.map(({ id }) => ({ id, answer: "leave_out" })),
  );
});

test("edits stay until the cook agrees, and come back", async () => {
  withChat(
    imported({ doubts: [FLOUR] }),
    reading([], { not_used: ["Servings: 6"] }),
  );
  await ready();
  await press("Keep it: 2 cups flour");
  await edit(/^Edit step 1/, "Rinse them.");
  await showOriginal();
  await userEvent.click(screen.getByText(HELP));
  await userEvent.type(
    screen.getByLabelText("The answer of the chat"),
    "Recipe: Dal",
  );
  await press("Use this answer");
  const question = await screen.findByRole("dialog", {
    name: "Replace your edits?",
  });
  await userEvent.click(
    within(question).getByRole("button", { name: "Keep it" }),
  );
  expect(button(/^Edit step 1\s*Rinse them\./)).toBeVisible();
  await press("Use this answer");
  await userEvent.click(
    await screen.findByRole("button", { name: "Replace them" }),
  );
  expect(await screen.findByText("Servings: 6")).toBeVisible();
  expect(screen.queryByText("Rinse them.")).toBeNull();
  await press("Undo");
  expect(await screen.findByText("Rinse them.")).toBeVisible();
  expect(screen.getByText("Nothing left to check")).toBeVisible();
  await press("Use this answer");
  await userEvent.click(
    await screen.findByRole("button", { name: "Replace them" }),
  );
  await press("Go back to the recipe before the answer");
  expect(await screen.findByText("Rinse them.")).toBeVisible();
});

test("a check that ends later leaves the answer", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const running = { check: { done: false }, notes: null, configured: true };
  const item = imported();
  withChat(item, reading([NEW_CREAM]), {
    [CHECK]: inTurn(running, { ...running, check: { done: true } }),
    [ONE]: inTurn(item, {
      ...item,
      doubts: [FLOUR, HEAT],
      review_reasons: ["no_amounts"],
    }),
  });
  await ready();
  fireEvent.click(screen.getAllByRole("button", { name: "Show original" })[0]);
  fireEvent.click(screen.getByText(HELP));
  fireEvent.change(await screen.findByLabelText("The answer of the chat"), {
    target: { value: "Recipe: Dal" },
  });
  fireEvent.click(button("Use this answer"));
  await screen.findByRole("button", CREAM);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(count("1 thing")).toBeVisible();
  expect(group(/^No line of the original.*nearest/)).toBeVisible();
});

test("a newer version beside an answer", async () => {
  const item = imported();
  const newer = {
    ...item,
    draft_id: "two",
    document: { ...dal, title: "Red dal" },
  };
  const { calls } = withChat(item, reading([NEW_CREAM]), {
    [ONE]: inTurn(item, newer),
    [SAVE]: inTurn(
      refuse(409, { code: "import_changed", message: "Import changed" }),
      saved(newer),
    ),
  });
  await useAnswer();
  await userEvent.click(
    await screen.findByRole("button", { name: /^Keep it: 3 cups cream/ }),
  );
  await press("Save recipe");
  await userEvent.click(
    await screen.findByRole("button", { name: "Use the newer version" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Red dal", level: 1 }),
  ).toBeVisible();
  await press("Undo");
  await userEvent.click(
    await screen.findByRole("button", { name: "Keep my edits" }),
  );
  expect(screen.getByRole("button", CREAM)).toBeVisible();
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, SAVE)).toHaveLength(2));
  const [first, second] = sent(calls, SAVE).map(({ body }) => body);
  expect(second).toMatchObject({
    draft_id: "two",
    chat_answer: "Recipe: Dal",
    doubts: first.doubts,
    document: first.document,
  });
});

test("corrections wait while an answer is in use", async () => {
  withChat(imported(), reading(), { "GET /imports/i/check": QUIET }, "dev");
  await useAnswer();
  await screen.findByRole("button", CREAM);
  await userEvent.click(screen.getByText("Tools"));
  expect(button("Save corrections")).toHaveAttribute("aria-disabled", "true");
  expect(button("Save corrections")).toHaveAccessibleDescription(
    /^Not while a chat’s answer is in use/,
  );
});

test("late replies are dropped", async () => {
  const load = held();
  const answer = held();
  const { unmount } = withChat(imported(), answer.route, {
    [ASK_PAGE]: load.route,
  });
  await useAnswer();
  unmount();
  await load.answer(REQUEST);
  await answer.answer(reading([NEW_CREAM]));
  expect(
    readPrivateDraft("import-review:i", "one", sessionStorage.getItem("token")),
  ).toBeNull();
  withChat(imported());
  await ready();
  expect(screen.queryByRole("button", CREAM)).toBeNull();
});

test.each([
  ["5 tsp salt", ".5 tsp salt", false],
  ["1 T salt", "1 t salt", false],
  ["1 1/2 cups salt", "1 - 1/2 cups salt", false],
  ["5 cups salt", "5  Cups salt.", true],
  ["5 tbsp salt", "5 tablespoons salt", true],
])("the line %s corrected to %s", async (old, corrected, open) => {
  const { document: read, ...rest } = reading([
    { ...NEW_SALT, line_id: "temp:a1" },
  ]);
  const ingredients = lines("temp:a", old);
  withChat(imported(), { ...rest, document: { ...read, ingredients } });
  await useAnswer();
  await screen.findByRole("group", { name: /^No line of the original says/ });
  await edit(/^Edit\s*\d.*salt/, corrected);
  const asked = screen.queryByText(/an answer first/);
  if (open) expect(asked).toBeVisible();
  else expect(asked).toBeNull();
});

test("one of two lines that the original has once", async () => {
  const { document: read, ...rest } = reading([
    { ...NEW_SALT, page_text: null, data_text: "5 cups salt" },
  ]);
  const ingredients = lines("temp:a", "5 cups salt", "5 cups salt");
  withChat(imported(), { ...rest, document: { ...read, ingredients } });
  await useAnswer();
  expect(
    await screen.findByRole("group", {
      name: /^The answer may have this line more/,
    }),
  ).toBeVisible();
  expect(screen.getByText(/an answer first/)).toBeVisible();
  await userEvent.click(
    screen.getAllByRole("button", { name: /^Edit\s*5 cups salt/ })[0],
  );
  await userEvent.type(screen.getByLabelText("Ingredient"), " and pepper");
  await press("Done");
  // The one that is left is that of the original.
  expect(screen.queryByText(/an answer first/)).toBeNull();
});
