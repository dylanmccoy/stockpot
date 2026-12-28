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
import type { ShownRecipe } from "./words";

const food = (name: string, form = "") => ({
  id: "food:" + name.toLowerCase(),
  name,
  form,
  state: "curated",
  category_id: null,
  household_id: null,
});
const picked = (name: string, form = "") => {
  const { id } = food(name);
  return { id, name, form };
};
const BUTTER = "/recipe-foods?food_id=food%3Abutter";
const BOTH = BUTTER + "&food_id=food%3Arice";
const answer = (foods: string[], ...recipe_ids: string[]) => ({
  foods: foods.map((name) => picked(name)),
  recipe_ids,
});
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
  recipe("Dal", { total_minutes: 20 }),
  recipe("Pilaf"),
  recipe("Soup"),
];
const list = (...recipes: ShownRecipe[]) => ({
  "GET /recipe-cards": { recipes: recipes.map(cardOf) },
  "GET /recipe-summaries": { recipes },
});

function visit(routes: Record<string, unknown> = {}, address = "/recipes") {
  window.history.replaceState(null, "", address);
  const calls = serve({
    ...list(...ALL),
    "GET /catalog/search?q=butter": {
      foods: [food("Butter")],
      foods_truncated: false,
    },
    "GET /catalog/search?q=rice": {
      foods: [food("Rice")],
      foods_truncated: false,
    },
    ["GET " + BUTTER]: answer(["Butter"], "dal", "pilaf"),
    ["GET " + BOTH]: answer(["Butter", "Rice"], "pilaf"),
    ["GET /recipe-foods?food_id=food%3Arice"]: answer(["Rice"], "pilaf"),
    ...routes,
  });
  return { calls, user: userEvent.setup(), ...render(<App />) };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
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
const foods = () =>
  screen
    .queryAllByRole("button", { name: /^Take away/ })
    .map((chip) => chip.getAttribute("aria-label")!.slice(10));
const asked = (calls: Call[], start = "/recipe") =>
  calls.map(({ path }) => path).filter((path) => path.startsWith(start));

/** Finds a food by its name and picks it, as a cook does. */
async function pick(name: string) {
  const user = userEvent.setup();
  await press("Uses…");
  const dialog = await screen.findByRole("dialog", {
    name: "Recipes that use…",
  });
  await user.type(
    within(dialog).getByRole("textbox"),
    name.toLowerCase() + "{Enter}",
  );
  await user.click(await within(dialog).findByRole("button", { name }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}
const leave = async () => {
  await userEvent.click(screen.getByRole("link", { name: "Settings" }));
  await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
};
async function back() {
  await act(async () => window.history.back());
  await waitFor(() => expect(window.location.pathname).not.toBe("/settings"));
  await act(async () => {});
}

test("picks foods and takes them away", async () => {
  const { calls } = visit();
  await shows("Dal", "Pilaf", "Soup");
  await waitFor(() => expect(calls).toHaveLength(2));
  calls.length = 0;
  await pick("Butter");
  await shows("Dal", "Pilaf");
  expect(chips()).toEqual(["All 2", "Can make now 2", "30 min or less 1"]);
  expect(button("Uses…")).toHaveFocus();
  await pick("Rice");
  await shows("Pilaf");
  expect(foods()).toEqual(["Butter", "Rice"]);
  expect(chips()).toEqual(["All 1", "Can make now 1", "30 min or less 0"]);
  // It is picked already.
  await pick("Rice");
  expect(foods()).toEqual(["Butter", "Rice"]);
  await press("Take away Butter");
  expect(button("Uses…")).toHaveFocus();
  await shows("Pilaf");
  await press("Take away Rice");
  expect(titles()).toEqual(["Dal", "Pilaf", "Soup"]);
  expect(chips()[0]).toBe("All 3");
  expect(button("Uses…")).toHaveFocus();
  expect(asked(calls)).toEqual([
    BUTTER,
    BOTH,
    "/recipe-foods?food_id=food%3Arice",
  ]);
  expect(calls.every(({ method }) => method === "GET")).toBe(true);
});

test("the picker only picks", async () => {
  visit({
    "GET /catalog/search?q=butter": {
      foods: [
        {
          ...food("Butter"),
          relationships: [
            { id: "r", kind: "substitute", target_name: "Oil", note: "" },
          ],
        },
      ],
      foods_truncated: false,
    },
    "GET /catalog/search?q=x": { foods: [], foods_truncated: false },
  });
  await shows("Dal", "Pilaf", "Soup");
  await press("Uses…");
  const dialog = await screen.findByRole("dialog");
  const names = () =>
    within(dialog)
      .getAllByRole("button")
      .map((each) => each.getAttribute("aria-label") ?? each.textContent);
  const box = within(dialog).getByRole("textbox");
  await userEvent.type(box, "butter{Enter}");
  await within(dialog).findByText("Press a food to pick it.");
  expect(names()).toEqual(["Close", "Find foods", "Butter"]);
  await userEvent.clear(box);
  await userEvent.type(box, "x{Enter}");
  await within(dialog).findByText("No food has a name like that.");
  expect(names()).toEqual(["Close", "Find foods"]);
});

test("until the first answer nothing shows", async () => {
  const slow = held();
  visit({ ["GET " + BUTTER]: slow.route });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  expect(screen.getByText("Looking for recipes with Butter…")).toBeVisible();
  expect(titles()).toEqual([]);
  expect(chips()).toEqual(["All ", "Can make now ", "30 min or less "]);
  await slow.answer(answer(["Butter"], "soup", "gone"));
  await shows("Soup");
  expect(chips()[0]).toBe("All 1");
  expect(screen.queryByText(/Looking for/)).toBeNull();
});

test("only the answer for the foods that are picked now counts", async () => {
  const one = held();
  const two = held();
  visit({ ["GET " + BUTTER]: one.route, ["GET " + BOTH]: two.route });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await pick("Rice");
  await two.answer(answer(["Butter", "Rice"], "pilaf"));
  await shows("Pilaf");
  await one.answer(answer(["Butter"], "dal", "pilaf"));
  expect(titles()).toEqual(["Pilaf"]);
  expect(foods()).toEqual(["Butter", "Rice"]);
});

test("an answer after all foods were taken away changes nothing", async () => {
  const slow = held();
  visit({ ["GET " + BUTTER]: slow.route });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await press("Take away Butter");
  await slow.answer(answer(["Butter"], "dal"));
  expect(titles()).toEqual(["Dal", "Pilaf", "Soup"]);
  expect(foods()).toEqual([]);
});

test("a lost read", async () => {
  const { calls } = visit({
    ["GET " + BUTTER]: inTurn(
      lost,
      answer(["Butter"], "dal"),
      refuse(503, "Busy"),
    ),
    ["GET " + BOTH]: refuse(503, "Busy"),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await screen.findByText("The server gave no answer.");
  expect(titles()).toEqual([]);
  expect(chips()[0]).toBe("All ");
  // The words are there to be read, and are said once.
  expect(
    screen
      .getAllByText("Recipes with Butter could not load.")
      .map((each) => each.closest("[role]")?.getAttribute("role")),
  ).toEqual(["status", undefined]);
  calls.length = 0;
  await press("Try again");
  await shows("Dal");
  expect(button("Uses…")).toHaveFocus();
  expect(asked(calls)).toEqual([BUTTER]);
  await pick("Rice");
  await screen.findByText("Busy");
  expect(titles()).toEqual([]);
  await press("Take away Rice");
  await screen.findByText("Recipes with Butter could not load.", {
    selector: "p.font-bold",
  });
  await press("Take away Butter");
  expect(titles()).toEqual(["Dal", "Pilaf", "Soup"]);
  expect(screen.queryByText(/could not load/)).toBeNull();
});

test("a lost second look keeps the earlier answer beside the message", async () => {
  visit({
    ["GET " + BUTTER]: inTurn(answer(["Butter"], "dal"), lost),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await shows("Dal");
  await userEvent.click(screen.getByRole("link", { name: "Recipes" }));
  await screen.findByText("The server gave no answer.");
  expect(titles()).toEqual(["Dal"]);
  expect(chips()[0]).toBe("All 1");
});

test("nothing fits", async () => {
  const { user } = visit({ ["GET " + BOTH]: answer(["Butter", "Rice"]) });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await shows("Dal", "Pilaf");
  await user.type(screen.getByRole("searchbox"), "soup");
  expect(
    await screen.findByText(
      "No recipe with Butter matches. Try another word or filter.",
    ),
  ).toBeVisible();
  await press("Clear this food");
  await shows("Soup");
  expect(button("Uses…")).toHaveFocus();
  expect(screen.getByRole("searchbox")).toHaveValue("soup");
  await user.clear(screen.getByRole("searchbox"));
  await press(/^30 min/);
  await pick("Butter");
  await pick("Rice");
  await screen.findByText("No recipe uses Butter and Rice together.");
  await press("Clear these foods");
  expect(foods()).toEqual([]);
  expect(button(/^30 min/)).toHaveAttribute("aria-pressed", "true");
  expect(titles()).toEqual(["Dal"]);
});

test("the foods are asked once the cards are in, and again for what is new", async () => {
  const cards = held();
  const summaries = held();
  const { calls } = visit(
    {
      "GET /recipe-cards": cards.route,
      "GET /recipe-summaries": summaries.route,
      ["GET " + BUTTER]: inTurn(
        answer(["Butter"], "dal"),
        answer(["Butter"], "dal", "stew"),
      ),
    },
    "/recipes?food=food%3Abutter",
  );
  await screen.findByText("Looking for recipes with this food…");
  expect(asked(calls, "/recipe-foods")).toEqual([]);
  await cards.answer({ recipes: ALL.map(cardOf) });
  await shows("Dal");
  await summaries.answer({ recipes: [...ALL, recipe("Stew")] });
  await shows("Dal", "Stew");
  expect(asked(calls, "/recipe-foods")).toEqual([BUTTER, BUTTER]);
});

test("the later reply without anything new asks nothing", async () => {
  const { calls } = visit({}, "/recipes?food=food%3Abutter");
  await shows("Dal", "Pilaf");
  await waitFor(() => expect(chips()[1]).toBe("Can make now 2"));
  expect(asked(calls, "/recipe-foods")).toEqual([BUTTER]);
});

test("Back finds the foods, the search and the chip before any answer", async () => {
  const again = held();
  const { user, calls } = visit({
    "GET /recipe-cards": inTurn({ recipes: ALL.map(cardOf) }, again.route),
    "GET /recipe-summaries": inTurn({ recipes: ALL }, again.route),
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await user.type(screen.getByRole("searchbox"), "da");
  await press(/^30 min/);
  await shows("Dal");
  await leave();
  calls.length = 0;
  await back();
  expect(titles()).toEqual(["Dal"]);
  expect(foods()).toEqual(["Butter"]);
  expect(screen.getByRole("searchbox")).toHaveValue("da");
  expect(button(/^30 min/)).toHaveAttribute("aria-pressed", "true");
  expect(asked(calls, "/recipe-foods")).toEqual([]);
  await again.answer({ recipes: ALL.map(cardOf) });
  await waitFor(() => expect(asked(calls, "/recipe-foods")).toEqual([BUTTER]));
});

const detail = {
  ...food("Butter"),
  aliases: [],
  relations: [],
  recipes: [],
  knowledge: null,
  merged_from: null,
};
const FOOD_PAGE = {
  "GET /catalog/foods/food%3Abutter": detail,
  "GET /catalog/foods/food%3Abutter/merges": { merges: [] },
};

test("the page of a food leads to the list with only that food", async () => {
  const { user, calls } = visit(FOOD_PAGE);
  await shows("Dal", "Pilaf", "Soup");
  await pick("Rice");
  await user.type(screen.getByRole("searchbox"), "pi");
  await press(/^30 min/);
  await act(async () => {
    window.history.pushState(null, "", "/foods/food%3Abutter");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await user.click(
    await screen.findByRole("link", { name: "Find recipes with Butter" }),
  );
  expect(window.location.search).toBe("?food=food%3Abutter");
  await shows("Dal", "Pilaf");
  expect(foods()).toEqual(["Butter"]);
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(button(/^All/)).toHaveAttribute("aria-pressed", "true");

  // The address stays with that food alone, and the same visit goes on.
  await user.type(screen.getByRole("searchbox"), "dal");
  await leave();
  await back();
  await shows("Dal");
  expect(screen.getByRole("searchbox")).toHaveValue("dal");
  await user.clear(screen.getByRole("searchbox"));

  await waitFor(() => expect(asked(calls, "/recipe-foods").pop()).toBe(BUTTER));
  calls.length = 0;
  const { length } = window.history;
  await pick("Rice");
  await shows("Pilaf");
  await waitFor(() =>
    expect(window.location.pathname + window.location.search).toBe("/recipes"),
  );
  expect(window.history.length).toBeLessThanOrEqual(length + 1);
  expect(asked(calls)).toEqual([BOTH]);
  await back();
  await screen.findByRole("heading", { name: "Butter", level: 1 });
});

test("taking the food of the address away", async () => {
  const { calls } = visit({}, "/recipes?food=food%3Abutter");
  await shows("Dal", "Pilaf");
  await waitFor(() => expect(chips()[1]).toBe("Can make now 2"));
  calls.length = 0;
  await press("Take away Butter");
  expect(titles()).toEqual(["Dal", "Pilaf", "Soup"]);
  expect(window.location.pathname + window.location.search).toBe("/recipes");
  await act(async () => {});
  expect(asked(calls)).toEqual([]);
});

test("Back leads to the food page, also after another look at the list", async () => {
  const { user } = visit(FOOD_PAGE, "/foods/food%3Abutter");
  await user.click(
    await screen.findByRole("link", { name: "Find recipes with Butter" }),
  );
  await shows("Dal", "Pilaf");
  await press("Take away Butter");
  await user.click(screen.getByRole("link", { name: "Recipes" }));
  await shows("Dal", "Pilaf", "Soup");
  await back();
  await screen.findByRole("heading", { name: "Butter", level: 1 });
});

test("a food taken away on a later visit does not come back by a reload", async () => {
  const { user } = visit(FOOD_PAGE, "/foods/food%3Abutter");
  await user.click(
    await screen.findByRole("link", { name: "Find recipes with Butter" }),
  );
  await shows("Dal", "Pilaf");
  await user.click(screen.getByRole("link", { name: "Recipes" }));
  await waitFor(() => expect(window.location.search).toBe(""));
  await press("Take away Butter");
  const { idx } = window.history.state;
  await act(async () => window.history.back());
  await waitFor(() => expect(window.history.state.idx).toBe(idx - 1));
  await waitFor(() => expect(window.location.search).toBe(""));
  await shows("Dal", "Pilaf", "Soup");
  expect(foods()).toEqual([]);
  // That was the visit with the food in its address.
  await act(async () => window.history.back());
  await screen.findByRole("heading", { name: "Butter", level: 1 });
});

test("a merged food shows as the one that was kept, and goes with one press", async () => {
  const { calls } = visit(
    {
      "GET /recipe-foods?food_id=food%3Aold": answer(["Butter"], "dal"),
      ["GET " + BOTH]: answer(["Butter", "Rice"], "pilaf"),
    },
    "/recipes?food=food%3Aold",
  );
  await shows("Dal");
  expect(foods()).toEqual(["Butter"]);
  await pick("Rice");
  await shows("Pilaf");
  expect(asked(calls, "/recipe-foods").pop()).toBe(BOTH);
  await press("Take away Butter");
  expect(foods()).toEqual(["Rice"]);
});

test("an unknown food in the address", async () => {
  visit(
    { "GET /recipe-foods?food_id=nope": refuse(404) },
    "/recipes?food=nope",
  );
  await screen.findByText("This food was not found, so no food is picked.");
  await shows("Dal", "Pilaf", "Soup");
  expect(foods()).toEqual([]);
  expect(window.location.search).toBe("");
  await pick("Butter");
  expect(screen.queryByText(/was not found/)).toBeNull();
});

test.each([
  ["the read for it alone", true],
  ["the read for both", false],
])(
  "an unknown food in the address takes nothing else along · %s comes first",
  async (_, alone) => {
    const one = held();
    const two = held();
    visit(
      {
        "GET /recipe-foods?food_id=nope": one.route,
        "GET /recipe-foods?food_id=nope&food_id=food%3Abutter": two.route,
      },
      "/recipes?food=nope",
    );
    await screen.findByText("Looking for recipes with this food…");
    await pick("Butter");
    await (alone ? one : two).answer(refuse(404));
    expect(foods()).toContain("Butter");
    await (alone ? two : one).answer(refuse(404));
    await shows("Dal", "Pilaf");
    expect(foods()).toEqual(["Butter"]);
    expect(screen.getByText("One food was not found.")).toBeVisible();
  },
);

test("a food picked before the recipes are in", async () => {
  const cards = held();
  visit({
    "GET /recipe-cards": cards.route,
    ["GET " + BUTTER]: inTurn(answer(["Butter"], "dal"), lost, {
      ...answer(["Butter"], "dal"),
    }),
  });
  await screen.findByText("Loading your recipes…");
  await pick("Butter");
  await act(async () => {});
  expect(screen.getByText("Looking for recipes with Butter…")).toBeVisible();
  expect(screen.queryByText(/No recipe/)).toBeNull();
  await cards.answer({ recipes: ALL.map(cardOf) });
  await shows("Dal");
});

test("a lost read before the recipes are in", async () => {
  const cards = held();
  visit({
    "GET /recipe-cards": cards.route,
    ["GET " + BUTTER]: inTurn(lost, answer(["Butter"], "dal")),
  });
  await screen.findByText("Loading your recipes…");
  await pick("Butter");
  await screen.findByText("The server gave no answer.");
  await press("Try again");
  await screen.findByText("Looking for recipes with Butter…");
  await cards.answer({ recipes: ALL.map(cardOf) });
  await shows("Dal");
});

test("ten foods are as many as fit", async () => {
  const many = Array.from({ length: 10 }, (_, i) => "Food " + i);
  visit(
    { "GET /recipe-foods?food_id=x": answer(many, "dal") },
    "/recipes?food=x",
  );
  await shows("Dal");
  expect(foods()).toEqual(many);
  expect(
    screen.getByText("That is 10 foods. No more can be added."),
  ).toBeVisible();
  expect(button("Uses…")).toHaveAttribute("aria-disabled", "true");
});

test.each([
  ["uses the food", true],
  ["does not use it", false],
])("a recipe that an import saves · %s", async (_, uses) => {
  const saved = {
    link_id: "one",
    job_id: "j",
    stage: "saved",
    site: "example.com",
    title: "Stew",
    started_at: "2026-12-28T10:00:00Z",
    state: "succeeded",
    done: true,
    retries_left: 3,
    import_id: "i1",
    recipe_id: "stew",
    doubt_count: 0,
    review_reasons: [],
    matches: [],
  };
  const after = [...ALL, recipe("Stew")];
  let there = false;
  const { calls } = visit({
    "GET /recipe-cards": () => ({
      recipes: (there ? after : ALL).map(cardOf),
    }),
    "GET /recipe-summaries": () => ({ recipes: there ? after : ALL }),
    ["GET " + BUTTER]: () =>
      answer(["Butter"], "dal", ...(there && uses ? ["stew"] : [])),
    "POST /imports/links": () => {
      there = true;
      return saved;
    },
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await shows("Dal");
  await userEvent.type(
    screen.getByRole("searchbox"),
    "https://example.com/stew{Enter}",
  );
  const card = await screen.findByRole("group", { name: "Stew is saved" });
  expect(within(card).getByRole("link", { name: /^Open it/ })).toHaveAttribute(
    "href",
    "/recipes/stew",
  );
  await waitFor(() => expect(asked(calls, "/recipe-foods")).toHaveLength(2));
  await shows("Dal", ...(uses ? ["Stew"] : []));
  expect(foods()).toEqual(["Butter"]);
});

test("archived recipes are found by foods too", async () => {
  const slow = held();
  visit({
    ["GET " + BUTTER]: slow.route,
    "GET /recipes?include_archived=true": {
      recipes: ["Old dal", "Old soup"].map((title) =>
        listed({ id: title, archived: true, document: { title } }),
      ),
    },
  });
  await shows("Dal", "Pilaf", "Soup");
  await userEvent.click(screen.getByText("More"));
  await userEvent.click(screen.getByLabelText("Show archived recipes"));
  const archived = within(
    await screen.findByRole("region", { name: "Archived recipes" }),
  );
  await archived.findByRole("link", { name: "Old soup (archived)" });
  await pick("Butter");
  expect(archived.queryAllByRole("link")).toEqual([]);
  expect(archived.queryByText(/No archived/)).toBeNull();
  await slow.answer(answer(["Butter"], "dal", "Old dal"));
  expect(archived.getAllByRole("link").map((link) => link.textContent)).toEqual(
    ["Old dal (archived)"],
  );
  expect(chips()[0]).toBe("All 1");
});

const OLD_DAL = {
  recipes: [
    listed({ id: "old", archived: true, document: { title: "Old dal" } }),
  ],
};
test("only an archived recipe uses the food", async () => {
  visit({ ["GET " + BUTTER]: answer(["Butter"], "old") });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await screen.findByText(
    "No recipe in this list uses Butter, but an archived or new one does.",
  );
  expect(button("Clear this food")).toBeVisible();
});

test("every recipe is archived", async () => {
  visit({
    ...list(),
    "GET /recipes?include_archived=true": OLD_DAL,
    ["GET " + BUTTER]: inTurn(
      lost,
      answer(["Butter"], "old"),
      answer(["Butter"]),
    ),
  });
  await userEvent.click(
    await screen.findByRole("button", { name: "Show archived recipes" }),
  );
  const archived = within(
    await screen.findByRole("region", { name: "Archived recipes" }),
  );
  await archived.findByRole("link");
  await pick("Butter");
  await screen.findByText("The server gave no answer.");
  expect(screen.queryByText(/They are listed below/)).toBeNull();
  await press("Try again");
  await archived.findByRole("link", { name: "Old dal (archived)" });
  await userEvent.click(screen.getByRole("link", { name: "Recipes" }));
  await screen.findByText("No recipe uses Butter.");
  await press("Clear this food");
  await screen.findByText(/They are listed below/);
  await archived.findByRole("link", { name: "Old dal (archived)" });
});

test("signing out clears the foods", async () => {
  const slow = held();
  const { user } = visit({
    ["GET " + BUTTER]: slow.route,
    "POST /logout": {},
  });
  await shows("Dal", "Pilaf", "Soup");
  await pick("Butter");
  await signOut(user);
  await screen.findByLabelText("Username");
  await slow.answer(answer(["Butter"], "dal"));
  expect(screen.queryByText(/Butter/)).toBeNull();
});
