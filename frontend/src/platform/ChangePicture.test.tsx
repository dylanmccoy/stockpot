import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Recipe } from "./api";
import { INGREDIENTS } from "./dish/words";
import { held, inTurn, lost, refuse, renderPanel, serve } from "./fakeServer";
import { Toaster } from "./parts/Toast";
import { ChangePicture } from "./recipe/picture/ChangePicture";
import type { Picture } from "./recipe/picture/DishPicture";
import { INGREDIENT_GROUPS } from "./recipe/picture/drawingWords";
import { PhotoRefusal } from "./recipe/picture/photoFile";
import { summaryOf } from "./recipePage.fixture";

// The browser opens and draws photos, which jsdom does not. The browser tests do.
const files = vi.hoisted(() => ({
  open: vi.fn(),
  cut: vi.fn(),
  forget: vi.fn(),
}));
vi.mock("./recipe/picture/photoFile", async (original) => ({
  ...(await original<object>()),
  ...{ openPhoto: files.open, cut: files.cut, forget: files.forget },
}));

const NONE: Picture = {
  ...{ kind: null, version: 0, updated_at: null, photo: null, drawing: null },
};
const photo = (version: number): Picture => ({
  ...{ ...NONE, kind: "photo", version, updated_at: "2026-12-25T10:00:00Z" },
  photo: { media_type: "image/jpeg", width: 1600, height: 900, origin: null },
});
const CAKE = {
  ...{ dish_type: "cake" as const, color: "pink" as const },
  ingredients: ["cherry" as const],
};
const SOUP = {
  ...{ dish_type: "soup" as const, color: "dark_brown" as const },
  ingredients: ["beef" as const, "carrot" as const],
};
const drawn = (version: number, words: typeof CAKE | typeof SOUP = CAKE) =>
  ({
    ...{ ...NONE, kind: "drawing", version, drawing: words },
    updated_at: "2026-12-25T10:00:00Z",
  }) as Picture;

const recipeOf = (over: Partial<Recipe> = {}) =>
  ({
    ...{ id: "r1", revision_id: "rev1", number: 1, archived: false },
    ...over,
  }) as Recipe;

const AT = "/recipes/r1/picture";
/** What the server has. A test changes it as another person would. */
let there: Picture;
let routes: Record<string, unknown>;
const seen = vi.fn();
const changed = vi.fn();

function Page({ start = recipeOf() }: { start?: Recipe }) {
  const [open, setOpen] = useState(false);
  const [recipe, setRecipe] = useState(start);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open it</button>
      <ChangePicture
        recipe={recipe}
        open={open}
        onClose={() => setOpen(false)}
        onSaved={seen}
        onChanged={changed}
        onReload={() => setRecipe(recipeOf({ archived: true }))}
        returnTo={() => screen.queryByText("Open it")}
        unarchive={{
          ...{ busy: false, error: "" },
          unarchive: async () => setRecipe(recipeOf()),
        }}
      />
      <Toaster />
    </>
  );
}

let calls: ReturnType<typeof serve>;
async function open(start?: Recipe) {
  calls = serve(routes);
  const user = userEvent.setup();
  const view = renderPanel(<Page start={start} />, vi.fn(), "chef");
  await user.click(screen.getByText("Open it"));
  await screen.findByRole("dialog", { name: "Change picture" });
  return { user, ...view };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => userEvent.setup().click(button(name));
const sheet = () => screen.queryByRole("dialog", { name: "Change picture" });
const question = (name: string | RegExp) =>
  screen.findByRole("dialog", { name });
const opened = (url: string, width = 4000, height = 3000) => ({
  ...{ url, image: {}, size: { width, height } },
});
async function choose(name = "soup.jpg") {
  await screen.findByRole("button", { name: /Choose a photo|Other photo/ });
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File(["x"], name)] } });
  });
}
const frame = () =>
  screen.findByRole("application", { name: /part of the photo/ });
/** Each photo that was sent: its headers and its bytes. */
const uploads = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/picture/photo"))
    .filter(([, init]) => init?.method === "PUT")
    .map(([, init]) => ({
      ...(init!.headers as Record<
        "Content-Type" | "X-Operation-Key" | "X-Picture-Version",
        string
      >),
      bytes: init!.body as ArrayBuffer,
    }));
const sentTo = (method: string, path: string) =>
  calls.filter((each) => each.method === method && each.path === path);

beforeEach(() => {
  seen.mockReset();
  changed.mockReset();
  there = NONE;
  routes = {
    "GET /recipe-summaries/r1": () =>
      summaryOf({ picture: there, drawing: there.drawing ?? SOUP }),
    [`GET ${AT}/photo`]: () => new Response("photo"),
    [`PUT ${AT}/photo`]: () => (there = photo(97)),
    [`PUT ${AT}/drawing`]: () => (there = drawn(98)),
    [`DELETE ${AT}`]: () => (there = NONE),
  };
  Object.assign(URL, {
    createObjectURL: () => "blob:shown",
    revokeObjectURL: vi.fn(),
  });
  let count = 0;
  files.open.mockReset().mockImplementation(async () => opened(`p${++count}`));
  files.cut
    .mockReset()
    .mockImplementation(() => new Uint8Array([++count]).buffer);
  files.forget.mockReset();
});

test("each state of the sheet", async () => {
  const reply = held();
  routes["GET /recipe-summaries/r1"] = inTurn(
    reply.route,
    () => summaryOf({ drawing: SOUP }),
    () => summaryOf({ drawing: CAKE, picture: drawn(41) }),
    () => summaryOf({ drawing: SOUP, picture: photo(42) }),
  );
  const { user } = await open();
  expect(screen.getByText("Loading the picture…")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Pick a drawing" })).toBeNull();
  await reply.answer(refuse(503, { code: "busy", message: "Busy." }));
  expect(
    screen.getByText("The picture of this recipe could not load."),
  ).toBeInTheDocument();
  expect(screen.queryByText(/that the app makes/)).toBeNull();
  await press("Try again");
  await screen.findByText("A drawing that the app makes from the recipe.");
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Take a photo" })).toBeNull();
  for (const [words, remove] of [
    ["A drawing that was picked for this recipe.", "Remove drawing"],
    ["The photo of this recipe.", "Remove photo"],
  ]) {
    await user.keyboard("{Escape}");
    await waitFor(() => expect(sheet()).toBeNull());
    await user.click(screen.getByText("Open it"));
    await screen.findByText(words);
    expect(button(remove)).toBeEnabled();
  }
});

test("a camera only on a device with touch", async () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: media === "(any-pointer: coarse)",
    ...{ addEventListener: vi.fn(), removeEventListener: vi.fn() },
  }));
  await open();
  await screen.findByRole("button", { name: "Take a photo" });
  expect(document.querySelector("input[capture=environment]")).toHaveAttribute(
    "accept",
    "image/*",
  );
});

test("offline nothing can be changed, and the crop stays", async () => {
  await open();
  await choose();
  await frame();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => void window.dispatchEvent(new Event("offline")));
  expect(screen.getByText(/You are offline/)).toHaveTextContent(
    "Your photo is still here.",
  );
  expect(button("Save photo")).toBeDisabled();
  online.mockReturnValue(true);
  act(() => void window.dispatchEvent(new Event("online")));
  await press("Save photo");
  await screen.findByText("Photo saved");
  online.mockRestore();
});

test("a photo is saved with the version that was read", async () => {
  there = drawn(41);
  await open();
  await choose();
  expect(await frame()).toHaveFocus();
  await press("Save photo");
  await screen.findByText("Photo saved");
  await waitFor(() => expect(sheet()).toBeNull());
  expect(uploads()).toEqual([
    expect.objectContaining({
      ...{ "Content-Type": "image/jpeg", "X-Picture-Version": "41" },
    }),
  ]);
  expect(seen.mock.calls).toEqual([[photo(97), true]]);
  await waitFor(() => expect(screen.getByText("Open it")).toHaveFocus());
});

test("what is said before a save", async () => {
  const gone = "The photo that is saved now is then gone for good.";
  await open();
  await choose();
  await frame();
  expect(
    screen.getByText(/Only the part in the frame is kept/),
  ).toHaveTextContent("To crop it again later, you need the photo again.");
  expect(screen.queryByText(gone)).toBeNull();
  // Meanwhile somebody saves a photo, and then this is true.
  routes[`PUT ${AT}/photo`] = () =>
    refuse(409, { code: "picture_changed", version: 97, message: "Changed." });
  calls = serve(routes);
  there = photo(97);
  await press("Save photo");
  await screen.findByText(gone);
  await press("Back");
  await press("Go back without saving");
  await press("Pick a drawing");
  expect(screen.getByText(gone)).toBeInTheDocument();
});

test("a refused file keeps the one before", async () => {
  await open();
  await choose();
  await frame();
  await press("Larger");
  const crop = () =>
    document.querySelector<HTMLElement>("[role=application] > div")!.style
      .width;
  expect(crop()).toBe("125%");
  files.open.mockRejectedValueOnce(new PhotoRefusal("This file is too big."));
  await choose("big.jpg");
  expect(screen.getByRole("alert")).toHaveTextContent("This file is too big.");
  expect(crop()).toBe("125%");
  // A chooser that was closed gives no file.
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  fireEvent.change(input, { target: { files: [] } });
  expect(crop()).toBe("125%");
  // Of two files the last one shows, also when the first opens later.
  let late = (_: unknown) => {};
  files.open.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
  await choose("slow.jpg");
  expect(screen.getByText("Opening the photo…")).toBeInTheDocument();
  // What would be saved now is not the photo that was chosen last.
  expect(button("Save photo")).toBeDisabled();
  await choose("quick.jpg");
  const src = () =>
    document.querySelector<HTMLImageElement>("[role=application] img")!.src;
  const quick = src();
  await act(async () => late(opened("slow")));
  expect(src()).toBe(quick);
  expect(files.forget).toHaveBeenCalledWith(
    expect.objectContaining({ url: "slow" }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the keys and buttons of the frame, and their limits", async () => {
  await open();
  await choose();
  const user = userEvent.setup();
  const place = () => {
    const { left, top, width } = document.querySelector<HTMLElement>(
      "[role=application] > div",
    )!.style;
    return [left, top, width].map((each) => Math.round(parseFloat(each)));
  };
  (await frame()).focus();
  const start = place();
  expect(button("Smaller")).toHaveAccessibleDescription(
    /fills the frame, so it cannot get smaller/,
  );
  await user.keyboard("{ArrowDown}");
  expect(place()).toEqual([start[0], start[1] + 5, start[2]]);
  await user.keyboard("+");
  expect(place()[2]).toBe(125);
  await user.keyboard("{ArrowRight}");
  expect(place()[0]).toBe(-7);
  await user.keyboard("---");
  expect(place()[2]).toBe(100);
  for (let i = 0; i < 12; i++) await user.click(button("Larger"));
  expect(place()[2]).toBe(1250);
  expect(button("Larger")).toHaveAccessibleDescription(/would look blurred/);
  await user.click(button("Turn"));
  expect(place()[2]).toBe(100);
  files.open.mockResolvedValueOnce(opened("wide", 1000, 300));
  await choose();
  expect(button("Turn")).toHaveAccessibleDescription(/too narrow/);
});

test("a lost reply sends the same bytes", async () => {
  there = drawn(41);
  routes[`PUT ${AT}/photo`] = inTurn(
    lost,
    lost,
    refuse(503, { code: "busy", message: "Busy." }),
    () => photo(97),
  );
  await open();
  await choose();
  await frame();
  await press("Save photo");
  const maybe = /may be saved already. Press “Save photo” again to find out/;
  await screen.findByText(maybe);
  await press("Close");
  expect(await question("Close now?")).toHaveTextContent(
    "may be saved already",
  );
  await press("Keep it open");
  // An arrow at the edge, and one step there and back, change nothing.
  (await frame()).focus();
  await userEvent.keyboard("{ArrowLeft}{ArrowDown}{ArrowUp}");
  await press("Save photo");
  await waitFor(() => expect(uploads()).toHaveLength(2));
  const [first, second] = uploads();
  expect(second).toEqual(first);
  expect(second.bytes).toBe(first.bytes);
  // Another crop is another request, and nobody knows yet what became of the first.
  await press("Larger");
  await press("Save photo");
  await waitFor(() => expect(uploads()).toHaveLength(3));
  expect(uploads()[2]["X-Operation-Key"]).not.toBe(first["X-Operation-Key"]);
  expect(uploads()[2].bytes).not.toBe(first.bytes);
  await screen.findByText(maybe);
  await press("Save photo");
  await screen.findByText("Photo saved");
  expect(uploads()[3]).toEqual(uploads()[2]);
});

test("a drawing and a removal repeat with the same key", async () => {
  there = drawn(41);
  routes[`PUT ${AT}/drawing`] = inTurn(lost, () => (there = drawn(98, SOUP)));
  const removals = inTurn(lost, () => (there = NONE));
  routes[`DELETE ${AT}`] = removals;
  const { user } = await open();
  await user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  await user.selectOptions(screen.getByLabelText("Dish"), "soup");
  await press("Save drawing");
  await screen.findByText(/the drawing may be saved already/);
  await press("Save drawing");
  await screen.findByText("Drawing saved");
  const drawings = sentTo("PUT", AT + "/drawing").map(({ body }) => body);
  expect(drawings[1]).toEqual(drawings[0]);
  expect(drawings[0]).toMatchObject({ version: 41, dish_type: "soup" });

  await waitFor(() => expect(sheet()).toBeNull());
  await user.click(screen.getByText("Open it"));
  await user.click(
    await screen.findByRole("button", { name: "Remove drawing" }),
  );
  await screen.findByText(/the picture may be removed already/);
  await press("Remove drawing");
  await screen.findByText("Drawing removed");
  const gone = sentTo("DELETE", AT).map(({ body }) => body);
  expect(gone).toHaveLength(2);
  expect(gone[1]).toEqual(gone[0]);
});

test("what each refusal says", async () => {
  routes[`PUT ${AT}/photo`] = inTurn(
    refuse(503, { code: "busy", message: "Stockpot is busy" }),
    refuse(413, "This photo is too large"),
    () => photo(97),
  );
  await open();
  await choose();
  await frame();
  await press("Save photo");
  await screen.findByText("The photo was not saved. Stockpot is busy.");
  await press("Save photo");
  await screen.findByText("The photo was not saved. This photo is too large.");
  await press("Save photo");
  await screen.findByText("Photo saved");
  const keys = uploads().map((each) => each["X-Operation-Key"]);
  expect(keys[1]).toBe(keys[0]);
  // A refusal is an answer, so what follows is a new request.
  expect(keys[2]).not.toBe(keys[1]);
});

test("the picture changed meanwhile", async () => {
  there = drawn(41);
  routes[`PUT ${AT}/photo`] = inTurn(
    () => {
      there = drawn(120, SOUP);
      return refuse(409, {
        ...{ code: "picture_changed", version: 120, message: "Changed." },
      });
    },
    () => photo(130),
  );
  await open();
  await choose();
  await frame();
  await press("Larger");
  await press("Save photo");
  await screen.findByText(/^The picture changed meanwhile/);
  expect(
    screen.getByText("A drawing that was picked for this recipe."),
  ).toBeInTheDocument();
  expect(changed).toHaveBeenCalled();
  expect(
    document.querySelector<HTMLElement>("[role=application] > div")!.style
      .width,
  ).toBe("125%");
  await press("Save photo");
  await screen.findByText("Photo saved");
  const [first, second] = uploads();
  expect(second["X-Picture-Version"]).toBe("120");
  expect(second["X-Operation-Key"]).not.toBe(first["X-Operation-Key"]);
  expect(second.bytes).toBe(first.bytes);
});

test("a lost reply after somebody changed the picture", async () => {
  routes[`PUT ${AT}/photo`] = inTurn(
    () => {
      there = drawn(120, SOUP);
      return refuse(409, {
        ...{ code: "picture_changed", version: 120, message: "Changed." },
      });
    },
    lost,
    () => photo(130),
  );
  await open();
  await choose();
  await frame();
  await press("Save photo");
  await screen.findByText(/so yours is not saved/);
  await press("Save photo");
  await screen.findByText(/may be saved already/);
  // By now that may be wrong.
  expect(screen.queryByText(/so yours is not saved/)).toBeNull();
  await press("Save photo");
  await screen.findByText("Photo saved");
});

test("a photo in the sheet that is slow or does not come", async () => {
  there = photo(97);
  const slow = held();
  routes[`GET ${AT}/photo`] = inTurn(slow.route, () => new Response("photo"));
  await open();
  const shown = within(sheet()!);
  expect(await shown.findByText("Loading the photo…")).toBeInTheDocument();
  // A drawing would look as if the photo were gone.
  expect(sheet()!.querySelector("svg")).toBeNull();
  await slow.answer(refuse(503, { code: "busy", message: "Busy." }));
  await shown.findByText("The photo of this recipe could not load.");
  expect(sheet()!.querySelector("svg, img")).toBeNull();
  await press("Try again");
  await shown.findByText("The photo of this recipe.");
  await waitFor(() => expect(sheet()!.querySelector("img")).not.toBeNull());
});

test("a removal meets a change", async () => {
  const stale = (now: Picture) => () => {
    there = now;
    return refuse(409, {
      ...{ code: "picture_changed", version: now.version, message: "Changed." },
    });
  };
  there = drawn(41);
  routes[`DELETE ${AT}`] = inTurn(stale(photo(97)), stale(NONE));
  await open();
  await screen.findByRole("button", { name: "Remove drawing" });
  await press("Remove drawing");
  await screen.findByText(/^The picture changed meanwhile, so nothing was/);
  // A photo took its place, so the next press asks first.
  await press("Remove photo");
  expect(sentTo("DELETE", AT)).toHaveLength(1);
  const asks = await question("Remove this photo?");
  expect(asks).toHaveTextContent("gone for good");
  await userEvent.click(within(asks).getByRole("button", { name: "Remove" }));
  await screen.findByText(/There is none to remove any more/);
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  expect(sentTo("DELETE", AT).map(({ body }) => body.version)).toEqual([
    41, 97,
  ]);
});

test("a photo is removed after one question", async () => {
  there = photo(97);
  await open();
  await screen.findByRole("button", { name: "Remove photo" });
  await press("Remove photo");
  await question("Remove this photo?");
  await press("Keep it");
  expect(sentTo("DELETE", AT)).toEqual([]);
  await press("Remove photo");
  await question("Remove this photo?");
  await press("Remove");
  await screen.findByText("Photo removed");
  expect(seen).toHaveBeenCalledWith(NONE, true);
});

test("archived before and during", async () => {
  const { unmount } = await open(recipeOf({ archived: true }));
  const why = "Unarchive the recipe first to change its picture.";
  await screen.findByText(new RegExp(why));
  await screen.findByRole("button", { name: "Pick a drawing" });
  for (const name of ["Choose a photo", "Pick a drawing"])
    expect(button(name)).toBeDisabled();
  await press("Unarchive");
  expect(button("Choose a photo")).toBeEnabled();
  unmount();

  routes[`PUT ${AT}/photo`] = inTurn(
    refuse(409, { code: "recipe_archived", message: "Unarchive it." }),
    () => photo(97),
  );
  await open();
  await choose();
  await frame();
  await press("Save photo");
  await screen.findByText(/^This recipe was archived meanwhile/);
  expect(button("Save photo")).toBeDisabled();
  await press("Unarchive");
  await press("Save photo");
  await screen.findByText("Photo saved");
});

test("a recipe that is gone", async () => {
  routes[`PUT ${AT}/photo`] = refuse(410, "This recipe was removed");
  await open();
  await choose();
  await frame();
  await press("Save photo");
  await screen.findByText(/^This recipe was removed/);
  expect(button("Save photo")).toBeDisabled();
});

test("closing with something unsaved", async () => {
  const { user } = await open();
  await choose();
  await frame();
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  await user.keyboard("{Escape}");
  await question("Close without saving?");
  await press("Keep it open");
  expect(sheet()).not.toBeNull();
  await press("Save photo");
  await screen.findByText("Photo saved");
  await waitFor(() => expect(sheet()).toBeNull());

  // An unchanged drawing asks nothing.
  await user.click(screen.getByText("Open it"));
  await user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(sheet()).toBeNull());
  await user.click(screen.getByText("Open it"));
  await user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  await user.selectOptions(screen.getByLabelText("Color"), "green");
  await press("Close");
  const asks = await question("Close without saving?");
  await user.click(within(asks).getByText("Close without saving"));
  await waitFor(() => expect(sheet()).toBeNull());
  // Given up, so it does not come back.
  await user.click(screen.getByText("Open it"));
  await screen.findByRole("button", { name: "Pick a drawing" });
});

test("closing during a save", async () => {
  const reply = held();
  routes[`PUT ${AT}/photo`] = reply.route;
  const { user } = await open();
  for (const [answer, words, saved] of [
    [photo(97), "Photo saved", 1],
    [refuse(413, "Too large"), "The photo was not saved. Too large.", 1],
  ] as const) {
    if (!sheet()) await user.click(screen.getByText("Open it"));
    await choose();
    await frame();
    await press("Save photo");
    expect(button("Saving…")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    const asks = await question("Close now?");
    expect(asks).toHaveTextContent("may still be saved");
    await user.click(within(asks).getByText("Close anyway"));
    await waitFor(() => expect(sheet()).toBeNull());
    await reply.answer(answer);
    await screen.findByText(words);
    expect(seen).toHaveBeenCalledTimes(saved);
  }
  // It came after the sheet was closed, so the page does not move for it.
  expect(seen).toHaveBeenCalledWith(photo(97), false);
  expect(changed).toHaveBeenCalled();
});

test("six in the order pressed", async () => {
  expect(INGREDIENT_GROUPS.flatMap(({ words }) => words)).toEqual(INGREDIENTS);
  const { user } = await open();
  await user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  expect(
    within(screen.getByLabelText("Dish")).getAllByRole("option"),
  ).toHaveLength(36);
  expect(
    within(screen.getByLabelText("Color")).getAllByRole("option"),
  ).toHaveLength(12);
  expect(screen.getByRole("option", { name: "Stir fry" })).toBeInTheDocument();
  const chips = within(screen.getByRole("region", { name: "Ingredients" }));
  const chip = (name: string) => chips.getByRole("button", { name });
  expect(chips.getAllByRole("button")).toHaveLength(69);
  // It starts with the drawing on the page: beef and carrot.
  expect(chip("Beef")).toHaveAttribute("aria-pressed", "true");
  for (const name of ["Peas", "Lime", "Herbs", "Sweet potato"])
    await user.click(chip(name));
  expect(chips.getByRole("status")).toHaveTextContent(
    "Six is the most. Take one away first.",
  );
  expect(chip("Corn")).toBeDisabled();
  await user.click(chip("Beef"));
  await user.click(chip("Beef"));
  await press("Save drawing");
  await screen.findByText("Drawing saved");
  expect(sentTo("PUT", AT + "/drawing")[0].body).toEqual({
    ...{ operation_id: expect.any(String), version: 0 },
    ...{ dish_type: "soup", color: "dark_brown" },
    ingredients: ["carrot", "peas", "lime", "herbs", "sweet_potato", "beef"],
  });
});

test("a photo that opens late does not take the place of a drawing", async () => {
  let late = (_: unknown) => {};
  files.open.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
  await open();
  await choose("slow.jpg");
  await press("Pick a drawing");
  await act(async () => late(opened("slow")));
  expect(screen.getByLabelText("Dish")).toBeInTheDocument();
  expect(screen.queryByRole("application")).toBeNull();
});

test("starts from the drawing on the page", async () => {
  routes["GET /recipe-summaries/r1"] = () => summaryOf({ picture: there });
  const { user, unmount } = await open();
  await user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  expect(screen.getByLabelText("Dish")).toHaveDisplayValue("Plate");
  expect(screen.getByLabelText("Color")).toHaveDisplayValue("Golden");
  // The app's own can be saved as it is.
  expect(button("Save drawing")).toBeEnabled();
  unmount();
  there = drawn(41);
  routes["GET /recipe-summaries/r1"] = () =>
    summaryOf({ picture: there, drawing: CAKE });
  const again = await open();
  await again.user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  expect(button("Save drawing")).toBeDisabled();
  expect(
    screen.getByText(/saved already. Change something first/),
  ).toBeInTheDocument();
});

test("a kept drawing keeps its version", async () => {
  there = drawn(41);
  const { user, unmount } = await open();
  await user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  await user.selectOptions(screen.getByLabelText("Color"), "green");
  unmount(); // As a reload does.
  const same = await open();
  await screen.findByText(/your drawing from before. It is not saved/);
  expect(screen.getByLabelText("Color")).toHaveDisplayValue("Green");
  expect(screen.queryByText(/changed meanwhile/)).toBeNull();
  same.unmount();
  // Bob saves a photo. It is shown first, and nothing is sent before a press.
  there = photo(97);
  const { unmount: leave } = await open();
  await screen.findByText(/^The picture changed meanwhile/);
  expect(screen.getByText("The photo of this recipe.")).toBeInTheDocument();
  expect(sentTo("PUT", AT + "/drawing")).toEqual([]);
  // Another choice does not settle that, so the next reload says it again.
  await userEvent.selectOptions(screen.getByLabelText("Color"), "red");
  leave();
  const later = await open();
  await screen.findByText(/^The picture changed meanwhile/);
  expect(screen.getByLabelText("Color")).toHaveDisplayValue("Red");
  await userEvent.selectOptions(screen.getByLabelText("Color"), "green");
  later.unmount();
  // Somebody saved the very same drawing.
  there = drawn(99, { ...CAKE, color: "green" } as never);
  await open();
  await screen.findByRole("button", { name: "Pick a drawing" });
  expect(screen.queryByText(/from before/)).toBeNull();
});

test("a kept drawing outlives a broken read", async () => {
  const { user, unmount } = await open();
  await user.click(
    await screen.findByRole("button", { name: "Pick a drawing" }),
  );
  await user.selectOptions(screen.getByLabelText("Color"), "green");
  unmount();
  const summary = () => summaryOf({ picture: there, drawing: SOUP });
  const busy = refuse(503, { code: "busy", message: "Busy." });
  routes["GET /recipe-summaries/r1"] = inTurn(busy, busy, summary);
  const again = await open();
  await screen.findByRole("button", { name: "Try again" });
  await again.user.keyboard("{Escape}");
  await waitFor(() => expect(sheet()).toBeNull());
  await again.user.click(screen.getByText("Open it"));
  await again.user.click(
    await screen.findByRole("button", { name: "Try again" }),
  );
  await screen.findByText(/your drawing from before/);
  expect(screen.getByLabelText("Color")).toHaveDisplayValue("Green");
});

test("a crop that this browser cannot make", async () => {
  files.cut.mockImplementationOnce(() => {
    throw new PhotoRefusal("This browser could not crop the photo.");
  });
  await open();
  await choose();
  await frame();
  await press("Save photo");
  await screen.findByText("This browser could not crop the photo.");
  expect(uploads()).toEqual([]);
  await press("Save photo");
  await screen.findByText("Photo saved");
});

test("a late reply for another recipe or person", async () => {
  const reply = held();
  routes[`PUT ${AT}/photo`] = reply.route;
  const { unmount } = await open();
  await choose();
  await frame();
  await press("Save photo");
  unmount();
  renderPanel(<Toaster />);
  await reply.answer(photo(97));
  expect(screen.queryByText("Photo saved")).toBeNull();
  expect(seen).not.toHaveBeenCalled();
});
