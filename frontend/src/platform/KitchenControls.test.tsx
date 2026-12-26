import { cleanup, act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { KitchenControls } from "./KitchenControls";

const request = scripted();

const DEFAULTS = {
  version: 0,
  density: "comfortable",
  text_size: 100,
  theme: "device",
  monochrome: false,
};
type Body = typeof DEFAULTS & { operation_id: string };

/** A controlled screen wake lock: each request is answered by the test. */
function fakeWakeLock() {
  const requests: Array<{
    grant: (released?: boolean) => Promise<Lock>;
    refuse: () => Promise<void>;
  }> = [];
  type Lock = {
    released: boolean;
    release: ReturnType<typeof vi.fn>;
    byDevice: () => void;
  };
  const locks: Lock[] = [];
  const request = vi.fn(
    (_type: string) =>
      new Promise((resolve, reject) => {
        requests.push({
          grant: async (released = false) => {
            let listener = () => {};
            const lock = {
              released,
              release: vi.fn(async () => {
                lock.released = true;
                listener();
              }),
              addEventListener: (_: string, l: () => void) => {
                listener = l;
              },
              byDevice: () => {
                lock.released = true;
                listener();
              },
            };
            locks.push(lock);
            await act(async () => resolve(lock));
            return lock;
          },
          refuse: async () => {
            await act(async () =>
              reject(new DOMException("no", "NotAllowedError")),
            );
          },
        });
      }),
  );
  Object.defineProperty(navigator, "wakeLock", {
    configurable: true,
    value: { request },
  });
  return {
    request,
    requests,
    locks,
    held: () => locks.filter((l) => !l.released),
  };
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

let server = { ...DEFAULTS };
const writes: Body[] = [];
function serve() {
  request.mockImplementation((async (
    _path: string,
    method = "GET",
    body?: unknown,
  ) => {
    if (method === "GET") return { ...server };
    const write = body as Body;
    writes.push(write);
    const { operation_id: _, ...settings } = write;
    server = { ...settings, version: write.version + 1 };
    return { ...server };
  }) as typeof request);
}

beforeEach(() => {
  server = { ...DEFAULTS };
  writes.length = 0;
  serve();
  sessionStorage.setItem("platform-token", "alice");
  setVisibility("visible");
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  delete (navigator as { wakeLock?: unknown }).wakeLock;
  delete (document.documentElement as { requestFullscreen?: unknown })
    .requestFullscreen;
  delete (document as { fullscreenEnabled?: unknown }).fullscreenEnabled;
});

function Harness({ onOffered }: { onOffered?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {!open && <button onClick={() => setOpen(true)}>Kitchen view</button>}
      <KitchenControls
        open={open}
        onClose={() => setOpen(false)}
        onOffered={onOffered}
      />
    </>
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const pressed = (name: string) =>
  button(name).getAttribute("aria-pressed") === "true";

async function openView(onOffered?: () => void) {
  const user = userEvent.setup();
  const view = renderPanel(<Harness onOffered={onOffered} />);
  await user.click(button("Kitchen view"));
  await user.click(screen.getByText("Kitchen settings"));
  return { user, view };
}
async function ready() {
  const opened = await openView();
  await waitFor(() => expect(button("150%")).toBeEnabled());
  return opened;
}
async function awake() {
  const wake = fakeWakeLock();
  const opened = await ready();
  await opened.user.click(button("Keep screen awake"));
  return { ...opened, wake };
}
const held = () => screen.queryByText("The screen is staying awake.");
const denied = () => screen.queryByText(/could not be kept awake/);

test("a visible request acquires one lock and reports it only while held", async () => {
  const { wake } = await awake();
  expect(wake.request.mock.calls).toEqual([["screen"]]);
  expect(held()).toBeNull();
  await wake.requests[0].grant();
  expect(held()).not.toBeNull();
  expect(wake.held()).toHaveLength(1);
});

test("a denied request explains itself and stays off until asked again", async () => {
  const { user, wake } = await awake();
  await wake.requests[0].refuse();
  expect(denied()).not.toBeNull();
  expect(held()).toBeNull();
  expect(pressed("Keep screen awake")).toBe(false);
  setVisibility("hidden");
  setVisibility("visible");
  expect(wake.request).toHaveBeenCalledTimes(1);
  await user.click(button("Keep screen awake"));
  expect(wake.request).toHaveBeenCalledTimes(2);
});

test("an unsupported browser explains why the control is unavailable", async () => {
  await openView();
  expect(button("Keep screen awake")).toBeDisabled();
  expect(
    screen.getByText("This browser cannot keep the screen awake."),
  ).toBeVisible();
});

test("returning to visibility reacquires a requested lock", async () => {
  const { wake } = await awake();
  await wake.requests[0].grant();
  setVisibility("hidden");
  act(() => wake.locks[0].byDevice());
  expect(held()).toBeNull();
  setVisibility("visible");
  await wake.requests[1].grant();
  expect(wake.held()).toHaveLength(1);
  expect(held()).not.toBeNull();
});

test("returning after withdrawal makes no new request", async () => {
  const { user, wake } = await awake();
  await wake.requests[0].grant();
  await user.click(button("Keep screen awake"));
  expect(wake.held()).toHaveLength(0);
  setVisibility("hidden");
  setVisibility("visible");
  expect(wake.request).toHaveBeenCalledTimes(1);
});

test("leaving kitchen view releases the lock", async () => {
  const { user, wake } = await awake();
  await wake.requests[0].grant();
  await user.click(button("Exit kitchen view"));
  expect(wake.held()).toHaveLength(0);
});

test("unmounting releases the lock and restores the page", async () => {
  const { user, wake, view } = await awake();
  await wake.requests[0].grant();
  await user.click(button("150%"));
  expect(document.documentElement.style.fontSize).toBe("150%");
  view.unmount();
  expect(wake.held()).toHaveLength(0);
  expect(document.documentElement.style.fontSize).toBe("");
  expect(document.documentElement.dataset.kitchen).toBeUndefined();
});

test("a fresh view has forgotten the wake request", async () => {
  const { wake, view } = await awake();
  await wake.requests[0].grant();
  view.unmount();
  await ready();
  expect(pressed("Keep screen awake")).toBe(false);
  expect(wake.request).toHaveBeenCalledTimes(1);
});

test.each(["Exit kitchen view", "Keep screen awake"])(
  "a grant arriving after %s is released immediately",
  async (control) => {
    const { user, wake } = await awake();
    await user.click(button(control));
    const lock = await wake.requests[0].grant();
    expect(lock.release).toHaveBeenCalled();
    expect(held()).toBeNull();
  },
);

test("a grant arriving after a session change is released immediately", async () => {
  const { wake } = await awake();
  sessionStorage.setItem("platform-token", "bob");
  const lock = await wake.requests[0].grant();
  expect(lock.release).toHaveBeenCalled();
  expect(held()).toBeNull();
});

test("hiding and returning while a request is unanswered ends with one lock", async () => {
  const { wake } = await awake();
  setVisibility("hidden");
  setVisibility("visible");
  await wake.requests[0].grant();
  expect(wake.request).toHaveBeenCalledTimes(1);
  expect(wake.held()).toHaveLength(1);
});

test("a grant on a hidden page is released and requested again on return", async () => {
  const { wake } = await awake();
  setVisibility("hidden");
  const first = await wake.requests[0].grant();
  expect(first.release).toHaveBeenCalled();
  setVisibility("visible");
  await wake.requests[1].grant();
  expect(wake.held()).toHaveLength(1);
});

test.each(["before", "after"])(
  "a refusal for a hidden page, %s the return, is retried without a denial",
  async (when) => {
    const { wake } = await awake();
    setVisibility("hidden");
    if (when === "before") await wake.requests[0].refuse();
    setVisibility("visible");
    if (when === "after") await wake.requests[0].refuse();
    expect(denied()).toBeNull();
    await wake.requests[1].grant();
    expect(wake.held()).toHaveLength(1);
  },
);

test("a release by the device on a visible page lets the reader ask again", async () => {
  const { user, wake } = await awake();
  await wake.requests[0].grant();
  act(() => wake.locks[0].byDevice());
  expect(screen.getByText(/let the screen sleep again/)).toBeVisible();
  expect(pressed("Keep screen awake")).toBe(false);
  await user.click(button("Keep screen awake"));
  expect(wake.request).toHaveBeenCalledTimes(2);
});

test("display changes and fullscreen keep the same lock", async () => {
  const { user, wake } = await awake();
  await wake.requests[0].grant();
  await user.click(button("150%"));
  await user.click(button("Dark"));
  expect(wake.request).toHaveBeenCalledTimes(1);
  expect(wake.held()).toHaveLength(1);
});

function fakeFullscreen(answer: () => Promise<void>) {
  const enter = vi.fn(answer);
  const exit = vi.fn(async () => {});
  let element: Element | null = null;
  Object.defineProperty(document.documentElement, "requestFullscreen", {
    configurable: true,
    value: enter,
  });
  Object.defineProperty(document, "exitFullscreen", {
    configurable: true,
    value: exit,
  });
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => element,
  });
  return {
    enter,
    exit,
    set: (on: boolean) => {
      element = on ? document.documentElement : null;
      act(() => {
        document.dispatchEvent(new Event("fullscreenchange"));
      });
    },
  };
}

test("no fullscreen, no button", async () => {
  const quiet = () => {
    expect(screen.queryByRole("button", { name: /fullscreen/i })).toBeNull();
    expect(screen.queryByText(/fullscreen/i)).toBeNull();
    expect(button("Exit kitchen view")).toBeEnabled();
    expect(button("Keep screen awake")).toBeVisible();
  };
  // An iPhone has no such function.
  await ready();
  quiet();
  cleanup();
  // Here it is there, but this page may not use it.
  fakeFullscreen(async () => {});
  Object.defineProperty(document, "fullscreenEnabled", {
    configurable: true,
    value: false,
  });
  await ready();
  quiet();
});

test("denied fullscreen leaves the in-page view", async () => {
  fakeFullscreen(() => Promise.reject(new TypeError("denied")));
  const { user } = await ready();
  await user.click(button("Fullscreen"));
  expect(screen.getByText(/Fullscreen was refused/)).toBeVisible();
  expect(button("Exit kitchen view")).toBeVisible();
});

test("unmounting a fullscreen view leaves fullscreen", async () => {
  const full = fakeFullscreen(async () => {});
  const { user, view } = await ready();
  await user.click(button("Fullscreen"));
  full.set(true);
  full.exit.mockClear();
  view.unmount();
  expect(full.exit).toHaveBeenCalled();
});

test("fullscreen granted after the view closed is exited", async () => {
  let grant = () => {};
  const full = fakeFullscreen(
    () =>
      new Promise<void>((resolve) => {
        grant = resolve;
      }),
  );
  const { user } = await ready();
  await user.click(button("Fullscreen"));
  await user.click(button("Exit kitchen view"));
  full.set(true);
  full.exit.mockClear();
  await act(async () => grant());
  expect(full.exit).toHaveBeenCalled();
});

test("fullscreen granted after the session changed is exited", async () => {
  let grant = () => {};
  const full = fakeFullscreen(
    () =>
      new Promise<void>((resolve) => {
        grant = resolve;
      }),
  );
  const { user } = await ready();
  await user.click(button("Fullscreen"));
  sessionStorage.setItem("platform-token", "bob");
  full.set(true);
  full.exit.mockClear();
  await act(async () => grant());
  expect(full.exit).toHaveBeenCalled();
});

test("Escape in fullscreen leaves only fullscreen, before the recipe sees it", async () => {
  const full = fakeFullscreen(async () => {});
  const { user } = await ready();
  await user.click(button("Fullscreen"));
  full.set(true);
  const recipe = vi.fn();
  document.addEventListener("keydown", recipe);
  await user.keyboard("{Escape}");
  expect(full.exit).toHaveBeenCalled();
  expect(recipe).not.toHaveBeenCalled();
  full.set(false);
  await user.keyboard("{Escape}");
  expect(recipe).toHaveBeenCalledTimes(1);
  expect(button("Exit kitchen view")).toBeVisible();
  document.removeEventListener("keydown", recipe);
});

test("an adjustment applies at once and reads saved only after the reply", async () => {
  const { user } = await ready();
  let reply = () => {};
  request.mockImplementationOnce(
    (async (_p: string, _m: string, body: Body) =>
      new Promise((resolve) => {
        reply = () => resolve({ ...body, version: 1 });
      })) as unknown as typeof request,
  );
  await user.click(button("150%"));
  expect(document.documentElement.style.fontSize).toBe("150%");
  expect(screen.queryByText("Settings saved.")).toBeNull();
  await act(async () => reply());
  expect(screen.getByText("Settings saved.")).toBeVisible();
});

test("two adjustments before the first reply are both saved", async () => {
  const { user } = await ready();
  let reply = () => {};
  request.mockImplementationOnce((async (
    _p: string,
    _m: string,
    body: Body,
  ) => {
    writes.push(body);
    return new Promise((resolve) => {
      reply = () => resolve({ ...body, version: 1 });
    });
  }) as unknown as typeof request);
  await user.click(button("150%"));
  await user.click(button("Dark"));
  expect(writes).toHaveLength(1);
  await act(async () => reply());
  expect(writes[1]).toMatchObject({
    version: 1,
    text_size: 150,
    theme: "dark",
  });
  expect(writes[1].operation_id).not.toBe(writes[0].operation_id);
});

function loseNextReply(error: Error = new TypeError("offline")) {
  request.mockImplementationOnce((async (
    _p: string,
    _m: string,
    body: Body,
  ) => {
    writes.push(body);
    throw error;
  }) as unknown as typeof request);
}

test("a lost reply keeps the setting and retries the same change", async () => {
  const { user } = await ready();
  loseNextReply();
  await user.click(button("150%"));
  expect(screen.getByText(/Not saved/)).toBeVisible();
  expect(pressed("150%")).toBe(true);
  await user.click(button("Retry save"));
  expect(writes[1]).toEqual(writes[0]);
  expect(screen.getByText("Settings saved.")).toBeVisible();
});

test("changing back after a lost reply resends it first, then saves the newest choice", async () => {
  const { user } = await ready();
  loseNextReply();
  await user.click(button("150%"));
  await user.click(button("100%"));
  await waitFor(() => expect(writes).toHaveLength(3));
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[2]).toMatchObject({ version: 1, text_size: 100 });
});

test("a version conflict keeps the choice and can save it again", async () => {
  const { user } = await ready();
  server = { ...DEFAULTS, version: 3, theme: "dark" };
  loseNextReply(
    new RequestError("changed", 409, { code: "kitchen_settings_changed" }),
  );
  await user.click(button("150%"));
  expect(await screen.findByText(/changed elsewhere/)).toBeVisible();
  expect(pressed("150%")).toBe(true);
  await user.click(button("Save again"));
  expect(writes[1]).toMatchObject({
    version: 3,
    text_size: 150,
    theme: "device",
  });
});

/** A device whose theme the test sets. Every other media query is false. */
function fakeDevice(dark: boolean) {
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query === "(prefers-color-scheme: dark)" && dark;
    },
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  }));
  return (next: boolean) => {
    dark = next;
    act(() => listeners.forEach((listener) => listener()));
  };
}
const shown = () => document.documentElement.dataset.kitchenTheme;

test("same as device is the default choice", async () => {
  await ready();
  expect(pressed("Same as device")).toBe(true);
  expect(pressed("Light")).toBe(false);
  expect(pressed("Dark")).toBe(false);
});

test("same as device follows the device and sends nothing", async () => {
  const device = fakeDevice(true);
  const { user } = await ready();
  expect(shown()).toBe("dark");
  device(false);
  expect(shown()).toBe("light");
  device(true);
  expect(shown()).toBe("dark");
  expect(writes).toEqual([]);
  await user.click(button("Exit kitchen view"));
  expect(shown()).toBeUndefined();
  device(false);
  await user.click(button("Kitchen view"));
  expect(shown()).toBe("light");
});

test("a new color keeps the text size all along, so the page does not jump", async () => {
  const device = fakeDevice(false);
  await ready();
  const style = vi.spyOn(document.documentElement.style, "fontSize", "set");
  device(true);
  expect(shown()).toBe("dark");
  expect(style).not.toHaveBeenCalled();
});

test("a chosen theme stays whatever the device does, until same as device is chosen", async () => {
  const device = fakeDevice(true);
  const { user } = await ready();
  await user.click(button("Light"));
  expect(shown()).toBe("light");
  await user.click(button("Dark"));
  device(false);
  expect(shown()).toBe("dark");
  await user.click(button("Same as device"));
  expect(shown()).toBe("light");
  expect(pressed("Same as device")).toBe(true);
  expect(writes.map((write) => write.theme)).toEqual([
    "light",
    "dark",
    "device",
  ]);
});

test("without matchMedia the kitchen is light", async () => {
  vi.stubGlobal("matchMedia", undefined);
  await ready();
  expect(shown()).toBe("light");
});

test("a version conflict keeps same as device and can save it again", async () => {
  server = { ...DEFAULTS, version: 1, theme: "dark" };
  const { user } = await ready();
  server = { ...DEFAULTS, version: 3, theme: "light" };
  loseNextReply(
    new RequestError("changed", 409, { code: "kitchen_settings_changed" }),
  );
  await user.click(button("Same as device"));
  expect(await screen.findByText(/changed elsewhere/)).toBeVisible();
  expect(pressed("Same as device")).toBe(true);
  await user.click(button("Save again"));
  expect(writes[1]).toMatchObject({ version: 3, theme: "device" });
});

test("settings that cannot load leave defaults, an explanation and a reload", async () => {
  request.mockRejectedValueOnce(new TypeError("offline"));
  const { user } = await openView();
  expect(
    await screen.findByText(/could not load, so changes cannot be saved/),
  ).toBeVisible();
  expect(pressed("100%")).toBe(true);
  expect(button("150%")).toBeDisabled();
  server = { ...DEFAULTS, version: 2, text_size: 200 };
  await user.click(button("Reload settings"));
  expect(pressed("200%")).toBe(true);
});

test("kitchen view stays on offer while its settings load again", async () => {
  request.mockRejectedValueOnce(new TypeError("offline"));
  const onOffered = vi.fn();
  const { user } = await openView(onOffered);
  const reload = await screen.findByRole("button", { name: /Reload/ });
  expect(onOffered).toHaveBeenCalledTimes(1);
  request.mockReturnValueOnce(new Promise(() => {}));
  await user.click(reload);
  expect(screen.getByText("Loading your settings…")).toBeVisible();
  await user.click(button("Exit kitchen view"));
  expect(button("Kitchen view")).toBeVisible();
  expect(onOffered).toHaveBeenCalledTimes(1);
});

test("an expired session is handed to the app", async () => {
  request.mockRejectedValueOnce(new RequestError("Sign in required", 401));
  const { signOut } = renderPanel(<Harness />);
  await userEvent.click(button("Kitchen view"));
  await waitFor(() => expect(signOut).toHaveBeenCalled());
});

test("a grant that arrives already released is reported, not left asking", async () => {
  const { wake } = await awake();
  await wake.requests[0].grant(true);
  expect(denied()).not.toBeNull();
  expect(pressed("Keep screen awake")).toBe(false);
});

test("reopening before the settings arrive loads them once", async () => {
  const replies: Array<() => void> = [];
  request.mockImplementationOnce(
    (() =>
      new Promise((resolve) => {
        replies.push(() => resolve({ ...DEFAULTS }));
      })) as unknown as typeof request,
  );
  const user = userEvent.setup();
  renderPanel(<Harness />);
  await user.click(button("Kitchen view"));
  await user.click(button("Exit kitchen view"));
  await user.click(button("Kitchen view"));
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => replies[0]());
  await user.click(screen.getByText("Kitchen settings"));
  await user.click(button("150%"));
  expect(pressed("150%")).toBe(true);
  expect(writes).toHaveLength(1);
});

test("a choice made while saving is sent after the recipe closes", async () => {
  const { user, view } = await ready();
  let reply!: (value: unknown) => void;
  request.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
  await user.click(button("150%"));
  await user.click(button("200%"));
  view.unmount();
  await act(async () => reply({ ...server, version: 1, text_size: 150 }));
  expect(writes).toMatchObject([{ version: 1, text_size: 200 }]);
});
