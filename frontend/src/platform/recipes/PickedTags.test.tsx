import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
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
import { sameName } from "../tags/tags";
import type { ShownRecipe } from "./words";

const tag = (name: string) => ({ id: name.toLowerCase(), name });
const recipe = (title: string, ...tags: string[]) =>
  summarized(
    {
      id: title.toLowerCase(),
      revision_id: "of " + title,
      document: { title },
    },
    { tags: tags.map(tag) },
  );
const ALL = [
  recipe("Dal", "Quick", "Weeknight"),
  recipe("Pilaf", "Weeknight"),
  recipe("Soup"),
];
const list = (...recipes: ShownRecipe[]) => ({
  "GET /recipe-cards": { recipes: recipes.map(cardOf) },
  "GET /recipe-summaries": { recipes },
});
const known = (...tags: Array<[string, number, number?]>) => ({
  tags: tags.map(([name, recipe_count, version = 1]) => ({
    ...tag(name),
    recipe_count,
    version,
  })),
});
const TAGS = known(["Festive", 1], ["Quick", 1], ["Weeknight", 2]);
const OLD = {
  "GET /recipes?include_archived=true": {
    recipes: ["Old goose", "Old soup"].map((title) => ({
      ...listed({ id: title, archived: true, document: { title } }),
      tags: title === "Old goose" ? [tag("Festive")] : [],
    })),
  },
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const sent = (calls: Call[]) => calls.filter(({ method }) => method !== "GET");

function visit(routes: Record<string, unknown> = {}, address = "/recipes") {
  window.history.replaceState(null, "", address);
  const calls = serve({ ...list(...ALL), "GET /tags": TAGS, ...routes });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}

// The list

const titles = () =>
  within(screen.getByRole("list", { name: "Recipes" }))
    .queryAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent);
const shows = (...names: string[]) =>
  waitFor(() => expect(titles()).toEqual(names));
const chips = () =>
  within(screen.getByRole("group", { name: "Show" }))
    .getAllByRole("button")
    .map((chip) => chip.textContent);
const picked = () =>
  screen
    .queryAllByRole("button", { name: /^Take away/ })
    .map((chip) => chip.getAttribute("aria-label")!.slice(10));

/** Opens the sheet of the list, with its tags. */
async function openTags() {
  await press("Tags…");
  return within(await screen.findByRole("dialog"));
}
async function pick(name: string) {
  const sheet = await openTags();
  await userEvent.click(await sheet.findByRole("button", { name }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}
/** Opens the sheet on “Rename or delete tags”. */
async function editTags() {
  const sheet = await openTags();
  await userEvent.click(
    await sheet.findByRole("button", { name: "Rename or delete tags" }),
  );
  return sheet;
}
/** The question on top of the sheet. */
const asks = async (title: string) =>
  within(await screen.findByRole("dialog", { name: title }));

test("picks tags and takes them away without a read of recipes", async () => {
  const { calls } = visit();
  await shows("Dal", "Pilaf", "Soup");
  await waitFor(() => expect(calls).toHaveLength(2));
  calls.length = 0;
  await pick("Weeknight");
  expect(titles()).toEqual(["Dal", "Pilaf"]);
  expect(chips()).toEqual(["All 2", "Can make now 2", "30 min or less 0"]);
  expect(button("Tags…")).toHaveFocus();
  const sheet = await openTags();
  expect(
    within(sheet.getByRole("group", { name: "Your tags" }))
      .getAllByRole("button")
      .map((each) => each.textContent),
  ).toEqual(["Festive", "Quick"]);
  await userEvent.click(sheet.getByRole("button", { name: "Quick" }));
  await shows("Dal");
  expect(picked()).toEqual(["Weeknight", "Quick"]);
  await press("Take away Weeknight");
  expect(titles()).toEqual(["Dal"]);
  await press("Take away Quick");
  expect(titles()).toEqual(["Dal", "Pilaf", "Soup"]);
  expect(button("Tags…")).toHaveFocus();
  expect(calls.map(({ path }) => path)).toEqual(["/tags", "/tags"]);
  // The cards show none.
  expect(screen.queryByText("Quick")).toBeNull();
});

test("without a tag the sheet says where to add one", async () => {
  visit({ "GET /tags": { tags: [] } });
  await shows("Dal", "Pilaf", "Soup");
  const sheet = await openTags();
  expect(await sheet.findByText(/^No recipe has a tag\./)).toHaveTextContent(
    "Open a recipe and press “Add tags” to give it one.",
  );
  expect(sheet.queryByRole("button", { name: /Rename/ })).toBeNull();
});

test("tags that could not load can be asked for again", async () => {
  visit({ "GET /tags": inTurn(lost, TAGS) });
  await shows("Dal", "Pilaf", "Soup");
  const sheet = await openTags();
  await sheet.findByText("Your tags could not load.");
  await userEvent.click(sheet.getByRole("button", { name: "Try again" }));
  await sheet.findByRole("button", { name: "Quick" });
});

test("nothing fits, with a food, a word and a chip", async () => {
  const food = { id: "food:rice", name: "Rice", form: "" };
  visit(
    {
      "GET /recipe-foods?food_id=food%3Arice": {
        foods: [food],
        recipe_ids: ["soup"],
      },
      ...OLD,
    },
    "/recipes?food=food:rice",
  );
  await shows("Soup");
  await pick("Weeknight");
  await screen.findByText("No recipe with the tag “Weeknight” uses Rice.");
  expect(button("Clear this food")).toBeVisible();
  await press("Clear this tag");
  expect(titles()).toEqual(["Soup"]);
  expect(picked()).toEqual(["Rice"]);
  expect(button("Tags…")).toHaveFocus();
  await press("Take away Rice");
  await pick("Weeknight");
  await userEvent.type(screen.getByRole("searchbox"), "soup");
  await screen.findByText(
    "No recipe with the tag “Weeknight” matches. Try another word or filter.",
  );
  await press("Clear this tag");
  expect(titles()).toEqual(["Soup"]);
  expect(screen.getByRole("searchbox")).toHaveValue("soup");
});

test("only archived recipes have the tag", async () => {
  visit(OLD);
  await shows("Dal", "Pilaf", "Soup");
  await pick("Festive");
  await screen.findByText(
    "No recipe in this list has the tag “Festive”, but an archived one does.",
  );
  await pick("Quick");
  await screen.findByText(
    "No recipe has the tags “Festive” and “Quick” together.",
  );
  await press("Clear these tags");
  expect(titles()).toEqual(["Dal", "Pilaf", "Soup"]);
});

test("archived recipes follow the picked tags", async () => {
  visit(OLD);
  await shows("Dal", "Pilaf", "Soup");
  await userEvent.click(screen.getByText("More", { selector: "summary *" }));
  await userEvent.click(screen.getByLabelText("Show archived recipes"));
  const archived = within(
    await screen.findByRole("region", { name: "Archived recipes" }),
  );
  await archived.findByRole("link", { name: "Old soup (archived)" });
  await pick("Festive");
  expect(archived.getAllByRole("link").map((link) => link.textContent)).toEqual(
    ["Old goose (archived)"],
  );
});

test("Back finds the picked tags, and signing out forgets them", async () => {
  visit({ "GET /tags": TAGS });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Weeknight");
  await userEvent.click(screen.getByRole("link", { name: "Settings" }));
  await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
  await act(async () => window.history.back());
  await shows("Dal", "Pilaf");
  expect(picked()).toEqual(["Weeknight"]);
  await signOut(userEvent.setup());
  expect(screen.queryByText(/Weeknight/)).toBeNull();
});

test("a new name shows in the list, and so does one from elsewhere", async () => {
  const { calls } = visit({
    "PATCH /tags/weeknight": {
      tags: known(["Festive", 1], ["Quick", 1]).tags.concat({
        ...{ id: "weeknight", name: "Weekday", recipe_count: 2, version: 2 },
      }),
    },
    "GET /recipe-cards": inTurn(list(...ALL)["GET /recipe-cards"], lost),
    "GET /recipe-summaries": inTurn(
      { recipes: ALL },
      {
        recipes: ALL.map((each) => ({
          ...each,
          tags: each.tags.map(({ id, name }) => ({
            id,
            name: id === "weeknight" ? "Sunday" : name,
          })),
        })),
      },
    ),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Weeknight");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Rename Weeknight" }),
  );
  const box = sheet.getByRole("textbox", { name: "New name for “Weeknight”" });
  expect(box).toHaveFocus();
  await userEvent.clear(box);
  await userEvent.type(box, "Weekday{Enter}");
  await sheet.findByText("“Weeknight” is “Weekday” now.");
  expect(sent(calls)).toMatchObject([
    { path: "/tags/weeknight", body: { version: 1, name: "Weekday" } },
  ]);
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  // The list was read again, and someone has renamed it since.
  await waitFor(() => expect(picked()).toEqual(["Sunday"]));
  expect(titles()).toEqual(["Dal", "Pilaf"]);
});

test("joining asks, and the tag that stays takes the place of the other", async () => {
  const { calls } = visit({
    "PATCH /tags/weeknight": refuse(409, {
      code: "tag_name_taken",
      message: "Another tag has this name.",
      other: { ...tag("Quick"), version: 4 },
    }),
    "POST /tags/weeknight/join": known(["Festive", 1], ["Quick", 2, 5]),
    ...list(...ALL),
    "GET /recipe-summaries": inTurn(
      { recipes: ALL },
      { recipes: [recipe("Dal", "Quick"), recipe("Pilaf", "Quick"), ALL[2]] },
    ),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Weeknight");
  await pick("Quick");
  await shows("Dal");
  const sheet = await editTags();
  const rename = () =>
    userEvent.click(sheet.getByRole("button", { name: "Rename Weeknight" }));
  await rename();
  const box = sheet.getByRole("textbox");
  await userEvent.clear(box);
  await userEvent.type(box, "quick{Enter}");
  let asked = await asks("Make them one tag?");
  expect(
    asked.getByText(
      "Another tag is “Quick” already. Each recipe with “Weeknight” gets “Quick” instead, archived ones too.",
    ),
  ).toBeVisible();
  await userEvent.click(asked.getByRole("button", { name: "Keep both" }));
  expect(sent(calls)).toHaveLength(1);
  expect(sheet.getByRole("textbox")).toHaveValue("quick");
  await userEvent.click(sheet.getByRole("button", { name: "Save" }));
  asked = await asks("Make them one tag?");
  await userEvent.click(asked.getByRole("button", { name: "Make them one" }));
  await sheet.findByText("“Weeknight” is part of “Quick” now.");
  expect(sent(calls)[2]).toMatchObject({
    body: { version: 1, into_id: "quick", into_version: 4 },
  });
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(picked()).toEqual(["Quick"]));
  await shows("Dal", "Pilaf");
});

test("deleting asks first, and takes the tag off the picked ones", async () => {
  const { calls } = visit({
    "DELETE /tags/weeknight": known(["Festive", 1], ["Quick", 1]),
    "GET /recipe-summaries": inTurn(
      { recipes: ALL },
      { recipes: [recipe("Dal", "Quick"), recipe("Pilaf"), ALL[2]] },
    ),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Weeknight");
  const sheet = await editTags();
  const remove = () =>
    userEvent.click(sheet.getByRole("button", { name: "Delete Weeknight" }));
  await remove();
  let asked = await asks("Delete “Weeknight”?");
  expect(
    asked.getByText(
      "2 recipes have this tag, archived ones included. The recipes stay.",
    ),
  ).toBeVisible();
  await userEvent.click(asked.getByRole("button", { name: "Keep it" }));
  expect(sent(calls)).toEqual([]);
  await remove();
  asked = await asks("Delete “Weeknight”?");
  await userEvent.click(asked.getByRole("button", { name: "Delete it" }));
  await sheet.findByText("“Weeknight” was deleted.");
  expect(sent(calls)).toMatchObject([
    { body: { version: 1, recipe_count: 2 } },
  ]);
  expect(document.activeElement).not.toBe(document.body);
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  await shows("Dal", "Pilaf", "Soup");
  expect(picked()).toEqual([]);
});

test("a change that ends on another visit of the list shows there", async () => {
  const slow = held();
  visit({
    "DELETE /tags/weeknight": slow.route,
    "GET /recipe-summaries": inTurn(
      { recipes: ALL },
      { recipes: ALL },
      { recipes: [recipe("Dal", "Quick"), recipe("Pilaf"), ALL[2]] },
    ),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Weeknight");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Delete Weeknight" }),
  );
  await userEvent.click(
    (await asks("Delete “Weeknight”?")).getByRole("button", {
      name: "Delete it",
    }),
  );
  await act(async () => window.history.pushState(null, "", "/settings"));
  await act(async () => window.dispatchEvent(new PopStateEvent("popstate")));
  await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
  await act(async () => window.history.back());
  await shows("Dal", "Pilaf");
  await slow.answer(known(["Festive", 1], ["Quick", 1]));
  await shows("Dal", "Pilaf", "Soup");
  expect(picked()).toEqual([]);
});

const CHANGED = refuse(409, {
  code: "tag_changed",
  message: "This tag was changed. Look at it again.",
  version: 2,
  recipe_count: 3,
});

test("a tag that changed under a question takes one more press", async () => {
  const { calls } = visit({
    "GET /tags": inTurn(TAGS, known(["Weeknight", 3, 2])),
    "DELETE /tags/weeknight": inTurn(() => CHANGED.clone(), { tags: [] }),
  });
  await shows("Dal", "Pilaf", "Soup");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Delete Weeknight" }),
  );
  const asked = await asks("Delete “Weeknight”?");
  await userEvent.click(asked.getByRole("button", { name: "Delete it" }));
  await asked.findByText(
    "Someone changed this tag meanwhile. This is how it is now.",
  );
  expect(asked.getByText(/^3 recipes have this tag/)).toBeVisible();
  await userEvent.click(asked.getByRole("button", { name: "Delete it" }));
  await waitFor(() => expect(sent(calls)).toHaveLength(2));
  expect(sent(calls)[1]).toMatchObject({
    body: { version: 2, recipe_count: 3 },
  });
});

test("a new name stays when the tag changed meanwhile", async () => {
  const now = { ...known(["Weeknight", 2, 2]).tags[0], name: "Sunday" };
  const { calls } = visit({
    "GET /tags": inTurn(TAGS, { tags: [now] }),
    "PATCH /tags/weeknight": inTurn(
      () => CHANGED.clone(),
      lost,
      refuse(404, { code: "tag_gone", message: "This tag is gone." }),
    ),
  });
  await shows("Dal", "Pilaf", "Soup");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Rename Weeknight" }),
  );
  await userEvent.type(sheet.getByRole("textbox"), "s{Enter}");
  await sheet.findByText(
    "Someone changed this tag. It is “Sunday” now. Press Save again to rename it.",
  );
  const box = sheet.getByRole("textbox", { name: "New name for “Sunday”" });
  expect(box).toHaveValue("Weeknights");
  await userEvent.click(sheet.getByRole("button", { name: "Save" }));
  await sheet.findByText("The server gave no answer.");
  expect(box).toHaveValue("Weeknights");
  await userEvent.click(sheet.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent(calls)).toHaveLength(3));
  const [first, second, third] = sent(calls).map(({ body }) => body);
  expect(first.version).toBe(1);
  expect(second.version).toBe(2);
  // The same request again, so it is never done twice.
  expect(third).toEqual(second);
});

test("a refused join says that nothing was saved when the tags cannot load", async () => {
  visit({
    "GET /tags": inTurn(TAGS, lost),
    "PATCH /tags/weeknight": refuse(409, {
      code: "tag_name_taken",
      message: "Another tag has this name.",
      other: { ...tag("Quick"), version: 4 },
    }),
    "POST /tags/weeknight/join": CHANGED.clone(),
  });
  await shows("Dal", "Pilaf", "Soup");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Rename Weeknight" }),
  );
  const box = sheet.getByRole("textbox");
  await userEvent.clear(box);
  await userEvent.type(box, "quick{Enter}");
  await userEvent.click(
    (await asks("Make them one tag?")).getByRole("button", {
      name: "Make them one",
    }),
  );
  await sheet.findByText(
    "Someone changed this tag, so nothing was saved. What is there now could not load.",
  );
  expect(sheet.getByRole("textbox")).toHaveValue("quick");
});

test("a join without an answer that was done all the same", async () => {
  const { calls } = visit({
    "GET /tags": inTurn(TAGS, TAGS, known(["Festive", 1], ["Quick", 2])),
    "PATCH /tags/weeknight": refuse(409, {
      code: "tag_name_taken",
      message: "Another tag has this name.",
      other: { ...tag("Quick"), version: 4 },
    }),
    "POST /tags/weeknight/join": inTurn(
      lost,
      known(["Festive", 1], ["Quick", 2]),
    ),
    "GET /recipe-summaries": inTurn(
      { recipes: ALL },
      { recipes: [recipe("Dal", "Quick"), recipe("Pilaf", "Quick"), ALL[2]] },
    ),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Weeknight");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Rename Weeknight" }),
  );
  const box = sheet.getByRole("textbox");
  await userEvent.clear(box);
  await userEvent.type(box, "quick{Enter}");
  const asked = await asks("Make them one tag?");
  await userEvent.click(asked.getByRole("button", { name: "Make them one" }));
  await asked.findByText("The server gave no answer.");
  await userEvent.click(asked.getByRole("button", { name: "Keep both" }));
  await sheet.findByText("“Weeknight” is part of “Quick” now.");
  // The same request again, which the server does only once.
  expect(sent(calls)[2].body).toEqual(sent(calls)[1].body);
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(picked()).toEqual(["Quick"]));
  await shows("Dal", "Pilaf");
});

const GONE = refuse(404, { code: "tag_gone", message: "This tag is gone." });
const TAKEN = refuse(409, {
  code: "tag_name_taken",
  message: "Another tag has this name.",
  other: { ...tag("Quick"), version: 4 },
});
/** Asks to join “Weeknight” into “Quick” and gets no answer. */
async function loseJoin(routes: Record<string, unknown>) {
  const app = visit({ "PATCH /tags/weeknight": TAKEN.clone(), ...routes });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Weeknight");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Rename Weeknight" }),
  );
  const box = sheet.getByRole("textbox");
  await userEvent.clear(box);
  await userEvent.type(box, "quick{Enter}");
  const asked = await asks("Make them one tag?");
  await userEvent.click(asked.getByRole("button", { name: "Make them one" }));
  await asked.findByText("The server gave no answer.");
  return { ...app, sheet, asked };
}

test("a lost join that was done, into a tag that is gone since", async () => {
  const { sheet, asked } = await loseJoin({
    "GET /tags": TAGS,
    "POST /tags/weeknight/join": inTurn(lost, known(["Festive", 1])),
  });
  await userEvent.click(asked.getByRole("button", { name: "Make them one" }));
  await sheet.findByText(
    "“Weeknight” became part of “Quick”, which is gone now too.",
  );
});

test("a lost join that was not done, while someone else deleted the tag", async () => {
  const { sheet, asked } = await loseJoin({
    "GET /tags": inTurn(TAGS, TAGS, known(["Festive", 1], ["Quick", 1])),
    "POST /tags/weeknight/join": inTurn(lost, GONE.clone()),
  });
  await userEvent.click(asked.getByRole("button", { name: "Make them one" }));
  await sheet.findByText(
    "“Weeknight” is gone already, so nothing was changed.",
  );
  expect(sheet.queryByText(/is part of/)).toBeNull();
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(picked()).toEqual([]));
});

test("a lost join says nothing that nobody knows, and is over once the tag is deleted", async () => {
  const { calls, sheet, asked } = await loseJoin({
    "GET /tags": inTurn(TAGS, TAGS, lost, TAGS),
    "POST /tags/weeknight/join": lost,
    "DELETE /tags/weeknight": known(["Festive", 1], ["Quick", 1]),
  });
  await userEvent.click(asked.getByRole("button", { name: "Keep both" }));
  await sheet.findByText(
    "The server gave no answer, so nobody knows what became of “Weeknight”.",
  );
  expect(sheet.queryByText(/Someone changed/)).toBeNull();
  await userEvent.click(sheet.getByRole("button", { name: "Try again" }));
  await userEvent.click(sheet.getByRole("button", { name: "Cancel" }));
  const remove = async (name: string, answer: string) => {
    await userEvent.click(
      sheet.getByRole("button", { name: "Delete " + name }),
    );
    await userEvent.click(
      (await asks(`Delete “${name}”?`)).getByRole("button", { name: answer }),
    );
  };
  await remove("Weeknight", "Delete it");
  await sheet.findByText("“Weeknight” was deleted.");
  const before = calls.length;
  await remove("Festive", "Keep it");
  expect(sheet.queryByText(/Weeknight/)).toBeNull();
  expect(calls).toHaveLength(before);
});

test("a lost join asks once about a tag that is gone, not again and again", async () => {
  const { calls, sheet, asked } = await loseJoin({
    "GET /tags": inTurn(TAGS, TAGS, known(["Festive", 1], ["Quick", 2])),
    "POST /tags/weeknight/join": lost,
  });
  await userEvent.click(asked.getByRole("button", { name: "Keep both" }));
  await sheet.findByText("The server gave no answer.");
  await new Promise((done) => setTimeout(done, 100));
  expect(sent(calls).filter(({ path }) => path.endsWith("/join"))).toHaveLength(
    2,
  );
});

test("a delete that worked the second time is over", async () => {
  const { calls } = visit({
    "GET /tags": TAGS,
    "DELETE /tags/quick": inTurn(lost, known(["Festive", 1], ["Weeknight", 2])),
  });
  await shows("Dal", "Pilaf", "Soup");
  const sheet = await editTags();
  await userEvent.click(sheet.getByRole("button", { name: "Delete Quick" }));
  const asked = await asks("Delete “Quick”?");
  await userEvent.click(asked.getByRole("button", { name: "Delete it" }));
  await asked.findByText("The server gave no answer.");
  await userEvent.click(asked.getByRole("button", { name: "Delete it" }));
  await sheet.findByText("“Quick” was deleted.");
  const before = calls.length;
  await userEvent.click(sheet.getByRole("button", { name: "Delete Festive" }));
  await userEvent.click(
    (await asks("Delete “Festive”?")).getByRole("button", { name: "Keep it" }),
  );
  expect(sheet.queryByText(/was deleted/)).toBeNull();
  expect(calls).toHaveLength(before);
});

test("a tag that is gone needs no more change", async () => {
  visit({
    "GET /tags": inTurn(TAGS, known(["Quick", 1])),
    "DELETE /tags/weeknight": refuse(404, {
      code: "tag_gone",
      message: "This tag is gone.",
    }),
  });
  await shows("Dal", "Pilaf", "Soup");
  const sheet = await editTags();
  await userEvent.click(
    sheet.getByRole("button", { name: "Delete Weeknight" }),
  );
  await userEvent.click(
    (await asks("Delete “Weeknight”?")).getByRole("button", {
      name: "Delete it",
    }),
  );
  await sheet.findByText(
    "“Weeknight” is gone already, so nothing was changed.",
  );
  expect(sheet.queryByText("Weeknight")).toBeNull();
});

// The recipe

const PAGE = "/recipes/soup";
const soup = (...tags: string[]) => ({
  id: "soup",
  revision_id: "soup1",
  number: 1,
  archived: false,
  document: { version: 1, title: "Soup", ingredients: [], steps: [] },
  tags: tags.map(tag),
});
const open = async (
  routes: Record<string, unknown>,
  name = /^(Add|Change) tags$/,
) => {
  const app = visit(
    {
      "GET /recipes/soup": soup("Weeknight"),
      "GET /preferences/recipe-view": { version: 0, format: "traditional" },
      ...routes,
    },
    PAGE,
  );
  await screen.findByRole("heading", { name: "Soup" });
  await press(name);
  return {
    ...app,
    sheet: within(await screen.findByRole("dialog", { name: "Tags" })),
  };
};
const offers = (sheet: ReturnType<typeof within>) =>
  sheet
    .queryAllByRole("button", { name: /^Add ./ })
    .map((each: HTMLElement) => each.getAttribute("aria-label"));
const tagsOnPage = () =>
  within(screen.getByRole("list", { name: "Tags", hidden: true }))
    .getAllByRole("listitem", { hidden: true })
    .map((item) => item.textContent);

test("adds an offered tag, a typed one, and takes one off", async () => {
  const { calls, sheet } = await open({
    "GET /tags": known(["Crème", 1], ["Quick", 1], ["Weeknight", 2]),
    "POST /recipes/soup/tags": inTurn(
      { recipe_id: "soup", tags: [tag("Quick"), tag("Weeknight")] },
      { recipe_id: "soup", tags: ["Late", "Quick", "Weeknight"].map(tag) },
    ),
    "DELETE /recipes/soup/tags/weeknight": {
      recipe_id: "soup",
      tags: [tag("Late"), tag("Quick")],
    },
  });
  await waitFor(() =>
    expect(offers(sheet)).toEqual(["Add Crème", "Add Quick"]),
  );
  const box = sheet.getByRole("textbox", { name: "New tag" });
  await userEvent.type(box, "REM");
  expect(offers(sheet)).toEqual(["Add Crème"]);
  await userEvent.clear(box);
  await userEvent.click(sheet.getByRole("button", { name: "Add Quick" }));
  await sheet.findByText("“Quick” was added.");
  await userEvent.type(box, "late{Enter}");
  await sheet.findByText("“Late” was added.");
  expect(box).toHaveValue("");
  await userEvent.click(
    sheet.getByRole("button", { name: "Take off Weeknight" }),
  );
  await sheet.findByText("“Weeknight” was taken off.");
  expect(tagsOnPage()).toEqual(["Late", "Quick"]);
  expect(sent(calls).map(({ body }) => body.name)).toEqual([
    "Quick",
    "late",
    undefined,
  ]);
});

test("quick presses all count, and none shows before the server has it", async () => {
  const slow = held();
  const { calls, sheet } = await open({
    "GET /tags": known(["Festive", 1], ["Quick", 1], ["Weeknight", 2]),
    "POST /recipes/soup/tags": slow.route,
  });
  await userEvent.click(
    await sheet.findByRole("button", { name: "Add Quick" }),
  );
  await userEvent.click(sheet.getByRole("button", { name: "Add Festive" }));
  await userEvent.click(sheet.getByRole("button", { name: "Add Quick" }));
  expect(sheet.getByText("Saving…")).toBeVisible();
  expect(tagsOnPage()).toEqual(["Weeknight"]);
  await slow.answer({ tags: ["Quick", "Weeknight"].map(tag) });
  expect(tagsOnPage()).toEqual(["Quick", "Weeknight"]);
  await slow.answer({ tags: ["Festive", "Quick", "Weeknight"].map(tag) });
  await sheet.findByText("“Festive” was added.");
  expect(sent(calls)).toHaveLength(2);
});

test("a refused or lost tag stays in the box, also after a reload", async () => {
  const { calls, sheet, unmount } = await open({
    "GET /tags": refuse(503, "Busy"),
    "POST /recipes/soup/tags": inTurn(
      refuse(422, { message: "Type a tag first." }),
      lost,
      lost,
    ),
  });
  await sheet.findByText("Your other tags could not load.");
  await userEvent.click(sheet.getByRole("button", { name: "Add" }));
  await sheet.findByText("Type a tag first.");
  const box = sheet.getByRole("textbox");
  await userEvent.type(box, "Late{Enter}");
  await sheet.findByText("The server gave no answer.");
  await userEvent.click(sheet.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(sent(calls)).toHaveLength(3));
  expect(sent(calls)[1].body).toEqual(sent(calls)[2].body);
  expect(box).toHaveValue("Late");
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("“Late” is not added yet.")).toBeVisible();
  unmount();
  const next = await open({});
  expect(next.sheet.getByRole("textbox")).toHaveValue("Late");
});

test("an offer uses up the letters that found it", async () => {
  const { sheet } = await open({
    "POST /recipes/soup/tags": { tags: ["Quick", "Weeknight"].map(tag) },
  });
  await sheet.findByRole("button", { name: "Add Quick" });
  await userEvent.type(sheet.getByRole("textbox"), "qui");
  await userEvent.click(sheet.getByRole("button", { name: "Add Quick" }));
  await sheet.findByText("“Quick” was added.");
  expect(sheet.getByRole("textbox")).toHaveValue("");
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  expect(screen.queryByText(/is not added yet/)).toBeNull();
});

test("a tag that was added although its answer was lost", async () => {
  const { sheet } = await open({
    "GET /recipes/soup": inTurn(soup("Weeknight"), soup("Late", "Weeknight")),
    "POST /recipes/soup/tags": lost,
  });
  await userEvent.type(sheet.getByRole("textbox"), "late{Enter}");
  await sheet.findByText("“Late” was added.");
  expect(sheet.getByRole("textbox")).toHaveValue("");
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  expect(screen.queryByText(/added yet/)).toBeNull();
});

test("a tag that nobody knows about stays in doubt after another change without an answer", async () => {
  const { sheet } = await open({
    "GET /recipes/soup": inTurn(soup("Weeknight"), lost),
    "POST /recipes/soup/tags": lost,
    "DELETE /recipes/soup/tags/weeknight": lost,
  });
  await userEvent.type(sheet.getByRole("textbox"), "Late{Enter}");
  await sheet.findByText("The server gave no answer.");
  await userEvent.click(
    sheet.getByRole("button", { name: "Take off Weeknight" }),
  );
  await waitFor(() => expect(sheet.queryByText("Saving…")).toBeNull());
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("“Late” may not be added yet.")).toBeVisible();
});

test("a refusal of the second try says nothing about the first", async () => {
  const { sheet } = await open({
    "GET /recipes/soup": inTurn(soup("Weeknight"), lost),
    "POST /recipes/soup/tags": inTurn(
      lost,
      refuse(503, { code: "busy", message: "Try again soon." }),
    ),
  });
  await userEvent.type(sheet.getByRole("textbox"), "Late{Enter}");
  await sheet.findByText("The server gave no answer.");
  await userEvent.click(sheet.getByRole("button", { name: "Add" }));
  await sheet.findByText("Try again soon.");
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("“Late” may not be added yet.")).toBeVisible();
});

test("the page does not call a tag missing that it cannot know or that it has", async () => {
  const { sheet, unmount } = await open({
    "GET /recipes/soup": inTurn(soup("Weeknight"), lost),
    "POST /recipes/soup/tags": lost,
  });
  await userEvent.type(sheet.getByRole("textbox"), "Late{Enter}");
  await sheet.findByText("The server gave no answer.");
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("“Late” may not be added yet.")).toBeVisible();
  unmount();
  // The doubt lasts as long as the words, also on another visit.
  const again = await open({ "GET /recipes/soup": soup("Weeknight") });
  await userEvent.click(again.sheet.getByRole("button", { name: "Close" }));
  expect(await screen.findByText("“Late” may not be added yet.")).toBeVisible();
  again.unmount();
  const next = await open({ "GET /recipes/soup": soup("Late", "Weeknight") });
  expect(next.sheet.getByRole("textbox")).toHaveValue("");
  // One that it has already needs no press.
  await userEvent.type(next.sheet.getByRole("textbox"), " LATE ");
  await userEvent.click(next.sheet.getByRole("button", { name: "Close" }));
  expect(screen.queryByText(/added yet/)).toBeNull();
});

const flag = (place: string) =>
  "🏴" +
  [...place, "\x7f"]
    .map((sign) => String.fromCodePoint(0xe0000 + sign.charCodeAt(0)))
    .join("");
test.each([
  ["Mom’s  LUNCH ", "mom's lunch", true],
  ["Cre\u0300me", "Cr\u00e8me", true],
  ["Straße", "STRASSE", true],
  ["❤\ufe0f", "❤", true],
  ["a\u200bb", "ab", true],
  ["Crème", "Creme", false],
  // The signs that join an emoji or spell a flag count.
  ["👩‍🍳", "👩🍳", false],
  [flag("gbeng"), flag("gbsct"), false],
  ["Quick", "Quic", false],
])("whether %s and %s are one tag", (one, other, same) => {
  expect(sameName(one, other)).toBe(same);
});

test("a tag that was taken off again before its answer came", async () => {
  const { sheet } = await open({
    "POST /recipes/soup/tags": inTurn(lost, { tags: [tag("Weeknight")] }),
  });
  const box = sheet.getByRole("textbox");
  await userEvent.type(box, "Late{Enter}");
  await sheet.findByText("The server gave no answer.");
  await userEvent.type(box, "{Enter}");
  await sheet.findByText(
    "The recipe does not have this tag any more. Add it again.",
  );
  expect(box).toHaveValue("Late");
});

test("a tag whose answer comes on another visit of the recipe", async () => {
  const slow = held();
  const { sheet } = await open({ "POST /recipes/soup/tags": slow.route });
  await userEvent.type(sheet.getByRole("textbox"), "Late{Enter}");
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  await userEvent.click(screen.getByRole("link", { name: "Settings" }));
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "Soup" })).toBeNull(),
  );
  await act(async () => window.history.back());
  await screen.findByText("“Late” may not be added yet.");
  await slow.answer({ tags: ["Late", "Weeknight"].map(tag) });
  expect(screen.queryByText(/added yet/)).toBeNull();
  expect(tagsOnPage()).toEqual(["Late", "Weeknight"]);
});

test("a late answer shows nothing on another recipe", async () => {
  const slow = held();
  const { sheet } = await open({
    "POST /recipes/soup/tags": slow.route,
    "GET /recipes/pilaf": {
      ...soup("Festive"),
      id: "pilaf",
      document: { ...soup().document, title: "Pilaf" },
    },
  });
  await userEvent.type(sheet.getByRole("textbox"), "Late{Enter}");
  await act(async () => window.history.pushState(null, "", "/recipes/pilaf"));
  await act(async () => window.dispatchEvent(new PopStateEvent("popstate")));
  await screen.findByRole("heading", { name: "Pilaf" });
  await slow.answer({ tags: ["Late", "Weeknight"].map(tag) });
  expect(tagsOnPage()).toEqual(["Festive"]);
  expect(screen.queryByText(/Late/)).toBeNull();
});

test("signing out forgets what was typed, and a late answer shows nothing", async () => {
  const slow = held();
  const { sheet } = await open({ "POST /recipes/soup/tags": slow.route });
  await userEvent.type(sheet.getByRole("textbox"), "Late{Enter}");
  await userEvent.click(sheet.getByRole("button", { name: "Close" }));
  await userEvent.click(screen.getByRole("link", { name: "Settings" }));
  await signOut(userEvent.setup());
  await slow.answer({ tags: ["Late", "Weeknight"].map(tag) });
  expect(screen.queryByText(/Late|Weeknight/)).toBeNull();
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("Late");
});

test("a tag that was gone already", async () => {
  const { sheet } = await open({
    "GET /recipes/soup": inTurn(soup("Weeknight"), soup("Festive")),
    "DELETE /recipes/soup/tags/weeknight": refuse(404, {
      code: "tag_gone",
      message: "This tag is gone.",
    }),
  });
  await userEvent.click(
    sheet.getByRole("button", { name: "Take off Weeknight" }),
  );
  await sheet.findByText("This tag was gone already. These are the tags now.");
  expect(tagsOnPage()).toEqual(["Festive"]);
  expect(document.activeElement).not.toBe(document.body);
});

test("a full recipe takes no more tags", async () => {
  const many = Array.from({ length: 20 }, (_, i) => "Tag " + i);
  const { sheet } = await open({ "GET /recipes/soup": soup(...many) });
  expect(
    sheet.getByText("That is 20 tags. Take one off before you add another."),
  ).toBeVisible();
  expect(offers(sheet)).toEqual([]);
});

test("an archived recipe shows its tags without a way to change them", async () => {
  visit(
    {
      "GET /recipes/soup": { ...soup("Weeknight"), archived: true },
      "GET /preferences/recipe-view": { version: 0, format: "traditional" },
    },
    PAGE,
  );
  await screen.findByRole("heading", { name: "Soup" });
  expect(tagsOnPage()).toEqual(["Weeknight"]);
  expect(screen.queryByRole("button", { name: /tags/ })).toBeNull();
  expect(
    screen.getByText(/^Unarchive the recipe first to .* its tags/),
  ).toBeVisible();
});
