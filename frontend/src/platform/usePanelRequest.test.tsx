import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { NoReplyError, RequestError } from "./api";
import { inTurn, lost, refuse, sent, serve } from "./fakeServer";
import refusalsPy from "../../../backend/platform_app/refusals.py?raw";
import stalePy from "../../../backend/platform_app/stale.py?raw";
import {
  errorText,
  OTHER_CODES,
  SignOutContext,
  STALE_CODES,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";

function panel() {
  const signOut = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SignOutContext.Provider value={signOut}>
      {children}
    </SignOutContext.Provider>
  );
  return { signOut, ...renderHook(() => usePanelRequest(), { wrapper }) };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** The keys of two identical writes, the first answered by `first`. */
async function keysAfter(first: unknown) {
  const calls = serve({ "POST /a": inTurn(first, {}) });
  const { result } = panel();
  for (let i = 0; i < 2; i++)
    await result.current.write("/a", "POST", { n: 1 }).catch(() => undefined);
  return calls.map((call) => call.body.operation_id);
}

it("repeats the key after a lost reply", async () => {
  const [first, second] = await keysAfter(lost);
  expect(first).toEqual(expect.any(String));
  expect(second).toBe(first);
});

it("repeats the key after a reply that is not from the app", async () => {
  const [first, second] = await keysAfter(
    () => new Response("", { status: 502 }),
  );
  expect(second).toBe(first);
});

it.each([401, 408, 429, 500, 503])("repeats the key after %i", async (code) => {
  const [first, second] = await keysAfter(() => refuse(code));
  expect(second).toBe(first);
});

it.each([400, 404, 409, 410, 422])("ends the key after %i", async (code) => {
  const [first, second] = await keysAfter(() => refuse(code));
  expect(second).not.toBe(first);
});

it("ends the key after a success", async () => {
  const [first, second] = await keysAfter({});
  expect(second).not.toBe(first);
});

it("keeps an unanswered key while other writes are sent", async () => {
  const calls = serve({
    "POST /a": inTurn(lost, {}),
    "POST /b": {},
  });
  const { result } = panel();
  await result.current.write("/a", "POST", { n: 1 }).catch(() => undefined);
  await result.current.write("/b", "POST", {});
  await result.current.write("/a", "POST", { n: 2 });
  await result.current.write("/a", "POST", { n: 1 });
  const keys = sent(calls, "POST /a").map((call) => call.body.operation_id);
  expect(keys[2]).toBe(keys[0]);
  expect(keys[1]).not.toBe(keys[0]);
});

it.each([
  "Failed to fetch",
  "Load failed",
  "NetworkError when attempting to fetch resource.",
])("says what is wrong where the browser says “%s”", (words) => {
  const online = vi.spyOn(navigator, "onLine", "get");
  online.mockReturnValue(false);
  expect(errorText(new TypeError(words))).toBe("There is no connection.");
  online.mockReturnValue(true);
  expect(errorText(new TypeError(words))).toBe("The server gave no answer.");
  expect(errorText(new NoReplyError())).toBe("The server gave no answer.");
  // A reason from the server stays, whatever it says.
  expect(errorText(new RequestError(words, 500))).toBe(words);
  online.mockRestore();
});

it("sends a preview without a key", async () => {
  const calls = serve({ "POST /preview": { token: "t" } });
  const { result } = panel();
  expect(await result.current.read("/preview", { n: 1 })).toEqual({
    token: "t",
  });
  expect(calls[0].body).toEqual({ n: 1 });
});

it("ignores a second action while one is running", async () => {
  serve({});
  const { result } = panel();
  const wait = deferred<void>();
  const second = vi.fn();
  let first!: Promise<void>;
  act(() => {
    first = result.current.run(() => wait.promise);
    void result.current.run(second);
  });
  expect(result.current.busy).toBe(true);
  await act(async () => {
    wait.resolve();
    await first;
  });
  expect(second).not.toHaveBeenCalled();
  expect(result.current.busy).toBe(false);
  await act(() => result.current.run(second));
  expect(second).toHaveBeenCalledOnce();
});

it("shows what an action throws and clears it on the next one", async () => {
  serve({ "POST /a": refuse(409, { message: "Changed" }) });
  const { result } = panel();
  await act(() =>
    result.current.run(async () => {
      await result.current.write("/a", "POST", {});
    }),
  );
  expect(result.current.error).toBe("Changed");
  await act(() => result.current.run(async () => undefined));
  expect(result.current.error).toBe("");
});

it("signs out on a 401, even when the panel catches it", async () => {
  serve({ "GET /a": refuse(401, "Sign in") });
  const { result, signOut } = panel();
  await result.current.read("/a").catch(() => undefined);
  expect(signOut).toHaveBeenCalledOnce();
});

it.each([
  ["a reply", {}],
  ["a refusal", refuse(409)],
  ["a 401", refuse(401)],
])("drops %s for a closed panel", async (_, reply) => {
  const wait = deferred<unknown>();
  serve({ "GET /a": () => wait.promise });
  const { result, signOut, unmount } = panel();
  const answer = result.current.read("/a");
  unmount();
  wait.resolve(reply);
  expect(await answer).toBeNull();
  expect(signOut).not.toHaveBeenCalled();
});

it.each([
  ["a reply", {}],
  ["a 401", refuse(401)],
])("drops %s from an earlier sign-in", async (_, reply) => {
  const wait = deferred<unknown>();
  serve({ "GET /a": () => wait.promise });
  const { result, signOut } = panel();
  const answer = result.current.read("/a");
  sessionStorage.setItem("platform-token", "bob");
  wait.resolve(reply);
  expect(await answer).toBeNull();
  expect(signOut).not.toHaveBeenCalled();
});

it("signs out once when an upload inside run meets an ended session", async () => {
  const { signOut, result } = panel();
  const ended = new RequestError("Sign in again", 401);
  await act(() => result.current.run(() => Promise.reject(ended)));
  expect(signOut).toHaveBeenCalledOnce();

  serve({ "POST /a": refuse(401) });
  await act(() =>
    result.current.run(async () => {
      await result.current.write("/a", "POST", {});
    }),
  );
  expect(signOut).toHaveBeenCalledTimes(2);
});

it("keeps a key the caller stored", async () => {
  const calls = serve({ "PUT /a": {} });
  const { result } = panel();
  await result.current.write("/a", "PUT", { operation_id: "stored" });
  expect(calls[0].body).toEqual({ operation_id: "stored" });
});

it("reports an acknowledged save to a panel that has closed", async () => {
  const wait = deferred<unknown>();
  serve({ "PUT /a": () => wait.promise });
  const { result, unmount } = panel();
  const onSaved = vi.fn();
  const answer = result.current.write("/a", "PUT", {}, onSaved);
  unmount();
  wait.resolve({ version: 2 });
  expect(await answer).toBeNull();
  expect(onSaved).toHaveBeenCalledWith({ version: 2 });
});

it("reports no save after a refusal or a changed sign-in", async () => {
  const wait = deferred<unknown>();
  serve({ "PUT /a": inTurn(refuse(409), () => wait.promise) });
  const { result } = panel();
  const onSaved = vi.fn();
  await result.current.write("/a", "PUT", {}, onSaved).catch(() => undefined);
  const answer = result.current.write("/a", "PUT", {}, onSaved);
  sessionStorage.setItem("platform-token", "bob");
  wait.resolve({});
  await answer;
  expect(onSaved).not.toHaveBeenCalled();
});

it("knows every code the server sends", () => {
  const codes = (source: string, start: RegExp) =>
    [
      ...source
        .split(start)[1]
        .split(/^[\]}]/m)[0]
        .matchAll(/"(\w+)"/g),
    ].map((match) => match[1]);
  const listed = /^Code = Literal\[/m;
  expect([...STALE_CODES].sort()).toEqual(codes(stalePy, listed).sort());
  expect([...OTHER_CODES].sort()).toEqual(
    [
      ...codes(refusalsPy, listed),
      ...codes(refusalsPy, /^STATUS_CODES = \{/m),
      "request_failed",
    ].sort(),
  );
});

it("tells a stale edit from any other refusal", async () => {
  serve({
    "GET /stale": refuse(409, {
      code: "recipe_changed",
      message: "This recipe changed.",
      current_revision: "w",
    }),
    "GET /blocked": refuse(409, "Count this stock first"),
    "GET /lost": lost,
  });
  const { result } = panel();
  const why = (path: string) =>
    result.current.read(path).then(() => null, whyRefused);
  expect(await why("/stale")).toEqual({
    code: "recipe_changed",
    message: "This recipe changed.",
    current_revision: "w",
    stale: true,
  });
  expect(await why("/blocked")).toMatchObject({
    code: "blocked",
    message: "Count this stock first",
    stale: false,
  });
  expect(await why("/lost")).toBeNull();
});
