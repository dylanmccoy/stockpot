import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "./main";

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

test("sign out clears private library before another account signs in", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ token: "alice" }) })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => [{ id: "a", document: { title: "Private soup" } }],
    })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ token: "bob" }) })
    .mockResolvedValueOnce({ ok: true, json: async () => [] });
  vi.stubGlobal("fetch", fetchMock);
  const user = userEvent.setup();
  render(<App />);
  await user.type(screen.getByLabelText("Username"), "alice");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "Private soup" });
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByLabelText("Username");
  await user.type(screen.getByLabelText("Username"), "bob");
  await user.type(screen.getByLabelText("Password"), "password123");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("button", { name: "New recipe" });
  await waitFor(() => expect(screen.queryByText("Private soup")).toBeNull());
  expect(fetchMock.mock.calls[2][0]).toBe("/api/logout");
});

test("sign out clears private state when server revocation fails", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => [{ id: "a", document: { title: "Private soup" } }],
    })
    .mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", fetchMock);
  const user = userEvent.setup();
  render(<App />);
  await user.click(screen.getByRole("button", { name: "Load library" }));
  await screen.findByRole("button", { name: "Private soup" });
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByLabelText("Username");
  expect(sessionStorage.getItem("platform-token")).toBeNull();
  expect(screen.queryByText("Private soup")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "revocation could not be confirmed",
  );
});
