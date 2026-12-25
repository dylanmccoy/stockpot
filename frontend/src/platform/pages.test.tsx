import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
import { listedCook } from "./cooking/cooking.fixture";
import type { Recipe } from "./api";
import { held, inTurn, lost, refuse, sent, serve } from "./fakeServer";
import { summarized } from "./recipes.fixture";
import { bundleFile, NO_RUNS } from "./renderEvaluations";

afterEach(() => vi.restoreAllMocks());

const recipe = (id: string, title: string, number = 1): Recipe => ({
  id,
  revision_id: id + number,
  number,
  document: { version: 1, title, ingredients: [], steps: [] },
});
const soup = recipe("soup", "Soup");
const stew = recipe("stew", "Stew");
const BASE = {
  "GET /recipe-summaries": { recipes: [summarized(soup), summarized(stew)] },
  "GET /recipes/soup": soup,
  "GET /recipes/stew": stew,
  "GET /preferences/recipe-view": { version: 0, format: "traditional" },
};
/** Opens the app at an address. */
function visit(address: string, routes: Record<string, unknown> = {}) {
  window.history.replaceState(null, "", address);
  const calls = serve({ ...BASE, ...routes });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const address = () => window.location.pathname;
const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));
const goTo = (name: string) =>
  userEvent.click(screen.getByRole("link", { name }));
const move = (by: () => void) => act(async () => by());

test("a fault in one page leaves the menu working", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { user } = visit("/recipes/soup", {
    // An answer that the page cannot show.
    "GET /recipe-summaries": inTurn(
      { recipes: [null] },
      BASE["GET /recipe-summaries"],
    ),
  });
  await screen.findByRole("heading", { name: "Soup" });
  await goTo("Recipes");
  expect(
    await screen.findByRole("heading", { name: "Something went wrong" }),
  ).toBeVisible();
  expect(address()).toBe("/recipes");
  await move(() => window.history.back());
  expect(await screen.findByRole("heading", { name: "Soup" })).toBeVisible();
  await user.click(screen.getByRole("link", { name: "Recipes" }));
  expect(await screen.findByRole("link", { name: "Soup" })).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "Something went wrong" }),
  ).toBeNull();
});

const OFFLINE = /Connection interrupted/;
test("Recipes shows each of its states", async () => {
  const slow = held();
  visit("/recipes", {
    "GET /recipe-summaries": inTurn(
      slow.route,
      refuse(500, "Out of order"),
      lost,
      { recipes: [] },
      { recipes: [summarized(soup)] },
      refuse(500, "Out of order again"),
    ),
  });
  expect(await screen.findByText("Loading your recipes…")).toBeVisible();
  await slow.answer(refuse(500, "Not today"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Not today");
  await press("Try again");
  expect(await screen.findByText("Out of order")).toBeVisible();
  expect(screen.queryByText(OFFLINE)).toBeNull();
  await press("Try again");
  expect(await screen.findByText(OFFLINE)).toBeVisible();
  await press("Retry connection");
  expect(await screen.findByText("No recipes yet")).toBeVisible();
  expect(screen.queryByText(OFFLINE)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  // Pressing Recipes again looks again, and a failure keeps what is on screen.
  await goTo("Recipes");
  expect(await screen.findByRole("link", { name: "Soup" })).toBeVisible();
  await goTo("Recipes");
  expect(await screen.findByText("Out of order again")).toBeVisible();
  expect(screen.getByRole("link", { name: "Soup" })).toBeVisible();
});

test("a device without a connection says so", async () => {
  visit("/recipes");
  await screen.findByRole("link", { name: "Soup" });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await move(() => window.dispatchEvent(new Event("offline")));
  expect(screen.getByText(OFFLINE)).toBeVisible();
  expect(screen.getByRole("link", { name: "Soup" })).toBeVisible();
  online.mockReturnValue(true);
  await move(() => window.dispatchEvent(new Event("online")));
  expect(screen.queryByText(OFFLINE)).toBeNull();
});

test("a record that is gone or of another household says it was not found", async () => {
  for (const [path, route] of [
    ["/recipes/x", "/recipes/x"],
    ["/recipes/x/edit", "/recipes/x"],
    ["/meals/x", "/meals/x"],
    ["/imports/x", "/imports/x"],
    ["/images/x", "/image-sources/x"],
    ["/cooking/x", "/cook-sessions/x"],
  ]) {
    const { unmount } = visit(path, {
      ["GET " + route]: refuse(404, "Not found"),
      "GET /image-sources/x/transcript": refuse(404, "Not found"),
      "GET /image-sources/x/image": refuse(404, "Not found"),
      "GET /meals": { meals: [] },
    });
    expect(
      await screen.findByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Meals" })).toBeVisible();
    expect(address()).toBe(path);
    unmount();
  }
});

test("a late reply stays on its page", async () => {
  const save = held();
  const { user, calls } = visit("/recipes/soup/edit", {
    "PUT /recipes/soup": save.route,
  });
  await user.type(await screen.findByLabelText("Title"), " verde");
  await press("Save recipe");
  expect(screen.getByRole("button", { name: "Saving…" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  // The menu and the fields still work.
  await user.type(screen.getByLabelText("Title"), "!");
  expect(screen.getByLabelText("Title")).toHaveValue("Soup verde!");
  await goTo("Recipes");
  await user.click(await screen.findByRole("link", { name: "Stew" }));
  await screen.findByRole("heading", { name: "Stew" });
  await save.answer(recipe("soup", "Soup verde", 2));
  expect(address()).toBe("/recipes/stew");
  expect(screen.getByRole("heading", { name: "Stew" })).toBeVisible();
  expect(screen.queryByText(/verde/)).toBeNull();
  expect(sent(calls, "PUT /recipes/soup")).toHaveLength(1);
});

test("edits made after coming back survive the late reply", async () => {
  const save = held();
  const { user, calls } = visit("/recipes/soup/edit", {
    "PUT /recipes/soup": save.route,
  });
  await user.type(await screen.findByLabelText("Title"), " one");
  await press("Save recipe");
  await goTo("Meals");
  await move(() => window.history.back());
  const title = await screen.findByLabelText("Title");
  expect(title).toHaveValue("Soup one");
  await user.type(title, " two");
  await save.answer(recipe("soup", "Soup one", 2));
  expect(address()).toBe("/recipes/soup/edit");
  expect(screen.getByLabelText("Title")).toHaveValue("Soup one two");
  expect(JSON.stringify({ ...sessionStorage })).toContain("Soup one two");
  // Saving sends the first save again, which the server recognizes by its key.
  await press("Save recipe");
  await waitFor(() => expect(sent(calls, "PUT /recipes/soup")).toHaveLength(2));
  const [first, again] = sent(calls, "PUT /recipes/soup");
  expect(again.body).toEqual(first.body);
  await save.answer(recipe("soup", "Soup one", 2));
  expect(await screen.findByLabelText("Title")).toHaveValue("Soup one two");
});

test("what is typed while it saves goes into the next save without a question", async () => {
  const save = held();
  const { user, calls } = visit("/recipes/new", {
    "POST /recipes": save.route,
  });
  await user.type(await screen.findByLabelText("Title"), "Soup");
  await press("Save recipe");
  await user.type(screen.getByLabelText("Title"), " verde");
  await save.answer(soup);
  await waitFor(() => expect(address()).toBe("/recipes/soup/edit"));
  expect(await screen.findByLabelText("Title")).toHaveValue("Soup verde");
  expect(screen.queryByRole("button", { name: /Keep my draft/ })).toBeNull();
  await press("Save recipe");
  await waitFor(() =>
    expect(sent(calls, "PUT /recipes/soup")[0]?.body).toMatchObject({
      base_revision: "soup1",
      document: { title: "Soup verde" },
    }),
  );
});

test("a recipe saved after going back to it shows the saved one", async () => {
  const save = held();
  const { user } = visit("/recipes/soup", {
    "GET /recipes/soup": inTurn(soup, recipe("soup", "Soup verde", 2)),
    "PUT /recipes/soup": save.route,
  });
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
  await user.type(await screen.findByLabelText("Title"), " verde");
  await press("Save recipe");
  await move(() => window.history.back());
  await screen.findByRole("heading", { name: "Soup" });
  await save.answer(recipe("soup", "Soup verde", 2));
  expect(
    await screen.findByRole("heading", { name: "Soup verde" }),
  ).toBeVisible();
  expect(screen.getByText("Revision 2")).toBeVisible();
});

/** Leaves the editor of a recipe while it saves, for another page of that recipe. */
async function leaveWhileSaving(
  button: string,
  routes: Record<string, unknown>,
) {
  const save = held();
  const { user, calls } = visit("/recipes/soup", {
    "GET /recipes/soup": inTurn(soup, recipe("soup", "Soup verde", 2)),
    "PUT /recipes/soup": save.route,
    ...routes,
  });
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
  await user.type(await screen.findByLabelText("Title"), " verde");
  await press("Save recipe");
  await move(() => window.history.back());
  await user.click(await screen.findByRole("button", { name: button }));
  const finish = async () => {
    await save.answer(recipe("soup", "Soup verde", 2));
    await waitFor(() =>
      expect(sent(calls, "GET /recipes/soup")).toHaveLength(2),
    );
  };
  return { user, calls, finish };
}
const text = (content: string, revision_id: string) => ({
  format: "yaml",
  revision_id,
  content,
});

test("text opened before a late save never overwrites it", async () => {
  const { user, calls, finish } = await leaveWhileSaving("Edit YAML / JSON", {
    "GET /recipes/soup/export?format=yaml": text("title: Soup", "soup1"),
    "POST /interchange/preview": {
      valid: true,
      conflict: false,
      errors: [],
      document: soup.document,
    },
    "PUT /recipes/soup/interchange": refuse(409, {
      code: "recipe_changed",
      message: "The recipe changed",
    }),
  });
  const field = await screen.findByLabelText("Recipe YAML document");
  await user.type(field, " rossa");
  await finish();
  expect(field).toHaveValue("title: Soup rossa");
  await press("Validate preview");
  await user.click(await screen.findByRole("button", { name: "Approve save" }));
  expect(await screen.findByText(/^This recipe changed\./)).toBeVisible();
  for (const route of [
    "POST /interchange/preview",
    "PUT /recipes/soup/interchange",
  ])
    expect(sent(calls, route)[0].body.base_revision).toBe("soup1");
  expect(field).toHaveValue("title: Soup rossa");
});

test("text that is newer than the recipe on screen saves onto its own revision", async () => {
  const { user, calls } = visit("/recipes/soup/edit-text", {
    "GET /recipes/soup/export?format=yaml": text("title: Soup verde", "soup2"),
    "POST /interchange/preview": { valid: true, errors: [], conflict: false },
  });
  await user.type(await screen.findByLabelText("Recipe YAML document"), "!");
  await press("Validate preview");
  await waitFor(() =>
    expect(
      sent(calls, "POST /interchange/preview")[0]?.body.base_revision,
    ).toBe("soup2"),
  );
});

test("an export follows a late save", async () => {
  const { finish } = await leaveWhileSaving("Export YAML", {
    "GET /recipes/soup/export?format=yaml": inTurn(
      text("title: Soup", "soup1"),
      text("title: Soup verde", "soup2"),
    ),
  });
  await screen.findByText(/title: Soup/);
  await finish();
  expect(await screen.findByText(/title: Soup verde/)).toBeVisible();
});

test("a recipe that cannot load says so", async () => {
  visit("/recipes/soup", {
    "GET /recipes/soup": refuse(500, "Out of order"),
  });
  expect(await screen.findByText(/could not load/)).toBeVisible();
  expect(screen.getByText("Out of order")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a new recipe that was saved after leaving is not in the next new recipe", async () => {
  const save = held();
  const { user, calls } = visit("/recipes/new", {
    "POST /recipes": save.route,
  });
  await user.type(await screen.findByLabelText("Title"), "Soup");
  await press("Save recipe");
  await goTo("Recipes");
  await save.answer(soup);
  await user.click(await screen.findByRole("button", { name: "New recipe" }));
  expect(await screen.findByLabelText("Title")).toHaveValue("");

  // Back before the reply: nothing can be typed until it is known what was saved.
  await user.type(screen.getByLabelText("Title"), "Stew");
  await press("Save recipe");
  await goTo("Recipes");
  await user.click(await screen.findByRole("button", { name: "New recipe" }));
  expect(await screen.findByText("Checking your last save…")).toBeVisible();
  expect(screen.queryByLabelText("Title")).toBeNull();
  await save.answer(stew);
  await waitFor(() => expect(address()).toBe("/recipes/stew"));
  const [, first, again] = sent(calls, "POST /recipes");
  expect(again.body).toEqual(first.body);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("Stew");
});

test("a new recipe whose save cannot be checked keeps its text", async () => {
  const { user } = visit("/recipes/new", { "POST /recipes": lost });
  await user.type(await screen.findByLabelText("Title"), "Soup");
  await press("Save recipe");
  await screen.findByText(OFFLINE);
  await goTo("Recipes");
  await user.click(await screen.findByRole("button", { name: "New recipe" }));
  expect(await screen.findByLabelText("Title")).toHaveValue("Soup");
  expect(screen.getByRole("alert")).toBeVisible();
});

test("“Retry connection” asks the server also after a lost save", async () => {
  const cooks = vi.fn(() => ({ cook_sessions: [] }));
  const { user } = visit("/recipes/new", {
    "POST /recipes": lost,
    "GET /cook-sessions": cooks,
  });
  await user.type(await screen.findByLabelText("Title"), "Soup");
  await press("Save recipe");
  await screen.findByText(OFFLINE);
  const before = cooks.mock.calls.length;
  await press("Retry connection");
  await waitFor(() => expect(screen.queryByText(OFFLINE)).toBeNull());
  expect(cooks.mock.calls.length).toBe(before + 1);
  expect(screen.getByLabelText("Title")).toHaveValue("Soup");
});

test("lines pasted while it saves keep the editor open", async () => {
  for (const [path, method] of [
    ["/recipes/new", "POST /recipes"],
    ["/recipes/soup/edit", "PUT /recipes/soup"],
  ]) {
    const save = held();
    const { user, calls, unmount } = visit(path, {
      [method]: save.route,
      "PUT /recipes/soup": save.route,
    });
    await user.type(await screen.findByLabelText("Title"), " verde");
    await press("Save recipe");
    await press("Paste ingredients");
    await user.type(screen.getByLabelText("One item per line"), "1 onion");
    await save.answer(recipe("soup", "Soup verde", 2));
    await waitFor(() => expect(address()).toBe("/recipes/soup/edit"));
    expect(await screen.findByLabelText("One item per line")).toHaveValue(
      "1 onion",
    );
    await press("Save recipe");
    await waitFor(() =>
      expect(sent(calls, "PUT /recipes/soup").pop()?.body).toMatchObject({
        base_revision: "soup2",
        document: { ingredients: [{ text: "1 onion" }] },
      }),
    );
    await save.answer(recipe("soup", "Soup verde", 3));
    await waitFor(() => expect(address()).toBe("/recipes/soup"));
    unmount();
  }
});

test("a late refusal for one picture says nothing about the next", async () => {
  // jsdom draws no pictures.
  URL.createObjectURL = () => "blob:card";
  URL.revokeObjectURL = () => undefined;
  const save = held();
  const record = (id: string) => ({
    ["GET /image-sources/" + id]: {
      id,
      state: "review",
      version: 1,
      attribution: null,
      captured_at: "2026-12-24T10:00:00Z",
      recipe_id: null,
      recipe_removed: false,
      transcript_id: id,
      origin: null,
      approved_version: null,
      width: 9,
      height: 9,
      recognition: null,
      local: {
        configured: false,
        images: false,
        destination: null,
        reason: "Off",
        can_recognize: false,
        worker: { alive: false },
      },
    },
    ["GET /image-sources/" + id + "/transcript"]: {
      text: "Card " + id,
      version: 1,
      reading: {
        document: { title: "Card", ingredients: [], steps: [] },
        unassigned: [],
        warnings: [],
      },
    },
    ["GET /image-sources/" + id + "/image"]: () => new Response("stored"),
  });
  const { user } = visit("/images/b", {
    ...record("a"),
    ...record("b"),
    "PATCH /image-sources/a/transcript": save.route,
    "PUT /image-sources/a/transcript": save.route,
  });
  expect(await screen.findByLabelText("Transcription")).toHaveValue("Card b");
  await move(() => {
    // As the router would, so Back leads to another entry.
    window.history.pushState({ key: "a" }, "", "/images/a");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Transcription")).toHaveValue("Card a"),
  );
  await user.type(screen.getByLabelText("Transcription"), "!");
  await press("Save text");
  await move(() => window.history.back());
  await waitFor(() =>
    expect(screen.getByLabelText("Transcription")).toHaveValue("Card b"),
  );
  await save.answer(refuse(404, "Not found"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText("Transcription")).toHaveValue("Card b");
  await user.type(screen.getByLabelText("Transcription"), "!");
  expect(screen.getByRole("button", { name: "Save text" })).toBeEnabled();
});

test("the menu says which place is open, and the bar what cooks", async () => {
  const read_at = new Date().toISOString();
  const cook = (id: string, title: string) =>
    listedCook({ id, dish_titles: [title] });
  visit("/recipes/soup", {
    "GET /cook-sessions": inTurn(
      { cook_sessions: [], read_at },
      { cook_sessions: [cook("a", "Soup")], read_at },
      { cook_sessions: [cook("b", "Stew"), cook("a", "Soup")], read_at },
      { cook_sessions: [], read_at },
    ),
  });
  await screen.findByRole("heading", { name: "Soup" });
  const menu = screen.getByRole("navigation", { name: "Pages" });
  expect(
    within(menu)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("aria-current")]),
  ).toEqual([
    ["Recipes", "page"],
    ["Meals", null],
    ["Shopping", null],
    ["Stock", null],
  ]);
  const bar = () => screen.queryByRole("region", { name: "Cooking now" });
  expect(bar()).toBeNull();
  await goTo("Recipes");
  await waitFor(() => expect(bar()).toHaveTextContent("Cooking Soup"));
  await goTo("Recipes");
  await waitFor(() =>
    expect(bar()).toHaveTextContent("Cooking StewCooking Soup"),
  );
  await goTo("Recipes");
  await waitFor(() => expect(bar()).toBeNull());
});

const MODE = "/preferences/interface";
const chef = { version: 1, mode: "chef" };
const dev = { version: 2, mode: "dev" };
const HOUSEHOLD = "/preferences/household";
const dinner = (version: number, dinner_at: string) => ({ version, dinner_at });
const saveDinner = () => press("Save dinner time");
const dinnerField = () => screen.findByLabelText("We eat at");
const typeDinner = async (time: string) =>
  fireEvent.change(await dinnerField(), { target: { value: time } });
const devMode = () => screen.findByRole("checkbox", { name: "Dev mode" });

test("Settings shows each of its states", async () => {
  const slow = held();
  visit("/settings", {
    ["GET " + MODE]: inTurn(slow.route, lost, chef),
    ["GET " + HOUSEHOLD]: inTurn(slow.route, dinner(0, "18:30")),
    "GET /account": inTurn(slow.route, { username: "alice" }),
    "GET /join-codes": inTurn(slow.route, { join_codes: [] }),
  });
  for (const words of [
    "Loading your mode…",
    "Loading the dinner time…",
    "Loading your account…",
    "Loading the open codes…",
  ])
    expect(screen.getByText(words)).toBeVisible();
  await slow.answer(refuse(500, "Not today"));
  expect(screen.getAllByText(/Not today/)).toHaveLength(4);
  expect(screen.getByText("Your mode could not load.")).toBeVisible();
  // Trying one again leaves the others alone.
  const dinnerTime = within(
    screen.getByRole("region", { name: "Dinner time" }),
  );
  await userEvent.click(dinnerTime.getByRole("button", { name: "Try again" }));
  expect(await dinnerField()).toHaveValue("18:30");
  await press("Load account again");
  expect(await screen.findByText("Signed in as alice.")).toBeVisible();
  await press("Load join codes again");
  expect(await screen.findByText("No join code is open.")).toBeVisible();
  await press("Try again");
  expect(await screen.findByText(OFFLINE)).toBeVisible();
  await press("Retry connection");
  expect(await devMode()).not.toBeChecked();
  expect(screen.queryByText(OFFLINE)).toBeNull();
});

test.each([
  ["while everything loads", () => new Promise(() => {})],
  ["after a failed read", refuse(500, "Not today")],
  ["offline", lost],
])("signing out waits for nothing · %s", async (_when, answer) => {
  visit("/settings", {
    ["GET " + MODE]: answer,
    ["GET " + HOUSEHOLD]: answer,
    "GET /account": answer,
    "GET /join-codes": answer,
    "POST /logout": answer,
  });
  await press("Sign out");
  expect(await screen.findByLabelText("Username")).toBeVisible();
  expect(sessionStorage.getItem("platform-token")).toBeNull();
  expect(address()).toBe("/recipes");
});

test("an empty dinner time is not sent", async () => {
  const { calls } = visit("/settings");
  expect(await dinnerField()).toHaveValue("18:30");
  await typeDinner("");
  await saveDinner();
  expect(await dinnerField()).toHaveAccessibleDescription("Enter a time");
  expect(await dinnerField()).toBeInvalid();
  await typeDinner("19:15");
  expect(await dinnerField()).toBeValid();
  expect(sent(calls, "PUT " + HOUSEHOLD)).toEqual([]);
});

test("a lost reply saves the dinner time once", async () => {
  const { calls, unmount } = visit("/settings", {
    ["GET " + HOUSEHOLD]: inTurn(dinner(3, "18:30"), dinner(4, "19:15")),
    ["PUT " + HOUSEHOLD]: inTurn(lost, dinner(4, "19:15")),
  });
  await typeDinner("19:15");
  await saveDinner();
  expect(await screen.findByText(/does not know whether/)).toBeVisible();
  expect(screen.queryByText("Saved.")).toBeNull();
  await saveDinner();
  expect(await screen.findByText("Saved.")).toBeVisible();
  const puts = sent(calls, "PUT " + HOUSEHOLD);
  expect(puts).toHaveLength(2);
  expect(puts[0].body).toEqual(puts[1].body);
  expect(puts[0].body).toMatchObject({ version: 3, dinner_at: "19:15" });
  expect(screen.queryByText(/Someone changed/)).toBeNull();
  unmount();

  // The same, but the page is loaded again before the second try.
  const first = visit("/settings", {
    ["GET " + HOUSEHOLD]: dinner(3, "18:30"),
    ["PUT " + HOUSEHOLD]: lost,
  });
  await typeDinner("19:15");
  await saveDinner();
  await screen.findByText(/does not know whether/);
  first.unmount();
  const second = visit("/settings", {
    ["GET " + HOUSEHOLD]: dinner(4, "19:15"),
    ["PUT " + HOUSEHOLD]: dinner(4, "19:15"),
  });
  expect(await dinnerField()).toHaveValue("19:15");
  expect(screen.queryByText(/Someone changed|does not know/)).toBeNull();
  const again = sent(second.calls, "PUT " + HOUSEHOLD);
  expect(again.map((call) => call.body)).toEqual(
    sent(first.calls, "PUT " + HOUSEHOLD).map((call) => call.body),
  );
});

test("a conflict keeps the typed time, also after a reload", async () => {
  const taken = refuse(409, {
    code: "household_settings_changed",
    message: "The household settings changed",
    version: 4,
  });
  const { calls, unmount } = visit("/settings", {
    ["GET " + HOUSEHOLD]: inTurn(dinner(3, "18:30"), dinner(4, "19:15")),
    ["PUT " + HOUSEHOLD]: taken,
  });
  await typeDinner("18:00");
  await saveDinner();
  expect(
    await screen.findByText(/^Someone changed it to 7:15 PM/),
  ).toBeVisible();
  expect(await dinnerField()).toHaveValue("18:00");
  expect(sent(calls, "PUT " + HOUSEHOLD)).toHaveLength(1);
  unmount();
  const later = visit("/settings", {
    ["GET " + HOUSEHOLD]: dinner(4, "19:15"),
    ["PUT " + HOUSEHOLD]: dinner(5, "18:00"),
  });
  expect(
    await screen.findByText(/^Someone changed it to 7:15 PM/),
  ).toBeVisible();
  expect(await dinnerField()).toHaveValue("18:00");
  await saveDinner();
  expect(await screen.findByText("Saved.")).toBeVisible();
  expect(sent(later.calls, "PUT " + HOUSEHOLD)[0].body).toMatchObject({
    version: 4,
    dinner_at: "18:00",
  });
});

test("taking the other time drops the typed one", async () => {
  visit("/settings", {
    ["GET " + HOUSEHOLD]: inTurn(dinner(3, "18:30"), dinner(4, "19:15")),
    ["PUT " + HOUSEHOLD]: refuse(409, {
      code: "household_settings_changed",
      message: "The household settings changed",
      version: 4,
    }),
  });
  await typeDinner("18:00");
  await saveDinner();
  await userEvent.click(
    await screen.findByRole("button", { name: /^Use 7:15/ }),
  );
  expect(await dinnerField()).toHaveValue("19:15");
  expect(await dinnerField()).toHaveFocus();
  expect(screen.queryByText(/Someone changed|Saved/)).toBeNull();
});

test("a lost reply, then another time", async () => {
  const { calls } = visit("/settings", {
    ["GET " + HOUSEHOLD]: inTurn(dinner(3, "18:30"), dinner(5, "20:00")),
    ["PUT " + HOUSEHOLD]: inTurn(lost, dinner(4, "19:15"), dinner(5, "20:00")),
  });
  await typeDinner("19:15");
  await saveDinner();
  await screen.findByText(/does not know whether/);
  await typeDinner("20:00");
  await saveDinner();
  expect(await screen.findByText("Saved.")).toBeVisible();
  expect(await dinnerField()).toHaveValue("20:00");
  expect(sent(calls, "PUT " + HOUSEHOLD).map(({ body }) => body)).toMatchObject(
    [
      { version: 3, dinner_at: "19:15" },
      { version: 3, dinner_at: "19:15" },
      { version: 4, dinner_at: "20:00" },
    ],
  );
});

test("a time typed while another one saves", async () => {
  const slow = held();
  visit("/settings", {
    ["GET " + HOUSEHOLD]: dinner(3, "18:30"),
    ["PUT " + HOUSEHOLD]: slow.route,
  });
  await typeDinner("19:15");
  await saveDinner();
  await typeDinner("20:00");
  await slow.answer(dinner(4, "19:15"));
  expect(
    await screen.findByText("7:15 PM was saved, but not what you typed since."),
  ).toBeVisible();
  expect(await dinnerField()).toHaveValue("20:00");
});

test("a lost reply, then someone else saved", async () => {
  visit("/settings", {
    ["GET " + HOUSEHOLD]: inTurn(dinner(3, "18:30"), dinner(5, "20:00")),
    ["PUT " + HOUSEHOLD]: inTurn(lost, dinner(4, "19:15")),
  });
  await typeDinner("19:15");
  await saveDinner();
  await screen.findByText(/does not know whether/);
  await saveDinner();
  expect(
    await screen.findByText(
      /^7:15 PM was saved\. Then someone changed it to 8:00 PM\.$/,
    ),
  ).toBeVisible();
  expect(await dinnerField()).toHaveValue("20:00");
});

test("the mode changes once confirmed", async () => {
  const slow = held();
  const { calls } = visit("/settings", {
    ["GET " + MODE]: chef,
    ["PUT " + MODE]: slow.route,
  });
  const box = await devMode();
  await userEvent.click(box);
  expect(await screen.findByText("Saving…")).toBeVisible();
  expect(box).not.toBeChecked();
  expect(screen.queryByRole("link", { name: "Evaluation runs" })).toBeNull();
  expect(screen.queryByRole("link", { name: /two models/ })).toBeNull();
  // A second press meanwhile does nothing.
  await userEvent.click(box);
  await slow.answer(dev);
  expect(box).toBeChecked();
  expect(screen.getByText("Saved. Dev mode is on.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Evaluation runs" })).toBeVisible();
  expect(screen.getByRole("link", { name: /two models/ })).toBeVisible();
  expect(sent(calls, "PUT " + MODE)).toHaveLength(1);
});

test("a mode without an answer", async () => {
  const { calls } = visit("/settings", {
    ["GET " + MODE]: inTurn(chef, dev),
    ["PUT " + MODE]: inTurn(lost, dev),
  });
  const box = await devMode();
  await userEvent.click(box);
  expect(await screen.findByText(/^The change is not confirmed/)).toBeVisible();
  expect(box).not.toBeChecked();
  await userEvent.click(box);
  await waitFor(() => expect(box).toBeChecked());
  expect(screen.queryByText(/not confirmed/)).toBeNull();
  const puts = sent(calls, "PUT " + MODE).map((call) => call.body);
  expect(puts).toHaveLength(2);
  expect(puts[0]).toEqual(puts[1]);
});

test("a mode changed on another device", async () => {
  const { calls } = visit("/settings", {
    ["GET " + MODE]: inTurn(chef, { version: 3, mode: "chef" }),
    ["PUT " + MODE]: inTurn(
      refuse(409, {
        code: "interface_preferences_changed",
        message: "Changed",
        version: 3,
      }),
      { version: 4, mode: "dev" },
    ),
  });
  await userEvent.click(await devMode());
  expect(
    await screen.findByText(/changed on another device.*Dev mode is off/),
  ).toBeVisible();
  expect(await devMode()).not.toBeChecked();
  await userEvent.click(await devMode());
  expect(await screen.findByText("Saved. Dev mode is on.")).toBeVisible();
  expect(sent(calls, "PUT " + MODE)[1].body).toMatchObject({ version: 3 });
});

test("a mode without an answer that was changed since", async () => {
  visit("/settings", {
    ["GET " + MODE]: inTurn(chef, { version: 3, mode: "chef" }),
    ["PUT " + MODE]: inTurn(lost, dev),
  });
  await userEvent.click(await devMode());
  await screen.findByText(/^The change is not confirmed/);
  await userEvent.click(await devMode());
  expect(
    await screen.findByText(/changed on another device.*Dev mode is off/),
  ).toBeVisible();
  expect(await devMode()).not.toBeChecked();
});

const DEV_ONLY = /show only in dev mode/;
const TOOLS = [
  ["/evaluations", "Evaluation runs"],
  ["/evaluations/compare", "Compare two models"],
  ["/evaluations/export", "Evaluation bundle"],
  ["/evaluations/import", "Import evaluation bundle"],
  ["/evaluations/training", "Training examples"],
  ["/evaluations/challenges", "Challenge cases"],
];
const CASE_TOOLS = [
  ["Export cases", "/evaluations/export", "/evaluation-bundles/choices"],
  ["Import cases", "/evaluations/import", "/evaluation-namespaces"],
  [
    "Export training examples",
    "/evaluations/training",
    "/training-exports/choices",
  ],
  ["Review challenge cases", "/evaluations/challenges", "/challenges"],
];
const technical = ({ path }: { path: string }) =>
  /^\/(evaluation|training|challenges)/.test(path);
test.each(
  TOOLS.flatMap(([address, name]) => [
    ["chef", chef, address, name] as const,
    ["dev", dev, address, name] as const,
  ]),
)(
  "nothing technical shows before the mode is known · %s",
  async (_mode, mode, address, name) => {
    const slow = held();
    const { calls } = visit(address, {
      ["GET " + MODE]: slow.route,
    });
    expect(await screen.findByText("Loading this page…")).toBeVisible();
    expect(screen.queryByText(DEV_ONLY)).toBeNull();
    await goTo("Recipes");
    expect(await screen.findByRole("link", { name: "Soup" })).toBeVisible();
    expect(screen.queryByText("⋯ Advanced import")).toBeNull();
    await slow.answer(mode);
    expect(!!screen.queryByText("⋯ Advanced import")).toBe(mode === dev);
    await move(() => window.history.back());
    if (mode === dev) expect(await screen.findByLabelText(name)).toBeVisible();
    else {
      expect(await screen.findByText(DEV_ONLY)).toBeVisible();
      expect(calls.filter(technical)).toEqual([]);
    }
  },
);

test.each(TOOLS)("a mode that cannot load · %s", async (address, name) => {
  visit(address, {
    ["GET " + MODE]: inTurn(refuse(500, "Not today"), dev),
  });
  expect(await screen.findByText("Your mode could not load.")).toBeVisible();
  expect(screen.queryByText(DEV_ONLY)).toBeNull();
  await goTo("Recipes");
  expect(await screen.findByRole("link", { name: "Soup" })).toBeVisible();
  expect(screen.queryByText("⋯ Advanced import")).toBeNull();
  await move(() => window.history.back());
  await screen.findByText("Your mode could not load.");
  await press("Try again");
  expect(await screen.findByLabelText(name)).toBeVisible();
});

test("late replies never reach the next person", async () => {
  const mode = held();
  const time = held();
  const { user } = visit("/settings", {
    ["GET " + MODE]: inTurn(mode.route, chef),
    ["GET " + HOUSEHOLD]: inTurn(time.route, dinner(0, "18:30")),
    "POST /logout": { ok: true },
    "POST /login": { token: "bob" },
  });
  await press("Sign out");
  await user.type(await screen.findByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "password123");
  await press("Sign in");
  await screen.findByRole("link", { name: "Soup" });
  await goTo("Settings");
  expect(await dinnerField()).toHaveValue("18:30");
  await mode.answer(dev);
  await time.answer(dinner(9, "21:00"));
  expect(await devMode()).not.toBeChecked();
  expect(await dinnerField()).toHaveValue("18:30");
});

async function signInAs(name: string) {
  await goTo("Settings");
  await press("Sign out");
  await userEvent.type(await screen.findByLabelText("Username"), name);
  await userEvent.type(screen.getByLabelText("Password"), "password123");
  await press("Sign in");
  await screen.findByRole("link", { name: "Soup" });
}
const SESSIONS = {
  "POST /logout": { ok: true },
  "POST /login": { token: "bob" },
};

test("the tools open while the runs cannot load", async () => {
  visit("/evaluations", {
    "GET /evaluation-runs": refuse(500, "No runs today"),
  });
  await screen.findByText(/No runs today/);
  for (const [opener, at] of CASE_TOOLS) {
    await press(opener);
    expect(address()).toBe(at);
    await press(screen.getByRole("button", { name: /^Close / }).textContent!);
    expect(address()).toBe("/evaluations");
    expect(await screen.findByRole("button", { name: opener })).toHaveFocus();
  }
});

test.each(CASE_TOOLS)(
  "each tool asks only for its own · %s",
  async (_opener, at, path) => {
    const { calls } = visit(at);
    await screen.findAllByRole("alert");
    expect(calls.filter(technical).map((call) => call.path)).toEqual([path]);
  },
);

test.each(CASE_TOOLS)(
  "a late list never reaches the next person · %s",
  async (opener, at, path) => {
    const slow = held();
    visit(at, {
      ...SESSIONS,
      ["GET " + path]: inTurn(slow.route, refuse(500, "Only for bob")),
    });
    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        "/api" + path,
        expect.anything(),
      ),
    );
    await signInAs("bob");
    await goTo("Settings");
    await userEvent.click(await screen.findByRole("link", { name: opener }));
    await screen.findByText(/Only for bob/);
    await slow.answer(refuse(500, "Only for alice"));
    expect(screen.queryByText(/Only for alice/)).toBeNull();
    expect(screen.getByText(/Only for bob/)).toBeVisible();
  },
);

const IMPORT = "POST /evaluation-bundles/import";
const importing = {
  ...SESSIONS,
  "GET /evaluation-namespaces": NO_RUNS["GET /evaluation-namespaces"],
  [IMPORT + "/preview"]: {
    dataset_version: "p09-1",
    byte_size: 1,
    case_count: 2,
    attachment_count: 0,
    split_counts: {},
    cases: [],
  },
  [IMPORT]: lost,
};
async function importOnce() {
  await userEvent.upload(
    await screen.findByLabelText(/^Bundle file/),
    bundleFile("a"),
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Import 2 cases" }),
  );
  await screen.findByText(/could not be imported/);
}
const importKeys = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => url === "/api/evaluation-bundles/import")
    .map(
      ([, init]) =>
        (init!.headers as Record<string, string>)["X-Operation-Key"],
    );

test("an import without an answer keeps its key on other pages", async () => {
  visit("/evaluations/import", importing);
  await importOnce();
  await goTo("Recipes");
  await screen.findByRole("link", { name: "Soup" });
  await move(() => window.history.back());
  await importOnce();
  const [first, second] = importKeys();
  expect(first).toMatch(/.{36}/);
  expect(second).toBe(first);
  expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage))
    .not // Only in memory.
    .toContain(first);
});

test("the next person gets a new key", async () => {
  visit("/evaluations/import", importing);
  await importOnce();
  await signInAs("bob");
  await goTo("Settings");
  await userEvent.click(
    await screen.findByRole("link", { name: "Import cases" }),
  );
  await importOnce();
  const [first, second] = importKeys();
  expect(second).toMatch(/.{36}/);
  expect(second).not.toBe(first);
});

/** The history of the soup, with this many versions. */
const versions = (count: number) => ({
  current: "soup" + count,
  revisions: Array.from({ length: count }, (_, i) => ({
    ...{ id: "soup" + (count - i), number: count - i, parent_id: null },
    ...{ actor: "bob", created_at: "2026-12-24T12:00:00+00:00", reason: null },
    ...{ document: soup.document, summary: [] },
  })),
  related: [],
});
const CHANGED = {
  ...{ code: "recipe_changed", message: "Recipe changed." },
};
/** Alice opened version 2. Bob saved version 3 after that. */
const overtaken = (route: string, made: Recipe) => ({
  "GET /recipes/soup": inTurn(
    recipe("soup", "Soup", 2),
    recipe("soup", "Soup", 3),
  ),
  "GET /recipes/soup/history": inTurn(versions(2), versions(3)),
  [route]: inTurn(refuse(409, CHANGED), lost, made),
});
test.each([
  {
    ...{ name: "Bring back version 1", button: "Bring back" },
    ...{ action: "restore", made: recipe("soup", "Soup", 4) },
  },
  {
    ...{ name: "Make a variant from version 1", button: "Make a variant" },
    ...{ action: "variants", made: recipe("copy", "Mild soup") },
  },
])(
  "someone else saved while a version was chosen: $name",
  async ({ name, button, action, made }) => {
    const route = `POST /recipes/soup/${action}`;
    const { calls } = visit("/recipes/soup/history", overtaken(route, made));
    await userEvent.click(await screen.findByRole("button", { name }));
    const dialog = within(await screen.findByRole("dialog"));
    await userEvent.type(dialog.getByLabelText("Why (optional)"), "Less salt");
    if (action === "variants")
      await userEvent.type(dialog.getByLabelText("Its name"), "Mild soup");
    const again = () =>
      userEvent.click(dialog.getByRole("button", { name: button }));
    await again();
    await dialog.findByText(/^Someone changed this recipe meanwhile/);
    // Their version is on the page behind.
    expect(
      await screen.findByRole("heading", { name: /^Version 3/, hidden: true }),
    ).toBeInTheDocument();
    expect(dialog.getByLabelText("Why (optional)")).toHaveValue("Less salt");
    await again();
    await dialog.findByText(/^The server gave no answer/);
    await again();
    await waitFor(() => expect(address()).toBe("/recipes/" + made.id));
    if (action === "restore") await screen.findByText("Version 1 is back");
    const [first, second, third] = sent(calls, route).map(({ body }) => body);
    expect(first).toMatchObject({
      ...{ base_revision: "soup2", revision_id: "soup1", reason: "Less salt" },
      ...(action === "variants" && { title: "Mild soup" }),
    });
    expect(second).toEqual({
      ...first,
      ...{ base_revision: "soup3", operation_id: expect.any(String) },
    });
    expect(third).toEqual(second);
  },
);
