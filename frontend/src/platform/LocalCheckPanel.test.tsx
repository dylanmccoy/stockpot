import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { LocalCheckPanel } from "./LocalCheckPanel";

afterEach(() => vi.useRealTimers());

const stage = (over: Record<string, unknown> = {}) => ({
  id: "s1",
  state: "submitted",
  problem: null,
  detail: null,
  provider_status: "queued",
  remote_cancel: null,
  result: null,
  stale: false,
  ...over,
});
const view = (over: Record<string, unknown> | null = {}, extra = {}) => ({
  configured: true,
  worker: { alive: true },
  stage: over === null ? null : stage(over),
  ...extra,
});

function panel(requestFn: ReturnType<typeof vi.fn>, importState = "review") {
  return render(
    <LocalCheckPanel
      importId="imp"
      revision="r1"
      importState={importState}
      requestFn={requestFn}
    />,
  );
}

test("says when local AI is not configured and offers no action", async () => {
  panel(vi.fn().mockResolvedValue(view(null, { configured: false })));
  expect(await screen.findByText(/not configured/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

test("discloses what is sent and cancels a queued check by keyboard", async () => {
  const requestFn = vi
    .fn()
    .mockResolvedValueOnce(view())
    .mockResolvedValue(
      view({ state: "cancelled", remote_cancel: "unconfirmed" }),
    );
  panel(requestFn);
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Waiting in the local queue",
  );
  expect(screen.getByText(/source text/)).toHaveTextContent("local AI queue");
  screen.getByRole("button", { name: "Cancel local AI check" }).focus();
  await userEvent.keyboard("{Enter}");
  expect(requestFn).toHaveBeenCalledWith("/imports/imp/check/cancel", "POST", {
    stage_id: "s1",
  });
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Cancelled. The queue may still run it.",
  );
});

test("an uncertain submission warns and retries against what was seen", async () => {
  const requestFn = vi
    .fn()
    .mockResolvedValueOnce(
      view({ state: "needs_attention", problem: "uncertain_submission" }),
    )
    .mockResolvedValue(view({ id: "s2", state: "pending" }));
  panel(requestFn);
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Retrying may run it twice",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Retry local AI check" }),
  );
  expect(requestFn).toHaveBeenCalledWith("/imports/imp/check", "POST", {
    operation_id: expect.any(String),
    after: "s1",
  });
  expect(await screen.findByRole("status")).toHaveTextContent("Queued to send");
});

test("shows a late comparison as a suggestion for an earlier version", async () => {
  const line = (locator: number, text: string) => ({ locator, text });
  panel(
    vi.fn().mockResolvedValue(
      view({
        state: "complete",
        stale: true,
        result: {
          abstained: false,
          recipes: [
            {
              title: line(0, "Soup"),
              ingredients: [line(2, "Salt")],
              steps: [line(5, "Simmer")],
            },
          ],
        },
      }),
    ),
  );
  expect(await screen.findByText(/Your draft is unchanged/)).toBeVisible();
  expect(screen.getByText(/earlier version/)).toBeVisible();
  expect(screen.getByText("Salt")).toBeVisible();
  expect(screen.getByText("Simmer")).toBeVisible();
});

test("keeps checking while work is owed and stops when finished", async () => {
  vi.useFakeTimers();
  const requestFn = vi
    .fn()
    .mockResolvedValueOnce(view())
    .mockResolvedValue(
      view({ state: "complete", result: { abstained: true, recipes: [] } }),
    );
  panel(requestFn);
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByRole("status")).toHaveTextContent("No recipe selected");
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(requestFn).toHaveBeenCalledTimes(2);
});

test("says when the worker is not running and recovers from a failed load", async () => {
  vi.useFakeTimers();
  const requestFn = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(
      view({ state: "pending" }, { worker: { alive: false } }),
    );
  panel(requestFn);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole("alert")).toHaveTextContent("offline");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText(/worker is not running/)).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a rejected import offers no new check", async () => {
  panel(vi.fn().mockResolvedValue(view(null)), "rejected");
  expect(await screen.findByRole("region")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});
