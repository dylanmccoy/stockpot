import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { request, RequestError } from "./api";
import type * as Api from "./api";
import { EvaluationPanel } from "./EvaluationPanel";

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  request: vi.fn(),
}));
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
});

const checks = {
  units: { status: "unscorable", reason: "units_not_compared" },
  dom_location: { status: "missing", reason: "not_reported" },
};

const summary = (run_id: string, state = "complete") => ({
  run_id,
  manifest_id: "p09",
  baseline: "platform_cards",
  state,
  // A "before" run started first.
  started_at: run_id.startsWith("before")
    ? "2026-12-21T09:00:00+00:00"
    : "2026-12-21T10:00:00+00:00",
  finished_at: state === "running" ? null : "2026-12-21T10:00:01+00:00",
});

const listing = (...runs: Array<ReturnType<typeof summary>>) => ({
  manifest_ids: ["p09"],
  baselines: ["library_recipe_scrapers", "platform_cards"],
  runs,
});

const reportCase = (id: string) => ({
  id,
  split: "challenge",
  elapsed_ms: 1.5,
  error: null,
  score: {
    passed: true,
    ingredient_precision: 1,
    ingredient_recall: 1,
    step_precision: 1,
    step_recall: 1,
    group_retention: null,
    denominators: {
      actual_ingredients: 2,
      expected_ingredients: 2,
      actual_steps: 1,
      expected_steps: 1,
      expected_groups: 0,
    },
  },
  checks,
});

const run = (run_id: string, extra: object = {}) => ({
  ...summary(run_id),
  manifest: {
    synthetic: true,
    dataset_version: "p09-synthetic-1",
    manifest_sha256: "b00b",
    inputs: [{ id: "eggs", input_sha256: "e9af" }],
    exclusions: [
      { id: "sealed_pasta", split: "held_out", reason: "held_out_sealed" },
    ],
    versions: { baseline: "recipe-cards/1" },
  },
  report: { code_version: "abc1234", cases: [reportCase("eggs")] },
  error: null,
  ...extra,
});

const metric = (hits: number, total: number) => ({
  hits,
  total,
  value: total ? hits / total : null,
});

const side = (hits: number) => ({
  passed: hits === 2,
  error: null,
  elapsed_ms: 2.5,
  checks,
  ingredient_precision: metric(hits, hits),
  ingredient_recall: metric(hits, 2),
  step_precision: metric(1, 1),
  step_recall: metric(1, 1),
  group_retention: metric(0, 0),
});

const compared = {
  prior_run_id: "before00",
  status: "compared",
  reason: null,
  result: { changed_cases: ["eggs"] },
  cases: [
    {
      id: "eggs",
      split: "challenge",
      changed: true,
      prior: side(2),
      current: side(1),
    },
    {
      id: "soup",
      split: "challenge",
      changed: false,
      prior: side(2),
      current: side(2),
    },
  ],
  splits: { challenge: { prior: side(2), current: side(1) } },
};

/** Serves the list, each run by ID and the given comparison. */
function serve(comparison: object, ...runs: Array<ReturnType<typeof summary>>) {
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === "/evaluation-runs") return listing(...runs);
    const [id, query] = path.replace("/evaluation-runs/", "").split("?");
    return run(id, query ? { comparison } : {});
  });
}

const mount = (onUnauthorized = vi.fn()) =>
  render(<EvaluationPanel onClose={vi.fn()} onUnauthorized={onUnauthorized} />);

async function compare(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  await user.selectOptions(
    await screen.findByLabelText(
      /^Compare with, for platform_cards on p09, after000/,
    ),
    "before00",
  );
  await user.click(
    screen.getByRole("button", {
      name: /^Compare runs for platform_cards on p09, after000/,
    }),
  );
  return screen.findByRole("region", { name: "Comparison" });
}

test("selects a manifest and baseline", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (method === "POST") return { run_id: "new00000" };
    if (path === "/evaluation-runs") return listing();
    return run("new00000");
  });
  mount();

  await user.selectOptions(
    await screen.findByLabelText("Baseline"),
    "platform_cards",
  );
  expect(screen.getByLabelText("Manifest")).toHaveValue("p09");
  await user.click(screen.getByRole("button", { name: "Start run" }));

  expect(
    await screen.findByRole("region", { name: "Opened run" }),
  ).toBeVisible();
  expect(request).toHaveBeenCalledWith("/evaluation-runs", "POST", {
    operation_id: expect.any(String),
    manifest_id: "p09",
    baseline: "platform_cards",
  });
});

test("keeps one key until a reply arrives", async () => {
  const user = userEvent.setup();
  const sent: string[] = [];
  vi.mocked(request).mockImplementation(async (path, method, body) => {
    if (method === "POST") {
      sent.push((body as { operation_id: string }).operation_id);
      if (sent.length === 1) throw new TypeError("Failed to fetch");
      return { run_id: "new00000" };
    }
    return path === "/evaluation-runs" ? listing() : run("new00000");
  });
  mount();

  const start = await screen.findByRole("button", { name: "Start run" });
  await user.click(start);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The run could not be started.",
  );
  await user.click(start);
  await screen.findByRole("region", { name: "Opened run" });
  await user.click(start);

  expect(sent[1]).toBe(sent[0]);
  expect(sent[2]).not.toBe(sent[0]);
});

test("shows why a run failed", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path) =>
    path === "/evaluation-runs"
      ? listing(summary("failed00", "failed"))
      : run("failed00", {
          state: "failed",
          report: null,
          error: {
            code: "timed_out",
            message: "The evaluator passed its time limit and was stopped.",
          },
        }),
  );
  mount();

  await user.click(await screen.findByRole("button", { name: /Open / }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The evaluator passed its time limit and was stopped.",
  );
  expect(screen.getByText("State: Failed")).toBeVisible();
  expect(screen.getByRole("button", { name: /^Compare runs/ })).toBeDisabled();
});

test("labels results as synthetic fixtures", async () => {
  const user = userEvent.setup();
  serve(compared, summary("after000"));
  mount();

  await user.click(await screen.findByRole("button", { name: /Open / }));

  expect(
    await screen.findByText(
      "Synthetic fixture measurement, not household accuracy.",
    ),
  ).toBeVisible();
});

test("shows unscorable units and a missing location", async () => {
  const user = userEvent.setup();
  serve(compared, summary("after000"));
  mount();

  await user.click(await screen.findByRole("button", { name: /Open / }));
  const item = await screen.findByRole("listitem", { name: "Case eggs" });
  await user.click(within(item).getByText("Results for eggs"));

  expect(
    within(item).getByText("Units: Unscorable (units not compared)"),
  ).toBeVisible();
  expect(
    within(item).getByText("DOM location: Missing (not reported)"),
  ).toBeVisible();
});

test("highlights only the changed case", async () => {
  const user = userEvent.setup();
  serve(compared, summary("after000"), summary("before00"));
  mount();

  const view = await compare(user);

  expect(within(view).getByText("1 of 2 cases changed")).toBeVisible();
  const eggs = within(view).getByRole("listitem", {
    name: "Comparison of eggs",
  });
  const soup = within(view).getByRole("listitem", {
    name: "Comparison of soup",
  });
  expect(eggs).toHaveClass("evaluation-changed");
  expect(within(eggs).getByText(/· Changed/)).toBeVisible();
  expect(within(eggs).getByText("Ingredient recall: 2/2 → 1/2")).toBeVisible();
  expect(soup).not.toHaveClass("evaluation-changed");
  expect(within(soup).getByText(/· Unchanged/)).toBeVisible();
});

test("shows an empty denominator as unavailable", async () => {
  const user = userEvent.setup();
  serve(compared, summary("after000"), summary("before00"));
  mount();

  const view = await compare(user);

  const eggs = within(view).getByRole("listitem", {
    name: "Comparison of eggs",
  });
  expect(
    within(eggs).getByText("Group retention: Unavailable → Unavailable"),
  ).toBeVisible();
  const split = within(view).getByRole("listitem", { name: "Split challenge" });
  expect(
    within(split).getByText("Group retention: Unavailable → Unavailable"),
  ).toBeVisible();
  const item = screen.getByRole("listitem", { name: "Case eggs" });
  await user.click(within(item).getByText("Results for eggs"));
  expect(within(item).getByText("Group retention: Unavailable")).toBeVisible();
});

test("shows a mismatch without deltas", async () => {
  const user = userEvent.setup();
  serve(
    {
      prior_run_id: "before00",
      status: "manifest_mismatch",
      reason: "manifest_changed",
      result: null,
      cases: [],
      splits: {},
    },
    summary("after000"),
    summary("before00"),
  );
  mount();

  const view = await compare(user);

  expect(
    within(view).getByText(/Mismatch: these runs used different manifests/),
  ).toBeVisible();
  expect(within(view).queryByText(/cases changed/)).not.toBeInTheDocument();
  expect(within(view).queryByRole("listitem")).not.toBeInTheDocument();
});

test("explains why an action is unavailable", async () => {
  const user = userEvent.setup();
  serve(compared, summary("after000"), summary("busy0000", "running"));
  mount();

  expect(
    await screen.findByRole("button", { name: "Start run" }),
  ).toBeDisabled();
  expect(screen.getByText(/A run is in progress/)).toBeVisible();
  expect(screen.getByText(/^\s*Running ·/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Open .*after000/ }));
  expect(
    await screen.findByText("There is no other complete run to compare with."),
  ).toBeVisible();
  expect(
    screen.getByRole("button", {
      name: /^Compare runs for platform_cards on p09, after000/,
    }),
  ).toBeDisabled();
});

test("drops a late reply after the account changes", async () => {
  const user = userEvent.setup();
  const onUnauthorized = vi.fn();
  let reply: (value: unknown) => void = () => undefined;
  let refuse: (reason: unknown) => void = () => undefined;
  sessionStorage.setItem("platform-token", "alice");
  vi.mocked(request).mockImplementation((path) =>
    path === "/evaluation-runs"
      ? Promise.resolve(listing(summary("after000"), summary("before00")))
      : new Promise((resolve, reject) => {
          reply = resolve;
          refuse = reject;
        }),
  );
  mount(onUnauthorized);

  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => reply(run("after000")));
  expect(screen.queryByRole("region", { name: "Opened run" })).toBeNull();

  await user.click(screen.getByRole("button", { name: /Open .*before00/ }));
  await act(async () => refuse(new RequestError("Sign in required", 401)));
  expect(onUnauthorized).not.toHaveBeenCalled();
});

test("shows only the reply to the latest run opened", async () => {
  const user = userEvent.setup();
  const replies: Record<string, (value: unknown) => void> = {};
  vi.mocked(request).mockImplementation((path) =>
    path === "/evaluation-runs"
      ? Promise.resolve(listing(summary("after000"), summary("before00")))
      : new Promise((resolve) => {
          replies[path.replace("/evaluation-runs/", "")] = resolve;
        }),
  );
  mount();

  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  await user.click(screen.getByRole("button", { name: /Open .*before00/ }));
  await act(async () => replies.before00(run("before00")));
  await act(async () => replies.after000(run("after000")));

  expect(
    within(screen.getByRole("region", { name: "Opened run" })).getByRole(
      "heading",
      { level: 3 },
    ),
  ).toHaveTextContent("before00");
});

test("reports a failed refresh apart from a saved run", async () => {
  const user = userEvent.setup();
  let loads = 0;
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (method === "POST") return { run_id: "new00000" };
    if (path !== "/evaluation-runs") return run("new00000");
    if (++loads === 2) throw new TypeError("Failed to fetch");
    return listing();
  });
  mount();

  await user.click(await screen.findByRole("button", { name: "Start run" }));

  expect(
    await screen.findByRole("region", { name: "Opened run" }),
  ).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The saved runs could not be loaded.",
  );
  await user.click(screen.getByRole("button", { name: "Refresh runs" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("offers only runs that started earlier", async () => {
  const user = userEvent.setup();
  serve(compared, summary("after000"), summary("before00"));
  mount();

  await user.click(
    await screen.findByRole("button", { name: /Open .*before00/ }),
  );

  expect(
    await screen.findByText(/No complete run started before this one/),
  ).toBeVisible();
  expect(
    screen.queryByRole("option", { name: /after000/ }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Compare runs/ })).toBeDisabled();
});

test("clears the load error after a successful retry", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  vi.mocked(request).mockResolvedValue(listing());
  mount();

  await user.click(
    await screen.findByRole("button", { name: "Retry loading runs" }),
  );

  expect(await screen.findByText("No runs saved.")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("refreshes the opened run with the list", async () => {
  const user = userEvent.setup();
  let state = "running";
  vi.mocked(request).mockImplementation(async (path) =>
    path === "/evaluation-runs"
      ? listing(summary("after000", state))
      : run("after000", { state }),
  );
  mount();

  await user.click(await screen.findByRole("button", { name: /Open / }));
  expect(await screen.findByText("State: Running")).toBeVisible();
  state = "complete";
  await user.click(screen.getByRole("button", { name: "Refresh runs" }));

  expect(await screen.findByText("State: Complete")).toBeVisible();
});

test("ignores an older list that arrives late", async () => {
  const user = userEvent.setup();
  const replies: Array<(value: unknown) => void> = [];
  vi.mocked(request).mockImplementation(
    () => new Promise((resolve) => replies.push(resolve)),
  );
  mount();
  await act(async () => replies[0](listing()));

  await user.click(screen.getByRole("button", { name: "Refresh runs" }));
  await user.click(screen.getByRole("button", { name: "Refresh runs" }));
  await act(async () => replies[2](listing(summary("after000"))));
  await act(async () => replies[1](listing(summary("busy0000", "running"))));

  expect(screen.getByRole("button", { name: /Open .*after000/ })).toBeVisible();
  expect(screen.getByRole("button", { name: "Start run" })).toBeEnabled();
});

test("keeps a pending open when the list is refreshed", async () => {
  const user = userEvent.setup();
  const replies: Array<{ path: string; resolve: (value: unknown) => void }> =
    [];
  vi.mocked(request).mockImplementation((path) =>
    path === "/evaluation-runs"
      ? Promise.resolve(listing(summary("after000"), summary("before00")))
      : new Promise((resolve) => replies.push({ path, resolve })),
  );
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  await act(async () => replies[0].resolve(run("after000")));

  await user.click(screen.getByRole("button", { name: /Open .*before00/ }));
  await user.click(screen.getByRole("button", { name: "Refresh runs" }));
  await act(async () => {
    for (const { path, resolve } of replies.slice(1))
      resolve(run(path.replace("/evaluation-runs/", "")));
  });

  expect(
    within(screen.getByRole("region", { name: "Opened run" })).getByRole(
      "heading",
      { level: 3 },
    ),
  ).toHaveTextContent("before00");
});
