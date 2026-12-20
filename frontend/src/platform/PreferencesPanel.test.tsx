import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { request } from "./api";
import type * as Api from "./api";
import { PreferencesPanel } from "./PreferencesPanel";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  request: vi.fn(),
}));
beforeEach(() => {
  vi.resetAllMocks();
});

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
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path.startsWith("/learning/preferences")) return data;
    if (path === "/learning/export?capability=food.choice")
      return { observations: [] };
    if (method === "POST") return {};
    throw new Error("Unexpected request");
  });
  render(<PreferencesPanel onClose={vi.fn()} onUnauthorized={vi.fn()} />);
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
  vi.mocked(request).mockImplementation(async (path, method, body) => {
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
  render(<PreferencesPanel onClose={vi.fn()} onUnauthorized={vi.fn()} />);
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
