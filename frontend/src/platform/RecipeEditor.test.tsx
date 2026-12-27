import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test } from "vitest";
import type { Document, Line, Recipe } from "./api";
import { fromMenu } from "./recipePage.fixture";
import { writePrivateDraft } from "./draftStorage";
import { carbonara } from "./connections.fixture";
import { held, inTurn, openRecipes, refuse, sent, serve } from "./fakeServer";
import { App } from "./App";
import { BREAD, readBefore, readLine, setByHand } from "./reading.fixture";
import { summarized } from "./recipes.fixture";
import { tabToken } from "./signIn";

const SAVE = "PUT /recipes/r";
const READ = "POST /ingredients/interpret";
const EMPTY = { servings: null, total_minutes: null };
type Sent = { base_revision: string; document: Document };

afterEach(() => sessionStorage.clear());

const soup = (number: number, changes: Partial<Document> = {}): Recipe => ({
  id: "r",
  revision_id: "v" + number,
  number,
  document: {
    version: 1,
    title: "Soup",
    ingredients: [],
    steps: [],
    ...changes,
  },
});

/** Opens the library's only recipe in its editor. */
async function edit(first: Recipe, routes: Record<string, unknown> = {}) {
  const calls = serve({
    "GET /recipe-summaries": { recipes: [summarized(first)] },
    "GET /recipes/r": first,
    "GET /recipes/r/dependencies": {},
    [READ]: readLine,
    [SAVE]: (body: { document: Document }) => soup(9, body.document),
    ...routes,
  });
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Soup" }));
  await fromMenu("Edit recipe", user);
  return {
    user,
    servings: await screen.findByLabelText<HTMLInputElement>("Servings"),
    minutes: screen.getByLabelText<HTMLInputElement>("Total time (minutes)"),
    save: () => user.click(screen.getByRole("button", { name: "Save recipe" })),
    saves: () => sent(calls, SAVE).map(({ body }) => body as unknown as Sent),
    /** The words of each line that was read. */
    reads: () => sent(calls, READ).map(({ body }) => body.text),
    press: (name: string | RegExp) =>
      user.click(screen.getByRole("button", { name })),
    async saved() {
      await user.click(screen.getByRole("button", { name: "Save recipe" }));
      await screen.findByRole("button", { name: "More actions" });
      return (sent(calls, SAVE).slice(-1)[0].body as unknown as Sent).document;
    },
  };
}

test("sends null for a recipe without the fields", async () => {
  const { servings, minutes, save, saves } = await edit(soup(1));
  expect(servings).toHaveValue(null);
  expect(minutes).toHaveValue(null);
  await save();
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()[0].document).toMatchObject(EMPTY);
});

test("sends null for a tab draft without the fields", async () => {
  const { document } = soup(1);
  writePrivateDraft("recipe:r", "v1", tabToken(), {
    value: { document: { ...document, title: "Soup verde" }, reason: "" },
    base: { document, reason: "" },
    pending: null,
  });
  const { save, saves } = await edit(soup(1));
  expect(screen.getByLabelText("Title")).toHaveValue("Soup verde");
  await save();
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()[0].document).toMatchObject({ title: "Soup verde", ...EMPTY });
});

test("saves whole numbers, and emptying an input sends null", async () => {
  const { user, servings, minutes, save, saves } = await edit(
    soup(1, { servings: 4 }),
  );
  expect(servings).toHaveValue(4);
  await user.clear(servings);
  await user.type(minutes, "90");
  await save();
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(saves()[0].document).toMatchObject({
    servings: null,
    total_minutes: 90,
  });
});

test.each([
  ["Servings", ["0", "1001", "2.5", "-4"]],
  ["Total time (minutes)", ["0", "10081", "1.5"]],
])("%s refuses what cannot be saved", async (name, refused) => {
  const { user, save, saves } = await edit(soup(1));
  const input = screen.getByLabelText<HTMLInputElement>(name);
  for (const value of refused) {
    await user.clear(input);
    await user.type(input, value);
    await save();
    expect(input, value).toBeInvalid();
  }
  expect(saves()).toEqual([]);
  await user.clear(input);
  await user.type(input, "1");
  await save();
  await waitFor(() => expect(saves()).toHaveLength(1));
});

test("shows the latest values in a conflict and keeps the typed one", async () => {
  const first = soup(1, { servings: 4, total_minutes: 30 });
  const latest = soup(2, { servings: 8, total_minutes: 60 });
  const { user, servings, minutes, save, saves } = await edit(first, {
    "GET /recipes/r": inTurn(first, latest),
    [SAVE]: inTurn(
      refuse(409, { code: "recipe_changed", message: "Changed" }),
      latest,
    ),
  });
  await user.clear(servings);
  await user.type(servings, "6");
  await save();
  expect(
    await screen.findByRole("region", { name: "Latest saved revision" }),
  ).toHaveTextContent("Servings: 8 · Total time: 60 min");
  expect([servings.value, minutes.value]).toEqual(["6", "30"]);
  await user.click(
    screen.getByRole("button", {
      name: "Keep my draft against this revision",
    }),
  );
  // The cook changed only the servings, so the other cook's time stays.
  expect([servings.value, minutes.value]).toEqual(["6", "60"]);
  await save();
  await waitFor(() => expect(saves()).toHaveLength(2));
  expect(saves()[1].base_revision).toBe("v2");
  expect(saves()[1].document).toMatchObject({ servings: 6, total_minutes: 60 });
});

test("scrolling the page over a number leaves it alone", async () => {
  const { user, servings } = await edit(soup(1, { servings: 4 }));
  await user.click(servings);
  expect(servings).toHaveFocus();
  fireEvent.wheel(servings);
  expect(servings).not.toHaveFocus();
});

const texts = (lines: Document["steps"]) => lines.map(({ text }) => text);
/** The boxes of the ingredients or the steps, as they stand on the page. */
const boxes = (name: "Ingredient" | "Step") =>
  screen.getAllByRole<HTMLTextAreaElement>("textbox", {
    name: new RegExp(`^${name} \\d+$`),
  });
const values = (name: "Ingredient" | "Step") =>
  boxes(name).map((box) => box.value);
const retype = async (
  user: ReturnType<typeof userEvent.setup>,
  box: HTMLElement,
  text: string,
) => {
  await user.clear(box);
  await user.click(box);
  await user.paste(text);
};

test("a line that nobody was sure about", async () => {
  const line = (id: string, text: string) => ({ id, text, unresolved: true });
  const { user, save, saves } = await edit(
    soup(1, {
      ingredients: [
        line("i1", "2 cups flour"),
        line("i2", "3 cups milk"),
        line("i3", "1 egg"),
      ],
    }),
  );
  await user.click(
    screen.getByRole("button", { name: "This line is right: 2 cups flour" }),
  );
  expect(screen.getByLabelText("Ingredient 1")).toHaveFocus();
  await user.type(screen.getByLabelText("Ingredient 2"), "!");
  // The old words again, so nothing was settled.
  await user.type(screen.getByLabelText("Ingredient 3"), "s{Backspace}");
  expect(screen.getAllByText("This line is right")).toHaveLength(1);
  await save();
  await waitFor(() => expect(saves()).toHaveLength(1));
  expect(
    saves()[0].document.ingredients.map(({ unresolved }) => unresolved),
  ).toEqual([false, false, true]);
});

/** Everything that a save could change by mistake. */
const full = (): Document => ({
  ...carbonara(),
  title: "Soup",
  servings: 2,
  total_minutes: null,
  convention: "metric",
  ingredient_groups: [{ id: "g1", title: "For the sauce" }],
  instruction_groups: [],
  ingredients: [
    readBefore("spaghetti", "200 g flour"),
    { ...setByHand("yolks", " 80 g  egg ", BREAD), group: "g1" },
    // Out of date before it was opened.
    {
      ...setByHand("pepper", "2 onions\nor more", BREAD),
      interpretation: {
        ...setByHand("pepper", "1 onion", BREAD).interpretation!,
        needs_review: true,
      },
    },
    { id: "egg", text: "1 egg", unresolved: true },
  ],
  steps: carbonara().steps.map((step, i) =>
    i ? step : { ...step, optional: true },
  ),
  outputs: [{ id: "o", label: "Soup" }],
  components: [],
});

test("saves an untouched recipe exactly as it was", async () => {
  const { press, saved, reads } = await edit(soup(1, full()));
  for (const name of ["Details of 200 g flour", "Details of 80 g egg"]) {
    await press(name);
    await press(name);
  }
  expect(await saved()).toEqual(full());
  // Only the open details may ask, and these have a reading.
  expect(reads()).toEqual([]);
});

test("another amount in one line changes only that line", async () => {
  const before = full();
  before.ingredients[3] = readBefore("egg", "1 egg");
  const { user, saved, reads } = await edit(soup(1, before));
  await retype(user, boxes("Ingredient")[3], "2 eggs");
  const { ingredients, ...others } = await saved();
  expect({ ...others, ingredients: before.ingredients }).toEqual(before);
  expect(ingredients.slice(0, 3)).toEqual(before.ingredients.slice(0, 3));
  // The server reads it again, because the reading is its own.
  expect(ingredients[3]).toEqual({ ...before.ingredients[3], text: "2 eggs" });
  expect(reads()).toEqual([]);
});

test("each row becomes a line, and nothing moves before that", async () => {
  const flour = {
    ...setByHand("i1", "200 g flour", BREAD),
    group: "g1",
    unresolved: true,
  };
  const { user, saved } = await edit(
    soup(1, {
      ingredient_groups: [{ id: "g1", title: "Dough" }],
      ingredients: [flour, { id: "i2", text: "one\ntwo" }],
    }),
  );
  await user.type(boxes("Ingredient")[0], "{Enter}{Enter}1 egg");
  expect(values("Ingredient")).toEqual(["200 g flour\n\n1 egg", "one\ntwo"]);
  expect(screen.getByText(/^This is 2 lines/)).toBeVisible();
  await user.type(boxes("Ingredient")[1], "{Enter}three");
  expect(screen.getAllByText(/^This is \d lines/)).toHaveLength(1);
  const { ingredients } = await saved();
  expect(ingredients).toEqual([
    flour,
    { id: expect.stringMatching(/^temp:/), text: "1 egg", group: "g1" },
    { id: "i2", text: "one\ntwo\nthree" },
  ]);
});

test("a line keeps its text, details and focus when another one moves or goes", async () => {
  const { user, press } = await edit(soup(1));
  for (const text of ["1 egg", "2 onions", "3 cups milk"]) {
    await press("Add ingredient");
    expect(boxes("Ingredient").slice(-1)[0]).toHaveFocus();
    await user.keyboard(text);
  }
  await press("Details of 2 onions");
  await press("Details of 1 egg");
  await press("Remove: 1 egg");
  expect(values("Ingredient")).toEqual(["2 onions", "3 cups milk"]);
  expect(boxes("Ingredient")[0]).toHaveFocus();
  const open = () =>
    screen
      .getAllByRole("button", { expanded: true })
      .map((button) => button.getAttribute("aria-label"));
  expect(open()).toEqual(["Details of 2 onions"]);
  await press("Move down: 2 onions");
  expect(values("Ingredient")).toEqual(["3 cups milk", "2 onions"]);
  expect(open()).toEqual(["Details of 2 onions"]);
  // Down is gone at the end, so the focus goes to the other one.
  expect(
    screen.getByRole("button", { name: "Move up: 2 onions" }),
  ).toHaveFocus();
});

const many = Array.from({ length: 501 }, (_, i) => "salt " + i).join("\n");
type Journey = Awaited<ReturnType<typeof edit>>;
test.each<
  [string, Partial<Document>, (page: Journey) => Promise<void>, string, string]
>([
  [
    "a line without words",
    { ingredients: [{ id: "i1", text: "1 egg" }, readBefore("i2", "1 onion")] },
    ({ user }) => user.clear(boxes("Ingredient")[1]),
    "Ingredient 2 is empty. Write it or remove it.",
    "Ingredient 2",
  ],
  [
    "half an amount in closed details",
    { ingredients: [readBefore("i1", "1 onion")] },
    async ({ user, press }) => {
      await press("Details of 1 onion");
      await retype(user, screen.getByLabelText("How much"), "1/");
      await press("Details of 1 onion");
    },
    "“1 onion”: Write a number or a fraction above zero, such as 2, 0.5 or 1/2.",
    "How much",
  ],
  [
    "a food without a name",
    { ingredients: [readBefore("i1", "1 onion")] },
    async ({ user, press }) => {
      await press("Details of 1 onion");
      await user.clear(screen.getByLabelText("Food"));
      await press("Details of 1 onion");
    },
    "“1 onion”: Write the name of the food.",
    "Food",
  ],
  [
    "an output without a label, in the closed section",
    {},
    ({ press }) => press("Add output"),
    "Name what this recipe makes, or remove it.",
    "Output label",
  ],
  [
    "more than 500 ingredients",
    {},
    async ({ user, press }) => {
      await press("Paste ingredients");
      await user.paste(many);
    },
    "A recipe has at most 500 ingredients, and this one would have 501.",
    "One item per line",
  ],
  [
    "a row that is too long",
    { steps: [{ id: "s1", text: "Boil." }] },
    ({ user }) => retype(user, boxes("Step")[0], "a".repeat(4001)),
    `“${"a".repeat(40)}…” is too long. One line has at most 4,000 characters.`,
    "Step 1",
  ],
])(
  "%s is not sent, and Save says where",
  async (...[, saved, go, says, at]) => {
    const page = await edit(soup(1, saved));
    await go(page);
    await page.save();
    await waitFor(() => expect(screen.getByLabelText(at)).toHaveFocus());
    expect(screen.getByLabelText(at)).toBeInvalid();
    expect(screen.getByRole("alert")).toHaveTextContent(says);
    expect(page.saves()).toEqual([]);
  },
);

test("a new line without words is left out", async () => {
  const { press, user, saved } = await edit(soup(1));
  await press("Add step");
  await press("Add ingredient");
  await press("Add ingredient");
  await user.keyboard("1 egg");
  const { ingredients, steps } = await saved();
  expect(texts(ingredients)).toEqual(["1 egg"]);
  expect(steps).toEqual([]);
});

const details = (text: string) =>
  within(screen.getByRole("group", { name: "Details of " + text }));

test("a change in the details of a new line is in the draft at once", async () => {
  const { user, press, saved } = await edit(soup(1));
  await press("Add ingredient");
  await user.keyboard("1 onion");
  await press("Details of 1 onion");
  const line = details("1 onion");
  expect(await line.findByLabelText("Food")).toHaveValue("Onion");
  expect(line.getByText(/The app read this by itself/)).toBeVisible();
  await user.click(line.getByLabelText("Optional"));
  expect(line.getByText("Someone checked this.")).toBeVisible();
  // Enter in a field saves nothing.
  await user.type(line.getByLabelText("Unit"), "{Enter}");
  const { ingredients } = await saved();
  expect(ingredients[0].interpretation).toMatchObject({
    source_text: "1 onion",
    requirements: [
      {
        optional: true,
        choices: [{ food_id: "food:onion", amount: { value: "1" } }],
      },
    ],
  });
  expect(ingredients[0].interpretation).not.toHaveProperty("automatic");
});

test("“This is right” makes a reading the cook's, and one press takes it back", async () => {
  const before = soup(1, { ingredients: [readBefore("i1", "1 onion")] });
  const { user, press, saved } = await edit(before);
  await press("Details of 1 onion");
  await press("This is right");
  await user.type(screen.getByLabelText("Preparation, comma separated"), "a");
  await press("Put back as saved");
  expect(
    screen.queryByRole("button", { name: "Put back as saved" }),
  ).toBeNull();
  await press("This is right");
  const { automatic: _mark, ...reading } =
    before.document.ingredients[0].interpretation!;
  expect((await saved()).ingredients[0].interpretation).toEqual(reading);
});

test("open details follow the words, and a reply to earlier ones changes nothing", async () => {
  const first = held();
  const { user, press } = await edit(soup(1), {
    [READ]: inTurn(first.route, refuse(503, "The reader is away"), readLine),
  });
  await press("Add ingredient");
  await user.keyboard("1 onion");
  await press("Details of 1 onion");
  await screen.findByText("Reading this line…");
  // The first question is out before the words change.
  await new Promise((go) => setTimeout(go));
  await retype(user, boxes("Ingredient")[0], "2 eggs");
  await first.answer(readLine({ text: "1 onion", match: true }));
  expect(screen.queryByLabelText("Food")).toBeNull();
  expect(
    await screen.findByText(/could not be read.*The reader is away/),
  ).toBeVisible();
  await user.type(boxes("Ingredient")[0], "{Backspace}");
  await press("Details of 2 egg");
  await press("Details of 2 egg");
  expect(await screen.findByLabelText("Food")).toHaveValue("Egg");
  await user.type(boxes("Ingredient")[0], "s");
  await waitFor(() =>
    expect(screen.queryByText("Reading the new words…")).toBeNull(),
  );
  expect(screen.getByLabelText("How much")).toHaveValue("2");
});

test("values set by hand stay with their words, and the page names what goes", async () => {
  const cup = { equivalents: [{ amount: amount("120", "g") }] };
  const { user, saved } = await edit(
    soup(1, {
      ingredients: [
        setByHand("i1", "200 g flour", BREAD),
        setByHand("i2", "1 cup flour", cup),
        setByHand("i3", "1 cup milk", { ...BREAD, ...cup }),
      ],
    }),
  );
  const [first, second, third] = boxes("Ingredient");
  await retype(user, first, "250 g flour");
  await retype(user, second, "2 cups flour");
  await retype(user, third, "1 cup rice");
  const { ingredients } = await saved();
  expect(ingredients[0].interpretation).toMatchObject({
    source_text: "250 g flour",
    needs_review: false,
    requirements: [
      { choices: [{ ...BREAD, id: "i1-c0", amount: { value: "250" } }] },
    ],
  });
  // Nothing by hand is left in the others, so the server reads them.
  expect(ingredients.slice(1).map((line) => line.interpretation)).toEqual([
    null,
    null,
  ]);
  const message = await screen.findByText(/^Recipe saved/);
  expect(message).toHaveTextContent("“2 cups flour”: 120 g went");
  expect(message).toHaveTextContent("“1 cup rice”: Bread flour, 120 g went");
});
const amount = (value: string, unit: string) => ({
  ...{ kind: "measured" as const, value, unit, min: null, max: null },
  approximate: false,
});

test("what cannot be matched is not guessed, and what went stays named after a refusal", async () => {
  const milk = setByHand("i1", "1 cup milk", {});
  milk.interpretation!.requirements[0].choices.push({
    ...milk.interpretation!.requirements[0].choices[0],
    id: "whole",
    food: "Whole milk",
    food_id: "food:whole-milk",
  });
  const flour = setByHand("i2", "200 g flour", BREAD);
  const { user, save, saved } = await edit(
    soup(1, { ingredients: [milk, flour, readBefore("i3", "1 egg")] }),
    {
      [SAVE]: inTurn(
        refuse(422, "Something else is wrong"),
        (body: { document: Document }) => soup(9, body.document),
      ),
    },
  );
  await retype(user, boxes("Ingredient")[0], "2 cups milk");
  // The same words as a line whose food someone chose, so none is guessed.
  await retype(user, boxes("Ingredient")[2], "200 g flour");
  await save();
  const [first, , third] = screen.getAllByRole("listitem");
  expect(
    await within(first).findByText(/does not count until someone checks it/),
  ).toBeVisible();
  expect(within(third).getByText(/gets no food by itself/)).toBeVisible();
  const { ingredients } = await saved();
  expect(ingredients).toEqual([
    {
      id: "i1",
      text: "2 cups milk",
      interpretation: milk.interpretation,
    },
    flour,
    { ...readBefore("i3", "1 egg"), text: "200 g flour" },
  ]);
});

/** Lines A to D, of which the diagram uses B as an input, C as a total and the only step. */
const abcd = (): Document => ({
  ...{ version: 1, title: "Soup", servings: null, total_minutes: null },
  ...{ convention: null, instruction_groups: [], outputs: [], components: [] },
  ingredient_groups: [{ id: "g", title: "Late" }],
  ingredients: ["a", "b", "c", "d"].map((id) => ({
    ...readBefore(id, "1 cup " + id),
    ...(id === "c" ? { group: "g" } : {}),
  })),
  steps: [{ id: "s", text: "Mix." }],
  engineering: {
    complete: true,
    totals: [{ ingredient_id: "c", quantity: "1", unit: "cup" }],
    actions: [
      {
        ...{ id: "x", step_id: "s", label: "Mix", prerequisites: [] },
        inputs: [{ source: "ingredient", source_id: "b" }],
        outputs: [],
      },
    ],
  },
});
const undo = async (
  user: ReturnType<typeof userEvent.setup>,
  message: string,
) => {
  const words = await screen.findByText(message);
  await user.click(
    within(words.parentElement!).getByRole("button", { name: "Undo" }),
  );
};
const UNFINISHED = ". The diagram used it and is unfinished now.";

test.each([
  ["b", "c"],
  ["c", "b"],
])("Undo of %s and then the other gives the recipe back", async (...order) => {
  const { user, press, saved } = await edit(soup(1, abcd()));
  await press("Details of 1 cup b");
  await press("Remove: 1 cup b");
  await press("Details of 1 cup c");
  // Its section has no other line, and goes when one is renamed.
  await press("Remove: 1 cup c");
  await press("Details of 1 cup a");
  const section = details("1 cup a").getByLabelText("Section (optional)");
  await user.type(section, "x");
  await user.clear(section);
  expect(values("Ingredient")).toEqual(["1 cup a", "1 cup d"]);
  const said = {
    b: "Removed: 1 cup b" + UNFINISHED,
    c: "Removed: 1 cup c. The diagram used it.",
  };
  for (const id of order as Array<"b" | "c">) {
    await undo(user, said[id]);
    expect(
      boxes("Ingredient").find((box) => box.value === "1 cup " + id),
    ).toHaveFocus();
  }
  expect(await saved()).toEqual({
    ...abcd(),
    ingredients: abcd().ingredients.map((line) =>
      line.id === "a" ? { ...line, group: null } : line,
    ),
  });
});

test("a removed step leaves the diagram unfinished, also after another change to it", async () => {
  const { user, press, saved } = await edit(soup(1, abcd()));
  await press("Details of Mix.");
  await press("Remove: Mix.");
  await user.click(screen.getByLabelText("Optional action"));
  await undo(user, "Removed: Mix." + UNFINISHED);
  const { engineering, steps } = await saved();
  expect(steps).toEqual(abcd().steps);
  expect(engineering).toMatchObject({
    complete: false,
    actions: [{ optional: true }],
  });
});

test("an offer of Undo ends with a save, and undoes a removal while one is on its way", async () => {
  const save = held();
  const { user, press } = await edit(
    soup(1, {
      ingredients: [readBefore("i1", "1 egg"), readBefore("i2", "1 onion")],
    }),
    { [SAVE]: save.route },
  );
  await press("Details of 1 egg");
  await press("Remove: 1 egg");
  await press("Save recipe");
  await undo(user, "Removed: 1 egg");
  await press("Details of 1 onion");
  await press("Remove: 1 onion");
  await save.answer((body: { document: Document }) => soup(2, body.document));
  await waitFor(() => expect(values("Ingredient")).toEqual(["1 egg"]));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  await press("Save recipe");
  await save.answer((body: { document: Document }) => {
    expect(texts(body.document.ingredients)).toEqual(["1 egg"]);
    return soup(3, body.document);
  });
  await screen.findByRole("button", { name: "More actions" });
});

test.each([
  [{}, false],
  [{ outputs: [{ id: "o", label: "Soup" }] }, true],
])("linked recipes and what it makes %#", async (changes, open) => {
  await edit(soup(1, changes));
  const section = screen.getByText("Outputs and linked recipes");
  expect(section.closest("details")!.open).toBe(open);
});

test("nobody can call a reading right before the new words are read", async () => {
  const { user, press, saved } = await edit(
    soup(1, { ingredients: [readBefore("i1", "200 g flour")] }),
    { [READ]: refuse(503, "The reader is away") },
  );
  await press("Details of 200 g flour");
  expect(screen.getByRole("button", { name: "This is right" })).toBeVisible();
  await retype(user, boxes("Ingredient")[0], "250 g flour");
  expect(screen.queryByRole("button", { name: "This is right" })).toBeNull();
  await screen.findByText(/could not be read/);
  expect(screen.queryByRole("button", { name: "This is right" })).toBeNull();
  // The server reads it.
  expect((await saved()).ingredients[0].interpretation).toMatchObject({
    automatic: true,
    source_text: "200 g flour",
  });
});

test("a value that went is still named after another change in the details", async () => {
  const [{ amount }] = readLine({ text: "120 g flour" }).requirements[0]
    .choices;
  const line = setByHand("i1", "1 cup flour", {
    equivalents: [{ amount }] as never,
  });
  const { user, press, saved } = await edit(soup(1, { ingredients: [line] }));
  await retype(user, boxes("Ingredient")[0], "2 cups flour");
  await press("Details of 2 cups flour");
  await screen.findByText(/120 g went/);
  await user.click(screen.getByLabelText("Optional"));
  expect(screen.getByText(/120 g went/)).toBeVisible();
  expect((await saved()).ingredients[0].interpretation).toMatchObject({
    requirements: [{ optional: true }],
  });
  expect(await screen.findByText(/^Recipe saved\..*120 g went/)).toBeVisible();
});

test("a corrected reading that never fitted its words goes with the next change, and is named", async () => {
  // An older app changed the words after someone read them.
  const line = { ...setByHand("i1", "1 egg", {}), text: "2 eggs" };
  const { user, press, saved } = await edit(soup(1, { ingredients: [line] }));
  await press("Details of 2 eggs");
  await retype(user, screen.getByLabelText("How much"), "5");
  await saved();
  await fromMenu("Edit recipe", user);
  await retype(user, boxes("Ingredient")[0], "2 eggs, beaten");
  const { interpretation } = (await saved()).ingredients[0];
  expect(interpretation).toBeNull();
  expect(
    await screen.findByText(/^Recipe saved\..*“2 eggs, beaten”: 5 went/),
  ).toBeVisible();
});

test("a wrong amount in the diagram's tools stops the save, but not one of the promotion", async () => {
  const { user, press, save, saves } = await edit(
    soup(1, {
      ...carbonara(),
      title: "Soup",
      instruction_groups: [{ id: "g", title: "Start" }],
    }),
  );
  await press("Promote a group");
  await user.type(screen.getByLabelText("Promoted yield amount"), "x{Enter}");
  expect(saves()).toHaveLength(0);
  const amount = screen.getAllByLabelText("active minutes")[0];
  await user.type(amount, "x");
  await save();
  expect(amount).toBeInvalid();
  expect(saves()).toHaveLength(0);
  await user.clear(amount);
  await save();
  await waitFor(() => expect(saves()).toHaveLength(1));
});

test("no field can change between the new words and their reading", async () => {
  const late = held();
  const { user, press, saved, reads } = await edit(
    soup(1, { ingredients: [readBefore("i1", "1 onion")] }),
    {
      [READ]: inTurn(late.route, refuse(503, "The reader is away"), readLine),
    },
  );
  await press("Details of 1 onion");
  await retype(user, boxes("Ingredient")[0], "2 onions");
  await screen.findByText("Reading the new words…");
  // Longer than the page waits before it asks.
  await waitFor(() => expect(reads()).toEqual(["2 onions"]));
  const fields = () =>
    ["Food", "How much", "Optional"].map((label) =>
      screen.getByLabelText(label),
    );
  fields().forEach((field) => expect(field).toBeDisabled());
  await late.answer(readLine);
  fields().forEach((field) => expect(field).toBeEnabled());
  // Neither while they could not be read.
  await user.type(boxes("Ingredient")[0], "!");
  await screen.findByText(/cannot be changed yet. The reader is away/);
  fields().forEach((field) => expect(field).toBeDisabled());
  await press("Try again");
  await waitFor(() => expect(fields()[1]).toBeEnabled());
  await retype(user, fields()[1], "3");
  expect((await saved()).ingredients[0].interpretation).toMatchObject({
    source_text: "2 onions!",
    requirements: [{ choices: [{ amount: { value: "3" } }] }],
  });
});

/** A line whose reading was set by hand from other words, before it was opened. */
const outdated = (id: string, words: string, text: string): Line => {
  const line = setByHand(id, words, {});
  return {
    ...line,
    text,
    interpretation: { ...line.interpretation!, needs_review: true },
  };
};

test("a correction of a reading that does not fit stays, and counts once it is called right", async () => {
  const { user, press, saved, save, reads } = await edit(
    soup(1, {
      ingredients: [
        outdated("i1", "1 egg", "2 eggs"),
        outdated("i2", "200 g flour", "200 g rye flour"),
      ],
    }),
    {
      [SAVE]: inTurn(refuse(503, "Later"), (body: { document: Document }) =>
        soup(9, body.document),
      ),
    },
  );
  await press("Details of 2 eggs");
  const eggs = details("2 eggs");
  await retype(user, eggs.getByLabelText("How much"), "5");
  await press("Details of 200 g rye flour");
  const rye = details("200 g rye flour");
  await retype(user, rye.getByLabelText("Food"), "Dark rye");
  // Longer than the page waits before it reads a line.
  await new Promise((go) => setTimeout(go, 400));
  expect(eggs.getByLabelText("How much")).toHaveValue("5");
  expect(eggs.getByText(/does not fit the words of the line/)).toBeVisible();
  await user.click(rye.getByRole("button", { name: "This is right" }));
  expect(rye.getByText("Someone checked this.")).toBeVisible();
  await save();
  await screen.findByText(/Later/);
  const { ingredients } = await saved();
  expect(reads()).toEqual([]);
  expect(ingredients[0].interpretation).toMatchObject({
    source_text: "1 egg",
    needs_review: true,
    requirements: [{ choices: [{ amount: { value: "5" } }] }],
  });
  expect(ingredients[1].interpretation).toMatchObject({
    source_text: "200 g rye flour",
    needs_review: false,
    requirements: [
      { choices: [{ food: "Dark rye", amount: { value: "200" } }] },
    ],
  });
  const message = await screen.findByText(/^Recipe saved/);
  expect(message).toHaveTextContent(
    "“2 eggs” does not count until someone presses “This is right” in its details.",
  );
  expect(message).not.toHaveTextContent("went");
});

test("an offer of Undo ends when the page is left", async () => {
  const { press } = await edit(
    soup(1, { ingredients: [readBefore("i1", "1 egg")] }),
  );
  await press("Details of 1 egg");
  await press("Remove: 1 egg");
  expect(await screen.findByRole("button", { name: "Undo" })).toBeVisible();
  await press("Cancel");
  await screen.findByRole("button", { name: "More actions" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(),
  );
});

test.each([
  ["corrected", "raw"],
  ["untouched", ""],
])("a reading fits again once its old words are back · %s", async (_, raw) => {
  const { user, press, saved } = await edit(
    soup(1, { ingredients: [outdated("i1", "1 egg", "2 eggs")] }),
  );
  await press("Details of 2 eggs");
  if (raw)
    await user.type(screen.getByLabelText("Preparation, comma separated"), raw);
  await retype(user, boxes("Ingredient")[0], "1 egg");
  expect(await screen.findByText("Someone checked this.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "This is right" })).toBeNull();
  expect(screen.queryByText(/counts for nothing/)).toBeNull();
  await saved();
  await screen.findByRole("button", { name: "More actions" });
  expect(screen.queryByText(/does not count/)).toBeNull();
});

test("a diagram that someone leaves unfinished stays so after Undo of another line", async () => {
  const { user, press, saved } = await edit(soup(1, abcd()));
  await press("Details of 1 cup b");
  await press("Remove: 1 cup b");
  await undo(user, "Removed: 1 cup b" + UNFINISHED);
  await user.click(screen.getByLabelText("Complete graph"));
  await press("Details of 1 cup a");
  await press("Remove: 1 cup a");
  await undo(user, "Removed: 1 cup a");
  expect((await saved()).engineering).toEqual({
    ...abcd().engineering,
    complete: false,
  });
});
