import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { PreferencesPanel } from "./PreferencesPanel";

const request = scripted();
beforeEach(() => {});

test("explains, resets and exports a preference with explicit confirmation", async () => {
  const user = userEvent.setup();
  const data = {
    capability: "food.choice",
    scope: "personal",
    enabled: true,
    active_version: 1,
    versions: [{ version: 1, rule: {} }],
    preferences: [
      {
        subject: "food:onion",
        value: "food:yellow-onion",
        origin: "learned",
        reason: "Previous comparable choices",
        confidence: 1,
        counts: { deliberate: 2, passive: 0 },
        candidate: "food:yellow-onion",
      },
    ],
  };
  request.mockImplementation(async (path, method) => {
    if (path.startsWith("/learning/preferences")) return data;
    if (path === "/learning/export?capability=food.choice")
      return { observations: [] };
    if (method === "POST") return {};
    throw new Error("Unexpected request");
  });
  renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  expect(await screen.findByText("Previous comparable choices")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Reset food:onion" }));
  expect(request).not.toHaveBeenCalledWith(
    "/learning/reset",
    "POST",
    expect.anything(),
  );
  await user.click(screen.getByRole("button", { name: "Confirm reset" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/learning/reset",
      "POST",
      expect.objectContaining({
        capability: "food.choice",
        subject: "food:onion",
      }),
    ),
  );
  await user.click(screen.getByRole("button", { name: "Export learning" }));
  expect(
    await screen.findByRole("link", { name: "Download JSON" }),
  ).toHaveAttribute("download");
});
test("changes a manual preference and switches learning independently", async () => {
  const user = userEvent.setup();
  let enabled = true;
  let value = "food:yellow-onion";
  request.mockImplementation(async (path, method, body) => {
    if (path.startsWith("/learning/preferences"))
      return {
        capability: "food.choice",
        scope: "personal",
        enabled,
        active_version: 1,
        versions: [{ version: 1, rule: {} }],
        preferences: [
          {
            subject: "food:onion",
            value,
            origin: "manual",
            reason: "Saved personal preference",
            confidence: 0,
            counts: { deliberate: 0, passive: 0 },
            candidate: null,
          },
        ],
      };
    if (method === "POST" && path === "/learning/override") {
      value = (body as { value: string }).value;
      return {};
    }
    if (method === "POST" && path === "/learning/control") {
      enabled = (body as { enabled: boolean }).enabled;
      return {};
    }
    throw new Error("Unexpected request");
  });
  renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  await screen.findByText("Saved personal preference");
  await user.click(screen.getByRole("button", { name: "Change food:onion" }));
  await user.clear(screen.getByLabelText("Preference value"));
  await user.type(screen.getByLabelText("Preference value"), "food:red-onion");
  await user.click(screen.getByRole("button", { name: "Save preference" }));
  await screen.findByText(/food:red-onion/);
  await user.click(screen.getByRole("checkbox", { name: "Enable learning" }));
  await waitFor(() =>
    expect(
      screen.getByRole("checkbox", { name: "Enable learning" }),
    ).not.toBeChecked(),
  );
});

const loadedPreferences = {
  capability: "food.choice",
  scope: "personal",
  enabled: true,
  active_version: 1,
  versions: [{ version: 1 }],
  preferences: [
    {
      subject: "food:onion",
      value: "food:yellow-onion",
      candidate: null,
      origin: "learned",
      reason: "Previous comparable choices",
      confidence: 1,
      counts: { deliberate: 2, passive: 0 },
    },
  ],
};

afterEach(() => sessionStorage.removeItem("platform-token"));

test("retains loaded preferences when the parent rerenders during a connection interruption", async () => {
  request
    .mockResolvedValueOnce(loadedPreferences)
    .mockRejectedValueOnce(new TypeError("Offline"));
  const { rerender } = renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  await screen.findByText("Previous comparable choices");
  rerender(<PreferencesPanel onClose={vi.fn()} />);
  expect(request).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Previous comparable choices")).toBeVisible();
});

test("ignores a delayed unauthorized response after the session changes", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let reject!: (reason: Error) => void;
  const pending = new Promise<never>((_, rejectRequest) => {
    reject = rejectRequest;
  });
  request.mockImplementation(async (path) => {
    if (path.startsWith("/learning/preferences")) return loadedPreferences;
    if (path === "/learning/reset") return pending;
    throw new Error("Unexpected request");
  });
  const user = userEvent.setup();
  const { signOut } = renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  await screen.findByText("Previous comparable choices");
  await user.click(screen.getByRole("button", { name: "Reset food:onion" }));
  await user.click(screen.getByRole("button", { name: "Confirm reset" }));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => {
    reject(new RequestError("Sign in required", 401));
  });
  expect(signOut).not.toHaveBeenCalled();
  expect(sessionStorage.getItem("platform-token")).toBe("bob");
});

test("does not expose a delayed export to a different session", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let resolve!: (result: unknown) => void;
  const pending = new Promise<unknown>((resolveRequest) => {
    resolve = resolveRequest;
  });
  request.mockImplementation(async (path) => {
    if (path.startsWith("/learning/preferences")) return loadedPreferences;
    if (path.startsWith("/learning/export")) return pending;
    throw new Error("Unexpected request");
  });
  const user = userEvent.setup();
  const { signOut } = renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  await screen.findByText("Previous comparable choices");
  await user.click(screen.getByRole("button", { name: "Export learning" }));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => {
    resolve({ observations: ["private"] });
  });
  expect(signOut).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("link", { name: "Download JSON" }),
  ).not.toBeInTheDocument();
});

test("keeps a confirmed learning change visible when its refresh fails", async () => {
  let loads = 0;
  request.mockImplementation(async (path) => {
    if (path.startsWith("/learning/preferences")) {
      if (++loads === 1) return loadedPreferences;
      throw new TypeError("Offline");
    }
    if (path === "/learning/control") return {};
    throw new Error("Unexpected request");
  });
  const user = userEvent.setup();
  renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  await screen.findByText("Previous comparable choices");
  await user.click(screen.getByRole("checkbox", { name: "Enable learning" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
  expect(
    screen.getByRole("checkbox", { name: "Enable learning" }),
  ).not.toBeChecked();
  expect(screen.getByText("Previous comparable choices")).toBeVisible();
});

test("retries the initial preferences load after a connection failure", async () => {
  request
    .mockRejectedValueOnce(new TypeError("Offline"))
    .mockResolvedValueOnce(loadedPreferences);
  const user = userEvent.setup();
  renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Offline");
  await user.click(screen.getByRole("button", { name: "Retry preferences" }));
  expect(await screen.findByText("Previous comparable choices")).toBeVisible();
});

test("an ended session signs out", async () => {
  request.mockRejectedValueOnce(new RequestError("Sign in required", 401));
  const { signOut } = renderPanel(<PreferencesPanel onClose={vi.fn()} />);
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});
