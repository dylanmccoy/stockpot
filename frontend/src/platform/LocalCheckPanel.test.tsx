import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { clearPrivateDrafts } from "./draftStorage";
import { LocalCheckPanel } from "./LocalCheckPanel";

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
});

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

const guards = (over: Record<string, unknown> = {}) => ({
  calls: { used: 1, limit: 100 },
  attempts: { used: 1, limit: 4 },
  active_seconds: 420,
  active_limit_seconds: 3600,
  measured_seconds: 420,
  exhausted: [],
  extension: { calls: 100, active_seconds: 3600 },
  ...over,
});
const atLimit = (over: Record<string, unknown> = {}) =>
  view(
    {
      state: "needs_attention",
      problem: "limit_reached",
      detail:
        "Inference limit reached: 100 queue calls used for this import. Continue to allow more.",
      result: {
        abstained: false,
        recipes: [
          {
            title: null,
            ingredients: [{ locator: 2, text: "Salt" }],
            steps: [],
          },
        ],
      },
    },
    {
      guards: guards({
        calls: { used: 100, limit: 100 },
        exhausted: ["calls"],
      }),
      ...over,
    },
  );

test("shows seven active minutes", async () => {
  panel(vi.fn().mockResolvedValue(view({}, { guards: guards() })));
  expect(await screen.findByText(/Core check limits/)).toHaveTextContent(
    "active time 7 of 60 minutes",
  );
});

test("unknown active time is said, with the measured part", async () => {
  panel(
    vi
      .fn()
      .mockResolvedValue(
        view(
          {},
          { guards: guards({ active_seconds: null, measured_seconds: 120 }) },
        ),
      ),
  );
  expect(await screen.findByText(/Core check limits/)).toHaveTextContent(
    "active time unknown, at least 2 of 60 minutes measured",
  );
});

test("a reached limit shows partial results and the extension", async () => {
  panel(vi.fn().mockResolvedValue(atLimit()));
  expect(await screen.findByText(/Partial result/)).toBeVisible();
  expect(screen.getByText("Salt")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Extend core check calls" }),
  ).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "Retry local AI check" }),
  ).toBeDisabled();
  expect(screen.getByText(/Limit reached: calls/)).toBeVisible();
});

test("cancelling the extension sends nothing", async () => {
  const requestFn = vi.fn().mockResolvedValue(atLimit());
  panel(requestFn);
  await userEvent.click(
    await screen.findByRole("button", { name: "Extend core check calls" }),
  );
  expect(screen.getByText(/Adds 100 queue calls/)).toHaveTextContent(
    "core check only",
  );
  expect(screen.getByText(/Confirming also queues/)).toHaveTextContent(
    "sends this source text to the local AI queue",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Keep core check stopped" }),
  );
  expect(requestFn).toHaveBeenCalledTimes(1);
});

const sendExtension = async () => {
  await userEvent.click(
    await screen.findByRole("button", { name: "Extend core check calls" }),
  );
  await userEvent.click(
    screen.getByRole("button", {
      name: "Confirm core check calls extension",
    }),
  );
};

test("a lost extension reply repeats the same request after a reload", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const first = vi
    .fn()
    .mockImplementation((_path: string, method?: string) =>
      method === "POST"
        ? Promise.reject(new Error("offline"))
        : Promise.resolve(atLimit()),
    );
  const shown = panel(first);
  await sendExtension();
  // The poll that follows does not hide what happened.
  await waitFor(() => expect(first.mock.calls.length).toBeGreaterThan(2));
  expect(screen.getByRole("alert")).toHaveTextContent("offline");
  const sent = first.mock.calls.find((call) => call[1] === "POST")![2];
  expect(sent).toMatchObject({
    after: "s1",
    budget: "calls",
    continue: true,
    task: "source-selection",
  });
  shown.unmount();

  const second = vi.fn().mockResolvedValue(atLimit());
  panel(second);
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Confirm core check calls extension",
    }),
  );
  expect(second.mock.calls.find((call) => call[1] === "POST")![2]).toEqual(
    sent,
  );
});

test("sign-out clears the pending extension", async () => {
  sessionStorage.setItem("platform-token", "alice");
  const requestFn = vi
    .fn()
    .mockImplementation((_path: string, method?: string) =>
      method === "POST"
        ? Promise.reject(new Error("offline"))
        : Promise.resolve(atLimit()),
    );
  const shown = panel(requestFn);
  await sendExtension();
  shown.unmount();
  clearPrivateDrafts();

  panel(vi.fn().mockResolvedValue(atLimit()));
  expect(
    await screen.findByRole("button", { name: "Extend core check calls" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Confirm core check extension" }),
  ).toBeNull();
});

test("a late extension reply is dropped", async () => {
  sessionStorage.setItem("platform-token", "alice");
  let reply: (value: unknown) => void = () => undefined;
  const requestFn = vi
    .fn()
    .mockImplementation((_path: string, method?: string) =>
      method === "POST"
        ? new Promise((resolve) => (reply = resolve))
        : Promise.resolve(atLimit()),
    );
  panel(requestFn);
  await sendExtension();
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => reply(view({ state: "pending" })));
  expect(screen.queryByText("Queued to send.")).toBeNull();
});

test("shows conflicting selections side by side", async () => {
  const sides = (agreed: number[], model: number[], baseline: number[]) => ({
    agreed,
    model_only: model,
    baseline_only: baseline,
  });
  panel(
    vi.fn().mockResolvedValue(
      view({
        state: "complete",
        result: { abstained: false, recipes: [] },
        comparison: {
          ingredients: sides([2], [], [3]),
          steps: sides([], [5], []),
        },
        comparison_spans: [
          { locator: 2, text: "Water" },
          { locator: 3, text: "Salt" },
          { locator: 5, text: "Simmer" },
        ],
      }),
    ),
  );
  const table = await screen.findByRole("table", {
    name: "Conflicting selections",
  });
  expect(
    screen.getByRole("columnheader", { name: "Extraction" }),
  ).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Local AI" })).toBeVisible();
  expect(table).toHaveTextContent("Salt (only here)");
  expect(table).toHaveTextContent("Simmer (only here)");
});

test("explains a policy skip", async () => {
  panel(
    vi.fn().mockResolvedValue(view(null, { skip_reason: "confident_draft" })),
  );
  expect(await screen.findByText(/No check was queued/)).toBeVisible();
});

test("warns before turning verification off", async () => {
  panel(vi.fn().mockResolvedValue(view()));
  expect(
    await screen.findByText(/requests already queued stay queued/),
  ).toHaveTextContent("Cancel them first");
});

test("turned off differs from not configured", async () => {
  panel(
    vi
      .fn()
      .mockResolvedValue(
        view({}, { configured: false, verification: "disabled" }),
      ),
  );
  expect(await screen.findByText(/turned off/)).toBeVisible();
  expect(screen.queryByText(/not configured/)).toBeNull();
  expect(
    screen.getByRole("button", { name: "Cancel local AI check" }),
  ).toBeEnabled();
});

test("an unavailable check still allows approval", async () => {
  panel(
    vi
      .fn()
      .mockResolvedValue(
        view({ state: "failed" }, { configured: false, verification: null }),
      ),
  );
  expect(
    await screen.findByText(/review and save this draft without it/),
  ).toBeVisible();
});

test("notes stay apart from steps", async () => {
  const requestFn = vi.fn().mockResolvedValue(
    view(
      { state: "complete", result: { abstained: true, recipes: [] } },
      {
        notes: stage({
          id: "n1",
          state: "complete",
          result: { notes: [{ locator: 9, text: "Keeps two days." }] },
        }),
      },
    ),
  );
  panel(requestFn);
  const notes = await screen.findByRole("region", {
    name: "Supplemental notes",
  });
  expect(notes).toHaveTextContent("Keeps two days.");
  expect(notes).toHaveTextContent("not part of the recipe steps");
});

test("states, reasons and names are text", async () => {
  panel(
    vi.fn().mockResolvedValue(
      view(
        {
          state: "complete",
          stale: true,
          input_changed: true,
          decisions: {
            title: { state: "selected" },
            ingredients: { state: "unknown" },
            steps: { state: "invalid" },
          },
          result: { abstained: false, recipes: [] },
        },
        {
          guards: guards({
            calls: { used: 100, limit: 100 },
            exhausted: ["calls"],
          }),
        },
      ),
    ),
  );
  expect(
    await screen.findByText(
      "Decisions: title found · ingredients unknown · steps invalid",
    ),
  ).toBeVisible();
  expect(screen.getByText(/earlier version/)).toBeVisible();
  expect(screen.getByText(/inputs of this check changed/)).toBeVisible();
  expect(screen.getByText(/Core check limits/)).toHaveTextContent(
    "calls 100 of 100",
  );
  expect(screen.getByText(/requests already queued stay/)).toBeVisible();
  for (const name of [
    "Extend core check calls",
    "Preview source selection regeneration",
  ])
    expect(screen.getByRole("button", { name })).toBeEnabled();
});

test("spent attempts are said before an extension is confirmed", async () => {
  const requestFn = vi.fn().mockResolvedValue(
    view(
      { state: "failed", problem: "invalid_result", detail: "Unusable." },
      {
        guards: guards({
          calls: { used: 100, limit: 100 },
          attempts: { used: 4, limit: 4 },
          exhausted: ["calls"],
        }),
      },
    ),
  );
  panel(requestFn);
  expect(
    await screen.findByText(/4 attempts used\. Retries cannot be extended/),
  ).toBeVisible();
  expect(screen.queryByText(/Extend it to continue/)).toBeNull();
  await userEvent.click(
    screen.getByRole("button", { name: "Extend core check calls" }),
  );
  expect(screen.getByText(/Nothing is sent/)).toHaveTextContent(
    "retries cannot be extended",
  );
  expect(screen.queryByText(/Confirming also queues/)).toBeNull();
});

test("notes can be requested when no core check ran", async () => {
  panel(
    vi.fn().mockResolvedValue(view(null, { skip_reason: "confident_draft" })),
  );
  expect(
    await screen.findByRole("button", { name: "Get supplemental notes" }),
  ).toBeEnabled();
});
