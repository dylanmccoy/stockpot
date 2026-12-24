import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./App";
import type { Document, Recipe } from "./api";
import { inTurn, lost, refuse, sent, serve } from "./fakeServer";
import { listed } from "./recipes.fixture";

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
  "GET /recipes": { recipes: [listed(soup), listed(stew)] },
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
/** A route that answers when told to. */
function held() {
  const waiting: Array<(reply: unknown) => void> = [];
  return {
    route: (body: { document?: Document }) =>
      new Promise((resolve) => {
        waiting.push((reply) =>
          resolve(typeof reply === "function" ? reply(body) : reply),
        );
      }),
    answer: (reply: unknown) =>
      act(async () => waiting.splice(0).forEach((send) => send(reply))),
  };
}
const list = (id: string, changes: object = {}) => ({
  id,
  recipe_id: "soup",
  revision_id: "soup1",
  plan_version: 1,
  version: 1,
  created_at: "2026-12-24T10:00:00Z",
  meal: null,
  ...changes,
});

test("a fault in one page leaves the menu working", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { user } = visit("/recipes/soup", {
    // An answer that the page cannot show.
    "GET /recipes": inTurn({ recipes: [null] }, BASE["GET /recipes"]),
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
  expect(await screen.findByRole("button", { name: "Soup" })).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "Something went wrong" }),
  ).toBeNull();
});

const OFFLINE = /Connection interrupted/;
test("Recipes says loading, empty, failed and offline", async () => {
  const slow = held();
  visit("/recipes", {
    "GET /recipes": inTurn(
      slow.route,
      refuse(500, "Out of order"),
      lost,
      { recipes: [] },
      { recipes: [listed(soup)] },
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
  expect(await screen.findByText("No recipes yet.")).toBeVisible();
  expect(screen.queryByText(OFFLINE)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  // Pressing Recipes again looks again, and a failure keeps what is on screen.
  await goTo("Recipes");
  expect(await screen.findByRole("button", { name: "Soup" })).toBeVisible();
  await goTo("Recipes");
  expect(await screen.findByText("Out of order again")).toBeVisible();
  expect(screen.getByRole("button", { name: "Soup" })).toBeVisible();
});

test("Shopping says loading, failed, offline and empty, and names each list", async () => {
  const slow = held();
  visit("/shopping", {
    "GET /recipes?include_archived=true": { recipes: [listed(soup)] },
    "GET /groceries": inTurn(
      slow.route,
      lost,
      { grocery_lists: [] },
      {
        grocery_lists: [
          list("dinner", {
            recipe_id: null,
            meal: {
              id: "m",
              version: 1,
              name: "Sunday",
              dish_titles: ["Soup"],
            },
          }),
          list("unnamed", {
            recipe_id: null,
            meal: {
              id: "n",
              version: 1,
              name: null,
              dish_titles: ["Soup", "Stew"],
            },
          }),
          list("one"),
          list("gone", { recipe_id: "removed" }),
        ],
      },
    ),
  });
  expect(await screen.findByText("Loading your shopping lists…")).toBeVisible();
  await slow.answer(refuse(500, "Not today"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Not today");
  await press("Try again");
  expect(await screen.findByText(OFFLINE)).toBeVisible();
  await press("Retry connection");
  expect(await screen.findByText("No shopping lists yet")).toBeVisible();
  await goTo("Shopping");
  await screen.findByRole("link", { name: "Sunday" });
  const names = within(screen.getByRole("main"))
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);
  expect(names).toEqual([
    ["Sunday", "/shopping/dinner"],
    ["Soup, Stew", "/shopping/unnamed"],
    ["Soup", "/shopping/one"],
    ["Shopping list", "/shopping/gone"],
  ]);
});

test("a device without a connection says so", async () => {
  visit("/recipes");
  await screen.findByRole("button", { name: "Soup" });
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await move(() => window.dispatchEvent(new Event("offline")));
  expect(screen.getByText(OFFLINE)).toBeVisible();
  expect(screen.getByRole("button", { name: "Soup" })).toBeVisible();
  online.mockReturnValue(true);
  await move(() => window.dispatchEvent(new Event("online")));
  expect(screen.queryByText(OFFLINE)).toBeNull();
});

test("a record that is gone or of another household says it was not found", async () => {
  for (const [path, route] of [
    ["/recipes/x", "/recipes/x"],
    ["/recipes/x/edit", "/recipes/x"],
    ["/shopping/x", "/groceries/x"],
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
      "GET /groceries?kind=meal": { grocery_lists: [] },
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
  expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
  // The menu and the fields still work.
  await user.type(screen.getByLabelText("Title"), "!");
  expect(screen.getByLabelText("Title")).toHaveValue("Soup verde!");
  await goTo("Recipes");
  await user.click(await screen.findByRole("button", { name: "Stew" }));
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

test("the menu says which place is open and what cooks", async () => {
  const cook = (id: string, dish: string) => ({
    id,
    meal_name: null,
    dish_titles: [dish],
    paused_at: null,
  });
  visit("/recipes/soup", {
    "GET /cook-sessions": inTurn(
      { cook_sessions: [] },
      { cook_sessions: [cook("a", "Soup")] },
      { cook_sessions: [cook("a", "Soup"), cook("b", "Stew")] },
      { cook_sessions: [] },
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
  const resume = () => screen.queryByRole("link", { name: "Resume cooking" });
  expect(resume()).toBeNull();
  await goTo("Recipes");
  expect(await screen.findByText("Cooking Soup")).toBeVisible();
  expect(resume()).toHaveAttribute("href", "/cooking");
  await goTo("Recipes");
  expect(await screen.findByText("2 cooks are open")).toBeVisible();
  await goTo("Recipes");
  await waitFor(() => expect(resume()).toBeNull());
});
