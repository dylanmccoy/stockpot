import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { App } from "./App";
import { carbonara } from "./connections.fixture";
import type { Document, Line } from "./api";
import type { Choice } from "./IngredientReview";
import { held, inTurn, lost, refuse, sent, serve, signOut } from "./fakeServer";
import { RecipeProse } from "./RecipeProse";
import { BREAD, readBefore, readLine, setByHand } from "./reading.fixture";

const PATH = "/recipes/soup";
const SAVE = "Save recipe";
const UNFINISHED = "Save with an unfinished diagram";
const unfit = refuse(422, {
  code: "diagram_does_not_fit",
  message: "The diagram does not fit",
});
const wrong = refuse(422, "Something else is wrong");
const stale = refuse(409, {
  code: "recipe_changed",
  message: "The recipe changed",
  current_revision: "soup2",
});
const soup = {
  id: "soup",
  revision_id: "soup1",
  number: 1,
  document: { ...carbonara(), title: "Soup" },
};
const saved = ({ document }: Record<string, unknown>) => ({
  ...soup,
  revision_id: "soup2",
  number: 2,
  document,
});

type Path = {
  put: unknown[];
  reason?: string;
  get?: unknown;
  /** The buttons that are pressed. */
  press: string[];
  /** Whether the diagram is finished, in each save that is sent. The last one closes the editor. */
  finished: boolean[];
};
const PATHS: Record<string, Path> = {
  "saved unfinished": {
    put: [unfit, saved],
    press: [SAVE, UNFINISHED],
    finished: [true, false],
  },
  "a lost reply with a reason, then saved": {
    reason: "Less salt",
    put: [unfit, lost, saved],
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, false],
  },
  "a lost reply, then refused": {
    put: [unfit, lost, wrong, wrong, saved],
    press: [SAVE, UNFINISHED, SAVE, SAVE],
    finished: [true, false, false, true, true],
  },
  "refused for another reason": {
    put: [unfit, wrong, saved],
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, true],
  },
  "a lost reply, then saved": {
    put: [unfit, lost, saved],
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, false],
  },
  "someone else saved, and that cannot load": {
    put: [unfit, stale, saved],
    get: inTurn(soup, lost),
    press: [SAVE, UNFINISHED, SAVE],
    finished: [true, false, true],
  },
};

test.each(Object.keys(PATHS))("an unfinished diagram · %s", async (name) => {
  const { put, reason, get = soup, press, finished } = PATHS[name];
  window.history.replaceState(null, "", PATH + "/edit");
  const calls = serve({
    "GET /recipe-summaries": { recipes: [] },
    ["GET " + PATH]: get,
    ["PUT " + PATH]: inTurn(...put),
    "GET /preferences/interface": { version: 1, mode: "chef" },
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
  });
  render(<App />);
  fireEvent.change(await screen.findByLabelText("Title"), {
    target: { value: "Onion soup" },
  });
  if (reason)
    fireEvent.change(screen.getByLabelText(/^Revision reason/), {
      target: { value: reason },
    });
  for (const step of press) {
    await userEvent.click(await screen.findByRole("button", { name: step }));
    await act(async () => {});
  }
  expect(
    sent(calls, "PUT " + PATH).map(
      ({ body }) =>
        (body.document as typeof soup.document).engineering!.complete,
    ),
  ).toEqual(finished);
  expect(window.location.pathname).toBe(PATH);
});

test("someone else saved, and that cannot load · it says that the recipe changed", async () => {
  window.history.replaceState(null, "", PATH + "/edit");
  serve({
    "GET /recipe-summaries": { recipes: [] },
    ["GET " + PATH]: inTurn(soup, lost),
    ["PUT " + PATH]: stale,
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
  });
  render(<App />);
  fireEvent.change(await screen.findByLabelText("Title"), {
    target: { value: "Onion soup" },
  });
  await userEvent.click(screen.getByRole("button", { name: SAVE }));
  expect(await screen.findByText("The recipe changed")).toBeVisible();
});

const READ = "POST /ingredients/interpret";
const NEW = "POST /recipes";
type Write = {
  operation_id: string;
  base_revision: string;
  document: Document;
};

/** The editor of a soup with these ingredients, or of a new recipe. */
async function editor(
  ingredients: Document["ingredients"] | null,
  routes: Record<string, unknown> = {},
) {
  const document: Document = {
    ...{ version: 1, title: "Soup", servings: null, total_minutes: null },
    ingredients: ingredients ?? [],
    steps: [],
  };
  const old = { id: "soup", revision_id: "soup1", number: 1, document };
  const at = ingredients ? PATH + "/edit" : "/recipes/new";
  window.history.replaceState(null, "", at);
  const calls = serve({
    "GET /recipe-summaries": { recipes: [] },
    ["GET " + PATH]: old,
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    "GET /preferences/interface": { version: 1, mode: "chef" },
    [READ]: readLine,
    [NEW]: saved,
    ["PUT " + PATH]: saved,
    ...routes,
  });
  render(<App />);
  await screen.findByLabelText("Title");
  const user = userEvent.setup();
  const press = (name: string) =>
    user.click(screen.getByRole("button", { name }));
  return {
    user,
    calls,
    old,
    press,
    retype: async (label: string, text: string) => {
      const box = screen.getByLabelText(label);
      await user.clear(box);
      await user.click(box);
      await user.paste(text);
    },
    paste: async (text: string) => {
      await press("Paste ingredients");
      await user.paste(text);
    },
    writes: () =>
      calls
        .filter(
          ({ method, path }) => method !== "GET" && !/interpret/.test(path),
        )
        .map(({ body }) => body as unknown as Write),
    reads: () => sent(calls, READ).map(({ body }) => body.text),
    /** The app starts again at the address of the editor, with this tab's copy. */
    reload: async () => {
      cleanup();
      window.history.replaceState(null, "", at);
      render(<App />);
      await screen.findByLabelText("Title");
    },
  };
}
const ingredientsOf = ({ document }: Write) =>
  document.ingredients.map(({ text }) => text);
const BOX = "One item per line";
const KEEP = "Keep my draft against this revision";

test("pasted text stays after another page, a reload and a conflict, and signing out clears it", async () => {
  const other = {
    ...soup,
    revision_id: "soup2",
    number: 2,
    document: { ...soup.document, engineering: null, title: "Their soup" },
  };
  const page = await editor([{ id: "i1", text: "1 egg" }], {
    ["PUT " + PATH]: stale,
  });
  await page.paste("Salt\nPepper");
  await page.press("Details of 1 egg");
  await page.user.click(await screen.findByLabelText("Optional"));
  fireEvent.click(screen.getByText("More about this recipe"));
  await page.user.type(screen.getByLabelText(/^Revision reason/), "Less salt");
  await page.reload();
  expect(screen.getByLabelText(BOX)).toHaveValue("Salt\nPepper");
  // Another person saved meanwhile.
  serve({
    "GET /recipe-summaries": { recipes: [] },
    ["GET " + PATH]: other,
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    [READ]: readLine,
    ["PUT " + PATH]: stale,
  });
  await page.press("Save recipe");
  expect(
    await screen.findByRole("region", { name: "Latest saved revision" }),
  ).toHaveTextContent("Their soup");
  expect(screen.getByRole("button", { name: SAVE })).toBeDisabled();
  expect(screen.getByText(/^First choose below/)).toBeVisible();
  await page.press(KEEP);
  const values = () =>
    screen
      .getAllByRole<HTMLTextAreaElement>("textbox", { name: /^Ingredient \d/ })
      .map((box) => box.value);
  // The rows were made into lines for the save that was refused.
  expect(values()).toEqual(["1 egg", "Salt", "Pepper"]);
  expect(screen.getByLabelText(/^Revision reason/)).toHaveValue("Less salt");
  await page.paste("Private lemon");
  expect(JSON.stringify({ ...sessionStorage })).toContain("Private lemon");
  serve({ "POST /logout": {} });
  await signOut(page.user);
  await screen.findByLabelText("Username");
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("Private lemon");
});

test("a lost reply sends the same lines again, also after a reload", async () => {
  const page = await editor(null, { [NEW]: inTurn(lost, saved) });
  await page.user.type(screen.getByLabelText("Title"), "Soup");
  await page.paste("Salt\n\nPepper");
  await page.press(SAVE);
  await screen.findByRole("alert");
  cleanup();
  render(<App />);
  // A new recipe asks by itself what became of its last save.
  await waitFor(() => expect(page.writes()).toHaveLength(2));
  const [first, again] = page.writes();
  expect(again).toEqual(first);
  expect(ingredientsOf(first)).toEqual(["Salt", "Pepper"]);
  await screen.findByRole("heading", { name: "Soup" });
});

test("what is typed after a lost reply that is then refused is made complete too", async () => {
  const flour = setByHand("i1", "200 g flour", BREAD);
  const page = await editor([flour], {
    ["PUT " + PATH]: inTurn(lost, wrong, saved),
  });
  await page.retype("Ingredient 1", "250 g flour");
  await page.press(SAVE);
  await screen.findByRole("alert");
  const reads = page.reads().length;
  await page.retype("Ingredient 1", "300 g flour\nSalt");
  await page.paste("Pepper");
  await page.press(SAVE);
  await waitFor(() => expect(window.location.pathname).toBe(PATH));
  const [first, again, last] = page.writes();
  expect(again).toEqual(first);
  expect(last.operation_id).not.toBe(first.operation_id);
  expect(ingredientsOf(first)).toEqual(["250 g flour"]);
  expect(ingredientsOf(last)).toEqual(["300 g flour", "Salt", "Pepper"]);
  expect(last.document.ingredients[0].interpretation).toMatchObject({
    source_text: "300 g flour",
    requirements: [{ choices: [{ ...BREAD, amount: { value: "300" } }] }],
  });
  expect(page.reads().length).toBeGreaterThan(reads);
});

test.each([
  ["offline", lost],
  ["refused", refuse(503, "The reader is away")],
])("nothing is sent when a line cannot be read · %s", async (_, answer) => {
  const flour = setByHand("i1", "200 g flour", BREAD);
  const page = await editor([flour], {
    [READ]: inTurn(answer, answer, readLine),
  });
  await page.retype("Ingredient 1", "250 g flour");
  await page.paste("Salt");
  await page.press(SAVE);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Nothing was saved, because “250 g flour” could not be read. Save again to retry.",
  );
  expect(page.writes()).toEqual([]);
  expect(screen.getByLabelText("Ingredient 1")).toHaveValue("250 g flour");
  expect(screen.getByLabelText("Ingredient 2")).toHaveValue("Salt");
  await page.press(SAVE);
  await waitFor(() => expect(window.location.pathname).toBe(PATH));
  expect(page.writes().map(ingredientsOf)).toEqual([["250 g flour", "Salt"]]);
});

test("what is typed while lines are read or a save is on its way stays open and is saved next", async () => {
  const reads = held();
  const save = held();
  const flour = setByHand("i1", "200 g flour", BREAD);
  const page = await editor([flour], {
    [READ]: inTurn(reads.route, reads.route, readLine),
    ["PUT " + PATH]: inTurn(save.route, saved),
  });
  await page.retype("Ingredient 1", "250 g flour");
  await page.paste("Salt");
  await page.press(SAVE);
  // The lines are being read, and the cook goes on.
  expect(screen.queryByLabelText(BOX)).toBeNull();
  await page.press("Add ingredient");
  await page.user.keyboard("1 e");
  await page.retype("Ingredient 1", "300 g flour");
  await reads.answer(readLine);
  await waitFor(() => expect(page.writes()).toHaveLength(1));
  expect(page.writes().map(ingredientsOf)).toEqual([["250 g flour", "Salt"]]);
  await page.user.type(screen.getByLabelText("Ingredient 3"), "gg");
  await save.answer(({ document }: Record<string, unknown>) => ({
    ...soup,
    revision_id: "soup2",
    number: 2,
    document: {
      ...(document as Document),
      ingredients: (document as Document).ingredients.map((line, i) => ({
        ...line,
        id: "stored" + i,
      })),
    },
  }));
  expect(
    await screen.findByText(
      "Recipe saved. What you typed since is not saved yet.",
    ),
  ).toBeVisible();
  await page.press(SAVE);
  await waitFor(() => expect(page.writes()).toHaveLength(2));
  const [, second] = page.writes();
  expect(second.base_revision).toBe("soup2");
  expect(second.document.ingredients).toMatchObject([
    {
      id: "stored0",
      text: "300 g flour",
      interpretation: {
        source_text: "300 g flour",
        requirements: [{ choices: [{ ...BREAD, amount: { value: "300" } }] }],
      },
    },
    { id: "stored1", text: "Salt" },
    { id: expect.stringMatching(/^temp:/), text: "1 egg" },
  ]);
});

const RYE = { food: "Rye flour", food_id: "food:rye" };
test.each<[string, Partial<Choice>, Partial<Choice> | null, object]>([
  ["the food that someone else set by hand", BREAD, null, BREAD],
  // I never touched the food, although a save had put it together with my amount.
  ["another food than the one we started from", RYE, BREAD, RYE],
])("my amount keeps %s", async (_, food, started, holds) => {
  const mine = started
    ? setByHand("i1", "200 g flour", started)
    : readBefore("i1", "200 g flour");
  const theirs = {
    ...soup,
    revision_id: "soup2",
    number: 2,
    document: {
      ...soup.document,
      engineering: null,
      steps: [],
      ingredients: [setByHand("i1", "250 g flour", food)],
    },
  };
  const page = await editor([mine], {
    ["PUT " + PATH]: inTurn(stale, saved),
  });
  await page.retype("Ingredient 1", "300 g flour");
  const { old } = page;
  const calls = serve({
    "GET /recipe-summaries": { recipes: [] },
    "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    ["GET " + PATH]: theirs,
    [READ]: readLine,
    ["PUT " + PATH]: inTurn(stale, saved),
  });
  await page.press(SAVE);
  await screen.findByRole("region", { name: "Latest saved revision" });
  await page.press(KEEP);
  await page.press(SAVE);
  await waitFor(() => expect(sent(calls, "PUT " + PATH)).toHaveLength(2));
  const last = sent(calls, "PUT " + PATH)[1].body as unknown as Write;
  expect(last.base_revision).toBe("soup2");
  expect(old.revision_id).toBe("soup1");
  expect(last.document.ingredients[0]).toMatchObject({
    text: "300 g flour",
    interpretation: {
      source_text: "300 g flour",
      requirements: [
        { choices: [{ ...holds, amount: { value: "300", unit: "g" } }] },
      ],
    },
  });
});

test.each<[string, Line]>([
  ["the app", readBefore("i1", "1 cup rice")],
  ["a person", setByHand("i1", "1 cup rice", RYE)],
])(
  "a food set by hand stays on a line I kept, when theirs has other words read by %s",
  async (_, line) => {
    const flour = setByHand("i1", "200 g flour", BREAD);
    const page = await editor([flour]);
    await page.retype("Title", "My soup");
    const calls = serve({
      "GET /recipe-summaries": { recipes: [] },
      "GET /preferences/recipe-view": { version: 0, format: "traditional" },
      ["GET " + PATH]: {
        ...soup,
        revision_id: "soup2",
        number: 2,
        document: {
          ...soup.document,
          engineering: null,
          steps: [],
          ingredients: [line],
        },
      },
      [READ]: readLine,
      ["PUT " + PATH]: inTurn(stale, saved),
    });
    await page.press(SAVE);
    await screen.findByRole("region", { name: "Latest saved revision" });
    await page.press(KEEP);
    await page.press(SAVE);
    await waitFor(() => expect(sent(calls, "PUT " + PATH)).toHaveLength(2));
    const last = sent(calls, "PUT " + PATH)[1].body as unknown as Write;
    expect(last.document.ingredients[0]).toMatchObject({
      text: "200 g flour",
      interpretation: {
        source_text: "200 g flour",
        requirements: [{ choices: [{ ...BREAD, amount: { value: "200" } }] }],
      },
    });
  },
);

test("the saved recipe takes the place of my draft on request", async () => {
  const page = await editor([{ id: "i1", text: "1 egg" }], {
    ["PUT " + PATH]: inTurn(stale, saved),
  });
  await page.retype("Ingredient 1", "2 eggs");
  await page.press(SAVE);
  await page.user.click(
    await screen.findByRole("button", { name: "Use the saved recipe" }),
  );
  expect(screen.getByLabelText("Ingredient 1")).toHaveValue("1 egg");
  expect(screen.getByRole("button", { name: SAVE })).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("2 eggs");
});

test("a reason that is too long is named, also in a draft from an earlier visit", async () => {
  const page = await editor([{ id: "i1", text: "1 egg" }]);
  const reason = () => screen.getByLabelText(/^Revision reason/);
  expect(reason()).toHaveAttribute("maxlength", "500");
  // Before the box had a limit it took more, and this tab kept that.
  fireEvent.change(reason(), { target: { value: "x".repeat(501) } });
  await page.reload();
  expect(reason()).toHaveValue("x".repeat(501));
  await page.press(SAVE);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The revision reason has at most 500 characters, and this one has 501.",
  );
  expect(reason()).toHaveFocus();
  expect(reason()).toBeInvalid();
  expect(reason()).toBeVisible();
  expect(page.writes()).toEqual([]);
  fireEvent.change(reason(), { target: { value: "x".repeat(500) } });
  await page.press(SAVE);
  await waitFor(() => expect(page.writes()).toHaveLength(1));
  expect(page.writes()[0]).toMatchObject({ reason: "x".repeat(500) });
});

const USE = {
  ...{ id: "use1", label: "Sauce", recipe_id: "x", revision_id: "x1" },
  ...{ output_id: "o1", amount: "1", unit: "g" },
};
test.each<[string, Partial<Document>, string]>([
  ["diagram", { engineering: carbonara().engineering }, "The saved diagram"],
  ["output", { outputs: [{ id: "o9", label: "Stock" }] }, "“Stock”"],
  ["linked recipe", { components: [USE] }, "“Sauce”"],
])(
  "a draft that changed only the title keeps the %s that someone else saved",
  async (_, theirs, named) => {
    window.history.replaceState(null, "", PATH + "/edit");
    const document = { ...soup.document, engineering: null };
    const first = { ...soup, document };
    const second = {
      ...soup,
      ...{ revision_id: "soup2", number: 2 },
      document: { ...document, ...theirs },
    };
    const calls = serve({
      "GET /recipe-summaries": { recipes: [] },
      ["GET " + PATH]: inTurn(first, second),
      ["PUT " + PATH]: inTurn(stale, saved),
      "POST /components/review": { links: [] },
      "GET /preferences/interface": { version: 1, mode: "chef" },
      "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    });
    render(<App />);
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Onion soup" },
    });
    await userEvent.click(screen.getByRole("button", { name: SAVE }));
    // It says so before the press.
    expect(
      await screen.findByRole("list", { name: "If you keep your draft" }),
    ).toHaveTextContent(named);
    await userEvent.click(screen.getByRole("button", { name: KEEP }));
    await userEvent.click(screen.getByRole("button", { name: SAVE }));
    await waitFor(() => expect(sent(calls, "PUT " + PATH)).toHaveLength(2));
    const { body } = sent(calls, "PUT " + PATH)[1];
    expect(body).toMatchObject({
      base_revision: "soup2",
      document: { title: "Onion soup", ...theirs },
    });
  },
);

test.each<[string, Partial<Document>]>([
  ["Remove output", { outputs: [{ id: "o9", label: "Stock" }] }],
  ["Remove link", { components: [USE] }],
])(
  "%s on the last one saves an empty list, and names every field",
  async (remove, entries) => {
    window.history.replaceState(null, "", PATH + "/edit");
    // Saved before a recipe had most of its fields.
    const document = { version: 1, title: "Soup", ingredients: [], steps: [] };
    const calls = serve({
      "GET /recipe-summaries": { recipes: [] },
      ["GET " + PATH]: { ...soup, document: { ...document, ...entries } },
      ["PUT " + PATH]: saved,
      "POST /components/review": { links: [] },
      ["GET " + PATH + "/parents"]: { parents: [] },
      "GET /preferences/interface": { version: 1, mode: "chef" },
      "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: remove }));
    await userEvent.click(screen.getByRole("button", { name: SAVE }));
    await waitFor(() => expect(sent(calls, "PUT " + PATH)).toHaveLength(1));
    expect(sent(calls, "PUT " + PATH)[0].body.document).toEqual({
      ...document,
      ...{ servings: null, total_minutes: null, convention: null },
      ...{ ingredient_groups: [], instruction_groups: [], engineering: null },
      ...{ outputs: [], components: [] },
    });
  },
);

test.each([
  ["with an empty list", { outputs: [] }],
  ["before it could have outputs", {}],
])(
  "an output added and removed again is no change · saved %s",
  async (_, had) => {
    const page = await editor([], {
      ["GET " + PATH]: {
        ...soup,
        document: {
          version: 1,
          title: "Soup",
          ingredients: [],
          steps: [],
          ...had,
        },
      },
    });
    const kept = () =>
      Object.keys(sessionStorage).filter((key) =>
        key.includes("private-draft"),
      );
    await page.user.click(screen.getByText("Outputs and linked recipes"));
    await page.press("Add output");
    expect(kept()).toHaveLength(1);
    await page.press("Remove output");
    expect(kept()).toEqual([]);
  },
);

const WORDS = ["Preheat the oven.", "Fry onions.", "Bake it.", "Serve warm."];
test.each<
  [
    string,
    NonNullable<Document["instruction_groups"]>,
    Array<string | null>,
    [string, string],
    string[],
  ]
>([
  [
    "a section for the last step only",
    [],
    [null, null, null, null],
    ["Serve warm.", "To serve"],
    [...WORDS.slice(0, 3), "To serve", WORDS[3]],
  ],
  [
    "the first section renamed",
    [
      { id: "a", title: "Prep" },
      { id: "b", title: "Cook" },
    ],
    ["a", "b", "b", "b"],
    ["Preheat the oven.", "Before"],
    ["Before", WORDS[0], "Cook", ...WORDS.slice(1)],
  ],
])(
  "the page and the paper keep the order and numbers of the steps · %s",
  async (_, groups, of, [step, section], shown) => {
    window.history.replaceState(null, "", PATH + "/edit");
    const document: Document = {
      ...{ version: 1, title: "Pie", ingredients: [] },
      instruction_groups: groups,
      steps: WORDS.map((text, i) => ({ id: "s" + i, text, group: of[i] })),
    };
    let now = { ...soup, document };
    serve({
      "GET /recipe-summaries": { recipes: [] },
      ["GET " + PATH]: () => now,
      ["PUT " + PATH]: (body: Record<string, unknown>) =>
        (now = saved(body) as typeof now),
      "GET /preferences/interface": { version: 1, mode: "chef" },
      "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    });
    render(<App />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Details of " + step }),
    );
    fireEvent.change(screen.getByLabelText("Section (optional)"), {
      target: { value: section },
    });
    await userEvent.click(screen.getByRole("button", { name: SAVE }));
    await screen.findByRole("button", { name: "More actions" });
    const steps = screen.getByRole("region", { name: "Steps" });
    const texts = (parts: Iterable<Element>) =>
      [...parts].map((part) => part.textContent);
    expect(texts(steps.querySelectorAll("h3, li"))).toEqual(shown);
    expect(
      within(steps)
        .getAllByRole("listitem")
        .map((li) =>
          li.querySelector("[data-number]")!.getAttribute("data-number"),
        ),
    ).toEqual(["1", "2", "3", "4"]);
    cleanup();
    const { container } = render(
      <RecipeProse document={now.document} scaled={null} scale="1" />,
    );
    expect(texts(container.querySelectorAll("h3, ol li"))).toEqual(shown);
    expect(
      [...container.querySelectorAll("ol")].flatMap((list) =>
        [...list.children].map((_, i) => list.start + i),
      ),
    ).toEqual([1, 2, 3, 4]);
  },
);
