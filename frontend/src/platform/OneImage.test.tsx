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
import { beforeEach, expect, test, vi } from "vitest";
import { clearPrivateDrafts } from "./draftStorage";
import {
  held,
  inTurn,
  lost,
  refuse,
  renderPanel,
  sent,
  serve,
  signOut,
} from "./fakeServer";
import {
  ASKED,
  CURRY,
  image,
  LOCAL,
  recognition,
  words,
} from "./image.fixture";
import {
  APPROVE,
  box,
  button,
  drawing,
  KEEP,
  ONE,
  PICTURE,
  press,
  REMOVE,
  TEXT,
  title,
  visit,
} from "./imagePage.fixture";
import type { ImageSource } from "./images/image";
import { ImageOrigin } from "./images/ImageOrigin";
import { WholeImage } from "./images/WholeImage";

const LIST = "GET /image-sources";
const UPLOAD = "POST /image-sources";
const PNG = [
  0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
  0, 0, 0, 9, 0, 0, 0, 9, 8, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x49, 0x44,
  0x41, 0x54, 0, 0, 0, 0,
];
/** jsdom has no Blob.arrayBuffer. Holding it back stands in for a slow read. */
function file(name: string, bytes = PNG, ready = Promise.resolve()) {
  const value = new File([new Uint8Array(bytes)], name, { type: "image/png" });
  value.arrayBuffer = async () => {
    await ready;
    return new Uint8Array(bytes).buffer;
  };
  return value;
}
const photo = () => screen.findByLabelText(/^Photo/);
/** Every file or stored picture that got a place on the screen. */
const drawn = () =>
  vi
    .mocked(URL.createObjectURL)
    .mock.calls.map(([blob]) => (blob instanceof File ? blob.name : "stored"));
/** The headers of each upload, which hold all that is said of the image. */
const uploads = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([path, init]) => ({ path, headers: init!.headers }));

beforeEach(drawing);

/** Opens the list and chooses this file. */
async function choose(
  chosen: File,
  routes: Record<string, unknown> = {},
  options = {},
) {
  const view = visit(routes, { at: "/images" });
  const user = userEvent.setup(options);
  await user.upload(await photo(), chosen);
  return { ...view, user };
}
const uploaded = { id: "s", transcript_id: "t", version: 1, state: "review" };

test("cancelling sends nothing", async () => {
  const { calls } = await choose(file("card.png"));
  expect(
    await screen.findByRole("img", { name: "Preview of the chosen image" }),
  ).toBeVisible();
  await press("Cancel");
  expect(screen.queryByRole("img")).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:page");
  expect(sent(calls, UPLOAD)).toEqual([]);
});

/** A PNG of the given size, as its header says. */
const sized = (width: number, height: number) => {
  const bytes = [...PNG, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0];
  const side = (length: number) => [0, 0, length >> 8, length & 255];
  bytes.splice(16, 8, ...side(width), ...side(height));
  return bytes;
};
test.each([
  [sized(8001, 8000), "64 megapixels"],
  [[0x25, 0x50, 0x44, 0x46], "PDF files are not supported"],
])("a refused file gets no preview · %#", async (bytes, reason) => {
  const { calls } = await choose(file("x", bytes), {}, { applyAccept: false });
  expect(await screen.findByRole("alert")).toHaveTextContent(reason);
  expect(drawn()).toEqual([]);
  expect(sent(calls, UPLOAD)).toEqual([]);
  expect(
    screen.getByRole("link", { name: "Enter recipe by hand" }),
  ).toHaveAttribute("href", "/recipes/new");
});

/** A browser that opens a photo and draws `drawn` for it, or nothing. */
function draws(drawn: string | null) {
  vi.stubGlobal(
    "Image",
    class {
      onload = () => {};
      naturalWidth = 5712;
      naturalHeight = 4284;
      set src(_: string) {
        queueMicrotask(() => this.onload());
      }
    },
  );
  const sizes: string[] = [];
  const canvas = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    if (this.width > 16) sizes.push(`${this.width} × ${this.height}`);
    return new Proxy({} as CanvasRenderingContext2D, {
      get: (_, name) =>
        name === "getImageData"
          ? () => ({ data: new Uint8ClampedArray(1024).fill(drawn ? 255 : 0) })
          : () => undefined,
      set: () => true,
    }) as never;
  });
  vi.spyOn(canvas, "toDataURL").mockReturnValue(
    drawn ? "data:image/jpeg;base64," + btoa(drawn) : "data:,",
  );
  return sizes;
}

test("the hint", async () => {
  visit({}, { at: "/images" });
  expect(await photo()).toHaveAccessibleDescription(
    "A JPEG or PNG of one page. One over 20 megapixels or 10 MB is made smaller on this device first. Nothing is uploaded before you press “Upload image”.",
  );
  expect(await photo()).toHaveAttribute("accept", "image/jpeg,image/png");
});

test("a lost reply sends the same bytes", async () => {
  const sizes = draws("smaller");
  const { user } = await choose(file("large.png", sized(5712, 4284)), {
    [UPLOAD]: inTurn(lost, uploaded),
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    "Making the photo smaller…",
  );
  expect(screen.queryByRole("button", { name: "Upload image" })).toBeNull();
  await user.click(await screen.findByRole("button", { name: "Upload image" }));
  expect(screen.queryByText("Making the photo smaller…")).toBeNull();
  expect(sizes).toEqual(["5163 × 3872"]);
  await screen.findByRole("alert");
  await press("Upload image");
  await box();
  const [first, second] = uploads();
  expect(second).toEqual(first);
  expect(first.headers).toMatchObject({ "Content-Type": "image/jpeg" });
  const [one, other] = vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => init!.body as Blob);
  expect(other).toBe(one);
  expect([one.size, one.type]).toEqual([7, "image/jpeg"]);
});

test("a browser that cannot make it smaller", async () => {
  const sizes = draws(null);
  const { calls } = await choose(file("large.png", sized(5712, 4284)));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This browser could not make the photo smaller. Choose a smaller one.",
  );
  expect(sizes).toEqual(["5163 × 3872", "4729 × 3547"]);
  expect(screen.queryByText("Making the photo smaller…")).toBeNull();
  expect(screen.queryByRole("img")).toBeNull();
  expect(sent(calls, UPLOAD)).toEqual([]);
  expect(
    screen.getByRole("link", { name: "Enter recipe by hand" }),
  ).toBeVisible();
});

test("another file while a photo is made smaller", async () => {
  draws("smaller");
  const { user } = await choose(file("large.png", sized(5712, 4284)));
  await screen.findByText("Making the photo smaller…");
  await user.upload(await photo(), file("second.png"));
  await screen.findByRole("img");
  expect(screen.queryByText("Making the photo smaller…")).toBeNull();
  await new Promise((over) => setTimeout(over, 80));
  expect(drawn()).toEqual(["large.png", "second.png"]);
});

test("an image that only the server or the browser refuses", async () => {
  const { user } = await choose(file("card.png"), {
    [UPLOAD]: refuse(422, "This image is damaged."),
  });
  await user.click(await screen.findByRole("button", { name: "Upload image" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image is damaged.",
  );
  const byHand = { name: "Enter recipe by hand" };
  expect(screen.getByRole("link", byHand)).toBeVisible();
  fireEvent.error(screen.getByRole("img"));
  expect(screen.getByRole("alert")).toHaveTextContent("damaged");
  expect(screen.queryByRole("button", { name: "Upload image" })).toBeNull();
  expect(screen.getByRole("link", byHand)).toBeVisible();
});

test("a slow first file never replaces the second", async () => {
  let finish = () => {};
  const slow = new Promise<void>((resolve) => (finish = resolve));
  const { user } = await choose(file("first.png", PNG, slow));
  await user.upload(await photo(), file("second.png"));
  await screen.findByRole("img");
  await act(async () => finish());
  expect(drawn()).toEqual(["second.png"]);
});

test("a file read that ends after the page was left shows nothing", async () => {
  let finish = () => {};
  const slow = new Promise<void>((resolve) => (finish = resolve));
  const { unmount } = await choose(file("a.png", PNG, slow));
  unmount();
  await act(async () => finish());
  expect(drawn()).toEqual([]);
});

test("an upload without a reply is retried with the same key and never names the file", async () => {
  const { user } = await choose(file("secret-name.png"), {
    [UPLOAD]: inTurn(lost, uploaded),
  });
  await user.type(
    await screen.findByLabelText("Who it is from (optional)"),
    "Nan’s ½ card",
  );
  await user.type(
    screen.getByLabelText("Its web address (optional)"),
    " https://例え.jp/寿司’s?x=1 ",
  );
  await press("Upload image");
  await screen.findByRole("alert");
  await press("Upload image");
  await box();
  expect(window.location.pathname).toBe("/images/s");
  const [first, second] = uploads();
  expect(second).toEqual(first);
  expect(first.headers).toMatchObject({
    "Content-Type": "image/png",
    "X-Source-Attribution": encodeURIComponent("Nan’s ½ card"),
    "X-Source-Origin":
      "https://xn--r8jz45g.jp/%E5%AF%BF%E5%8F%B8%E2%80%99s?x=1",
  });
  expect(JSON.stringify(first)).not.toContain("secret-name");
  // The page shows the stored copy, not the chosen file.
  await waitFor(() => expect(drawn().pop()).toBe("stored"));
  expect(screen.getByText("From Nan’s card")).toBeVisible();
});

test("a retry whose image was rejected elsewhere starts over with a new key", async () => {
  await choose(file("card.png"), {
    [UPLOAD]: { ...uploaded, id: "old" },
    "GET /image-sources/old": refuse(404),
  });
  await userEvent.click(
    await screen.findByRole("button", { name: "Upload image" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image was uploaded before and deleted since.",
  );
  await press("Upload image");
  await waitFor(() => expect(uploads()).toHaveLength(2));
  const [first, second] = uploads().map(
    ({ headers }) => (headers as Record<string, string>)["X-Operation-Key"],
  );
  expect(second).not.toBe(first);
});

test("a late upload reply opens nothing for another person", async () => {
  const upload = held();
  const { calls } = await choose(file("card.png"), { [UPLOAD]: upload.route });
  await userEvent.click(
    await screen.findByRole("button", { name: "Upload image" }),
  );
  await waitFor(() => expect(sent(calls, UPLOAD)).toHaveLength(1));
  sessionStorage.setItem("platform-token", "bob");
  await upload.answer(uploaded);
  expect(window.location.pathname).toBe("/images");
  expect(sent(calls, ONE)).toEqual([]);
});

test("the list says what became of each image", async () => {
  const listed = [
    image({ id: "a" }),
    image({ id: "b", attribution: null, state: "approved", recipe_id: "r" }),
    image({ id: "c", state: "approved", recipe_removed: true }),
  ];
  const first = visit(
    { [LIST]: inTurn(refuse(503, "Busy."), { image_sources: listed }) },
    { at: "/images" },
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The images could not load.Busy.",
  );
  await press("Try again");
  const card = await screen.findByRole("link", {
    name: "Image without a name",
  });
  expect(card).toHaveAttribute("href", "/images/b");
  expect(
    within(card.closest("ul")!)
      .getAllByRole("listitem")
      .map((each) => each.textContent!.split(" · ")[0]),
  ).toEqual([
    "Nan’s cardNot saved as a recipe yet",
    "Image without a nameSaved as a recipe",
    "Nan’s cardIts recipe was removed",
  ]);
  first.unmount();
  visit({}, { at: "/images" });
  expect(await screen.findByText("No images yet")).toBeVisible();
});

test.each([
  [LIST, "/images"],
  [PICTURE, "/images/s"],
])("an ended session signs out on %s", async (route, at) => {
  visit({ [route]: refuse(401, "Sign in again") }, { at });
  expect(await screen.findByLabelText("Password")).toBeVisible();
});

test("loading, missing and not loaded", async () => {
  const load = held();
  const first = visit({ [PICTURE]: load.route });
  expect(await screen.findByText("Loading the image…")).toBeVisible();
  await load.answer(refuse(503, "The database is busy."));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image could not load.The database is busy.",
  );
  await press("Try again");
  await load.answer(new Response("picture"));
  expect(await title("Recipe from an image")).toBeVisible();
  expect(screen.getByText("New recipe from an image")).toBeVisible();
  first.unmount();
  visit({ [ONE]: refuse(404, "Not found") });
  expect(await title("Page not found")).toBeVisible();
});

test("two answers about different texts are asked for again", async () => {
  const { calls } = visit({
    [ONE]: inTurn(image({ version: 2 }), image({ version: 3 })),
    [TEXT]: words(CURRY, 3),
  });
  expect(await title("Weeknight curry")).toBeVisible();
  expect(sent(calls, TEXT)).toHaveLength(2);
});

test("a button that cannot be used says why", async () => {
  visit({ [ONE]: image({ local: LOCAL }) });
  const field = await box();
  const use = button("Use this text");
  expect(use).toHaveAttribute("aria-disabled", "true");
  expect(use).toHaveAccessibleDescription("Type the text first.");
  fireEvent.change(field, { target: { value: " \n " } });
  expect(use).toHaveAccessibleDescription("Type the text first.");
  fireEvent.change(field, { target: { value: "½".repeat(100_001) } });
  expect(use).toHaveAccessibleDescription(
    "Shorten this text to 100,000 characters. It has 100,001.",
  );
  const ask = button("Read it for me");
  expect(ask).toHaveAttribute("aria-disabled", "true");
  expect(ask).toHaveAccessibleDescription(
    /^Use or clear your text first\. This sends the whole image/,
  );
  fireEvent.change(field, { target: { value: "½".repeat(100_000) } });
  expect(use).toBeEnabled();
  expect(use).not.toHaveAccessibleDescription();
  fireEvent.change(field, { target: { value: "" } });
  expect(ask).toBeEnabled();
});

test("the text is saved as it was typed", async () => {
  const typed = "Weeknight curry\n\n  ½ cup oil\n";
  const { calls } = visit({
    [ONE]: inTurn(image({ version: 1 }), image()),
    [TEXT]: inTurn(words("", 1), words(typed)),
    [KEEP]: { id: "s", version: 2 },
  });
  fireEvent.change(await box(), { target: { value: typed } });
  await press("Use this text");
  expect(await screen.findByText("Nothing left to check")).toBeVisible();
  expect(sent(calls, KEEP).map(({ body }) => body)).toEqual([
    { operation_id: expect.any(String), version: 1, text: typed },
  ]);
  expect(sent(calls, APPROVE)).toEqual([]);
});

test("changing the text, and Cancel with Undo", async () => {
  const { user, calls } = visit({ [TEXT]: words(CURRY, 2, ASKED) });
  await screen.findByText("3 things to check");
  await press("Keep it: 2 cups flour");
  await press("Change the text");
  expect(await box()).toHaveValue(CURRY);
  // Nothing was typed, so nothing is said about it.
  await press("Cancel");
  expect(await screen.findByText("2 things to check")).toBeVisible();
  expect(screen.queryByText("The text stays as it was.")).toBeNull();
  await press("Change the text");
  await user.type(await box(), " Serve.");
  await press("Cancel");
  expect(await screen.findByText("2 things to check")).toBeVisible();
  expect(screen.getByText("The text stays as it was.")).toBeVisible();
  await press("Undo");
  expect(await box()).toHaveValue(CURRY + " Serve.");
  // An unchanged text is used without a request.
  await press("Cancel");
  await press("Change the text");
  await press("Use this text");
  expect(await screen.findByText("2 things to check")).toBeVisible();
  expect(sent(calls, KEEP)).toEqual([]);
});

test("a text whose recipe cannot load is kept, and the next press finishes it", async () => {
  let saved = false;
  let online = true;
  const { calls, user } = visit({
    [ONE]: () => image({ version: saved ? 3 : 2 }),
    [TEXT]: () => (!online ? lost() : saved ? words("Soup", 3) : words("", 2)),
    [KEEP]: () => {
      online = saved;
      saved = true;
      return { id: "s", version: 3 };
    },
  });
  await user.type(await box(), "Soup");
  await press("Use this text");
  await screen.findByRole("alert");
  expect(
    screen.getByText(/^It is not known whether your text arrived/),
  ).toBeVisible();
  await press("Use this text");
  expect(await title("Soup")).toBeVisible();
  const [first, second] = sent(calls, KEEP);
  expect(second.body).toEqual(first.body);
});

/** A server that keeps each text once, and can lose the reply to the first save. */
function keeps(loses: boolean) {
  let latest = words("Pancakes", 2);
  const replies = new Map<string, number>();
  const routes = {
    [ONE]: () => image({ version: latest.version }),
    [TEXT]: () => latest,
    [KEEP]: (body: Record<string, unknown>) => {
      const key = body.operation_id as string;
      const before = replies.get(key);
      if (before) return { id: "s", version: before };
      if (body.version !== latest.version)
        return refuse(409, {
          code: "transcript_changed",
          message: "This transcript changed elsewhere.",
        });
      latest = words(body.text as string, latest.version + 1);
      replies.set(key, latest.version);
      return loses && replies.size === 1
        ? lost()
        : { id: "s", version: latest.version };
    },
  };
  return {
    routes,
    text: () => [latest.version, latest.text],
    /** Another device saves this. */
    put: (text: string) => (latest = words(text, latest.version + 1)),
  };
}
/** Opens the text of the recipe on screen. */
async function openText() {
  await userEvent.click(
    await screen.findByRole("button", { name: "Change the text" }),
  );
  return box();
}
const elsewhere = () =>
  screen.queryByRole("alert", { name: "Text changed elsewhere" });

test.each(["Keep my text", "Use the saved text"])(
  "a text saved elsewhere stands beside the typed one · %s",
  async (choice) => {
    const server = keeps(false);
    const { user } = visit(server.routes);
    await user.type(await openText(), " mine");
    server.put("Pancakes theirs");
    await press("Use this text");
    await waitFor(() => expect(elsewhere()).toBeVisible());
    expect(
      screen.getByRole("region", { name: "The saved text" }),
    ).toHaveTextContent("Pancakes theirs");
    expect(await box()).toHaveValue("Pancakes mine");
    expect(button("Use this text")).toHaveAccessibleDescription(
      "Choose which text to keep first.",
    );
    await press(choice);
    expect(elsewhere()).toBeNull();
    if (choice === "Keep my text") {
      await press("Use this text");
      expect(await title("Pancakes mine")).toBeVisible();
      expect(server.text()).toEqual([4, "Pancakes mine"]);
    } else {
      expect(await box()).toHaveValue("Pancakes theirs");
      expect(await title("Pancakes theirs")).toBeVisible();
      expect(server.text()).toEqual([3, "Pancakes theirs"]);
    }
  },
);

test("a lost save is repeated as it was", async () => {
  const server = keeps(true);
  const { calls, user } = visit(server.routes);
  await user.type(await openText(), "!");
  await press("Use this text");
  await screen.findByRole("alert");
  await press("Use this text");
  expect(await title("Pancakes!")).toBeVisible();
  const [first, second, ...more] = sent(calls, KEEP);
  expect(second.body).toEqual(first.body);
  expect(more).toEqual([]);
  expect(server.text()).toEqual([3, "Pancakes!"]);
});

test.each([
  [" two", "Pancakes one two"],
  ["{Backspace}{Backspace}{Backspace}{Backspace}", "Pancakes"],
])(
  "what was typed after a lost save is saved after it · %#",
  async (more, text) => {
    const server = keeps(true);
    const { calls, user } = visit(server.routes);
    await user.type(await openText(), " one");
    await press("Use this text");
    await screen.findByRole("alert");
    await user.type(await box(), more);
    await press("Use this text");
    expect(await title(text)).toBeVisible();
    expect(elsewhere()).toBeNull();
    expect(server.text()).toEqual([4, text]);
    const [first, second] = sent(calls, KEEP);
    expect(second.body).toEqual(first.body);
  },
);

test.each([
  ["", "press"],
  ["!", "press"],
  ["", "reload"],
  ["!", "reload"],
])(
  "a lost save that another device wrote over since · %#",
  async (more, how) => {
    const server = keeps(true);
    const { calls, user, unmount } = visit(server.routes);
    await user.type(await openText(), " one");
    await press("Use this text");
    await screen.findByRole("alert");
    server.put("Pancakes theirs");
    if (more) await user.type(await box(), more);
    if (how === "reload") {
      unmount();
      visit(server.routes);
    } else await press("Use this text");
    await waitFor(() => expect(elsewhere()).toBeVisible());
    expect(elsewhere()!.parentElement).toHaveTextContent("Pancakes theirs");
    expect(await box()).toHaveValue("Pancakes one" + more);
    expect(server.text()).toEqual([4, "Pancakes theirs"]);
    expect(new Set(sent(calls, KEEP).map(({ body }) => body.text)).size).toBe(
      1,
    );
    // Another reload brings both back.
    cleanup();
    visit(server.routes);
    await waitFor(() => expect(elsewhere()).toBeVisible());
    expect(await box()).toHaveValue("Pancakes one" + more);
    await press("Keep my text");
    await press("Use this text");
    expect(await title("Pancakes one" + more)).toBeVisible();
    expect(server.text()).toEqual([5, "Pancakes one" + more]);
  },
);

test("a reload after a lost save has nothing to choose", async () => {
  const server = keeps(true);
  const first = visit(server.routes);
  await first.user.type(await openText(), " one");
  await press("Use this text");
  await screen.findByRole("alert");
  await first.user.type(await box(), " two");
  first.unmount();
  visit(server.routes);
  expect(await box()).toHaveValue("Pancakes one two");
  expect(elsewhere()).toBeNull();
  await press("Use this text");
  expect(await title("Pancakes one two")).toBeVisible();
  expect(server.text()).toEqual([4, "Pancakes one two"]);
});

test("a reload keeps the typed text, also beside a newer one", async () => {
  const server = keeps(false);
  const first = visit(server.routes);
  const field = await openText();
  await first.user.clear(field);
  await first.user.type(field, "Mine");
  first.unmount();
  const second = visit(server.routes);
  expect(await box()).toHaveValue("Mine");
  expect(elsewhere()).toBeNull();
  second.unmount();
  server.put("Theirs");
  const third = visit(server.routes);
  await waitFor(() => expect(elsewhere()).toHaveTextContent("Theirs"));
  expect(await box()).toHaveValue("Mine");
  third.unmount();
  server.put("Mine");
  visit(server.routes);
  // The same words are nothing to choose from.
  expect(await title("Mine")).toBeVisible();
  expect(elsewhere()).toBeNull();
});

test("a text saved as a recipe elsewhere keeps the typed one readable", async () => {
  let done: Partial<ImageSource> = {};
  const { user } = visit({
    [ONE]: () => image(done),
    [TEXT]: words(),
    [KEEP]: () => {
      done = { state: "approved", recipe_id: "r", approved_version: 2 };
      return refuse(409, "This transcript was approved.");
    },
  });
  await user.type(await openText(), " mine");
  await press("Use this text");
  const mine = await screen.findByRole("region", {
    name: "Your text that was not used",
  });
  expect(mine).toHaveTextContent("Season with salt and pepper. mine");
  expect(screen.getByRole("link", { name: "Open the recipe" })).toHaveAttribute(
    "href",
    "/recipes/r",
  );
  await press("Put this text away");
  expect(mine).not.toBeInTheDocument();
});

test("an image that is gone keeps the typed text", async () => {
  const { user } = visit({ [KEEP]: refuse(404, "Image source not found") });
  await user.type(await box(), "Mine");
  await press("Use this text");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image was removed on another device. Your text is still here, so copy what you need.",
  );
  expect(await box()).toHaveValue("Mine");
});

const says = () => screen.findByRole("dialog", { name: /this image\?$/ });

test("rejecting asks first", async () => {
  const { calls, user } = visit({
    [TEXT]: words(CURRY, 2, ASKED),
    [REMOVE]: inTurn(lost, {}),
  });
  await screen.findByText("3 things to check");
  await press("Keep it: 2 cups flour");
  await user.type(await openText(), " mine");
  await press("Reject");
  expect(await says()).toHaveAccessibleName("Reject this image?");
  expect(await says()).toHaveAccessibleDescription(
    "The image, its text and your edits are deleted. There will be no recipe, and this cannot be undone.",
  );
  await press("Keep it");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(sent(calls, REMOVE)).toEqual([]);
  expect(await box()).toHaveValue(CURRY + " mine");
  await press("Reject");
  await says();
  await press("Delete it");
  await within(await says()).findByRole("alert");
  await press("Delete it");
  expect(
    await screen.findByText("The image was deleted. No recipe was saved."),
  ).toBeVisible();
  expect(window.location.pathname).toBe("/images");
  const [first, second] = sent(calls, REMOVE).map(({ body }) => body);
  expect(first).toEqual({ operation_id: expect.any(String), version: 2 });
  expect(second).toEqual(first);
  expect(JSON.stringify(sessionStorage)).not.toMatch(/private-draft/);
});

test("the question tells of the copy that the local AI may keep", async () => {
  const COPY = /The local AI may keep its own copy\.$/;
  for (const [changes, told] of [
    [{}, false],
    [{ local: LOCAL }, true],
    [{ recognition: recognition("failed") }, true],
  ] as const) {
    const { unmount } = visit({ [ONE]: image(changes) });
    await box();
    await press("Reject");
    if (told) expect(await says()).toHaveAccessibleDescription(COPY);
    else expect(await says()).not.toHaveAccessibleDescription(COPY);
    unmount();
  }
});

test("removing an image whose recipe is gone", async () => {
  const { calls } = visit({
    [ONE]: image({
      state: "approved",
      approved_version: 2,
      recipe_removed: true,
    }),
    [TEXT]: words(),
    [REMOVE]: {},
  });
  await userEvent.click(
    await screen.findByRole("button", { name: "Remove the image" }),
  );
  expect(await says()).toHaveAccessibleName("Remove this image?");
  expect(await says()).toHaveAccessibleDescription(
    "The image and its text are deleted. This cannot be undone.",
  );
  await press("Delete it");
  expect(await screen.findByText("The image was deleted.")).toBeVisible();
  expect(sent(calls, REMOVE)).toHaveLength(1);
});

test("an image with a recipe has no way to remove it", async () => {
  visit({
    [ONE]: image({ state: "approved", approved_version: 2, recipe_id: "r" }),
    [TEXT]: words(),
  });
  await screen.findByRole("link", { name: "Open the recipe" });
  for (const name of [/Remove/, /Reject/, /^Edit/, /Change the text/])
    expect(screen.queryByRole("button", { name })).toBeNull();
});

test("a stale rejection deletes nothing", async () => {
  const server = keeps(false);
  const { user } = visit({
    ...server.routes,
    [REMOVE]: refuse(409, {
      code: "transcript_changed",
      message: "This transcript changed elsewhere.",
    }),
  });
  await title("Pancakes");
  server.put("Theirs");
  await user.click(button("Reject"));
  await says();
  await press("Delete it");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image was changed meanwhile, so nothing was deleted. Look at it again first.",
  );
  expect(await title("Theirs")).toBeVisible();
  expect(window.location.pathname).toBe("/images/s");
});

test("zoom and turn are only a view", async () => {
  const { calls, unmount } = visit();
  const picture = await screen.findByRole("img", { name: "The saved image" });
  Object.defineProperties(picture, {
    naturalWidth: { value: 600 },
    naturalHeight: { value: 800 },
  });
  fireEvent.load(picture);
  const turned = picture.parentElement!;
  const room = turned.parentElement!;
  expect(room.style.aspectRatio).toBe("0.75");
  expect(room.style.width).toContain("600px");
  await press("Enlarge");
  expect(room.style.width).toBe("1000px");
  await press("Fit");
  expect(room.style.width).toContain("600px");
  for (const [degrees, aspect] of [
    [90, 800 / 600],
    [180, 0.75],
    [270, 800 / 600],
    [0, 0.75],
  ]) {
    await press("Turn");
    expect(turned.style.transform).toContain(`rotate(${degrees}deg)`);
    expect(parseFloat(room.style.aspectRatio)).toBeCloseTo(aspect);
  }
  await press("Turn");
  expect(calls.every(({ method }) => method === "GET")).toBe(true);
  unmount();
  visit();
  const again = await screen.findByRole("img", { name: "The saved image" });
  expect(again.parentElement!.style.transform).toContain("rotate(0deg)");
});

test("the numbered boxes turn with the image", () => {
  render(
    <WholeImage
      image={new Blob(["x"])}
      alt="Page"
      marks={[{ left: 0.1, top: 0.2, right: 0.15, bottom: 0.23 }]}
    />,
  );
  const mark = document.querySelector<HTMLElement>("[data-mark]")!;
  expect(mark).toHaveTextContent("1");
  expect(parseFloat(mark.style.left)).toBeCloseTo(10);
  expect(parseFloat(mark.style.height)).toBeCloseTo(3);
  expect(mark.parentElement).toContainElement(screen.getByRole("img"));
});

test("late replies are dropped", async () => {
  // Someone else signs in while each answer is on its way.
  for (const [route, act_] of [
    [PICTURE, null],
    [KEEP, "Use this text"],
    [APPROVE, "Save recipe"],
  ] as const) {
    sessionStorage.setItem("platform-token", "alice");
    const late = held();
    const { calls, unmount } = visit({ [TEXT]: words(), [route]: late.route });
    if (act_ === "Use this text") await userEvent.type(await openText(), "!");
    if (act_)
      await userEvent.click(await screen.findByRole("button", { name: act_ }));
    await waitFor(() => expect(sent(calls, route)).toHaveLength(1));
    sessionStorage.setItem("platform-token", "bob");
    await late.answer(refuse(401, "Sign in required"));
    expect(sessionStorage.getItem("platform-token")).toBe("bob");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/is saved$/)).toBeNull();
    if (!act_) expect(screen.queryByRole("img")).toBeNull();
    unmount();
    clearPrivateDrafts();
  }
});

test("signing out clears the text and the image", async () => {
  const { user } = visit({ "POST /logout": { ok: true } });
  await user.type(await box(), "Private soup");
  expect(JSON.stringify({ ...sessionStorage })).toContain("Private soup");
  await signOut(user);
  await screen.findByLabelText("Username");
  expect(screen.queryByRole("img", { name: "The saved image" })).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:page");
  expect(JSON.stringify({ ...sessionStorage })).toBe("{}");
});

test("a recipe names its attribution and opens its image", async () => {
  const onOpen = vi.fn();
  serve({ [ONE]: image() });
  renderPanel(<ImageOrigin id="s" onOpen={onOpen} />);
  expect(await screen.findByText("Attribution · Nan’s card")).toBeVisible();
  await press("View source image");
  expect(onOpen).toHaveBeenCalledOnce();
});

test("Undo after the newer version", async () => {
  const typed = words("Red curry", 3);
  visit({
    [ONE]: inTurn(image({ version: 2 }), image({ version: 3 })),
    [TEXT]: inTurn(words(), typed),
    [APPROVE]: refuse(409, { code: "transcript_changed", message: "Changed" }),
  });
  await screen.findByRole("button", { name: "Save recipe" });
  await press(/^Edit step 1/);
  await userEvent.clear(screen.getByLabelText("Step"));
  await userEvent.type(screen.getByLabelText("Step"), "Mix it all.");
  await press("Done");
  await press("Save recipe");
  await userEvent.click(
    await screen.findByRole("button", { name: "Use the newer version" }),
  );
  expect(screen.queryByText("Mix it all.")).toBeNull();
  await press("Undo");
  expect(
    await screen.findByRole("region", { name: "Your edits" }),
  ).toHaveTextContent("Mix it all.");
  expect(
    screen.getByRole("region", { name: "The newer version" }),
  ).toBeVisible();
});

test("the answer about a photo goes into the box", async () => {
  visit({
    "GET /chat-request": { text: "Write down the recipe" },
    "POST /chat-answers/preview": inTurn(
      refuse(422, { code: "no_recipe", message: "This answer has no recipe." }),
      { text: "Recipe: Curry" },
    ),
  });
  const text = await box();
  await userEvent.type(text, "Mine");
  await userEvent.click(
    screen.getByText("Let ChatGPT or Claude read the photo"),
  );
  expect(screen.getByText(/^Stockpot does not send the photo/)).toBeVisible();
  await userEvent.type(screen.getByLabelText("The answer of the chat"), "Sure");
  await press("Use this answer");
  expect(await screen.findByText("This answer has no recipe.")).toBeVisible();
  await press("Use this answer");
  await userEvent.click(
    await screen.findByRole("button", { name: "Replace it" }),
  );
  expect(text).toHaveValue("Recipe: Curry");
  await press("Undo");
  expect(text).toHaveValue("Mine");
});

test("what is typed while an answer is read stays", async () => {
  const reading = held();
  visit({
    "GET /chat-request": { text: "Write down the recipe" },
    "POST /chat-answers/preview": reading.route,
  });
  const text = await box();
  await userEvent.click(
    screen.getByText("Let ChatGPT or Claude read the photo"),
  );
  await userEvent.type(screen.getByLabelText("The answer of the chat"), "Mix");
  await press("Use this answer");
  await userEvent.type(text, "Mine");
  await reading.answer({ text: "Recipe: Curry" });
  expect(text).toHaveValue("Mine");
  await userEvent.click(
    await screen.findByRole("button", { name: "Replace it" }),
  );
  await userEvent.type(text, " and rice");
  await press("Undo");
  expect(text).toHaveValue("Recipe: Curry and rice");
});
