import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  NoReplyError,
  RequestError,
  SessionChangedError,
  originHeader,
  request,
  requestFile,
  requestImage,
  requestUpload,
  sessionFetch,
  type Body,
} from "./api";
import {
  endSignIn,
  followSignIn,
  outOfDate,
  startSignIn,
  tabToken,
  watchSignIn,
} from "./signIn";

let answer: (value: unknown) => void;
let refuse: (reason: unknown) => void;

beforeEach(() => {
  sessionStorage.setItem("platform-token", "alice");
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          refuse = reject;
        }),
    ),
  );
});
afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const reply = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  json: async () => body,
});

test.each([
  ["signs out", () => sessionStorage.removeItem("platform-token")],
  ["is replaced", () => sessionStorage.setItem("platform-token", "bob")],
])("a session that %s drops every late outcome", async (_, change) => {
  for (const settle of [
    () => answer(reply(200, { private: "soup" })),
    () => answer(reply(401, { detail: { message: "Sign in required" } })),
    () => refuse(new TypeError("offline")),
  ]) {
    sessionStorage.setItem("platform-token", "alice");
    const late = expect(request("/recipes")).rejects.toBeInstanceOf(
      SessionChangedError,
    );
    change();
    settle();
    await late;
  }
});

test("a session that changes while the body is read drops the result", async () => {
  const late = expect(sessionFetch("/recipes")).rejects.toBeInstanceOf(
    SessionChangedError,
  );
  answer({
    ok: true,
    status: 200,
    json: async () => {
      sessionStorage.setItem("platform-token", "bob");
      return {};
    },
  });
  await late;
});

test("an unchanged session keeps results, refusals and network failures", async () => {
  const saved = request("/recipes");
  answer(reply(200, { id: "a" }));
  await expect(saved).resolves.toEqual({ id: "a" });

  const refused = request("/recipes").catch((e: unknown) => e);
  answer(reply(401, { detail: { message: "Sign in required" } }));
  const error = await refused;
  expect(error).toBeInstanceOf(RequestError);
  expect(error).toMatchObject({ status: 401, message: "Sign in required" });

  const offline = expect(request("/recipes")).rejects.toBeInstanceOf(TypeError);
  refuse(new TypeError("offline"));
  await offline;
});

/** A reply whose body is no JSON. `json` parses in the realm of the page, as in a browser. */
const plain = (status: number, body: string) => ({
  ok: status < 400,
  status,
  json: async () => JSON.parse(body) as unknown,
});
const CALLS: Array<[string, () => Promise<unknown>]> = [
  ["a request", () => request("/recipes")],
  ["an image", () => requestImage("/image-sources/a/image")],
  ["a file", () => requestFile("/training-exports", {})],
  ["an upload", () => requestUpload("/imports", new ArrayBuffer(1))],
];

test.each(CALLS)(
  "%s that only a proxy answered got no answer",
  async (_, call) => {
    for (const [status, body] of [
      [502, ""],
      [500, "Internal Server Error"],
      [401, "<html>"],
    ] as const) {
      const failed = call().catch((e: unknown) => e);
      answer(plain(status, body));
      const error = await failed;
      expect(error).toBeInstanceOf(NoReplyError);
      // Every screen offers "Retry connection" for this, as for a lost connection.
      expect(error).toBeInstanceOf(TypeError);
    }
  },
);

test("a reply that broke off is no answer, and one given up keeps its reason", async () => {
  const broken = (reason: Error) => ({
    ok: true,
    status: 200,
    json: () => Promise.reject(reason),
  });
  const cut = expect(request("/recipes")).rejects.toBeInstanceOf(NoReplyError);
  // The words of Firefox.
  answer(broken(new TypeError("Error in input stream")));
  await cut;
  const reason = new DOMException("Aborted", "AbortError");
  const ended = expect(request("/recipes")).rejects.toBe(reason);
  answer(broken(reason));
  await ended;
});

test("a proxy's answer to an earlier sign-in is dropped too", async () => {
  const late = expect(request("/recipes")).rejects.toBeInstanceOf(
    SessionChangedError,
  );
  sessionStorage.setItem("platform-token", "bob");
  answer(plain(502, ""));
  await late;
});

test("a fault that the app tells of keeps its words and status", async () => {
  const failed = request("/recipes").catch((e: unknown) => e);
  answer(
    reply(500, { detail: { code: "server_error", message: "Went wrong." } }),
  );
  const error = await failed;
  expect(error).toBeInstanceOf(RequestError);
  expect(error).toMatchObject({ status: 500, message: "Went wrong." });
});

test("only the current token is sent, beside the caller's headers", async () => {
  const sent = sessionFetch("/imports", {
    method: "POST",
    headers: { "X-Operation-Key": "k" },
  });
  answer(reply(200, {}));
  await sent;
  expect(fetch).toHaveBeenCalledWith("/api/imports", {
    method: "POST",
    headers: { "X-Operation-Key": "k", Authorization: "Bearer alice" },
  });
  sessionStorage.clear();
  const guest = sessionFetch("/login", { method: "POST" });
  answer(reply(200, {}));
  await guest;
  expect(fetch).toHaveBeenLastCalledWith("/api/login", {
    method: "POST",
    headers: {},
  });
});

test("an image keeps the same session guard and reports refusals as text", async () => {
  const image = new Blob(["pixels"]);
  const loaded = requestImage("/image-sources/a/image");
  answer({ ok: true, status: 200, blob: async () => image });
  await expect(loaded).resolves.toBe(image);

  const missing = requestImage("/image-sources/a/image");
  answer(reply(404, { detail: { message: "Image source not found" } }));
  await expect(missing).rejects.toMatchObject({
    status: 404,
    message: "Image source not found",
  });

  const late = expect(
    requestImage("/image-sources/a/image"),
  ).rejects.toBeInstanceOf(SessionChangedError);
  answer({
    ok: true,
    status: 200,
    blob: async () => {
      sessionStorage.setItem("platform-token", "bob");
      return image;
    },
  });
  await late;
});

test("a late reply leaves the current sign-in alone", async () => {
  startSignIn("alice");
  for (const late of [
    () => answer(reply(401, { detail: { message: "Sign in required" } })),
    () => answer(reply(200, { ok: true })),
    () => answer(reply(201, { token: "carol" })),
  ]) {
    const sent = expect(request("/logout", "POST")).rejects.toBeInstanceOf(
      SessionChangedError,
    );
    // Another tab signed in, and this one has not followed yet.
    localStorage.setItem("stockpot.sign-in", "bob");
    late();
    await sent;
    expect(followSignIn()).toBe("bob");
    expect(localStorage.getItem("stockpot.sign-in")).toBe("bob");
    startSignIn("alice");
  }
});

test("a write to an app that is still starting goes out again until it is taken", async () => {
  vi.useFakeTimers();
  const starting = reply(503, {
    detail: { code: "busy", message: "Still starting.", starting: true },
  });
  const sent = vi.mocked(fetch);
  try {
    const saved = request("/recipes", "POST", { operation_id: "one" });
    answer(starting);
    await vi.advanceTimersByTimeAsync(1000);
    answer(starting);
    await vi.advanceTimersByTimeAsync(1000);
    answer(reply(201, { id: "soup" }));
    await expect(saved).resolves.toEqual({ id: "soup" });
    expect(sent).toHaveBeenCalledTimes(3);
    expect(new Set(sent.mock.calls.map(([, init]) => init!.body))).toEqual(
      new Set(['{"operation_id":"one"}']),
    );

    // Another person signs in meanwhile. Nothing more is sent.
    sent.mockClear();
    const lost = expect(
      request("/recipes", "POST", { operation_id: "two" }),
    ).rejects.toBeInstanceOf(SessionChangedError);
    answer(starting);
    await vi.advanceTimersByTimeAsync(500);
    sessionStorage.setItem("platform-token", "bob");
    await vi.advanceTimersByTimeAsync(1000);
    await lost;
    expect(sent).toHaveBeenCalledTimes(1);

    // It gives up in the end, and says that trying again is safe.
    sent.mockImplementation(async () => starting as Response);
    const refused = expect(
      request("/recipes", "POST", { operation_id: "three" }),
    ).rejects.toMatchObject({ status: 503, message: "Still starting." });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await refused;
  } finally {
    vi.useRealTimers();
  }
});

test("a tab that is out of date sends nothing", async () => {
  const follow = vi.fn(() => void followSignIn());
  const stop = watchSignIn(follow);
  startSignIn("alice");
  localStorage.setItem("stockpot.sign-in", "bob");
  await expect(
    request("/recipes", "POST", { title: "Alice’s soup" }),
  ).rejects.toBeInstanceOf(SessionChangedError);
  expect(fetch).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(follow).toHaveBeenCalledOnce());
  expect(tabToken()).toBe("bob");
  stop();
});

test("a sign-in that no other tab shares carries on and is not published", () => {
  // A tab from before sign-ins were shared.
  expect(outOfDate()).toBe(false);
  expect(localStorage).toHaveLength(0);
  startSignIn("bob");
  localStorage.removeItem("stockpot.sign-in");
  expect(outOfDate()).toBe(true);
  expect(followSignIn()).toBeNull();
  expect(sessionStorage).toHaveLength(0);
});

test("signing out leaves the newer sign-in of another tab", () => {
  startSignIn("alice");
  localStorage.setItem("stockpot.sign-in", "bob");
  endSignIn();
  expect(localStorage.getItem("stockpot.sign-in")).toBe("bob");
  followSignIn();
  endSignIn();
  expect(localStorage).toHaveLength(0);
  expect(sessionStorage).toHaveLength(0);
});

test("storage that cannot be read is not a missing sign-in", () => {
  startSignIn("alice");
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new DOMException("denied", "SecurityError");
    },
    setItem: () => {
      throw new DOMException("denied", "SecurityError");
    },
  });
  expect(outOfDate()).toBe(false);
  startSignIn("bob");
  expect(tabToken()).toBe("bob");
  vi.unstubAllGlobals();
  // Readable again, with the sign-in from before still in it.
  localStorage.clear();
  expect(outOfDate()).toBe(false);
});

/** The browser has no room left for what `isRefused` names. */
function refuseWrites(isRefused: (name: string) => boolean = () => true) {
  const write = Storage.prototype.setItem;
  const full = vi.spyOn(Storage.prototype, "setItem");
  full.mockImplementation(function (this: Storage, name, value) {
    if (isRefused(name)) throw new DOMException("full", "QuotaExceededError");
    write.call(this, name, value);
  });
  return full;
}

test("a tab whose storage is full still changes person", () => {
  startSignIn("alice");
  const full = refuseWrites();
  startSignIn("bob");
  expect(tabToken()).toBe("bob");
  // Nothing of the last person comes back with a reload.
  expect(sessionStorage.getItem("platform-token")).toBeNull();
  full.mockRestore();
  endSignIn();
  expect(tabToken()).toBeNull();
});

test("a tab with room for only a part of its sign-in still sees a sign-out", async () => {
  const full = refuseWrites((name) => name === "platform-token-shared");
  startSignIn("alice");
  full.mockRestore();
  expect(tabToken()).toBe("alice");
  // Another tab signs out, and this one loads again.
  localStorage.removeItem("stockpot.sign-in");
  expect(outOfDate()).toBe(true);
  vi.resetModules();
  const reloaded = await import("./signIn");
  expect(reloaded.tabToken()).toBeNull();
  endSignIn();
});

test("a sign-in that came and went drops the reply to an earlier one", async () => {
  sessionStorage.clear();
  const late = expect(
    request("/login", "POST", { username: "carol" }),
  ).rejects.toBeInstanceOf(SessionChangedError);
  startSignIn("bob");
  endSignIn();
  answer(reply(200, { token: "carol" }));
  await late;
});

test("a body leaves out what has a default on the server", () => {
  const amount = { value: "1", unit: "cup" };
  const body: Body<"ObservationInput"> = {
    food: "Flour",
    convention: "metric",
    context: "level",
    source: "kitchen scale",
    from_amount: amount,
    to_amount: amount,
    certainty: "exact",
    provenance: "measured",
  };
  // It has a default on the server. The type check fails above if the client had to send it.
  expect(body.state).toBeUndefined();
});

test("an origin in any script fits in a header", () => {
  const sent = (origin: string) =>
    new Headers(originHeader(origin)).get("X-Source-Origin");
  expect(sent("https://example.com/寿司")).toBe(
    "https://example.com/%E5%AF%BF%E5%8F%B8",
  );
  expect(sent(" https://example.com/soup?x=1 ")).toBe(
    "https://example.com/soup?x=1",
  );
  expect(sent("  ")).toBeNull();
  expect(() => sent("example.com/soup")).toThrow("Enter the full web address");
});
