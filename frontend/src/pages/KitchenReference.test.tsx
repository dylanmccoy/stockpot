import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KitchenReference } from "./KitchenReference";

const originalWakeLock = Object.getOwnPropertyDescriptor(navigator, "wakeLock");

function setWakeLock(value: unknown) {
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value });
}

afterEach(() => {
  if (originalWakeLock)
    Object.defineProperty(navigator, "wakeLock", originalWakeLock);
  else Reflect.deleteProperty(navigator, "wakeLock");
  vi.restoreAllMocks();
});

describe("Kitchen reference", () => {
  it("keeps the complete content available with a fullscreen fallback and display controls", async () => {
    const user = userEvent.setup();
    render(
      <KitchenReference title="Pancakes">
        {(mono) => <p>{mono ? "Monochrome steps" : "All steps"}</p>}
      </KitchenReference>,
    );
    await user.click(screen.getByRole("button", { name: "Kitchen reference" }));
    expect(screen.getByRole("dialog", { name: "Pancakes" })).toBeVisible();
    expect(screen.getByText("All steps")).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Text size"), "extra");
    await user.selectOptions(screen.getByLabelText("Appearance"), "dark");
    await user.selectOptions(screen.getByLabelText("Density"), "compact");
    await user.click(screen.getByLabelText("Monochrome"));
    expect(screen.getByText("Monochrome steps")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Kitchen reference" }),
      ).toHaveFocus(),
    );
  });

  it("handles denied and unsupported wake locks while retaining the recipe", async () => {
    const user = userEvent.setup();
    setWakeLock(undefined);
    render(
      <KitchenReference title="Soup">{() => <p>Simmer</p>}</KitchenReference>,
    );
    await user.click(screen.getByRole("button", { name: "Kitchen reference" }));
    await user.click(screen.getByLabelText("Keep screen awake"));
    expect(screen.getByText(/wake lock is unavailable/i)).toBeVisible();
    await user.click(screen.getByLabelText("Keep screen awake"));
    setWakeLock({ request: vi.fn().mockRejectedValue(new Error("denied")) });
    await user.click(screen.getByLabelText("Keep screen awake"));
    expect(await screen.findByText(/wake lock was denied/i)).toBeVisible();
    expect(screen.getByText("Simmer")).toBeVisible();
  });

  it("releases the wake lock on exit and reacquires it when visible", async () => {
    const user = userEvent.setup();
    const release = vi.fn().mockResolvedValue(undefined);
    const request = vi
      .fn()
      .mockImplementation(async () =>
        Object.assign(new EventTarget(), { release }),
      );
    setWakeLock({ request });
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    render(
      <KitchenReference title="Soup">{() => <p>Simmer</p>}</KitchenReference>,
    );
    await user.click(screen.getByRole("button", { name: "Kitchen reference" }));
    await user.click(screen.getByLabelText("Keep screen awake"));
    await screen.findByText(/stay awake/i);
    visibility.mockReturnValue("hidden");
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(release).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    await user.click(
      screen.getByRole("button", { name: "Exit kitchen reference" }),
    );
    expect(release).toHaveBeenCalledTimes(2);
  });
});
