import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test } from "vitest";
import type { Document, Recipe } from "./api";
import { writePrivateDraft } from "./draftStorage";
import { inTurn, openRecipes, refuse, sent, serve } from "./fakeServer";
import { App } from "./App";
import { summarized } from "./recipes.fixture";
import { tabToken } from "./signIn";

const SAVE = "PUT /recipes/r";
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
    [SAVE]: (body: { document: Document }) => soup(9, body.document),
    ...routes,
  });
  const user = userEvent.setup();
  render(<App />);
  await openRecipes(user);
  await user.click(await screen.findByRole("link", { name: "Soup" }));
  await user.click(await screen.findByRole("button", { name: "Edit recipe" }));
  return {
    user,
    servings: await screen.findByLabelText<HTMLInputElement>("Servings"),
    minutes: screen.getByLabelText<HTMLInputElement>("Total time (minutes)"),
    save: () => user.click(screen.getByRole("button", { name: "Save recipe" })),
    saves: () => sent(calls, SAVE).map(({ body }) => body as unknown as Sent),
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
