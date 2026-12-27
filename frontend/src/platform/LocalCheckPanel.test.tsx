import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { clearPrivateDrafts } from "./draftStorage";
import type { Job } from "./api";
import {
  inTurn,
  job,
  lost,
  refuse,
  renderPanel,
  sent,
  serve,
} from "./fakeServer";
import { LocalCheckPanel } from "./LocalCheckPanel";
import type { Mode } from "./mode";

const LOAD = "GET /imports/imp/check";
const CHECK = "POST /imports/imp/check";
const CANCEL = "POST /imports/imp/check/cancel";

afterEach(() => {
  vi.useRealTimers();
});

const stage = (over: Partial<Job> & Record<string, unknown> = {}) => ({
  ...job(over.state ?? "submitted", { job_id: "s1" }),
  provider_status: "queued",
  result: null,
  stale: false,
  ...over,
});
const view = (
  over: (Partial<Job> & Record<string, unknown>) | null = {},
  extra = {},
) => ({
  configured: true,
  worker: { alive: true },
  check: over === null ? null : stage(over),
  ...extra,
});

/** `loads` answers the panel's own reads. Actions are listed apart. */
function panel(
  loads: unknown,
  actions: Record<string, unknown> = {},
  importState = "review",
  mode?: Mode,
) {
  const calls = serve({ [LOAD]: loads, ...actions });
  const element = (draftId: string) => (
    <LocalCheckPanel
      importId="imp"
      draftId={draftId}
      importState={importState}
    />
  );
  const view = renderPanel(element("r1"), undefined, mode);
  return { ...view, calls, move: (to: string) => view.rerender(element(to)) };
}

test("says when local AI is not configured and offers no action", async () => {
  panel(view(null, { configured: false }));
  expect(await screen.findByText(/not configured/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

test("discloses what is sent and cancels a queued check by keyboard", async () => {
  const cancelled = view({ state: "cancelled", problem: "remote_unconfirmed" });
  const { calls } = panel(inTurn(view(), cancelled), { [CANCEL]: cancelled });
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Waiting in the local queue",
  );
  expect(screen.getByText(/source text/)).toHaveTextContent("local AI queue");
  screen.getByRole("button", { name: "Cancel local AI check" }).focus();
  await userEvent.keyboard("{Enter}");
  // The server refuses any other field.
  expect(sent(calls, CANCEL)[0].body).toEqual({ job_id: "s1" });
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Cancelled. The queue may still run it.",
  );
});

test("an uncertain submission warns and retries against what was seen", async () => {
  const queued = view({ job_id: "s2", state: "queued" });
  const { calls } = panel(
    inTurn(
      view({ state: "needs_attention", problem: "uncertain_submission" }),
      queued,
    ),
    { [CHECK]: queued },
  );
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Retrying may run it twice",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Retry local AI check" }),
  );
  expect(sent(calls, CHECK)[0].body).toEqual({
    operation_id: expect.any(String),
    job_id: "s1",
  });
  expect(await screen.findByRole("status")).toHaveTextContent("Queued to send");
});

test("shows a late comparison as a suggestion for an earlier version", async () => {
  const line = (locator: number, text: string) => ({ locator, text });
  panel(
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
  );
  expect(await screen.findByText(/Your draft is unchanged/)).toBeVisible();
  expect(screen.getByText(/earlier version/)).toBeVisible();
  expect(screen.getByText("Salt")).toBeVisible();
  expect(screen.getByText("Simmer")).toBeVisible();
});

test("keeps checking while work is owed and stops when finished", async () => {
  vi.useFakeTimers();
  const { calls } = panel(
    inTurn(
      view(),
      view({ state: "complete", result: { abstained: true, recipes: [] } }),
    ),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByRole("status")).toHaveTextContent("No recipe selected");
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(calls).toHaveLength(2);
});

test("says when the worker is not running and recovers from a failed load", async () => {
  vi.useFakeTimers();
  panel(inTurn(lost, view({ state: "queued" }, { worker: { alive: false } })));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The server gave no answer.",
  );
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText(/worker is not running/)).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each([401, 404])("stops checking after a %i", async (status) => {
  vi.useFakeTimers();
  const { calls } = panel(refuse(status, "Not found"));
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(calls).toHaveLength(1);
});

test("a rejected import offers no new check", async () => {
  panel(view(null), {}, "rejected");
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
  panel(view({}, { guards: guards() }));
  expect(await screen.findByText(/Core check limits/)).toHaveTextContent(
    "active time 7 of 60 minutes",
  );
});

test("unknown active time is said, with the measured part", async () => {
  panel(
    view(
      {},
      { guards: guards({ active_seconds: null, measured_seconds: 120 }) },
    ),
  );
  expect(await screen.findByText(/Core check limits/)).toHaveTextContent(
    "active time unknown, at least 2 of 60 minutes measured",
  );
});

test("a reached limit shows partial results and the extension", async () => {
  panel(atLimit());
  expect(await screen.findByText(/Partial result/)).toBeVisible();
  expect(screen.getByText("Salt")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Extend core check calls" }),
  ).toBeEnabled();
  const retry = screen.getByRole("button", { name: "Retry local AI check" });
  expect(retry).toHaveAttribute("aria-disabled", "true");
  expect(retry).toHaveAccessibleDescription(/Limit reached: calls/);
  expect(screen.getByText(/Limit reached: calls/)).toBeVisible();
});

test("a reached limit in chef mode", async () => {
  panel(atLimit(), {}, undefined, "chef");
  expect(
    await screen.findByText(/^The local AI can do no more for this import/),
  ).toHaveTextContent("You can check and save this draft without it.");
  // What it found before still helps.
  expect(screen.getByText("Salt")).toBeVisible();
  expect(
    screen.getByRole("region", { name: "Local AI check" }),
  ).not.toHaveTextContent(/limit|\d|calls|extend/i);
  expect(screen.queryByRole("button", { name: /Extend/ })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Retry local AI check" }),
  ).toHaveAttribute("aria-disabled", "true");
});

test("a limit that the last check reached in chef mode", async () => {
  panel(
    view(
      { state: "complete" },
      {
        guards: guards({
          calls: { used: 100, limit: 100 },
          exhausted: ["calls"],
        }),
      },
    ),
    {},
    undefined,
    "chef",
  );
  expect(
    await screen.findByText(/^The local AI can do no more for this import/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Regenerate/ })).toBeNull();
});

test("cancelling the extension sends nothing", async () => {
  const { calls } = panel(atLimit());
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
  expect(calls).toHaveLength(1);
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
  const shown = panel(atLimit(), { [CHECK]: lost });
  await sendExtension();
  // The poll that follows does not hide what happened.
  await waitFor(() =>
    expect(sent(shown.calls, LOAD).length).toBeGreaterThan(1),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The server gave no answer.",
  );
  const [asked] = sent(shown.calls, CHECK);
  expect(asked.body).toMatchObject({
    job_id: "s1",
    budget: "calls",
    continue: true,
    task: "source-selection",
  });
  shown.unmount();

  const { calls } = panel(atLimit(), { [CHECK]: atLimit() });
  await userEvent.click(
    await screen.findByRole("button", {
      name: "Confirm core check calls extension",
    }),
  );
  expect(sent(calls, CHECK)[0].body).toEqual(asked.body);
});

test("sign-out clears the pending extension", async () => {
  const shown = panel(atLimit(), { [CHECK]: lost });
  await sendExtension();
  shown.unmount();
  clearPrivateDrafts();

  panel(atLimit());
  expect(
    await screen.findByRole("button", { name: "Extend core check calls" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Confirm core check extension" }),
  ).toBeNull();
});

test("a late extension reply is dropped", async () => {
  let reply: (value: unknown) => void = () => undefined;
  panel(atLimit(), {
    [CHECK]: () => new Promise((resolve) => (reply = resolve)),
  });
  await sendExtension();
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => reply(view({ state: "queued" })));
  expect(screen.queryByText("Queued to send.")).toBeNull();
});

test("shows conflicting selections side by side", async () => {
  const sides = (agreed: number[], model: number[], baseline: number[]) => ({
    agreed,
    model_only: model,
    baseline_only: baseline,
  });
  panel(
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
  panel(view(null, { skip_reason: "confident_draft" }));
  expect(await screen.findByText(/No check was queued/)).toBeVisible();
});

test("warns before turning verification off", async () => {
  panel(view());
  expect(
    await screen.findByText(/requests already queued stay queued/),
  ).toHaveTextContent("Cancel them first");
});

test("turned off differs from not configured", async () => {
  panel(view({}, { configured: false, verification: "disabled" }));
  expect(await screen.findByText(/turned off/)).toBeVisible();
  expect(screen.queryByText(/not configured/)).toBeNull();
  expect(
    screen.getByRole("button", { name: "Cancel local AI check" }),
  ).toBeEnabled();
});

test("an unavailable check still allows approval", async () => {
  panel(view({ state: "failed" }, { configured: false, verification: null }));
  expect(
    await screen.findByText(/review and save this draft without it/),
  ).toBeVisible();
});

test("notes stay apart from steps", async () => {
  panel(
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
  const notes = await screen.findByRole("region", {
    name: "Supplemental notes",
  });
  expect(notes).toHaveTextContent("Keeps two days.");
  expect(notes).toHaveTextContent("not part of the recipe steps");
});

test("states, reasons and names are text", async () => {
  panel(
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
  panel(
    view(
      { state: "failed", problem: "invalid_result", reason: "Unusable." },
      {
        guards: guards({
          calls: { used: 100, limit: 100 },
          attempts: { used: 4, limit: 4 },
          exhausted: ["calls"],
        }),
      },
    ),
  );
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
  panel(view(null, { skip_reason: "confident_draft" }));
  expect(
    await screen.findByRole("button", { name: "Get supplemental notes" }),
  ).toBeEnabled();
});

test("an unanswered request repeats its key and a refused one does not", async () => {
  const { calls } = panel(view(null), {
    [CHECK]: inTurn(
      lost,
      refuse(409, {
        code: "import_task_changed",
        message: "The check changed.",
      }),
      refuse(409),
    ),
  });
  const start = await screen.findByRole("button", {
    name: "Run local AI check",
  });
  for (let count = 1; count <= 3; count++) {
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(sent(calls, CHECK)).toHaveLength(count));
  }
  const [lostKey, retryKey, newKey] = sent(calls, CHECK).map(
    (call) => call.body.operation_id,
  );
  expect(retryKey).toBe(lostKey);
  expect(newKey).not.toBe(lostKey);
});

test("a reply for an earlier version of the review is not shown", async () => {
  let reply: (value: unknown) => void = () => undefined;
  const { move } = panel(view(null), {
    [CHECK]: () => new Promise((resolve) => (reply = resolve)),
  });
  await userEvent.click(
    await screen.findByRole("button", { name: "Run local AI check" }),
  );
  move("r2");
  await act(async () =>
    reply(
      refuse(409, {
        code: "import_task_changed",
        message: "The review changed.",
      }),
    ),
  );
  expect(screen.queryByText("The review changed.")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Run local AI check" }),
  ).toBeEnabled();
});

test("an ended session signs out", async () => {
  const { signOut } = panel(refuse(401, "Sign in again"));
  await waitFor(() => expect(signOut).toHaveBeenCalled());
});
