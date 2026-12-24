import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  ImageOrigin,
  ImageReview,
  type ImageSource,
  type Transcript,
} from "./ImageReview";
import { clearPrivateDrafts } from "./draftStorage";
import { Addressed, renderPanel } from "./fakeServer";

type Call = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
};
type Reply =
  | { status?: number; body: unknown }
  | Promise<{ status?: number; body: unknown }>;
let calls: Call[];
let routes: Record<string, (call: Call) => Reply>;
let shown: string[];

const PNG = [
  0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
  0, 0, 0, 9, 0, 0, 0, 9, 8, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x49, 0x44,
  0x41, 0x54, 0, 0, 0, 0,
];

/** jsdom has no Blob.arrayBuffer. Holding it back stands in for a slow read. */
function file(
  name: string,
  bytes = PNG,
  ready: Promise<void> = Promise.resolve(),
) {
  const value = new File([new Uint8Array(bytes)], name, { type: "image/png" });
  value.arrayBuffer = async () => {
    await ready;
    return new Uint8Array(bytes).buffer;
  };
  return value;
}

const source: ImageSource = {
  id: "s",
  state: "review",
  version: 2,
  attribution: "Nan’s card",
  captured_at: "2026-12-21T10:00:00Z",
  recipe_id: null,
  recipe_removed: false,
  transcript_id: "t",
  origin: null,
  approved_version: null,
  width: 1200,
  height: 1600,
  recognition: null,
  local: {
    configured: false,
    images: false,
    destination: null,
    reason: "Local AI is not configured",
    can_recognize: false,
    worker: { alive: false },
  },
};
const read = (
  text: string,
  version: number,
  unassigned: string[] = [],
): Transcript => ({
  text,
  version,
  reading: {
    document: {
      title: text.split("\n")[0],
      ingredients: [{ text: "½ cup sugar" }],
      steps: [],
    },
    unassigned,
    warnings: ["Steps are missing"],
  },
});

function serve(more: typeof routes = {}) {
  routes = {
    "GET /image-sources": () => ({ body: { image_sources: [source] } }),
    "GET /image-sources/s": () => ({ body: source }),
    "GET /image-sources/s/transcript": () => ({ body: read("Pancakes", 2) }),
    "GET /image-sources/s/image": () => ({ body: new Blob(["stored"]) }),
    ...more,
  };
}
const sent = (method: string) => calls.filter((call) => call.method === method);
const props = () => ({
  onMissing: vi.fn(),
  onClose: vi.fn(),
  onManual: vi.fn(),
  onRecipe: vi.fn(),
});
function show(initialId: string | null = "s") {
  const given = props();
  return {
    ...given,
    ...renderPanel(
      <Addressed start={initialId}>
        {(id, onOpen) => <ImageReview id={id} onOpen={onOpen} {...given} />}
      </Addressed>,
    ),
  };
}
const box = () => screen.findByLabelText("Transcription");
/** The file input is off while the saved images load, and a file given to it then is ignored. */
const photo = async () => {
  const input = await screen.findByLabelText(/^Photo/);
  await waitFor(() => expect(input).toBeEnabled());
  return input;
};
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  calls = [];
  shown = [];
  sessionStorage.setItem("platform-token", "alice");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call = {
        method: init.method ?? "GET",
        path: url.replace("/api", ""),
        headers: init.headers as Record<string, string>,
        body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
      };
      calls.push(call);
      const route = routes[call.method + " " + call.path];
      if (!route)
        throw new Error("Unexpected request " + call.method + " " + call.path);
      const { status = 200, body } = await route(call);
      return {
        ok: status < 400,
        status,
        json: async () => body,
        blob: async () => body,
      };
    }),
  );
  Object.assign(URL, {
    createObjectURL: vi.fn((blob: Blob) => {
      shown.push(blob instanceof File ? blob.name : "stored");
      return "blob:" + shown.length;
    }),
    revokeObjectURL: vi.fn(),
  });
  serve();
});
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("cancelling sends nothing", async () => {
  const user = userEvent.setup();
  show(null);
  await user.upload(await photo(), file("card.png"));
  expect(
    await screen.findByRole("img", { name: "Preview of the chosen image" }),
  ).toHaveAttribute("src", "blob:1");
  await user.click(button("Cancel preview"));
  expect(screen.queryByRole("img")).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1");
  expect(calls.map((call) => call.method + call.path)).toEqual([
    "GET/image-sources",
  ]);
});

test("a refused file never gets a preview and leads to manual entry", async () => {
  const user = userEvent.setup({ applyAccept: false });
  const { onManual } = show(null);
  const wide = [...PNG];
  wide.splice(16, 8, 0, 0, 0x13, 0x89, 0, 0, 0x0f, 0xa0);
  for (const [bytes, reason] of [
    [wide, "20 megapixels"],
    [[0x25, 0x50, 0x44, 0x46], "PDF files are not supported"],
  ] as const) {
    await user.upload(await photo(), file("x", [...bytes]));
    expect(await screen.findByRole("alert")).toHaveTextContent(reason);
  }
  expect(shown).toEqual([]);
  expect(sent("POST")).toEqual([]);
  await user.click(button("Enter recipe by hand"));
  expect(onManual).toHaveBeenCalledOnce();
});

test("a file only the server refuses also leads to manual entry", async () => {
  serve({
    "POST /image-sources": () => ({
      status: 422,
      body: {
        detail: { message: "This image is damaged.", fallback: "manual" },
      },
    }),
  });
  const user = userEvent.setup();
  const { onManual } = show(null);
  await user.upload(await photo(), file("card.png"));
  await user.click(await screen.findByRole("button", { name: "Upload image" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This image is damaged.",
  );
  await user.click(button("Enter recipe by hand"));
  expect(onManual).toHaveBeenCalledOnce();
});

test("a picture the browser cannot decode is refused", async () => {
  const user = userEvent.setup();
  show(null);
  await user.upload(await photo(), file("card.png"));
  fireEvent.error(await screen.findByRole("img"));
  expect(screen.getByRole("alert")).toHaveTextContent("damaged");
  expect(screen.queryByRole("button", { name: "Upload image" })).toBeNull();
});

test("a slow first file never replaces the second", async () => {
  let finish = () => {};
  const slow = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const user = userEvent.setup();
  show(null);
  const input = await photo();
  await user.upload(input, file("first.png", PNG, slow));
  await user.upload(input, file("second.png"));
  await screen.findByRole("img");
  await act(async () => finish());
  expect(shown).toEqual(["second.png"]);
});

test("an upload without a reply is retried with the same key and never names the file", async () => {
  let lost = true;
  serve({
    "POST /image-sources": () => {
      if (lost) {
        lost = false;
        throw new TypeError("offline");
      }
      return {
        status: 201,
        body: { id: "s", transcript_id: "t", version: 1, state: "review" },
      };
    },
  });
  const user = userEvent.setup();
  show(null);
  await user.upload(await photo(), file("secret-name.png"));
  await user.type(
    await screen.findByLabelText("Attribution (optional)"),
    "Nan’s ½ card",
  );
  await user.click(button("Upload image"));
  await screen.findByRole("alert");
  await user.click(button("Upload image"));
  await box();
  const [first, second] = sent("POST");
  expect(second.headers).toEqual(first.headers);
  expect(first.headers).toMatchObject({
    "Content-Type": "image/png",
    "X-Source-Attribution": encodeURIComponent("Nan’s ½ card"),
  });
  expect(JSON.stringify([first.headers, first.path])).not.toContain(
    "secret-name",
  );
  // The review shows the stored copy, not the chosen file.
  await waitFor(() => expect(shown[shown.length - 1]).toBe("stored"));
  expect(screen.getByText("Attribution · Nan’s card")).toBeVisible();
});

test("an origin in any script is sent as a plain address", async () => {
  serve({
    "POST /image-sources": () => ({
      status: 201,
      body: { id: "s", version: 1 },
    }),
  });
  const user = userEvent.setup();
  show(null);
  await user.upload(await photo(), file("card.png"));
  await user.type(
    await screen.findByLabelText("Origin URL (optional)"),
    " https://例え.jp/寿司’s?x=1 ",
  );
  await user.click(button("Upload image"));
  await box();
  expect(sent("POST")[0].headers["X-Source-Origin"]).toBe(
    "https://xn--r8jz45g.jp/%E5%AF%BF%E5%8F%B8%E2%80%99s?x=1",
  );
});

test("a retry whose draft was rejected elsewhere starts over with a new key", async () => {
  serve({
    "POST /image-sources": () => ({
      status: 201,
      body: { id: "old", version: 1 },
    }),
    "GET /image-sources/old": () => ({
      status: 404,
      body: { detail: "Image source not found" },
    }),
    "GET /image-sources/old/transcript": () => ({
      status: 404,
      body: { detail: "Image source not found" },
    }),
    "GET /image-sources/old/image": () => ({
      status: 404,
      body: { detail: "Image source not found" },
    }),
  });
  const user = userEvent.setup();
  show(null);
  await user.upload(await photo(), file("card.png"));
  await user.click(await screen.findByRole("button", { name: "Upload image" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "already rejected",
  );
  await user.click(button("Upload image"));
  await waitFor(() => expect(sent("POST")).toHaveLength(2));
  expect(sent("POST")[0].headers["X-Operation-Key"]).not.toBe(
    sent("POST")[1].headers["X-Operation-Key"],
  );
});

test("saves, previews unused lines and approves only reviewed text", async () => {
  let text = "",
    version = 1;
  serve({
    "GET /image-sources/s/transcript": () => ({
      body: read(text, version, text ? ["Serves 4"] : []),
    }),
    "PATCH /image-sources/s/transcript": (call) => {
      text = (call.body as { text: string }).text;
      version += 1;
      return { body: { version } };
    },
    "POST /image-sources/s/approve": () => ({
      body: {
        id: "s",
        state: "approved",
        version,
        recipe_id: "r",
        revision_id: "v",
      },
    }),
  });
  const user = userEvent.setup();
  const { onRecipe } = show();
  await box();
  expect(button("Approve and save recipe")).toBeDisabled();
  expect(button("Approve and save recipe")).toHaveAccessibleDescription(
    "Type the recipe before approving.",
  );
  await user.type(await box(), "Pancakes");
  expect(button("Approve and save recipe")).toHaveAccessibleDescription(
    "Save your text before approving.",
  );
  await user.click(button("Save text"));
  const preview = await screen.findByRole("region", { name: "Recipe preview" });
  expect(preview).toHaveTextContent("½ cup sugar");
  expect(
    within(preview).getByRole("list", { name: "Unused lines" }),
  ).toHaveTextContent("Serves 4");
  expect(screen.getByText("Saved version 2")).toBeVisible();
  await user.click(button("Approve and save recipe"));
  expect(await screen.findByText("Approved text · version 2")).toBeVisible();
  expect(await box()).toHaveAttribute("readonly");
  expect(sent("POST").map((call) => call.path)).toEqual([
    "/image-sources/s/approve",
  ]);
  await user.click(button("Convert to engineering"));
  expect(onRecipe).toHaveBeenCalledWith("r", true);
});

test("a save whose preview cannot load blocks approval until it does", async () => {
  let fail = false;
  serve({
    "GET /image-sources/s/transcript": () => {
      if (fail) throw new TypeError("offline");
      return { body: read("Pancakes!", 3) };
    },
    "PATCH /image-sources/s/transcript": () => {
      fail = true;
      return { body: { version: 3 } };
    },
  });
  const user = userEvent.setup();
  show();
  await user.type(await box(), "!");
  await user.click(button("Save text"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Text saved. The recipe preview could not be loaded.",
  );
  expect(button("Approve and save recipe")).toBeDisabled();
  fail = false;
  await user.click(button("Load recipe preview"));
  await waitFor(() => expect(button("Approve and save recipe")).toBeEnabled());
});

test.each(["Keep my text", "Use the saved text"])(
  "a stale save keeps both texts · %s",
  async (choice) => {
    let latest = read("Pancakes", 2);
    serve({
      "GET /image-sources/s/transcript": () => ({ body: latest }),
      "PATCH /image-sources/s/transcript": (call) => {
        const { version, text } = call.body as {
          version: number;
          text: string;
        };
        if (version !== latest.version)
          return {
            status: 409,
            body: {
              detail: {
                code: "transcript_changed",
                message: "This transcript changed elsewhere.",
                version: latest.version,
              },
            },
          };
        latest = read(text, version + 1);
        return { body: { version: version + 1 } };
      },
    });
    const user = userEvent.setup();
    show();
    await user.type(await box(), " mine");
    latest = read("Pancakes theirs", 3);
    await user.click(button("Save text"));
    const conflict = await screen.findByRole("group", {
      name: "Text changed elsewhere",
    });
    expect(conflict).toHaveTextContent("Pancakes theirs");
    expect(await box()).toHaveValue("Pancakes mine");
    expect(button("Save text")).toBeDisabled();
    expect(button("Approve and save recipe")).toHaveAccessibleDescription(
      "Choose which text to keep before approving.",
    );
    await user.click(button(choice));
    if (choice === "Keep my text") {
      await user.click(button("Save text"));
      await screen.findByText("Text saved.");
      expect(sent("PATCH")[1].body).toMatchObject({
        version: 3,
        text: "Pancakes mine",
      });
      expect(latest.text).toBe("Pancakes mine");
    } else {
      expect(await box()).toHaveValue("Pancakes theirs");
      expect(screen.getByText("Saved version 3")).toBeVisible();
    }
  },
);

test("a draft approved elsewhere keeps unsaved text apart from the approved text", async () => {
  let state: Partial<ImageSource> = {};
  serve({
    "GET /image-sources/s": () => ({ body: { ...source, ...state } }),
    "PATCH /image-sources/s/transcript": () => {
      state = { state: "approved", recipe_id: "r", approved_version: 2 };
      return {
        status: 409,
        body: {
          detail: {
            code: "blocked",
            message: "This transcript was approved. Edit the recipe instead.",
            version: 2,
          },
        },
      };
    },
  });
  const user = userEvent.setup();
  const { unmount } = show();
  await user.type(await box(), " mine");
  await user.click(button("Save text"));
  for (const again of [false, true]) {
    if (again) {
      unmount();
      show();
    }
    expect(
      await screen.findByRole("group", { name: "Text changed elsewhere" }),
    ).toHaveTextContent("Another device approved this text as version 2.");
    expect(await box()).toHaveValue("Pancakes mine");
    expect(screen.getByText("Your unsaved text")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Keep my text" })).toBeNull();
  }
  await user.click(button("Use the saved text"));
  expect(screen.getByText("Approved text · version 2")).toBeVisible();
});

test("a rejected draft keeps typed text", async () => {
  serve({
    "PATCH /image-sources/s/transcript": () => ({
      status: 404,
      body: { detail: "Image source not found" },
    }),
  });
  const user = userEvent.setup();
  show();
  await user.type(await box(), " mine");
  await user.click(button("Save text"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "removed on another device",
  );
  expect(await box()).toHaveValue("Pancakes mine");
  expect(screen.queryByRole("button", { name: "Save text" })).toBeNull();
});

test("a lost save reply is retried with the same key", async () => {
  let lost = true;
  serve({
    "PATCH /image-sources/s/transcript": () => {
      if (lost) {
        lost = false;
        throw new TypeError("offline");
      }
      return { body: { version: 3 } };
    },
    "GET /image-sources/s/transcript": () => ({
      body: lost ? read("Pancakes", 2) : read("Pancakes!", 3),
    }),
  });
  const user = userEvent.setup();
  show();
  await user.type(await box(), "!");
  await user.click(button("Save text"));
  await screen.findByRole("alert");
  await user.click(button("Save text"));
  await screen.findByText("Text saved.");
  expect(sent("PATCH")[0].body).toEqual(sent("PATCH")[1].body);
});

/** A server that keeps each text once, and loses the reply to the first save. */
function losesFirstSave() {
  let latest = read("Pancakes", 2);
  const replies = new Map<string, number>();
  serve({
    "GET /image-sources/s/transcript": () => ({ body: latest }),
    "PATCH /image-sources/s/transcript": (call) => {
      const { operation_id, version, text } = call.body as {
        operation_id: string;
        version: number;
        text: string;
      };
      const before = replies.get(operation_id);
      if (before) return { body: { version: before } };
      if (version !== latest.version)
        return {
          status: 409,
          body: {
            detail: { code: "transcript_changed", message: "Changed." },
          },
        };
      latest = read(text, version + 1);
      replies.set(operation_id, latest.version);
      if (replies.size === 1) throw new TypeError("offline");
      return { body: { version: latest.version } };
    },
  });
  return () => latest;
}

test("text typed after a lost save reply is saved after that save is confirmed", async () => {
  const latest = losesFirstSave();
  const user = userEvent.setup();
  show();
  await user.type(await box(), " one");
  await user.click(button("Save text"));
  await screen.findByRole("alert");
  await user.type(await box(), " two");
  await user.click(button("Save text"));
  expect(await screen.findByText("Text saved.")).toBeVisible();
  expect(
    screen.queryByRole("group", { name: "Text changed elsewhere" }),
  ).toBeNull();
  expect(latest()).toMatchObject({ version: 4, text: "Pancakes one two" });
  const [first, second] = sent("PATCH");
  expect(second.body).toEqual(first.body);
});

test("text typed after a lost save reply is still unsaved after a reload, with nothing to choose", async () => {
  const latest = losesFirstSave();
  const user = userEvent.setup();
  const first = show();
  await user.type(await box(), " one");
  await user.click(button("Save text"));
  await screen.findByRole("alert");
  await user.type(await box(), " two");
  first.unmount();
  show();
  expect(
    await screen.findByText("Saved version 3 · unsaved text"),
  ).toBeVisible();
  expect(await box()).toHaveValue("Pancakes one two");
  expect(
    screen.queryByRole("group", { name: "Text changed elsewhere" }),
  ).toBeNull();
  await user.click(button("Save text"));
  await screen.findByText("Text saved.");
  expect(latest()).toMatchObject({ version: 4, text: "Pancakes one two" });
});

test("text saved without a reply and then approved elsewhere opens as approved", async () => {
  losesFirstSave();
  const user = userEvent.setup();
  const first = show();
  await user.type(await box(), "!");
  await user.click(button("Save text"));
  await screen.findByRole("alert");
  first.unmount();
  routes["GET /image-sources/s"] = () => ({
    body: { ...source, state: "approved", recipe_id: "r", approved_version: 3 },
  });
  show();
  expect(await screen.findByText("Approved text · version 3")).toBeVisible();
  expect(await box()).toHaveValue("Pancakes!");
  expect(
    screen.queryByRole("group", { name: "Text changed elsewhere" }),
  ).toBeNull();
});

test("going back to the old text after a lost save reply can still be saved", async () => {
  const latest = losesFirstSave();
  const user = userEvent.setup();
  show();
  await user.type(await box(), "!");
  await user.click(button("Save text"));
  await screen.findByRole("alert");
  await user.type(await box(), "{Backspace}");
  await user.click(button("Save text"));
  expect(await screen.findByText("Text saved.")).toBeVisible();
  expect(latest()).toMatchObject({ version: 4, text: "Pancakes" });
});

test("reload keeps unsaved text and asks again when the saved text moved on", async () => {
  const user = userEvent.setup();
  const started = show();
  await user.clear(await box());
  await user.type(await box(), "Mine");
  started.unmount();
  const first = show();
  expect(await box()).toHaveValue("Mine");
  expect(
    screen.queryByRole("group", { name: "Text changed elsewhere" }),
  ).toBeNull();
  first.unmount();
  serve({
    "GET /image-sources/s/transcript": () => ({ body: read("Theirs", 5) }),
  });
  const second = show();
  expect(
    await screen.findByRole("group", { name: "Text changed elsewhere" }),
  ).toHaveTextContent("Theirs");
  expect(await box()).toHaveValue("Mine");
  second.unmount();
  serve({
    "GET /image-sources/s/transcript": () => ({ body: read("Mine", 6) }),
  });
  show();
  expect(await box()).toHaveValue("Mine");
  expect(screen.getByText("Saved version 6")).toBeVisible();
  clearPrivateDrafts();
});

test("text above the limit cannot be sent and says why", async () => {
  show();
  fireEvent.change(await box(), { target: { value: "½".repeat(100_001) } });
  expect(screen.getByText(/It has 100,001/)).toBeVisible();
  expect(button("Save text")).toBeDisabled();
});

test("rejecting asks first and returns to the list", async () => {
  serve({
    "DELETE /image-sources/s": () => ({
      body: { id: "s", removed: true, bytes_deleted: true },
    }),
  });
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  const user = userEvent.setup();
  show();
  await box();
  await user.click(button("Reject image"));
  expect(sent("DELETE")).toEqual([]);
  await user.click(button("Reject image"));
  expect(await screen.findByText(/Image rejected/)).toBeVisible();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(sent("DELETE")[0].body).toMatchObject({ version: 2 });
  expect(screen.queryByRole("img")).toBeNull();
});

test("an image whose recipe is gone can be removed", async () => {
  serve({
    "GET /image-sources/s": () => ({
      body: {
        ...source,
        state: "approved",
        approved_version: 2,
        recipe_removed: true,
      },
    }),
  });
  show();
  expect(
    await screen.findByText(
      "The recipe from this image was permanently removed.",
    ),
  ).toBeVisible();
  expect(button("Remove image")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Open recipe" })).toBeNull();
});

test("late responses are dropped", async () => {
  // Another account signs in while each answer is on its way.
  for (const [route, act_] of [
    ["GET /image-sources/s/image", null],
    ["PATCH /image-sources/s/transcript", "Save text"],
    ["POST /image-sources/s/approve", "Approve and save recipe"],
  ] as const) {
    sessionStorage.setItem("platform-token", "alice");
    let answer = (_: { status?: number; body: unknown }) => {};
    serve({
      [route]: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const user = userEvent.setup();
    const { unmount, signOut } = show();
    if (act_) {
      if (act_ === "Save text") await user.type(await box(), "!");
      else await box();
      await user.click(button(act_));
    }
    await waitFor(() =>
      expect(calls[calls.length - 1].path).toBe(route.split(" ")[1]),
    );
    sessionStorage.setItem("platform-token", "bob");
    await act(async () =>
      answer({ status: 401, body: { detail: "Sign in required" } }),
    );
    expect(signOut).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/^Text saved|^Approved/)).toBeNull();
    if (!act_) expect(screen.queryByRole("img")).toBeNull();
    unmount();
    clearPrivateDrafts();
  }
});

test("a late upload reply opens nothing for another account", async () => {
  let answer = (_: { status?: number; body: unknown }) => {};
  serve({
    "POST /image-sources": () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  });
  const user = userEvent.setup();
  show(null);
  await user.upload(await photo(), file("card.png"));
  await user.click(await screen.findByRole("button", { name: "Upload image" }));
  await waitFor(() => expect(sent("POST")).toHaveLength(1));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer({ status: 201, body: { id: "s", version: 1 } }));
  expect(screen.queryByLabelText("Transcription")).toBeNull();
  expect(calls.map((call) => call.path)).toEqual([
    "/image-sources",
    "/image-sources",
  ]);
});

test("a late image never appears under another source", async () => {
  let answer = (_: { status?: number; body: unknown }) => {};
  serve({
    "GET /image-sources/s/image": () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
    "GET /image-sources/b": () => ({
      body: { ...source, id: "b", attribution: "Second card" },
    }),
    "GET /image-sources/b/transcript": () => ({ body: read("Second", 7) }),
    "GET /image-sources/b/image": () => ({ body: new Blob(["b"]) }),
  });
  const given = props();
  const { rerender } = renderPanel(
    <ImageReview id="s" onOpen={vi.fn()} {...given} />,
  );
  await waitFor(() => expect(calls).toHaveLength(3));
  rerender(<ImageReview id="b" onOpen={vi.fn()} {...given} />);
  expect(await box()).toHaveValue("Second");
  await act(async () => answer({ body: new Blob(["late"]) }));
  expect(shown).toEqual(["stored"]);
  expect(await box()).toHaveValue("Second");
  expect(screen.getByText("Attribution · Second card")).toBeVisible();
});

test("a file read that ends after the review closed shows nothing", async () => {
  let finish = () => {};
  const user = userEvent.setup();
  const { unmount } = show(null);
  await user.upload(
    await photo(),
    file(
      "a.png",
      PNG,
      new Promise((resolve) => {
        finish = resolve;
      }),
    ),
  );
  unmount();
  await act(async () => finish());
  expect(shown).toEqual([]);
});

test("a recipe names its attribution and opens its image", async () => {
  const onOpen = vi.fn();
  renderPanel(<ImageOrigin id="s" onOpen={onOpen} />);
  expect(await screen.findByText("Attribution · Nan’s card")).toBeVisible();
  await userEvent.click(button("View source image"));
  expect(onOpen).toHaveBeenCalledOnce();
});

test.each([
  ["GET /image-sources", null],
  ["GET /image-sources/s/image", "s"],
  ["POST /image-sources", "upload"],
])("an ended session signs out on %s", async (route, how) => {
  serve({
    [route]: () => ({ status: 401, body: { detail: "Sign in required" } }),
  });
  const { signOut } = show(how === "s" ? "s" : null);
  if (how === "upload") {
    const user = userEvent.setup();
    await user.upload(await photo(), file("card.png"));
    await user.click(
      await screen.findByRole("button", { name: "Upload image" }),
    );
  }
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});
