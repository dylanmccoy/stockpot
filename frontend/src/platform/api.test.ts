import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  RequestError,
  SessionChangedError,
  reconcileDraftWithLatest,
  request,
  requestImage,
  sessionFetch,
  type Body,
  type Document,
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

test("an unchanged value follows the latest revision when a draft is kept", () => {
  const document = (changes: Partial<Document>): Document => ({
    version: 1,
    title: "Soup",
    ingredients: [],
    steps: [],
    ...changes,
  });
  const base = document({ servings: 4, total_minutes: 30 });
  const latest = document({
    title: "Broth",
    convention: "metric",
    servings: 8,
    total_minutes: null,
  });
  expect(
    reconcileDraftWithLatest({ ...base, servings: 6 }, latest, base),
  ).toMatchObject({
    title: "Broth",
    convention: "metric",
    servings: 6,
    total_minutes: null,
  });
  // A cook who empties a value means it, whatever anyone else typed.
  expect(
    reconcileDraftWithLatest({ ...base, servings: null }, latest, base),
  ).toMatchObject({ servings: null });
});

test("a body needs only what the server needs", () => {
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
  // Has a default on the server, and `write` adds the key. The type check refuses the last line.
  expect(body.state).toBeUndefined();
  // @ts-expect-error No such field.
  expect(body.operation_id).toBeUndefined();
});
