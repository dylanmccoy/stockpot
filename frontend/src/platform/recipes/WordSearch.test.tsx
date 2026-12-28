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
import { App } from "../App";
import {
  held,
  inTurn,
  lost,
  refuse,
  serve,
  signOut,
  type Call,
} from "../fakeServer";
import { cardOf, listed, summarized } from "../recipes.fixture";
import type { ShownRecipe } from "./words";

const recipe = (title: string, changes: Partial<ShownRecipe> = {}) =>
  summarized(
    {
      id: title.toLowerCase(),
      revision_id: "of " + title,
      document: { title },
    },
    changes,
  );
const ALL = [
  recipe("Cumin bread"),
  recipe("Dal", { total_minutes: 20 }),
  recipe("Pilaf"),
  recipe("Stew", { total_minutes: 20, status: "missing", missing_count: 1 }),
];
const list = (...recipes: ShownRecipe[]) => ({
  "GET /recipe-cards": { recipes: recipes.map(cardOf) },
  "GET /recipe-summaries": { recipes },
});
const URL = "/recipe-words?q=";
const asks = (words: string) => "GET " + URL + encodeURIComponent(words);
const line = (before: string, word: string, after = "") => [
  before,
  word,
  after,
];
const CUMIN = {
  recipes: [
    { id: "cumin bread", lines: [] },
    { id: "stew", lines: [line("Add the ", "cumin", " and simmer.")] },
    { id: "dal", lines: [line("1 tsp ", "cumin")] },
    { id: "unknown", lines: [line("", "cumin")] },
  ],
};
const MORE = "More recipes with these words";
const LOOKING = "Looking in ingredients and steps…";
const NOT_SEARCHED = "Ingredients and steps were not searched.";
const NOTHING = "No recipe matches. Try another word or filter.";

function visit(routes: Record<string, unknown> = {}) {
  window.history.replaceState(null, "", "/recipes");
  const calls = serve({ ...list(...ALL), [asks("cumin")]: CUMIN, ...routes });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const box = () => screen.getByRole("searchbox");
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const titles = (name = "Recipes") =>
  screen
    .queryAllByRole("list", { name })
    .flatMap((each) => within(each).queryAllByRole("heading", { level: 2 }))
    .map((heading) => heading.textContent);
const shows = (...names: string[]) =>
  waitFor(() => expect(titles()).toEqual(names));
const others = (...names: string[]) =>
  waitFor(() => expect(titles(MORE)).toEqual(names));
const chips = () =>
  within(screen.getByRole("group", { name: "Show" }))
    .getAllByRole("button")
    .map((chip) => chip.textContent);
const asked = (calls: Call[]) =>
  calls
    .map(({ path }) => path)
    .filter((path) => path.startsWith(URL))
    .map((path) => decodeURIComponent(path.slice(URL.length)));
const ready = () => shows(...ALL.map(({ title }) => title));
/** Longer than the typing has to rest. */
const rest = () => act(async () => new Promise((end) => setTimeout(end, 300)));
const said = (text: string) =>
  screen.getAllByText(text).filter((each) => each.closest("[role=status]"))
    .length;

afterEach(() => vi.restoreAllMocks());

test("the server adds what the titles lack", async () => {
  const slow = held();
  const { user, calls } = visit({ [asks("cumin")]: slow.route });
  await ready();
  await waitFor(() => expect(chips()[0]).toBe("All 4"));
  await user.type(box(), "cumin");
  // The titles answer at once.
  expect(titles()).toEqual(["Cumin bread"]);
  expect(chips()).toEqual(["All 1", "Can make now 1", "30 min or less "]);
  expect(screen.getByRole("heading", { name: MORE })).toBeVisible();
  expect(
    screen.getByText(LOOKING, { selector: "[aria-hidden]" }),
  ).toBeVisible();
  await waitFor(() => expect(asked(calls)).toEqual(["cumin"]));
  expect(said(LOOKING)).toBe(1);
  await slow.answer(CUMIN);
  await others("Dal", "Stew");
  expect(titles()).toEqual(["Cumin bread"]);
  expect(chips()).toEqual(["All 3", "Can make now 2", "30 min or less 2"]);
  expect(screen.queryByText(LOOKING)).toBeNull();
  expect(said("2 more with these words.")).toBe(1);
  const dal = within(screen.getByRole("list", { name: MORE }));
  const [mark] = dal.getAllByText("cumin");
  expect(mark.tagName).toBe("MARK");
  expect(mark.closest("li")).toHaveTextContent("1 tsp cumin");
  expect(dal.getByRole("link", { name: "Dal" })).toBeVisible();
  // Its title has the words already.
  expect(
    within(screen.getByRole("list", { name: "Recipes" })).queryByText("cumin"),
  ).toBeNull();
  await press("30 min or less 2");
  expect(titles()).toEqual([]);
  expect(titles(MORE)).toEqual(["Dal", "Stew"]);
  await press("Can make now 2");
  expect(titles()).toEqual(["Cumin bread"]);
  expect(titles(MORE)).toEqual(["Dal"]);
  // Nothing was saved.
  expect(calls.every(({ method }) => method === "GET")).toBe(true);
});

test("a title that only the server finds has no line", async () => {
  const { user } = visit({
    [asks("dals")]: { recipes: [{ id: "dal", lines: [] }] },
  });
  await ready();
  await user.type(box(), "dals");
  await others("Dal");
  expect(titles()).toEqual([]);
  expect(document.querySelector("mark")).toBeNull();
});

test("asks once the typing rests, and only for new words", async () => {
  const { user, calls } = visit();
  await ready();
  await user.type(box(), "cumin");
  await others("Dal", "Stew");
  await user.type(box(), " ");
  await rest();
  expect(titles(MORE)).toEqual(["Dal", "Stew"]);
  expect(asked(calls)).toEqual(["cumin"]);
  await user.clear(box());
  // At once.
  expect(screen.queryByText(MORE)).toBeNull();
  expect(titles()).toHaveLength(4);
  expect(chips()[0]).toBe("All 4");
  for (const address of ["https://example.org/cumin", "http", "www.dal.org"]) {
    await user.clear(box());
    await user.type(box(), address);
  }
  await rest();
  expect(titles()).toHaveLength(4);
  expect(screen.queryByText(MORE)).toBeNull();
  expect(asked(calls)).toEqual(["cumin"]);
});

test("an answer to earlier words is never shown", async () => {
  const first = held();
  const second = held();
  const { user, calls } = visit({
    [asks("cum")]: first.route,
    [asks("cumin")]: second.route,
  });
  await ready();
  await user.type(box(), "cum");
  await waitFor(() => expect(asked(calls)).toEqual(["cum"]));
  await user.type(box(), "in");
  await waitFor(() => expect(asked(calls)).toEqual(["cum", "cumin"]));
  await second.answer(CUMIN);
  await others("Dal", "Stew");
  await first.answer({ recipes: [{ id: "pilaf", lines: [] }] });
  expect(titles(MORE)).toEqual(["Dal", "Stew"]);
  // Nor is a shown one, from the next letter on.
  await user.type(box(), "s");
  expect(titles(MORE)).toEqual([]);
  expect(screen.getByRole("heading", { name: MORE })).toBeVisible();
});

test("an answer to words that were cleared changes nothing", async () => {
  const slow = held();
  const { user, calls } = visit({ [asks("cumin")]: slow.route });
  await ready();
  await user.type(box(), "cumin");
  await waitFor(() => expect(asked(calls)).toEqual(["cumin"]));
  await user.clear(box());
  await slow.answer(CUMIN);
  expect(titles()).toHaveLength(4);
  expect(screen.queryByText(MORE)).toBeNull();
});

test("nothing matches", async () => {
  const slow = held();
  const { user } = visit({ [asks("dal soup")]: slow.route });
  await ready();
  await user.type(box(), "dal soup");
  await rest();
  expect(titles()).toEqual([]);
  expect(screen.queryByText(/matches/)).toBeNull();
  expect(chips()).toEqual(["All ", "Can make now ", "30 min or less "]);
  await slow.answer({ recipes: [] });
  expect(await screen.findByText(NOTHING)).toBeVisible();
  expect(screen.queryByText(MORE)).toBeNull();
  expect(chips()[0]).toBe("All 0");
  await user.clear(box());
  await user.type(box(), "dal");
  await shows("Dal");
  expect(await screen.findByText("No other recipe matches.")).toBeVisible();
});

test("ingredients and steps that could not be searched", async () => {
  const { user, calls } = visit({
    [asks("cumin")]: inTurn(lost, refuse(503, "Busy"), CUMIN),
  });
  await ready();
  await user.type(box(), "cumin");
  expect(await screen.findByText("The server gave no answer.")).toBeVisible();
  // The words are there to be read, and are said once.
  expect(screen.getAllByText(NOT_SEARCHED)).toHaveLength(2);
  expect(said(NOT_SEARCHED)).toBe(1);
  expect(titles()).toEqual(["Cumin bread"]);
  expect(chips()).toEqual(["All 1", "Can make now 1", "30 min or less "]);
  calls.length = 0;
  await press("Try again");
  expect(screen.getByRole("heading", { name: MORE })).toHaveFocus();
  expect(await screen.findByText("Busy")).toBeVisible();
  await press("Try again");
  await others("Dal", "Stew");
  expect(screen.queryByText(NOT_SEARCHED)).toBeNull();
  expect(calls.map(({ path }) => path)).toEqual(Array(2).fill(URL + "cumin"));
  // Without a title that matches, the page does not say that nothing does.
  await user.clear(box());
  await user.type(box(), "x");
  expect(screen.queryByText(NOT_SEARCHED)).toBeNull();
});

test("a second look that gets no answer after one without recipes", async () => {
  const { user, calls } = visit({
    [asks("saffron")]: inTurn({ recipes: [] }, lost, { recipes: [] }),
  });
  await ready();
  await user.type(box(), "saffron");
  await screen.findByText(NOTHING);
  await userEvent.click(screen.getByRole("link", { name: "Recipes" }));
  expect(await screen.findByText("The server gave no answer.")).toBeVisible();
  expect(screen.queryByText(NOTHING)).toBeNull();
  expect(chips()[0]).toBe("All ");
  await press("Try again");
  await screen.findByText(NOTHING);
  expect(asked(calls)).toEqual(["saffron", "saffron", "saffron"]);
});

test("the reason of before is gone once something else is typed", async () => {
  const slow = held();
  const { user, calls } = visit({
    [asks("cumin")]: inTurn(lost, slow.route, lost, slow.route),
  });
  await ready();
  await user.type(box(), "cumin");
  await screen.findByText("The server gave no answer.");
  await user.clear(box());
  await user.type(box(), "cumin");
  expect(screen.queryByText("The server gave no answer.")).toBeNull();
  expect(
    screen.getByText(LOOKING, { selector: "[aria-hidden]" }),
  ).toBeVisible();
  await waitFor(() => expect(asked(calls)).toEqual(["cumin", "cumin"]));
  expect(screen.queryByText("The server gave no answer.")).toBeNull();
  await slow.answer(CUMIN);
  await others("Dal", "Stew");
});

test("without a connection the titles still work", async () => {
  const { user } = visit({ [asks("dal")]: lost });
  await ready();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await user.type(box(), "dal");
  expect(titles()).toEqual(["Dal"]);
  expect(await screen.findByText("There is no connection.")).toBeVisible();
  expect(screen.getAllByText(NOT_SEARCHED)).toHaveLength(2);
});

test("a retry that finds nothing at all keeps the focus on the page", async () => {
  const { user } = visit({
    [asks("zucchini")]: inTurn(lost, { recipes: [] }),
  });
  await ready();
  await user.type(box(), "zucchini");
  await screen.findByText("The server gave no answer.");
  expect(screen.queryByText(NOTHING)).toBeNull();
  await press("Try again");
  await screen.findByText(NOTHING);
  expect(button("Uses…")).toHaveFocus();
});

test("words that are too long", async () => {
  const { user, calls } = visit({
    ["GET " + URL + "a".repeat(300)]: { recipes: [{ id: "dal", lines: [] }] },
  });
  await ready();
  // More at once would open the panel for a pasted recipe.
  fireEvent.change(box(), { target: { value: "a".repeat(301) } });
  await rest();
  expect(asked(calls)).toEqual([]);
  expect(titles()).toEqual([]);
  expect(
    screen.getByText(NOT_SEARCHED + " They can be searched for up to", {
      exact: false,
    }),
  ).toBeVisible();
  expect(screen.queryByText(NOTHING)).toBeNull();
  await user.type(box(), "{Backspace}");
  await others("Dal");
  expect(screen.queryByText(NOT_SEARCHED, { exact: false })).toBeNull();
});

test("half of a sign asks for the rest", async () => {
  const { user, calls } = visit();
  await ready();
  await user.click(box());
  await user.paste("cumin \ud83c");
  await others("Dal", "Stew");
  expect(asked(calls)).toEqual(["cumin"]);
});

test("the words are asked once the cards are in, and again for what is new", async () => {
  const cards = held();
  const summaries = held();
  const { user, calls } = visit({
    "GET /recipe-cards": cards.route,
    "GET /recipe-summaries": summaries.route,
  });
  await user.type(await screen.findByRole("searchbox"), "cumin");
  await rest();
  expect(asked(calls)).toEqual([]);
  await cards.answer({ recipes: ALL.slice(0, 3).map(cardOf) });
  await others("Dal");
  expect(asked(calls)).toEqual(["cumin"]);
  await summaries.answer({ recipes: ALL });
  await others("Dal", "Stew");
  await waitFor(() => expect(asked(calls)).toEqual(["cumin", "cumin"]));
});

test("a lost second look keeps the earlier answer beside the message", async () => {
  const { user, calls } = visit({ [asks("cumin")]: inTurn(CUMIN, lost) });
  await ready();
  await user.type(box(), "cumin");
  await others("Dal", "Stew");
  await userEvent.click(screen.getByRole("link", { name: "Recipes" }));
  expect(await screen.findByText("The server gave no answer.")).toBeVisible();
  expect(
    screen.getAllByText("Ingredients and steps were not searched again."),
  ).toHaveLength(2);
  expect(titles(MORE)).toEqual(["Dal", "Stew"]);
  expect(asked(calls)).toEqual(["cumin", "cumin"]);
});

test("Back finds both lists before any answer", async () => {
  const again = held();
  const { user, calls } = visit({
    "GET /recipe-cards": inTurn({ recipes: ALL.map(cardOf) }, again.route),
    "GET /recipe-summaries": inTurn({ recipes: ALL }, again.route),
  });
  await ready();
  await user.type(box(), "cumin");
  await others("Dal", "Stew");
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
  calls.length = 0;
  await act(async () => window.history.back());
  await screen.findByRole("searchbox");
  expect(titles()).toEqual(["Cumin bread"]);
  expect(titles(MORE)).toEqual(["Dal", "Stew"]);
  expect(document.querySelectorAll("mark")).toHaveLength(2);
  await rest();
  expect(asked(calls)).toEqual([]);
  await again.answer({ recipes: ALL.map(cardOf) });
  await waitFor(() => expect(asked(calls)).toEqual(["cumin"]));
});

test("words and foods together", async () => {
  const dal = {
    foods: [{ id: "food:lentils", name: "Lentils", form: "" }],
    recipe_ids: ["dal", "pilaf"],
  };
  window.history.replaceState(null, "", "/recipes?food=food:lentils");
  const { user } = (() => {
    serve({
      ...list(...ALL),
      [asks("cumin")]: CUMIN,
      [asks("pilafs")]: { recipes: [] },
      "GET /recipe-foods?food_id=food%3Alentils": dal,
    });
    return { user: userEvent.setup(), ...render(<App />) };
  })();
  await shows("Dal", "Pilaf");
  await user.type(box(), "cumin");
  await others("Dal");
  expect(titles()).toEqual([]);
  expect(chips()[0]).toBe("All 1");
  await user.clear(box());
  await user.type(box(), "pilafs");
  await screen.findByText(
    "No recipe with Lentils matches. Try another word or filter.",
  );
  await press("Clear this food");
  await screen.findByText(NOTHING);
});

test("a chip that waits for the stock hides nobody", async () => {
  const slow = held();
  const edited = recipe("Dal", { revision_id: "new" });
  const all = ALL.map((each) => (each.id === "dal" ? edited : each));
  const { user } = visit({
    "GET /recipe-cards": inTurn(
      { recipes: ALL.map(cardOf) },
      { recipes: all.map(cardOf) },
    ),
    "GET /recipe-summaries": inTurn({ recipes: ALL }, slow.route),
  });
  await ready();
  await user.type(box(), "cumin");
  await others("Dal", "Stew");
  await press(/^Can make now/);
  await userEvent.click(screen.getByRole("link", { name: "Recipes" }));
  await waitFor(() => expect(titles(MORE)).toEqual([]));
  await rest();
  expect(screen.getByText(/stock is still being checked/)).toBeVisible();
  expect(titles()).toEqual(["Cumin bread"]);
  expect(screen.queryByText(/No other|do not fit/)).toBeNull();
  await slow.answer({ recipes: all });
  await others("Dal");
});

test("a chip that leaves out what the server found", async () => {
  const { user } = visit({
    [asks("dal")]: { recipes: [{ id: "pilaf", lines: [line("", "dal")] }] },
  });
  await ready();
  await user.type(box(), "dal");
  await others("Pilaf");
  await press(/^30 min/);
  expect(titles()).toEqual(["Dal"]);
  expect(
    screen.getByText("The others with these words do not fit this filter."),
  ).toBeVisible();
});

test("archived recipes are found by their title only", async () => {
  const { user } = visit({
    "GET /recipes?include_archived=true": {
      recipes: [
        listed({ id: "old", archived: true, document: { title: "Old dal" } }),
      ],
    },
  });
  await ready();
  await user.click(screen.getByText("More"));
  await user.click(await screen.findByLabelText("Show archived recipes"));
  const archived = within(
    await screen.findByRole("region", { name: "Archived recipes" }),
  );
  await archived.findByRole("link", { name: /Old dal/ });
  await user.type(box(), "cumin");
  expect(
    archived.getByText(
      "No archived recipe matches. Only their titles are searched.",
    ),
  ).toBeVisible();
  await user.clear(box());
  await user.type(box(), "dal");
  expect(archived.getByRole("link", { name: /Old dal/ })).toBeVisible();
});

test("signing out clears the words and their answer", async () => {
  const slow = held();
  const { user } = visit({
    [asks("cumin")]: slow.route,
    "POST /logout": {},
    "POST /login": { token: "b", username: "bob" },
  });
  await ready();
  await user.type(box(), "cumin");
  await rest();
  await signOut(user);
  await user.type(await screen.findByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(button("Sign in"));
  await user.click(await screen.findByRole("link", { name: "Recipes" }));
  await ready();
  expect(box()).toHaveValue("");
  await slow.answer(CUMIN);
  expect(screen.queryByText(MORE)).toBeNull();
  expect(titles()).toHaveLength(4);
});
