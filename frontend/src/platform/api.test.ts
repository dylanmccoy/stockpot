import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  RequestError,
  SessionChangedError,
  request,
  requestImage,
  sessionFetch,
} from "./api";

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
