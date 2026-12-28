import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
import {
  held,
  inTurn,
  lost,
  refuse,
  sent,
  serve,
  type Call,
} from "./fakeServer";
import { cardOf, listed, summarized } from "./recipes.fixture";
import {
  foodLine,
  historyText,
  linkWords,
  minutesText,
  plainName,
  type ImportLink,
  type ShownRecipe,
} from "./recipes/words";

const LINKS = "/imports/links";
const BOX = "Search, or paste a recipe link";
const DAL = "https://example.com/dal";

const recipe = (title: string, changes: Partial<ShownRecipe> = {}) =>
  summarized(
    { id: title.toLowerCase().replace(/ /g, "-"), document: { title } },
    changes,
  );
const missing = (count: number, foods: number, ...names: string[]) => ({
  status: "missing" as const,
  missing_count: count,
  food_count: foods,
  missing: names.map((name) => ({ food_id: name, name, lines: [] })),
});
const link = (
  stage: ImportLink["stage"],
  changes: Partial<ImportLink> = {},
): ImportLink => ({
  link_id: "one",
  job_id: "j1",
  stage,
  site: "example.com",
  title: null,
  started_at: "2026-12-24T10:00:00Z",
  state: "succeeded",
  done: !["waiting", "reading"].includes(stage),
  cancelling: false,
  problem: null,
  reason: null,
  retries_left: 3,
  fallback: null,
  import_id: null,
  recipe_id: null,
  doubt_count: null,
  review_reasons: null,
  matches: [],
  matches_truncated: false,
  ...changes,
});
const dal = {
  title: "Coconut dal",
  import_id: "i1",
  recipe_id: "dal",
};
const saved = link("saved", { ...dal, doubt_count: 0, review_reasons: [] });
const toCheck = (doubts: number | null, reasons: string[] | null) =>
  link("ready_to_check", {
    title: "Coconut dal",
    import_id: "i1",
    doubt_count: doubts,
    review_reasons: reasons,
  });
const open = (id: string, title: string, changes: object = {}) => ({
  id,
  state: "review",
  source_id: "s" + id,
  title,
  refresh_of: null,
  ...changes,
});
const links = (...all: ImportLink[]) => ({ links: all });
const recipes = (...all: ShownRecipe[]) => ({ recipes: all });

function visit(routes: Record<string, unknown> = {}, address = "/recipes") {
  window.history.replaceState(null, "", address);
  const calls = serve({
    "GET /recipe-summaries": recipes(recipe("Coconut dal"), recipe("Soup")),
    "GET /imports": { imports: [] },
    ["GET " + LINKS]: links(),
    ...routes,
  });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const box = () =>
  screen.getByRole<HTMLInputElement>("searchbox", { name: BOX });
/** A message is a dialog too. */
const panel = () =>
  screen.findByRole("dialog", { name: "Paste or upload a recipe" });
const list = () => screen.findByRole("list", { name: "Recipes" });
const titles = () =>
  screen
    .queryAllByRole("heading", { level: 2 })
    .filter((heading) => heading.closest("li"))
    .map((heading) => heading.textContent);
const card = (name: string | RegExp) => screen.findByRole("group", { name });
/** The controls of a card, as they look. */
const controls = async (name: string) =>
  [...(await card(name)).querySelectorAll("button, a")].map(
    (control) => control.textContent,
  );
/** jsdom has no Blob.arrayBuffer. */
const file = (text: string, name: string) =>
  Object.assign(new File(text ? [text] : [], name), {
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  });
const settle = () => act(async () => {});
/** Pastes into the box as a cook does. It returns whether the box took the words itself. */
function paste(text: string) {
  const event = createEvent.paste(box(), {
    clipboardData: { getData: () => text },
  });
  fireEvent(box(), event);
  return !event.defaultPrevented;
}
const asked = (calls: Call[]) =>
  sent(calls, "POST " + LINKS).map(({ body }) => body);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// The box

test("finds titles", async () => {
  const { user } = visit({
    "GET /recipe-summaries": recipes(
      recipe("Crème brûlée"),
      recipe("Grandma’s pie"),
      recipe("Coconut dal"),
    ),
  });
  await list();
  for (const [words, found] of [
    ["creme BRU", ["Crème brûlée"]],
    ["grandma's", ["Grandma’s pie"]],
    ["pie grandma", ["Grandma’s pie"]],
    ["dal soup", []],
  ] as const) {
    await user.clear(box());
    await user.type(box(), words);
    expect(titles()).toEqual(found);
    if (!found.length)
      expect(
        await screen.findByText(
          "No recipe matches. Try another word or filter.",
        ),
      ).toBeVisible();
  }
});

test("a paste imports, searches or opens the panel", async () => {
  const { calls } = visit({
    ["POST " + LINKS]: (body: { url: string }) =>
      link("waiting", { link_id: body.url, site: new URL(body.url).hostname }),
  });
  await list();
  expect(paste("coconut dal")).toBe(true);
  await settle();
  expect(asked(calls)).toEqual([]);

  expect(paste(`(${DAL})\nwww.b.example\n${DAL}`)).toBe(false);
  await card("Waiting to read www.b.example");
  expect(asked(calls).map(({ url }) => url)).toEqual([
    DAL,
    "https://www.b.example",
  ]);

  const words = "Dal\n1 cup lentils\nBoil them.";
  expect(paste(words)).toBe(false);
  expect(within(await panel()).getByRole("textbox")).toHaveValue(words);
  expect(asked(calls)).toHaveLength(2);
});

test("more than ten links say how many were left out", async () => {
  const { calls } = visit({
    ["POST " + LINKS]: (body: { url: string }) =>
      link("waiting", { link_id: body.url }),
  });
  await list();
  paste(Array.from({ length: 12 }, (_, i) => DAL + i).join(" "));
  expect(
    await screen.findByText(
      "Only 10 links go in at a time. 2 of them were not imported.",
    ),
  ).toBeVisible();
  await waitFor(() => expect(asked(calls)).toHaveLength(10));
});

test("a typed link waits for a press", async () => {
  const { calls, user } = visit({ ["POST " + LINKS]: link("waiting") });
  await list();
  await user.type(box(), DAL);
  expect(titles()).toEqual(["Coconut dal", "Soup"]);
  expect(asked(calls)).toEqual([]);
  await press("Import page");
  expect(box()).toHaveValue("");
  expect(box()).toHaveFocus();
  await card("Waiting to read example.com");
  // In quotation marks it is a link too, and still not something to search for.
  await user.type(box(), `“${DAL}”`);
  expect(titles()).toEqual(["Coconut dal", "Soup"]);
  await user.clear(box());
  await user.type(box(), DAL + "{Enter}");
  await waitFor(() => expect(asked(calls)).toHaveLength(2));
  expect(box()).toHaveValue("");
  expect(asked(calls)[0].url).toBe(DAL);
});

test("a refused address", async () => {
  const bad = "http://user:pass@example.org";
  const { calls } = visit({
    ["POST " + LINKS]: refuse(422, "Use an address without a password."),
  });
  await list();
  paste(bad);
  const refused = await card("This address cannot be imported");
  expect(refused).toHaveTextContent(
    "example.org. Use an address without a password.",
  );
  expect(await controls("This address cannot be imported")).toEqual([
    "Correct the address",
    "Paste the text",
    "Dismiss",
  ]);
  expect(refused).not.toHaveTextContent("pass@");
  await press(/^Correct the address/);
  expect(box()).toHaveValue(bad);
  expect(box()).toHaveFocus();
  expect(screen.queryByRole("group", { name: /cannot be/ })).toBeNull();
  expect(asked(calls)).toHaveLength(1);
});

test("a lost reply to a paste", async () => {
  const waiting = link("waiting");
  const { calls, unmount } = visit({
    ["POST " + LINKS]: inTurn(lost, lost, waiting),
  });
  await list();
  paste(DAL);
  await card("No answer yet about example.com");
  await press("Try again: example.com");
  await waitFor(() => expect(asked(calls)).toHaveLength(2));
  await card("No answer yet about example.com");
  unmount();
  const again = visit({ ["POST " + LINKS]: waiting });
  await card("Waiting to read example.com");
  const all = [...asked(calls), ...asked(again.calls)];
  expect(all).toHaveLength(3);
  expect(all).toEqual([all[0], all[0], all[0]]);
  expect(all[0]).toMatchObject({ url: DAL });
  expect(screen.queryByRole("group", { name: /No answer/ })).toBeNull();
});

test("a new connection sends an unanswered paste again", async () => {
  const { calls } = visit({
    ["GET " + LINKS]: inTurn(links(), links(link("waiting"))),
    ["POST " + LINKS]: inTurn(lost, link("waiting")),
  });
  await list();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await act(async () => void window.dispatchEvent(new Event("offline")));
  paste(DAL);
  await card("No answer yet about example.com");
  online.mockReturnValue(true);
  await act(async () => void window.dispatchEvent(new Event("online")));
  await card("Waiting to read example.com");
  expect(asked(calls)[1]).toEqual(asked(calls)[0]);
  online.mockRestore();
});

test("a connection that returns before the paste is answered", async () => {
  const first = held();
  let tries = 0;
  const { calls } = visit({
    ["GET " + LINKS]: () => links(...(tries > 1 ? [link("waiting")] : [])),
    ["POST " + LINKS]: (body: object) =>
      ++tries === 1 ? first.route(body as never) : link("waiting"),
  });
  await list();
  paste(DAL);
  await waitFor(() => expect(tries).toBe(1));
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await act(async () => void window.dispatchEvent(new Event("offline")));
  online.mockReturnValue(true);
  await act(async () => void window.dispatchEvent(new Event("online")));
  await first.answer(Promise.reject(new TypeError("Failed to fetch")));
  await card("Waiting to read example.com");
  expect(asked(calls)).toHaveLength(2);
  expect(asked(calls)[1]).toEqual(asked(calls)[0]);
});

test("a paste that was removed meanwhile", async () => {
  const { calls } = visit({
    ["POST " + LINKS]: inTurn(lost, refuse(404, "Import not found")),
  });
  await list();
  paste(DAL);
  await card("No answer yet about example.com");
  await press("Try again: example.com");
  await card("The import of example.com was removed meanwhile");
  await userEvent.click(screen.getByRole("link", { name: "Recipes" }));
  await settle();
  expect(asked(calls)).toHaveLength(2);
  await press("Dismiss: example.com");
  expect(screen.queryByRole("group", { name: /removed/ })).toBeNull();
});

// Paste or upload

const captured = (state: string) => ({
  id: "i9",
  state,
  recipe_id: state === "approved" ? "new" : null,
  document: { title: "Coconut dal" },
  doubts: [],
  review_reasons: [],
});
async function openPanel() {
  await list();
  await userEvent.click(screen.getByText("More"));
  await press("Paste or upload a recipe");
  return within(await panel());
}
const uploads = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(
      ([url, init]) => url === "/api/imports" && init?.method === "POST",
    )
    .map(([, init]) => ({
      headers: init!.headers as Record<string, string>,
      text: new TextDecoder().decode(init!.body as ArrayBuffer),
    }));

test("pasting a text", async () => {
  const { user } = visit({
    "GET /recipe-summaries": inTurn(
      recipes(recipe("Soup")),
      recipes(recipe("Coconut dal"), recipe("Soup")),
      recipes(recipe("Soup")),
    ),
    "POST /imports": captured("approved"),
    "POST /imports/i9/undo": { deleted_import_id: "i9" },
  });
  const within = await openPanel();
  await user.click(within.getByRole("button", { name: "Import" }));
  expect(within.getByRole("alert")).toHaveTextContent(
    "Paste the text of a recipe or choose a file first.",
  );
  await user.type(within.getByRole("textbox"), "Dal");
  expect(uploads()).toEqual([]);
  await user.click(within.getByRole("button", { name: "Import" }));
  expect(await screen.findByText("Coconut dal is saved")).toBeVisible();
  expect(screen.queryByLabelText("Text of the recipe")).toBeNull();
  expect(uploads()).toMatchObject([
    {
      text: "Dal",
      headers: {
        "Content-Type": "text/plain",
        "X-Source-Method": "paste",
        "X-Save-When-Clear": "true",
      },
    },
  ]);
  await screen.findByRole("link", { name: "Coconut dal" });
  await press("Undo");
  await waitFor(() =>
    expect(screen.queryByRole("link", { name: "Coconut dal" })).toBeNull(),
  );
});

test("uploading a file", async () => {
  const { user } = visit({ "POST /imports": captured("review") });
  const within = await openPanel();
  const chooser = within.getByLabelText("Or a saved web page");
  const huge = new File(["x"], "huge.html");
  Object.defineProperty(huge, "size", { value: 20 * 1024 * 1024 + 1 });
  await user.upload(chooser, huge);
  await user.click(within.getByRole("button", { name: "Import" }));
  expect(within.getByRole("alert")).toHaveTextContent("over 20 MB");
  await user.upload(chooser, file("", "empty.html"));
  await user.click(within.getByRole("button", { name: "Import" }));
  expect(within.getByRole("alert")).toHaveTextContent("choose a file first");
  await user.upload(chooser, file("<h1>Dal", "dal.html"));
  expect(uploads()).toEqual([]);
  await user.click(within.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(window.location.pathname).toBe("/imports/i9"));
  expect(uploads()).toMatchObject([
    {
      text: "<h1>Dal",
      headers: { "Content-Type": "text/html", "X-Source-Method": "upload" },
    },
  ]);
});

test("a pasted text is kept", async () => {
  const first = visit({
    "POST /imports": inTurn(refuse(422, "No recipe was found."), lost),
  });
  let within = await openPanel();
  await first.user.type(within.getByRole("textbox"), "Dal");
  const send = () =>
    first.user.click(within.getByRole("button", { name: "Import" }));
  await send();
  expect(await within.findByText("No recipe was found.")).toBeVisible();
  await send();
  await within.findByText("The server gave no answer.");
  expect(within.getByRole("textbox")).toHaveValue("Dal");
  const keys = uploads().map(({ headers }) => headers["X-Operation-Key"]);
  expect(keys[1]).not.toBe(keys[0]);
  first.unmount();

  visit({ "POST /imports": captured("approved") });
  within = await openPanel();
  expect(within.getByRole("textbox")).toHaveValue("Dal");
  await send();
  await screen.findByText("Coconut dal is saved");
  expect(uploads()[0].headers["X-Operation-Key"]).toBe(keys[1]);
});

test("a chosen file is forgotten with the panel", async () => {
  const { user } = visit({ "POST /imports": captured("review") });
  const chosen = await openPanel();
  await user.upload(
    chosen.getByLabelText("Or a saved web page"),
    file("<h1>Dal", "dal.html"),
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  paste("Stew\n1 cup beans\nBoil them.");
  const again = within(await panel());
  expect(again.getByRole("textbox")).toBeEnabled();
  await user.click(again.getByRole("button", { name: "Import" }));
  await waitFor(() => expect(uploads()).toHaveLength(1));
  expect(uploads()[0]).toMatchObject({
    text: "Stew\n1 cup beans\nBoil them.",
    headers: { "Content-Type": "text/plain" },
  });
});

const STEW = "Stew\n1 cup beans\nBoil them.";
test("a text whose import ends after the page was left", async () => {
  const upload = held();
  const { user } = visit({
    "POST /imports": upload.route,
    "GET /settings": {},
  });
  const dialog = await openPanel();
  await user.type(dialog.getByRole("textbox"), "Dal");
  await user.click(dialog.getByRole("button", { name: "Import" }));
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
  await act(async () => window.history.back());
  // The next visit is on screen before the answer.
  await list();
  await upload.answer(captured("approved"));
  expect(await screen.findByText("Coconut dal is saved")).toBeVisible();
  paste(STEW);
  expect(
    within(await panel()).getByLabelText("Text of the recipe"),
  ).toHaveValue(STEW);
});

test("a text pasted while another is imported", async () => {
  const upload = held();
  const { user } = visit({ "POST /imports": upload.route });
  const dialog = await openPanel();
  await user.type(dialog.getByRole("textbox"), "Dal");
  await user.click(dialog.getByRole("button", { name: "Import" }));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  paste(STEW);
  expect(await screen.findByLabelText("Text of the recipe")).toHaveValue(
    "Dal\n\n" + STEW,
  );
  await upload.answer(captured("approved"));
  await screen.findByText("Coconut dal is saved");
  expect(screen.getByLabelText("Text of the recipe")).toHaveValue(STEW);
  await press("Import");
  expect(uploads().map(({ text }) => text)).toEqual(["Dal", STEW]);
  const [first, second] = uploads().map((each) => each.headers);
  expect(second["X-Operation-Key"]).not.toBe(first["X-Operation-Key"]);
});

test("a text that fails after its panel was closed", async () => {
  const upload = held();
  const { user } = visit({ "POST /imports": upload.route });
  const dialog = await openPanel();
  await user.type(dialog.getByRole("textbox"), "Dal");
  await user.click(dialog.getByRole("button", { name: "Import" }));
  await user.keyboard("{Escape}");
  await upload.answer(refuse(422, "No recipe was found"));
  expect(
    await screen.findByText(
      "Your recipe was not imported. No recipe was found.",
    ),
  ).toBeVisible();
});

test("Undo on another visit of the page", async () => {
  let there = true;
  const { user } = visit({
    "GET /recipe-summaries": () =>
      recipes(...(there ? [recipe("Coconut dal")] : []), recipe("Soup")),
    "POST /imports": captured("approved"),
    "POST /imports/i9/undo": () => {
      there = false;
      return { deleted_import_id: "i9" };
    },
  });
  const dialog = await openPanel();
  await user.type(dialog.getByRole("textbox"), "Dal");
  await user.click(dialog.getByRole("button", { name: "Import" }));
  await screen.findByText("Coconut dal is saved");
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
  await act(async () => window.history.back());
  await screen.findByRole("link", { name: "Coconut dal" });
  await press("Undo");
  await waitFor(() => expect(titles()).toEqual(["Soup"]));
});

// Cards of imports

const CARRY_ON = "Carry on. It shows up here when it is done.";
const match = {
  id: "i0",
  title: "Old dal",
  state: "approved",
  recipe_id: "old",
};
test.each<[ImportLink, string, string, string[]]>([
  [link("waiting"), "Waiting to read example.com", CARRY_ON, ["Cancel"]],
  [link("reading"), "Reading the page", "example.com. " + CARRY_ON, ["Cancel"]],
  [
    link("question", { matches: [match] as ImportLink["matches"] }),
    "You imported this page before",
    "Old dal",
    ["Open it", "Check it again", "Make a copy", "Dismiss"],
  ],
  [
    link("question"),
    "You imported this page before",
    "",
    ["Check it again", "Make a copy", "Dismiss"],
  ],
  [
    link("failed", { reason: "The page is blocked." }),
    "example.com could not be imported",
    "The page is blocked.",
    ["Try again", "Paste the text", "Dismiss"],
  ],
  [
    link("failed", { reason: "The page is blocked.", retries_left: 0 }),
    "example.com could not be imported",
    "The page is blocked. It was tried again three times. You can paste the text instead.",
    ["Paste the text", "Dismiss"],
  ],
  [toCheck(2, []), "Coconut dal", "2 things to check", ["Check"]],
  [
    saved,
    "Coconut dal is saved",
    "Nothing to check",
    ["Open it", "Undo", "Dismiss"],
  ],
])(
  "each stage has its words and controls · %#",
  async (each, title, line, names) => {
    visit({ ["GET " + LINKS]: links(each) });
    const shown = await card(title);
    expect(shown).toHaveTextContent(title + line + names.join(""));
    expect(await controls(title)).toEqual(names);
  },
);

test("two cards with the same control name what they are about", async () => {
  visit({
    ["GET " + LINKS]: links(
      link("waiting"),
      link("waiting", { link_id: "two", site: "b.example" }),
      toCheck(1, []),
    ),
  });
  await card("Coconut dal");
  expect(button("Cancel: example.com")).toBeVisible();
  expect(button("Cancel: b.example")).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Check: Coconut dal" }),
  ).toBeVisible();
});

test("how many things to check", () => {
  const says = (doubts: number | null, reasons: string[] | null) =>
    linkWords(toCheck(doubts, reasons))[1];
  expect(says(1, ["no_amounts"])).toBe("2 things to check");
  expect(says(1, [])).toBe("1 thing to check");
  expect(says(0, ["some_new_code"])).toBe("1 thing to check");
  expect(says(0, [])).toBe(
    "Nothing found to check. Look it over, then save it.",
  );
  expect(says(null, null)).toBe("Ready to check");
});

test("a question", async () => {
  const question = link("question", {
    matches: [match] as ImportLink["matches"],
  });
  const { calls } = visit({
    ["GET " + LINKS]: links(question),
    [`POST ${LINKS}/one/answer`]: link("waiting", { job_id: "j2" }),
    [`POST ${LINKS}/one/dismiss`]: { removed_link_id: "one" },
    "GET /recipes/old": refuse(404),
  });
  await card("You imported this page before");
  await press("Check it again: Old dal");
  await card("Waiting to read example.com");
  expect(sent(calls, `POST ${LINKS}/one/answer`)[0].body).toMatchObject({
    decision: "recheck",
    job_id: "j1",
  });
});

test.each([
  ["old", "/recipes/old"],
  [null, "/imports/i0"],
])("“Open it” opens what was imported before · %s", async (recipe_id, to) => {
  const { calls } = visit({
    ["GET " + LINKS]: links(
      link("question", {
        matches: [{ ...match, recipe_id }] as ImportLink["matches"],
      }),
    ),
    [`POST ${LINKS}/one/dismiss`]: { removed_link_id: "one" },
    "GET /recipes/old": refuse(404),
    "GET /imports/i0": refuse(404),
  });
  await card("You imported this page before");
  await press("Open it: Old dal");
  expect(window.location.pathname).toBe(to);
  await waitFor(() =>
    expect(sent(calls, `POST ${LINKS}/one/dismiss`)).toHaveLength(1),
  );
});

test("an import that went wrong", async () => {
  const failed = link("failed", { reason: "The page is blocked." });
  const { calls, user } = visit({
    ["GET " + LINKS]: links(failed),
    [`POST ${LINKS}/one/retry`]: { ...failed, job_id: "j2", retries_left: 2 },
    [`POST ${LINKS}/one/dismiss`]: { removed_link_id: "one" },
    "POST /imports": captured("approved"),
  });
  await card("example.com could not be imported");
  await press("Try again: example.com");
  await waitFor(() =>
    expect(sent(calls, `POST ${LINKS}/one/retry`)).toHaveLength(1),
  );
  await press("Paste the text: example.com");
  const dialog = within(await panel());
  await user.type(dialog.getByRole("textbox"), "Dal");
  await user.click(dialog.getByRole("button", { name: "Import" }));
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: /could not/ })).toBeNull(),
  );
  expect(sent(calls, `POST ${LINKS}/one/dismiss`)[0].body).toMatchObject({
    job_id: "j2",
  });
});

test.each([
  refuse(409, { code: "import_link_changed", message: "Changed" }),
  refuse(409, { code: "wrong_state", message: "Not now" }),
  refuse(404, "Import not found"),
])("changed on another device · %#", async (reply) => {
  visit({
    ["GET " + LINKS]: inTurn(links(link("waiting")), links(saved)),
    [`POST ${LINKS}/one/cancel`]: reply,
  });
  await card("Waiting to read example.com");
  await press("Cancel: example.com");
  await card("Coconut dal is saved");
  expect(
    screen.getByText(/This import was changed somewhere else/),
  ).toBeVisible();
});

test.each<[string, ImportLink, string, unknown, RegExp, object?]>([
  [
    "Dismiss: example.com",
    link("failed", { reason: "Blocked." }),
    LINKS + "/one/dismiss",
    { removed_link_id: "one" },
    /could not/,
  ],
  [
    "Try again: example.com",
    link("failed", { reason: "Blocked." }),
    LINKS + "/one/retry",
    link("waiting", { job_id: "j2" }),
    /could not/,
  ],
  [
    "Cancel: example.com",
    link("reading"),
    LINKS + "/one/cancel",
    { removed_link_id: "one" },
    /Reading/,
  ],
  [
    "Check it again: example.com",
    link("question"),
    LINKS + "/one/answer",
    link("waiting", { job_id: "j2" }),
    /before/,
    { decision: "recheck" },
  ],
  [
    "Make a copy: example.com",
    link("question"),
    LINKS + "/one/answer",
    link("waiting", { job_id: "j2" }),
    /before/,
    { decision: "copy" },
  ],
  [
    "Undo: Coconut dal",
    saved,
    "/imports/i1/undo",
    { deleted_import_id: "i1" },
    /saved/,
  ],
])(
  "a lost reply to an action · %s",
  async (name, shown, path, reply, card_, body) => {
    let now = [shown];
    const { calls } = visit({
      ["GET " + LINKS]: () => links(...now),
      ["POST " + path]: inTurn(lost, () => {
        now = "link_id" in (reply as object) ? [reply as ImportLink] : [];
        return reply;
      }),
    });
    await card(card_);
    await press(name);
    expect(await screen.findByText("The server gave no answer.")).toBeVisible();
    await press(name);
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: card_ })).toBeNull(),
    );
    const [first, second, ...more] = sent(calls, "POST " + path);
    expect(second.body).toEqual(first.body);
    expect(second.body).toMatchObject(body ?? {});
    expect(more).toEqual([]);
    expect(screen.queryByText(/somewhere else/)).toBeNull();
    if (!now.length)
      expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  },
);

test("a refused Undo keeps the card and says why", async () => {
  visit({
    ["GET " + LINKS]: links(saved),
    "POST /imports/i1/undo": refuse(409, {
      code: "undo_refused",
      message: "The recipe was edited since",
      problem: "edited",
    }),
  });
  await card("Coconut dal is saved");
  await press("Undo: Coconut dal");
  expect(await screen.findByText("The recipe was edited since.")).toBeVisible();
  expect(await controls("Coconut dal is saved")).toContain("Undo");
});

test("older open imports", async () => {
  const { user } = visit({
    "GET /imports": {
      imports: [
        ...Array.from({ length: 7 }, (_, i) => open("o" + i, "Old " + i)),
        open("r", "A refresh", { refresh_of: "soup" }),
        open("a", "Saved one", { state: "approved" }),
      ],
    },
  });
  await card("Old 0");
  const cards = () =>
    within(screen.getByRole("region", { name: "Imports" }))
      .getAllByRole("group")
      .map((group) => group.getAttribute("aria-label"));
  expect(cards()).toEqual(["Old 0", "Old 1", "Old 2"]);
  expect(await card("Old 0")).toHaveTextContent("Waiting to be checked");
  await user.click(button("Show 4 more"));
  expect(cards()).toHaveLength(7);
  expect(screen.getByRole("link", { name: "Check: Old 3" })).toHaveFocus();
  expect(screen.getByRole("link", { name: "Check: Old 3" })).toHaveAttribute(
    "href",
    "/imports/o3",
  );
});

test("lost imports are asked for again, although the recipes came", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { calls } = visit({
    "GET /imports": inTurn(lost, lost, { imports: [open("a", "Old soup")] }),
  });
  await list();
  expect(screen.queryByRole("alert")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(3100));
  // Now nothing else hides it.
  expect(screen.getByText(/Connection interrupted/)).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(3100));
  await card("Old soup");
  expect(screen.queryByText(/Connection interrupted/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(calls.filter(({ path }) => path === "/imports")).toHaveLength(3);
});

test("lost imports are asked for again when the server hangs meanwhile", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const hanging = held();
  visit({
    "GET /imports": inTurn(lost, hanging.route, {
      imports: [open("a", "Old soup")],
    }),
  });
  await list();
  await act(() => vi.advanceTimersByTimeAsync(3100 + 10_000));
  expect(screen.getByText(/Connection interrupted/)).toBeVisible();
  expect(screen.queryByText("The server gave no answer.")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(3100));
  await card("Old soup");
  // Its late reply comes to nothing.
  await hanging.answer({ imports: [] });
  await card("Old soup");
});

test("one card for each import", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { calls } = visit({
    "GET /imports": { imports: [open("i1", "Coconut dal")] },
    ["GET " + LINKS]: inTurn(
      links(toCheck(1, []), link("reading", { link_id: "two" })),
      // A day later only the list of imports has it.
      links(link("reading", { link_id: "two" })),
    ),
  });
  await card("Coconut dal");
  expect(screen.getAllByRole("group", { name: "Coconut dal" })).toHaveLength(1);
  expect(screen.getByText("1 thing to check")).toBeVisible();
  expect(
    calls.map(({ path }) => path).filter((path) => path.startsWith("/imp")),
  ).toEqual(["/imports", LINKS]);
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(await screen.findByText("Waiting to be checked")).toBeVisible();
  expect(screen.getAllByRole("group", { name: "Coconut dal" })).toHaveLength(1);
});

test("an import that was saved elsewhere does not come back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const reading = link("reading", { link_id: "two" });
  visit({
    "GET /imports": { imports: [open("i1", "Coconut dal")] },
    ["GET " + LINKS]: inTurn(
      links(toCheck(1, []), reading),
      links(saved, reading),
    ),
    [`POST ${LINKS}/one/dismiss`]: { removed_link_id: "one" },
  });
  await card("Coconut dal");
  await act(() => vi.advanceTimersByTimeAsync(3100));
  await card("Coconut dal is saved");
  await press("Dismiss: Coconut dal");
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: /Coconut dal/ })).toBeNull(),
  );
});

test("each such link has a text of its own", async () => {
  const failed = (id: string) =>
    link("failed", { link_id: id, job_id: "j" + id, site: id + ".example" });
  const { calls, user } = visit({
    ["GET " + LINKS]: links(failed("a"), failed("b")),
    [`POST ${LINKS}/a/dismiss`]: { removed_link_id: "a" },
    "POST /imports": captured("approved"),
  });
  await card("a.example could not be imported");
  await press("Paste the text: a.example");
  await user.type(within(await panel()).getByRole("textbox"), "Dal");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await press("Paste the text: b.example");
  let dialog = await panel();
  expect(within(dialog).getByRole("textbox")).toHaveValue("");
  expect(dialog).toHaveTextContent("the page from b.example");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await press("Paste the text: a.example");
  dialog = await panel();
  expect(within(dialog).getByRole("textbox")).toHaveValue("Dal");
  await user.click(within(dialog).getByRole("button", { name: "Import" }));
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: /^a.example/ })).toBeNull(),
  );
  expect(sent(calls, `POST ${LINKS}/a/dismiss`)).toHaveLength(1);
  await card("b.example could not be imported");
});

// Reading again

test("when the links are read again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const waiting = link("waiting");
  const { calls } = visit({
    ["GET " + LINKS]: inTurn(
      links(waiting),
      links(waiting),
      links(toCheck(null, null)),
      links(toCheck(null, null)),
      links(toCheck(0, [])),
    ),
  });
  const reads = () => sent(calls, "GET " + LINKS).length;
  const later = () => act(() => vi.advanceTimersByTimeAsync(3100));
  await card("Waiting to read example.com");
  expect(reads()).toBe(1);
  await later();
  expect(reads()).toBe(2);
  await later();
  expect(reads()).toBe(3);
  // Nobody looks.
  const seen = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  const turn = () =>
    act(async () => void fireEvent(document, new Event("visibilitychange")));
  await turn();
  await later();
  await later();
  expect(reads()).toBe(3);
  // Nor while there is no connection.
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await act(async () => void window.dispatchEvent(new Event("offline")));
  seen.mockReturnValue("visible");
  await turn();
  await later();
  expect(reads()).toBe(3);
  online.mockReturnValue(true);
  await act(async () => void window.dispatchEvent(new Event("online")));
  expect(reads()).toBe(4);
  await later();
  expect(reads()).toBe(5);
  await screen.findByText(/^Nothing found to check/);
  await later();
  expect(reads()).toBe(5);
  seen.mockRestore();
});

test("a link that is saved brings its recipe, said once", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  visit({
    "GET /recipe-summaries": inTurn(
      recipes(recipe("Soup")),
      recipes(recipe("Coconut dal"), recipe("Soup")),
    ),
    ["GET " + LINKS]: inTurn(links(link("reading")), links(saved)),
  });
  await card("Reading the page");
  const said = () =>
    screen
      .getAllByRole("status")
      .map((status) => status.textContent)
      .filter(Boolean);
  expect(said()).toEqual([]);
  await act(() => vi.advanceTimersByTimeAsync(3100));
  expect(
    await screen.findByRole("link", { name: "Coconut dal" }),
  ).toBeVisible();
  expect(said()).toEqual(["Coconut dal is saved. Nothing to check."]);
});

test("a link that was saved before anyone looked brings its recipe", async () => {
  // The list was read before the import ended, and the links only after it.
  const { calls } = visit({
    "GET /recipe-summaries": inTurn(
      recipes(recipe("Soup")),
      recipes(recipe("Soup")),
      recipes(recipe("Dal"), recipe("Soup")),
    ),
    ["GET " + LINKS]: inTurn(refuse(500, "Not today"), links(saved)),
  });
  await list();
  await userEvent.click(
    within((await screen.findByText("Not today")).parentElement!).getByRole(
      "button",
    ),
  );
  await card("Coconut dal is saved");
  await waitFor(() =>
    expect(sent(calls, "GET /recipe-summaries")).toHaveLength(2),
  );
  // One that the list never has, such as an archived recipe, is asked for once.
  await settle();
  expect(sent(calls, "GET /recipe-summaries")).toHaveLength(2);
});

test("each part loads apart", async () => {
  const slow = held();
  const { calls } = visit({
    "GET /recipe-summaries": inTurn(
      slow.route,
      refuse(500, "Still not"),
      recipes(recipe("Soup")),
    ),
    "GET /imports": inTurn(refuse(500, "No imports today"), {
      imports: [open("o", "Old dal")],
    }),
    ["GET " + LINKS]: links(link("waiting")),
  });
  await card("Waiting to read example.com");
  expect(screen.getByText("Loading your recipes…")).toBeVisible();
  expect(screen.getByText("No imports today")).toBeVisible();
  await slow.answer(refuse(500, "Not today"));
  expect(screen.getByText("Not today")).toBeVisible();
  expect(await controls("Waiting to read example.com")).toEqual(["Cancel"]);
  await userEvent.click(
    within(screen.getByText("No imports today").parentElement!).getByRole(
      "button",
    ),
  );
  await card("Old dal");
  expect(screen.queryByText("No imports today")).toBeNull();
  expect(sent(calls, "GET /recipe-summaries")).toHaveLength(1);
});

// Recipes

test("order and chips", async () => {
  const { user } = visit({
    "GET /recipe-summaries": recipes(
      recipe("Soup c", { total_minutes: 31, ...missing(1, 5, "Salt") }),
      recipe("éclair"),
      recipe("Soup a", { total_minutes: 30 }),
      recipe("Zucchini"),
      recipe("soup B", { status: "unsure", missing_count: 0, unsure_count: 1 }),
    ),
  });
  await list();
  expect(titles()).toEqual([
    "éclair",
    "Soup a",
    "soup B",
    "Soup c",
    "Zucchini",
  ]);
  const chips = () =>
    within(screen.getByRole("group", { name: "Show" }))
      .getAllByRole("button")
      .map((chip) => chip.textContent);
  expect(chips()).toEqual(["All 5", "Can make now 3", "30 min or less 1"]);
  await user.type(box(), "soup");
  expect(chips()).toEqual(["All 3", "Can make now 1", "30 min or less 1"]);
  await press("Can make now 1");
  expect(titles()).toEqual(["Soup a"]);
  expect(button("Can make now 1")).toHaveAttribute("aria-pressed", "true");
  expect(button("All 3")).toHaveAttribute("aria-pressed", "false");
});

test("the line about food", () => {
  const room = (letters: number) => (names: string[], others: number) =>
    `Missing ${names.join(", ")}${others ? " +" + others : ""}`.length <=
    letters;
  const says = (changes: Partial<ShownRecipe>, letters = 99) =>
    foodLine(recipe("R", changes), room(letters));
  const three = missing(3, 8, "Lemons", "Parmesan", "Basil");
  expect(says({})).toBe("You have everything");
  expect(says(three)).toBe("Missing lemons, parmesan, basil");
  expect(says(three, 27)).toBe("Missing lemons, parmesan +1");
  expect(says(three, 26)).toBe("Missing lemons +2");
  expect(says(missing(2, 8, "Lemons", "Basil"), 16)).toBe("Missing 2 things");
  expect(says(missing(1, 8, "Lemons"), 10)).toBe("Missing 1 thing");
  expect(says(missing(6, 8, "A", "B", "C", "D", "E", "F"))).toBe(
    "Missing 6 of 8",
  );
  expect(says(missing(3, 6, "A", "B", "C"))).toBe("Missing a, b, c");
  expect(says(missing(2, 2, "Cream", "Milk"))).toBe("Missing cream, milk");
  expect(says({ ...missing(1, 5, "Cream"), unsure_count: 2 })).toBe(
    "Missing cream",
  );
  const unsure = (unsure_count: number) =>
    says({ status: "unsure", unsure_count, food_count: 0 });
  expect([unsure(3), unsure(1), unsure(0)]).toEqual([
    "Not sure about 3 foods",
    "Not sure about 1 food",
    "Not sure what it needs",
  ]);
  expect(
    ["Monterey Jack", "Lemons", "Éclairs", "BBQ sauce"].map(plainName),
  ).toEqual(["Monterey Jack", "lemons", "éclairs", "BBQ sauce"]);
});

test("minutes and history", () => {
  expect([45, 60, 70, 125, null].map(minutesText)).toEqual([
    "45 min",
    "1 hr",
    "1 hr 10 min",
    "2 hr 5 min",
    "",
  ]);
  const history = (cooked_count: number, clean_plates_count: number) =>
    historyText(recipe("R", { cooked_count, clean_plates_count }));
  expect([
    history(0, 0),
    history(2, 0),
    history(1, 1),
    history(2, 2),
    history(5, 3),
  ]).toEqual([
    "New",
    "",
    "Clean plates once",
    "Clean plates twice",
    "Clean plates 3 times",
  ]);
});

test("with archived recipes alone", async () => {
  const old = listed({ id: "old", document: { title: "Old soup" } });
  visit({
    "GET /recipe-summaries": recipes(),
    "GET /recipes?include_archived=true": {
      recipes: [{ ...old, archived: true }],
    },
  });
  expect(await screen.findByText("No recipes to show")).toBeVisible();
  expect(screen.getByText("Archived recipes are hidden.")).toBeVisible();
  expect(screen.queryByText("No recipes yet")).toBeNull();
  await press("Show archived recipes");
  expect(
    await screen.findByRole("link", { name: "Old soup (archived)" }),
  ).toBeVisible();
  expect(screen.getByText(/All of your recipes are archived/)).toBeVisible();
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
});

test("without recipes while the archived ones cannot load", async () => {
  visit({
    "GET /recipe-summaries": recipes(),
    "GET /recipes?include_archived=true": inTurn(refuse(500, "Not today"), {
      recipes: [],
    }),
  });
  expect(await screen.findByText("No recipes to show")).toBeVisible();
  expect(screen.getByText(/Whether some are archived/)).toBeVisible();
  await press("Try again");
  expect(await screen.findByText("No recipes yet")).toBeVisible();
});

test("without recipes", async () => {
  visit({ "GET /recipe-summaries": recipes() });
  expect(await screen.findByText("No recipes yet")).toBeVisible();
  expect(screen.getByText(/Paste a link to a recipe/)).toHaveTextContent(
    "New recipe",
  );
  expect(button("All 0")).toBeVisible();
});

test("an equal reply draws nothing again", async () => {
  const same = () => recipes(recipe("Coconut dal"), recipe("Soup"));
  const { calls } = visit({
    "GET /recipe-summaries": () => same(),
    ["GET " + LINKS]: () => links({ ...saved, recipe_id: "coconut-dal" }),
  });
  const cards = await list();
  await card("Coconut dal is saved");
  const changed: MutationRecord[] = [];
  const watch = new MutationObserver((all) => changed.push(...all));
  watch.observe(cards, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  await userEvent.click(screen.getByRole("link", { name: "Recipes" }));
  await waitFor(() =>
    expect(sent(calls, "GET /recipe-summaries")).toHaveLength(2),
  );
  await settle();
  expect(await list()).toBe(cards);
  expect(changed).toEqual([]);
  watch.disconnect();
});

// The cards first, and what each recipe lacks after them

const CARDS = "GET /recipe-cards";
const STOCK = "GET /recipe-summaries";
const cards = (...all: ShownRecipe[]) => ({ recipes: all.map(cardOf) });
/** The line about food of each card that shows, by its title. */
const foodLines = () =>
  Object.fromEntries(
    [...document.querySelectorAll("li:not([hidden]) [data-food]")].map(
      (line) => [
        line.parentElement!.querySelector("h2")!.textContent,
        line.textContent,
      ],
    ),
  );
const statuses = () =>
  screen
    .getAllByRole("status")
    .map(({ textContent }) => textContent)
    .filter(Boolean);
const DAL_AND_SOUP = [
  recipe("Coconut dal", { total_minutes: 25, servings: 4 }),
  recipe("Soup", missing(1, 4, "Leek")),
];

test("cards show before anyone knows what they lack", async () => {
  const stock = held();
  const { calls } = visit({
    [CARDS]: cards(...DAL_AND_SOUP),
    [STOCK]: stock.route,
  });
  await list();
  expect(titles()).toEqual(["Coconut dal", "Soup"]);
  expect(screen.getByText("25 min")).toBeVisible();
  expect(foodLines()).toEqual({
    "Coconut dal": "Checking stock…",
    Soup: "Checking stock…",
  });
  expect(statuses()).toEqual(["Checking your stock…"]);
  expect(button("Can make now")).toBeVisible();
  expect(button("All 2")).toBeVisible();
  expect(button("30 min or less 1")).toBeVisible();
  const drawings = [...document.querySelectorAll("li svg > *")];
  await stock.answer(recipes(...DAL_AND_SOUP));
  expect(foodLines()).toEqual({
    "Coconut dal": "You have everything",
    Soup: "Missing leek",
  });
  expect(statuses()).toEqual([]);
  expect(button("Can make now 1")).toBeVisible();
  // The same nodes, so none was made again.
  const now = [...document.querySelectorAll("li svg > *")];
  expect(now).toHaveLength(drawings.length);
  expect(now.every((node, i) => node === drawings[i])).toBe(true);
  expect(sent(calls, CARDS)).toHaveLength(1);
  expect(sent(calls, STOCK)).toHaveLength(1);
});

test("the later reply replaces the whole list", async () => {
  const stock = held();
  visit({
    [CARDS]: cards(recipe("Coconut dal"), recipe("Old stew"), recipe("Soup")),
    [STOCK]: stock.route,
  });
  await list();
  await stock.answer(
    recipes(
      recipe("Bread", missing(1, 4, "Flour")),
      recipe("Coconut dal"),
      // Renamed since, so it is another revision.
      recipe("Soup", { title: "Beet soup", revision_id: "rev2" }),
    ),
  );
  expect(titles()).toEqual(["Beet soup", "Bread", "Coconut dal"]);
  expect(foodLines()).toMatchObject({ Bread: "Missing flour" });
});

test("only one of the two reads answers", async () => {
  const stock = held();
  const { calls, user } = visit({
    [CARDS]: inTurn(refuse(500, "No cards"), cards(...DAL_AND_SOUP)),
    [STOCK]: inTurn(
      recipes(...DAL_AND_SOUP),
      refuse(500, "Not today"),
      stock.route,
    ),
  });
  await list();
  expect(foodLines()).toMatchObject({ Soup: "Missing leek" });
  expect(screen.queryByText("No cards")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();

  // Someone else may have used the leek since, so an older answer says nothing now.
  await user.click(screen.getByRole("link", { name: "Recipes" }));
  expect(await screen.findByText("Not today")).toBeVisible();
  expect(
    screen.getAllByText("Your stock could not be checked.")[1],
  ).toBeVisible();
  expect(new Set(Object.values(foodLines()))).toEqual(
    new Set(["Stock not checked"]),
  );
  expect(button("Can make now")).toBeVisible();
  expect(sent(calls, CARDS)).toHaveLength(2);

  await user.click(button("Try again"));
  expect(screen.queryByText("Not today")).toBeNull();
  await stock.answer(recipes(DAL_AND_SOUP[0]));
  expect(titles()).toEqual(["Coconut dal"]);
  expect(sent(calls, STOCK)).toHaveLength(3);
  expect(sent(calls, CARDS)).toHaveLength(2);
});

test("cards without an answer say so", async () => {
  const stock = held();
  const { calls, user } = visit({
    [CARDS]: cards(...DAL_AND_SOUP),
    [STOCK]: inTurn(refuse(500, "Not today"), stock.route),
  });
  await list();
  await screen.findByText("Not today");
  expect(foodLines()).toEqual({
    "Coconut dal": "Stock not checked",
    Soup: "Stock not checked",
  });
  expect(button("Can make now")).toBeVisible();
  // Said once, and it interrupts nobody.
  expect(statuses()).toEqual(["Your stock could not be checked."]);
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(button("Can make now"));
  expect(titles()).toEqual([]);
  expect(statuses()).toContain(
    "Your stock could not be checked, so nobody knows what you can make now.",
  );

  await user.click(button("Try again"));
  expect(sent(calls, CARDS)).toHaveLength(1);
  expect(statuses()).toContain(
    "Your stock is still being checked. What you can make now shows up here.",
  );
  expect(titles()).toEqual([]);
  await stock.answer(recipes(...DAL_AND_SOUP));
  expect(titles()).toEqual(["Coconut dal"]);
  expect(button("Can make now 1")).toBeVisible();
  expect(statuses()).toEqual([]);
});

test("a check without an answer is told also when every card has an older one", async () => {
  const { user } = visit({
    [CARDS]: cards(...DAL_AND_SOUP),
    [STOCK]: inTurn(recipes(...DAL_AND_SOUP), refuse(500, "Not today")),
  });
  await list();
  await waitFor(() => expect(button("Can make now 1")).toBeVisible());
  await user.click(screen.getByRole("link", { name: "Recipes" }));
  await screen.findByText("Not today");
  expect(statuses()).toEqual(["Your stock could not be checked."]);
});

test("the next read says again that it is checking", async () => {
  const later = held();
  const { user } = visit({
    [CARDS]: inTurn(
      cards(...DAL_AND_SOUP),
      cards(...DAL_AND_SOUP, recipe("Rice")),
    ),
    [STOCK]: inTurn(refuse(500, "Not today"), later.route),
  });
  await list();
  await screen.findByText("Not today");
  // Not by “Try again”, but as after a save.
  await user.click(screen.getByRole("link", { name: "Recipes" }));
  await waitFor(() => expect(titles()).toContain("Rice"));
  expect(new Set(Object.values(foodLines()))).toEqual(
    new Set(["Checking stock…"]),
  );
  expect(screen.queryByText("Not today")).toBeNull();
  expect(statuses()).toEqual(["Checking your stock…"]);
  await later.answer(refuse(500, "Still not"));
  expect(screen.getByText("Still not")).toBeVisible();
  expect(foodLines().Rice).toBe("Stock not checked");
});

test("neither read answers", async () => {
  const { calls, user } = visit({
    [CARDS]: inTurn(refuse(500, "No cards"), cards(...DAL_AND_SOUP)),
    [STOCK]: inTurn(refuse(500, "Not today"), recipes(...DAL_AND_SOUP)),
  });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your recipes could not load.Not todayTry again",
  );
  expect(button("Can make now")).toBeVisible();
  await user.click(button("Try again"));
  await list();
  expect(titles()).toEqual(["Coconut dal", "Soup"]);
  expect(sent(calls, CARDS)).toHaveLength(2);
});

test("an older list says nothing of the stock once neither read answers", async () => {
  const { user } = visit({
    [CARDS]: inTurn(cards(...DAL_AND_SOUP), refuse(500, "No cards")),
    [STOCK]: inTurn(recipes(...DAL_AND_SOUP), refuse(500, "Not today")),
  });
  await list();
  await waitFor(() => expect(button("Can make now 1")).toBeVisible());
  await user.click(screen.getByRole("link", { name: "Recipes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your recipes could not load.Not today",
  );
  expect(foodLines()).toEqual({
    "Coconut dal": "Stock not checked",
    Soup: "Stock not checked",
  });
  expect(button("Can make now")).toBeVisible();
});

test("a card keeps its line for as long as its revision is the same", async () => {
  const again = [held(), held()];
  const changed = [
    DAL_AND_SOUP[0],
    recipe("Rice"),
    { ...DAL_AND_SOUP[1], revision_id: "rev2" },
  ];
  const { user } = visit({
    [CARDS]: inTurn(cards(...DAL_AND_SOUP), again[0].route),
    [STOCK]: inTurn(recipes(...DAL_AND_SOUP), again[1].route),
    "GET /recipes/new": {},
  });
  await list();
  await waitFor(() => expect(button("Can make now 1")).toBeVisible());
  await user.click(button("New recipe"));
  await waitFor(() => expect(screen.queryByRole("search")).toBeNull());
  act(() => window.history.back());
  await list();
  // The page as it was left, before either read has answered.
  expect(foodLines()).toEqual({
    "Coconut dal": "You have everything",
    Soup: "Missing leek",
  });
  expect(button("Can make now 1")).toBeVisible();
  await again[0].answer(cards(...changed));
  expect(foodLines()).toEqual({
    "Coconut dal": "You have everything",
    Rice: "Checking stock…",
    Soup: "Checking stock…",
  });
  expect(button("Can make now")).toBeVisible();
  await again[1].answer(recipes(...changed));
  expect(foodLines()).toEqual({
    "Coconut dal": "You have everything",
    Rice: "You have everything",
    Soup: "Missing leek",
  });
  expect(button("Can make now 2")).toBeVisible();
});

test.each([
  ["the cards", 0],
  ["what they lack", 1],
])(
  "a late answer about %s says nothing to the next person",
  async (_, which) => {
    const late = [held(), held()];
    const { user } = visit({
      [CARDS]: inTurn(late[0].route, cards(recipe("Rice"))),
      // The second read waits for the first, so nobody asked for it yet.
      [STOCK]: which
        ? inTurn(late[1].route, recipes(recipe("Rice")))
        : recipes(recipe("Rice")),
      "POST /logout": {},
      "POST /login": { token: "bob" },
    });
    if (which) await late[0].answer(cards(recipe("Soup")));
    await user.click(await screen.findByRole("link", { name: "Settings" }));
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    await user.type(await screen.findByLabelText("Username"), "bob");
    await user.type(screen.getByLabelText("Password"), "password123");
    await user.click(button("Sign in"));
    await list();
    await late[which].answer(recipes(recipe("Soup")));
    await settle();
    expect(titles()).toEqual(["Rice"]);
    expect(foodLines()).toEqual({ Rice: "You have everything" });
  },
);

// Everything else

const variant = (id: string, title: string, changes: object = {}) => ({
  ...listed({ id, document: { title } }),
  revision_id: id + "1",
  number: 1,
  source_revision_id: null,
  ...changes,
});
test("More, archived recipes and families", async () => {
  const family = { family_id: "soup", family_title: "Soup" };
  const { user, calls } = visit({
    "GET /recipes?include_archived=true": {
      recipes: [
        variant("soup", "Soup", family),
        variant("spicy", "Spicy soup", { ...family, source_revision_id: "s" }),
        variant("old", "Old soup", { ...family, archived: true }),
        variant("stew", "Old stew", { archived: true }),
        variant("dal", "Coconut dal"),
      ],
    },
  });
  await list();
  expect(sent(calls, "GET /recipes?include_archived=true")).toEqual([]);
  expect(button("New recipe")).toBeVisible();
  await user.click(screen.getByText("More"));
  for (const name of [
    "Paste or upload a recipe",
    "Recipe from an image",
    "Food catalog",
  ])
    expect(button(name)).toBeVisible();
  const names = (within: HTMLElement) =>
    [...within.querySelectorAll("a")].map((a) => a.textContent);
  const soups = (await screen.findByRole("heading", { name: "Soup family" }))
    .parentElement!;
  expect(names(soups)).toEqual(["Soup", "Spicy soup"]);
  await user.click(screen.getByLabelText("Show archived recipes"));
  const archived = await screen.findByRole("region", {
    name: "Archived recipes",
  });
  await waitFor(() =>
    expect(names(archived)).toEqual([
      "Old soup (archived)",
      "Old stew (archived)",
    ]),
  );
  expect(names(soups)).toEqual(["Old soup (archived)", "Soup", "Spicy soup"]);
  await user.type(box(), "stew");
  expect(names(archived)).toEqual(["Old stew (archived)"]);
  expect(await screen.findByRole("button", { name: "All 0" })).toBeVisible();
});

test("signing out removes what this tab kept", async () => {
  const { user } = visit({
    ["POST " + LINKS]: lost,
    "POST /logout": { ok: true },
    "POST /login": { token: "bob" },
    "GET /health": {},
  });
  await list();
  paste(DAL);
  await card("No answer yet about example.com");
  await user.type(box(), "secret");
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await user.click(await screen.findByRole("button", { name: "Sign out" }));
  await screen.findByLabelText("Username");
  expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/example|secret/);
});

test("the next person hears nothing of a late import", async () => {
  const upload = held();
  const { user } = visit({
    "POST /imports": upload.route,
    "POST /logout": { ok: true },
    "POST /login": { token: "bob" },
    "GET /health": {},
  });
  const dialog = await openPanel();
  await user.type(dialog.getByRole("textbox"), "Dal");
  await user.click(dialog.getByRole("button", { name: "Import" }));
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await user.click(await screen.findByRole("button", { name: "Sign out" }));
  await user.type(await screen.findByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "a long password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await list();
  await upload.answer(captured("approved"));
  expect(screen.queryByText(/Coconut dal is saved/)).toBeNull();
});
