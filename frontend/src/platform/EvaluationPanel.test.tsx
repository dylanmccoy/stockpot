import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { EvaluationPanel } from "./EvaluationPanel";
import { RequestError } from "./api";
import {
  inTurn,
  job,
  refuse,
  renderPanel,
  scripted,
  sent,
  serve as serveRoutes,
} from "./fakeServer";
import { renderEvaluations } from "./renderEvaluations";

const noNamespaces = { namespaces: [], namespaces_truncated: false };
const request = scripted({ "/evaluation-namespaces": noNamespaces });

const checks = {
  units: { status: "unscorable", reason: "units_not_compared" },
  dom_location: { status: "missing", reason: "not_reported" },
};

const summary = (run_id: string, state = "complete") => ({
  run_id,
  kind: "offline",
  manifest_id: "p09",
  baseline: "platform_cards",
  state,
  // A "before" run started first.
  started_at: run_id.startsWith("before")
    ? "2026-12-21T09:00:00+00:00"
    : "2026-12-21T10:00:00+00:00",
  finished_at: state === "running" ? null : "2026-12-21T10:00:01+00:00",
});

const workflows = [
  ["constrained-selection", "Constrained selection"],
  ["structured-generation", "Validated generation"],
  ["hybrid-verification", "Hybrid verification"],
].map(([id, label]) => ({
  id,
  label,
  available: true,
  reason: null as string | null,
}));
const refusals = [
  {
    code: "not_exact",
    message: "This run did not ask for one exact model.",
  },
  {
    code: "identity_missing",
    message: "At least one request reported no model revision or file hash.",
  },
];

const listing = (...runs: Array<ReturnType<typeof summary>>) => ({
  manifest_ids: ["p09"],
  baselines: ["library_recipe_scrapers", "platform_cards"],
  runs,
  runs_truncated: false,
  workflows,
  model_policies: [
    { id: "default", available: true, reasons: [] },
    { id: "auto", available: true, reasons: [] },
    { id: "exact", available: true, reasons: [] },
  ],
  eligible_cases: { p09: 5 } as Record<string, number | null>,
  configured: true,
  worker: { alive: true },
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
  request.mockImplementation(async (path) => {
    if (path === "/evaluation-runs") return listing(...runs);
    const [id, query] = path.replace("/evaluation-runs/", "").split("?");
    return run(id, query ? { comparison } : {});
  });
}

const mount = () => renderPanel(<EvaluationPanel onClose={vi.fn()} />);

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
  request.mockImplementation(async (path, method) => {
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
  request.mockImplementation(async (path, method, body) => {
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
  request.mockImplementation(async (path) =>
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
  expect(within(eggs).getByText("≠")).toBeVisible();
  expect(within(eggs).getByText(/· Changed/)).toBeVisible();
  expect(within(eggs).getByText("Ingredient recall: 2/2 → 1/2")).toBeVisible();
  expect(within(soup).queryByText("≠")).toBeNull();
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
  let reply: (value: unknown) => void = () => undefined;
  let deny: (reason: unknown) => void = () => undefined;
  request.mockImplementation((path) =>
    path === "/evaluation-runs"
      ? Promise.resolve(listing(summary("after000"), summary("before00")))
      : new Promise((resolve, reject) => {
          reply = resolve;
          deny = reject;
        }),
  );
  const { signOut } = mount();

  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => reply(run("after000")));
  expect(screen.queryByRole("region", { name: "Opened run" })).toBeNull();

  sessionStorage.setItem("platform-token", "alice");
  await user.click(screen.getByRole("button", { name: /Open .*before00/ }));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => deny(new RequestError("Sign in required", 401)));
  expect(signOut).not.toHaveBeenCalled();
});

test("shows only the reply to the latest run opened", async () => {
  const user = userEvent.setup();
  const replies: Record<string, (value: unknown) => void> = {};
  request.mockImplementation((path) =>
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
  request.mockImplementation(async (path, method) => {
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

test("says when older runs are left out", async () => {
  request.mockResolvedValue({
    ...listing(summary("after000")),
    runs_truncated: true,
  });
  mount();

  expect(await screen.findByText("Showing the latest 1 runs.")).toBeVisible();
});

test("clears the load error after a successful retry", async () => {
  const user = userEvent.setup();
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  request.mockResolvedValue(listing());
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
  request.mockImplementation(async (path) =>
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
  request.mockImplementation(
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
  request.mockImplementation((path) =>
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

// Live runs on the local queue.

const spread = (median: number | null, p95: number | null, known: number) => ({
  known,
  unknown: 6 - known,
  median,
  p95,
});

const identity = (models: string[] = []) => ({
  requested: { model_policy: "default", priority: 0 },
  reported_models: models,
  executed_model: null,
  model_revision: null,
  sha256: null,
  exact: { supported: false, reasons: refusals },
});

const savedRow = {
  qualification_id: "q1000000",
  variable: "model",
  verdict: "insufficient_evidence",
  created_at: "2026-12-23T10:00:00+00:00",
  baseline_run_ids: ["live0000"],
  candidate_run_ids: ["live0001"],
};
const emptySet = (run_id: string) => ({
  model: null,
  runtime_builds: [],
  runs: [
    {
      run_id,
      state: "complete",
      requested_model: null,
      verified: false,
      reasons: [],
    },
  ],
  measurements: {
    independent_pass_count: 0,
    independent_answer_count: 0,
    saved_answer_count: 0,
    call_count: 0,
    failures: { rejected: 0, no_answer: 0, not_sent: 0 },
    active: spread(null, null, 0),
    queue: spread(null, null, 0),
    correction_effort: null,
  },
});
const emptyReport = {
  verdict: "insufficient_evidence",
  rules: "r/1",
  dataset: null,
  workflow: null,
  versions: null,
  baseline: emptySet("live0000"),
  candidate: emptySet("live0001"),
  failed_prerequisites: [],
  blockers: [],
  drops: [],
  findings: [],
  cautions: [],
  not_measured: [],
  not_sent: [],
  cases: [],
  splits: null,
};

const attempt = (case_id: string, repetition: number, extra: object = {}) => ({
  id: `${case_id}-${repetition}`,
  case_id,
  repetition,
  state: "complete",
  outcome: "answered",
  raw: "{}",
  output: {},
  review: null,
  score: { passed: true, ingredient_recall: 1, step_recall: 1 },
  error: null,
  cached_from: null,
  job: { ...job("complete"), remote_id: "job-1", calls: 1 },
  active_seconds: 12,
  queue_seconds: 300,
  ...extra,
});

const queuedCase = (id: string, consistency = "same") => ({
  id,
  split: "challenge",
  versions: { workflow: "constrained-selection/1" },
  messages: [{ role: "system", content: "You locate recipes" }],
  blocked: null,
  independent: 2,
  consistency,
});

const queued = (extra: object = {}) => ({
  settings: {
    workflow: "constrained-selection",
    repetitions: 2,
    uncached: true,
    model_policy: "default",
  },
  progress: {
    total: 2,
    pending: 0,
    active: 0,
    complete: 2,
    failed: 0,
    cancelled: 0,
  },
  attention: null,
  cases: [queuedCase("eggs")],
  attempts: [attempt("eggs", 1), attempt("eggs", 2)],
  measurements: {
    independent: 2,
    calls: 3,
    failures: 1,
    active: spread(35, 60, 6),
    queue: spread(3500, 6000, 6),
  },
  identity: identity(),
  ...extra,
});

const liveSummary = (run_id: string, state = "complete") => ({
  ...summary(run_id, state),
  kind: "queued",
  baseline: "constrained-selection",
});

const liveRun = (run_id: string, state = "complete", extra: object = {}) =>
  run(run_id, {
    ...liveSummary(run_id, state),
    report: null,
    queued: queued(extra),
  });

/** Serves a list with one live run, which the test can change between reads. */
function serveLive(state = "complete", extra: object = {}, base: object = {}) {
  const served = { run: liveRun("live0000", state, extra) };
  request.mockImplementation(async (path, method) => {
    if (method === "POST") return { run_id: "live0000" };
    if (path === "/evaluation-runs")
      return { ...listing(liveSummary("live0000", state)), ...base };
    return served.run;
  });
  return served;
}

const posts = () =>
  request.mock.calls.filter(([, method]) => method === "POST");

async function openLive(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", {
      name: /Open Constrained selection on p09, live0000/,
    }),
  );
  return screen.findByRole("region", { name: "Opened run" });
}

test("says what a live run sends", async () => {
  const user = userEvent.setup();
  serveLive();
  mount();

  expect(
    await screen.findByText(
      "Sends up to 5 requests with synthetic fixture pages to the local queue. Nothing leaves this machine.",
    ),
  ).toBeInTheDocument();
  const passes = screen.getByLabelText("Passes for the live run (1 to 10)");
  await user.clear(passes);
  await user.type(passes, "10");
  expect(screen.getByText(/Sends up to 50 requests/)).toBeInTheDocument();

  await user.clear(passes);
  await user.type(passes, "11");
  expect(screen.getByText("Choose 1 to 10 passes.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start live run" })).toBeDisabled();
});

test("only the live button starts a live run", async () => {
  const user = userEvent.setup();
  serveLive();
  mount();

  await user.selectOptions(
    await screen.findByLabelText("Workflow for the live run"),
    "hybrid-verification",
  );
  await openLive(user);
  await user.click(screen.getByRole("button", { name: "Refresh runs" }));
  expect(posts()).toEqual([]);

  await user.click(screen.getByRole("button", { name: "Start live run" }));
  expect(posts()).toEqual([
    [
      "/evaluation-runs/live",
      "POST",
      {
        operation_id: expect.any(String),
        manifest_id: "p09",
        workflow: "hybrid-verification",
        repetitions: 1,
        uncached: true,
        model_policy: "default",
      },
    ],
  ]);
});

test("asks for a model name in exact mode", async () => {
  const user = userEvent.setup();
  serveLive();
  mount();
  const name = "Model name, as the queue lists it";
  const policy = await screen.findByLabelText("Model policy for the live run");
  expect(screen.queryByLabelText(name)).toBeNull();
  await user.selectOptions(policy, "exact");
  const start = screen.getByRole("button", { name: "Start live run" });
  expect(start).toBeDisabled();
  expect(screen.getByText("Write the name of the exact model.")).toBeVisible();
  expect(
    screen.getByText("The queue waits until it can load this model."),
  ).toBeVisible();

  await user.type(screen.getByLabelText(name), " model-a ");
  await user.click(start);
  expect(posts()[0][2]).toMatchObject({
    model_policy: "exact",
    model: "model-a",
  });

  // A name typed earlier is not sent with another policy.
  await user.selectOptions(policy, "auto");
  await user.click(start);
  expect(posts()[1][2]).toMatchObject({ model_policy: "auto" });
  expect(posts()[1][2]).not.toHaveProperty("model");
});

test("names the model of a verified run as the queue's own report", async () => {
  const user = userEvent.setup();
  serveLive("complete", {
    identity: {
      requested: { model_policy: "exact", model: "model-a", priority: 0 },
      reported_models: ["model-a"],
      executed_model: "model-a",
      model_revision: "model-a:1",
      sha256: "a".repeat(64),
      exact: { supported: true, reasons: [] },
    },
  });
  mount();
  const opened = await openLive(user);
  for (const line of [
    "Requested: one exact model, model-a",
    "Ran: model-a, file aaaaaaaaaaaa, as the queue reported.",
    "Exact verdict: supported.",
  ])
    expect(within(opened).getByText(line)).toBeVisible();
});

test("an exact run has no verdict on its model before it ends", async () => {
  const user = userEvent.setup();
  const identity = {
    requested: { model_policy: "exact", model: "model-a", priority: 0 },
    reported_models: ["model-a"],
    executed_model: null,
    model_revision: null,
    sha256: null,
    exact: {
      supported: false,
      reasons: [
        {
          code: "identity_missing",
          message: "At least one request reported no file hash.",
        },
      ],
    },
  };
  serveLive("running", { identity });
  mount();
  const opened = await openLive(user);
  expect(
    within(opened).getByText("Exact verdict: not known until the run ends."),
  ).toBeVisible();
  expect(within(opened).queryByText(/reported no file hash/)).toBeNull();
});

test("opens a run from the comparison and moves to it", async () => {
  const user = userEvent.setup();
  const served = serveLive();
  const answer = request.getMockImplementation()!;
  request.mockImplementation(async (path, method, body) =>
    path === "/evaluation-qualifications"
      ? { qualifications: [{ ...savedRow }], qualifications_truncated: false }
      : path === "/evaluation-qualifications/q1000000"
        ? {
            ...savedRow,
            created_by: "alice",
            rationale: null,
            saved: { verdict: "insufficient_evidence", rules: "r/1" },
            report: emptyReport,
          }
        : answer(path, method, body),
  );
  mount();
  await user.click(
    await screen.findByRole("button", { name: "Compare two models" }),
  );
  await user.click(
    await screen.findByRole("button", { name: /^Open qualification/ }),
  );
  await user.click(
    await screen.findByRole("button", { name: /^Open baseline run live0000/ }),
  );
  expect(served.run.run_id).toBe("live0000");
  await waitFor(() =>
    expect(
      within(screen.getByRole("region", { name: "Opened run" })).getByRole(
        "heading",
        { level: 3 },
      ),
    ).toHaveFocus(),
  );
  // The comparison stays open beside the run.
  expect(
    screen.getByRole("region", { name: "Saved qualification" }),
  ).toBeVisible();
});

test("says why no live workflow is available", async () => {
  serveLive(
    "complete",
    {},
    {
      workflows: workflows.map((w) => ({
        ...w,
        available: false,
        reason: "Local AI is not configured",
      })),
    },
  );
  mount();

  expect(
    await screen.findByText("Local AI is not configured"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("option", { name: "Validated generation (unavailable)" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Start live run" })).toBeDisabled();
});

test("shows requested and unknown execution apart", async () => {
  const user = userEvent.setup();
  serveLive("complete", { identity: identity(["Qwen"]) });
  mount();
  const opened = await openLive(user);

  expect(within(opened).getByText("Requested: default model")).toBeVisible();
  expect(
    within(opened).getByText(
      "Ran: unknown. The queue reported Qwen, which is not verified.",
    ),
  ).toBeVisible();
});

test("separates active time, queue delay and calls", async () => {
  const user = userEvent.setup();
  serveLive();
  mount();
  const opened = await openLive(user);

  for (const line of [
    "Independent answers: 2",
    "Provider calls: 3",
    "Failed attempts: 1",
    "Active time: median 35 s, p95 60 s (6 known, 0 unknown)",
    "Queue delay: median 3500 s, p95 6000 s (6 known, 0 unknown)",
  ])
    expect(within(opened).getByText(line)).toBeVisible();
});

test("writes unknown time in words", async () => {
  const user = userEvent.setup();
  serveLive("complete", {
    measurements: {
      independent: 0,
      calls: 0,
      failures: 0,
      active: spread(null, null, 0),
      queue: spread(null, null, 0),
    },
  });
  mount();
  const opened = await openLive(user);

  expect(
    within(opened).getByText("Active time: Unknown (0 known, 6 unknown)"),
  ).toBeVisible();
});

test("labels a saved answer and shows why a case failed", async () => {
  const user = userEvent.setup();
  serveLive("complete", {
    attempts: [
      attempt("eggs", 1, {
        state: "failed",
        error: {
          code: "unknown_job",
          message: "The local queue has no record of this job.",
        },
      }),
      attempt("eggs", 2, {
        cached_from: { run_id: "ab12cd3456", attempt_id: "a" },
        job: null,
      }),
    ],
  });
  mount();
  const eggs = within(await openLive(user)).getByRole("listitem", {
    name: "Case eggs",
  });

  expect(eggs).toHaveTextContent(
    "Pass 1: Failed: The local queue has no record of this job.",
  );
  expect(eggs).toHaveTextContent(
    "Pass 2: Passed. Saved answer from run ab12cd34, not an independent repeat",
  );
});

test("highlights the case that changed between passes", async () => {
  const user = userEvent.setup();
  serveLive("complete", {
    cases: [queuedCase("eggs", "changed"), queuedCase("soup")],
  });
  mount();
  const opened = await openLive(user);

  const eggs = within(opened).getByRole("listitem", { name: "Case eggs" });
  expect(eggs).toHaveTextContent("Changed between passes");
  expect(within(eggs).getByText("≠")).toBeVisible();
  const soup = within(opened).getByRole("listitem", { name: "Case soup" });
  expect(soup).toHaveTextContent("Same in every pass");
  expect(within(soup).queryByText("≠")).toBeNull();
});

const uncertain = {
  progress: {
    total: 2,
    pending: 1,
    active: 1,
    complete: 0,
    failed: 0,
    cancelled: 0,
  },
  attention: {
    attempt_id: "eggs-1",
    case_id: "eggs",
    repetition: 1,
    message: "The queue may already hold this request.",
  },
  attempts: [attempt("eggs", 1, { state: "active", score: null, raw: null })],
};

test("resolves an uncertain request with a key kept until it is answered", async () => {
  const user = userEvent.setup();
  serveLive("running", uncertain);
  mount();
  await openLive(user);
  const name = "Send again for eggs, pass 1";
  request.mockImplementationOnce(async () => {
    throw new TypeError("network down");
  });

  await user.click(screen.getByRole("button", { name }));
  expect(
    await screen.findByText("The request could not be resolved. network down"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name }));
  await user.click(
    screen.getByRole("button", { name: "Mark as failed for eggs, pass 1" }),
  );

  const [lost, again, failed] = posts().map(
    ([path, , body]) => [path, body] as const,
  );
  expect(lost).toEqual(again);
  expect(lost).toEqual([
    "/evaluation-runs/live0000/attempts/eggs-1/resubmit",
    { operation_id: expect.any(String) },
  ]);
  expect(failed[0]).toBe("/evaluation-runs/live0000/attempts/eggs-1/fail");
});

test("names each control by run and case", async () => {
  const user = userEvent.setup();
  serveLive("running", uncertain);
  mount();
  await openLive(user);

  for (const name of [
    "Start live run",
    "Cancel run Constrained selection on p09, live0000",
    "Send again for eggs, pass 1",
    "Mark as failed for eggs, pass 1",
  ])
    expect(screen.getByRole("button", { name })).toBeEnabled();
});

test("cancels and says what the queue did", async () => {
  const user = userEvent.setup();
  const served = serveLive("running");
  mount();
  await openLive(user);
  const cancelled = (
    problem: string | null,
    state: "cancelled" | "submitted" = "cancelled",
  ) =>
    liveRun("live0000", "cancelled", {
      attempts: [
        attempt("eggs", 1, {
          state: "cancelled",
          job: {
            ...job(state, { problem, cancelling: state === "submitted" }),
            remote_id: "job-1",
            calls: 1,
          },
        }),
      ],
    });
  served.run = cancelled(null, "submitted");

  await user.click(
    screen.getByRole("button", {
      name: "Cancel run Constrained selection on p09, live0000",
    }),
  );

  expect(
    await screen.findByText("Cancelled. Asking the queue to stop."),
  ).toBeInTheDocument();
  expect(posts()[0][0]).toBe("/evaluation-runs/live0000/cancel");
  expect(
    screen.getByRole("heading", {
      name: "Constrained selection on p09, live0000",
    }),
  ).toHaveFocus();

  for (const [problem, words] of [
    ["remote_cancelled", "Cancelled. The queue confirmed it."],
    ["remote_unconfirmed", "Cancelled, but the queue may still run it."],
  ]) {
    served.run = cancelled(problem);
    await user.click(screen.getByRole("button", { name: "Refresh runs" }));
    expect(await screen.findByText(words)).toBeInTheDocument();
  }
});

test("says the worker is not running", async () => {
  const user = userEvent.setup();
  serveLive(
    "pending",
    {
      progress: {
        total: 2,
        pending: 2,
        active: 0,
        complete: 0,
        failed: 0,
        cancelled: 0,
      },
    },
    { worker: { alive: false } },
  );
  mount();
  const opened = await openLive(user);

  expect(within(opened).getByText("State: Waiting to start")).toBeVisible();
  expect(within(opened).getByText("0 of 2 done")).toBeVisible();
  expect(within(opened).getByText("The worker is not running.")).toBeVisible();
});

test("polls a running run until it ends", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const served = serveLive("running");
  mount();
  const opened = await openLive(user);
  served.run = liveRun("live0000");

  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(within(opened).getByText("State: Complete")).toBeVisible();
  const reads = request.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(request.mock.calls.length).toBe(reads);
  vi.useRealTimers();
});

test("the saved list follows a waiting run that starts", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let state = "pending";
  request.mockImplementation(async (path) =>
    path === "/evaluation-runs"
      ? listing(liveSummary("live0000", state))
      : liveRun("live0000", state),
  );
  mount();
  await openLive(user);
  state = "running";

  await act(() => vi.advanceTimersByTimeAsync(3000));

  const saved = screen.getByRole("button", { name: /Open .*live0000/ });
  expect(saved.closest("li")).toHaveTextContent("Running");
  vi.useRealTimers();
});

test("a late poll does not replace the opened run", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let finishPoll: (value: unknown) => void = () => {};
  let reads = 0;
  request.mockImplementation(async (path) => {
    if (path === "/evaluation-runs")
      return listing(
        liveSummary("live0000", "running"),
        liveSummary("other000"),
      );
    if (path.includes("other000")) return liveRun("other000");
    if (++reads === 1) return liveRun("live0000", "running");
    return new Promise((resolve) => (finishPoll = resolve));
  });
  mount();
  await openLive(user);
  await act(() => vi.advanceTimersByTimeAsync(3000));

  await user.click(screen.getByRole("button", { name: /Open .*other000/ }));
  await act(async () => finishPoll(liveRun("live0000", "running")));

  expect(
    screen.getByRole("heading", { name: /on p09, other000/ }),
  ).toBeInTheDocument();
  expect(screen.queryByText("State: Running")).not.toBeInTheDocument();
  vi.useRealTimers();
});

test("drops a late live reply after the account changes", async () => {
  const user = userEvent.setup();
  let reply: (value: unknown) => void = () => {};
  serveLive();
  mount();
  await screen.findByRole("button", { name: "Start live run" });
  request.mockImplementationOnce(
    () => new Promise((resolve) => (reply = resolve)),
  );
  await user.click(screen.getByRole("button", { name: "Start live run" }));
  sessionStorage.setItem("platform-token", "bob");
  const before = request.mock.calls.length;

  await act(async () => reply({ run_id: "live0000" }));

  expect(request.mock.calls.length).toBe(before);
  expect(
    screen.queryByRole("region", { name: "Opened run" }),
  ).not.toBeInTheDocument();
});

test("keeps polling the run on screen after another run cannot be opened", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let state = "running";
  request.mockImplementation(async (path) => {
    if (path === "/evaluation-runs")
      return listing(liveSummary("live0000", state), liveSummary("other000"));
    if (path.includes("other000")) throw new TypeError("network down");
    return liveRun("live0000", state);
  });
  mount();
  const opened = await openLive(user);
  await user.click(screen.getByRole("button", { name: /Open .*other000/ }));
  state = "complete";

  await act(() => vi.advanceTimersByTimeAsync(3000));

  expect(within(opened).getByText("State: Complete")).toBeVisible();
  vi.useRealTimers();
});

test("follows the worker coming back while a run is open", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  let alive = false;
  request.mockImplementation(async (path) =>
    path === "/evaluation-runs"
      ? { ...listing(liveSummary("live0000", "running")), worker: { alive } }
      : liveRun("live0000", "running"),
  );
  mount();
  const opened = await openLive(user);
  alive = true;

  await act(() => vi.advanceTimersByTimeAsync(3000));

  expect(
    within(opened).queryByText("The worker is not running."),
  ).not.toBeInTheDocument();
  vi.useRealTimers();
});

test("sends a new decision when the same request is uncertain again", async () => {
  const user = userEvent.setup();
  const served = serveLive("running", uncertain);
  mount();
  await openLive(user);
  const name = "Send again for eggs, pass 1";
  request.mockImplementationOnce(async () => {
    throw new TypeError("network down");
  });
  await user.click(screen.getByRole("button", { name }));
  await screen.findByText("The request could not be resolved. network down");

  // The first decision was saved, and the second submission went uncertain too.
  served.run = liveRun("live0000", "running", {
    ...uncertain,
    attempts: [
      attempt("eggs", 1, {
        state: "active",
        score: null,
        raw: null,
        job: {
          ...job("uncertain"),
          remote_id: null,
          calls: 2,
        },
      }),
    ],
  });
  await user.click(screen.getByRole("button", { name: "Refresh runs" }));
  await user.click(screen.getByRole("button", { name }));

  const [lost, next] = posts().map(([, , body]) => body as object);
  expect(next).not.toEqual(lost);
});

test("an offline replay and a live start do not disable each other", async () => {
  const user = userEvent.setup();
  serveLive();
  mount();
  const offline = await screen.findByRole("button", { name: "Start run" });
  const live = screen.getByRole("button", { name: "Start live run" });
  const never = () => new Promise<never>(() => {});

  request.mockImplementationOnce(never);
  await user.click(offline);
  expect(offline).toBeDisabled();
  expect(live).toBeEnabled();

  request.mockImplementationOnce(never);
  await user.click(live);
  expect(live).toBeDisabled();
  expect(screen.getAllByText(/A run is in progress/)).toHaveLength(1);
});

test("compares provenance", async () => {
  const user = userEvent.setup();
  const provenance = {
    prior: {
      kind: "queued",
      workflow: "constrained-selection",
      versions: { prompt: "1" },
      identity: identity(),
    },
    current: {
      kind: "queued",
      workflow: "hybrid-verification",
      versions: { prompt: "2" },
      identity: identity(["Qwen"]),
    },
  };
  serve(
    {
      ...compared,
      passes_compared: 2,
      provenance,
      cases: [
        {
          id: "eggs",
          split: "challenge",
          changed: true,
          repetition: 2,
          prior: side(2),
          current: { ...side(1), passed: null, elapsed_ms: null },
        },
      ],
    },
    summary("after000"),
    summary("before00"),
  );
  mount();
  await compare(user);
  const view = await screen.findByRole("region", { name: "Comparison" });

  for (const line of [
    "Passes compared: 2",
    "Workflow: Earlier: Constrained selection · Opened: Hybrid verification",
    "Versions: Earlier: prompt 1 · Opened: prompt 2",
    "Requested: Earlier: default model · Opened: default model",
    "Models: Earlier: Ran: unknown. The queue reported no model. · Opened: Ran: unknown. The queue reported Qwen, which is not verified.",
  ])
    expect(view).toHaveTextContent(line);
  expect(view).toHaveTextContent("Changed, shown for pass 2");
  expect(view).toHaveTextContent("Earlier: Passed · Opened: No answer");
  expect(view).toHaveTextContent("Time: Unknown");
});

// --- Late replies ------------------------------------------------------------
type Call = {
  path: string;
  method?: string;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
};
/** Every request but the list waits for the test. */
function hold(list: () => object, holdList = { on: false }) {
  const calls: Call[] = [];
  request.mockImplementation((path, method) =>
    path === "/evaluation-runs" && method !== "POST" && !holdList.on
      ? Promise.resolve(list())
      : new Promise((resolve, reject) =>
          calls.push({ path, method, resolve, reject }),
        ),
  );
  const find = (part: string, post = false) => {
    const i = calls.findIndex(
      (c) => c.path.includes(part) && (c.method === "POST") === post,
    );
    if (i < 0)
      throw new Error("no call " + part + " in " + calls.map((c) => c.path));
    return calls.splice(i, 1)[0];
  };
  return {
    calls,
    holdList,
    find,
    reply: (part: string, v: unknown, post = false) =>
      act(async () => find(part, post).resolve(v)),
    refuse: (part: string, e: unknown, post = false) =>
      act(async () => find(part, post).reject(e)),
  };
}
const heading = () =>
  within(screen.getByRole("region", { name: "Opened run" })).getByRole(
    "heading",
    { level: 3 },
  );
const click = (
  user: ReturnType<typeof userEvent.setup>,
  name: string | RegExp,
) => user.click(screen.getByRole("button", { name }));
const all = () =>
  listing(
    liveSummary("live0000", "running"),
    summary("after000"),
    summary("before00"),
  );
const fake = () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
};
afterEach(() => vi.useRealTimers());

test.each([
  ["Start run", "Start live run", "/live"],
  ["Start live run", "Start run", "/evaluation-runs"],
])(
  "a late %s reply keeps the run started after it with %s",
  async (first, second) => {
    const user = userEvent.setup();
    const h = hold(all);
    mount();
    await screen.findByRole("button", { name: first });
    await click(user, first);
    await click(user, second);
    const posts = h.calls.splice(0);
    await act(async () => posts[1].resolve({ run_id: "live0000" }));
    await h.reply("live0000", liveRun("live0000", "running"));
    await act(async () => posts[0].resolve({ run_id: "offl0000" }));
    expect(h.calls.map((c) => c.path)).toEqual([]);
    expect(heading()).toHaveTextContent("live0000");
  },
);
test("replies in press order open only the last start", async () => {
  const user = userEvent.setup();
  const h = hold(all);
  mount();
  await screen.findByRole("button", { name: "Start run" });
  await click(user, "Start run");
  await click(user, "Start live run");
  const posts = h.calls.splice(0);
  await act(async () => posts[0].resolve({ run_id: "offl0000" }));
  expect(h.calls.map((c) => c.path)).toEqual([]);
  await act(async () => posts[1].resolve({ run_id: "live0000" }));
  await h.reply("live0000", liveRun("live0000", "running"));
  expect(heading()).toHaveTextContent("live0000");
});
test.each(["Start run", "Start live run"])(
  "a run opened after %s stays on screen",
  async (name) => {
    const user = userEvent.setup();
    const h = hold(all);
    mount();
    await screen.findByRole("button", { name });
    await click(user, name);
    await click(user, /Open .*after000/);
    await h.reply("after000", run("after000"));
    await h.reply("", { run_id: "new00000" }, true);
    expect(h.calls.map((c) => c.path)).toEqual([]);
    expect(heading()).toHaveTextContent("after000");
  },
);
test("a run opened while a start reloads the list stays on screen", async () => {
  const user = userEvent.setup();
  const h = hold(all);
  mount();
  await screen.findByRole("button", { name: "Start run" });
  await click(user, "Start run");
  h.holdList.on = true;
  await h.reply("", { run_id: "new00000" }, true);
  await click(user, /Open .*after000/);
  await h.reply("after000", run("after000"));
  await h.reply("", all());
  expect(h.calls.map((c) => c.path)).toEqual([]);
  expect(heading()).toHaveTextContent("after000");
});
test("a comparison chosen during a start is kept", async () => {
  const user = userEvent.setup();
  const h = hold(all);
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  await h.reply("after000", run("after000"));
  await click(user, "Start run");
  await user.selectOptions(screen.getByLabelText(/^Compare with/), "before00");
  await click(user, /^Compare runs/);
  await h.reply("compare_to", run("after000", { comparison: compared }));
  await h.reply("", { run_id: "new00000" }, true);
  expect(h.calls.map((c) => c.path)).toEqual([]);
  expect(screen.getByRole("region", { name: "Comparison" })).toBeVisible();
  expect(screen.getByLabelText(/^Compare with/)).toHaveValue("before00");
});
test("a refresh during a start still opens the started run", async () => {
  const user = userEvent.setup();
  const h = hold(all);
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  await h.reply("after000", run("after000"));
  await click(user, "Start run");
  await click(user, "Refresh runs");
  await h.reply("after000", run("after000"));
  await h.reply("", { run_id: "new00000" }, true);
  await h.reply("new00000", run("new00000"));
  expect(heading()).toHaveTextContent("new00000");
});
test("polling waits for a refresh, so an older reply cannot follow a newer one", async () => {
  const user = fake();
  const h = hold(all);
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*live0000/ }),
  );
  await h.reply("live0000", liveRun("live0000", "running"));
  await click(user, "Refresh runs");
  const old = h.find("live0000");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(h.calls).toEqual([]);
  await act(async () => old.resolve(liveRun("live0000", "running")));
  await act(() => vi.advanceTimersByTimeAsync(3000));
  await h.reply("live0000", liveRun("live0000"));
  expect(screen.getByText("State: Complete")).toBeVisible();
});
test("a poll never opens a run that is still loading", async () => {
  const user = fake();
  const h = hold(all);
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*live0000/ }),
  );
  await h.reply("live0000", liveRun("live0000", "running"));
  await click(user, /Open .*after000/);
  const open = h.find("after000");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  if (h.calls.length) await h.reply("after000", run("after000"));
  await act(async () => open.reject(new TypeError("network down")));
  expect(screen.getByRole("alert")).toHaveTextContent("could not be opened");
  expect(heading()).toHaveTextContent("live0000");
});
test("an earlier run chosen for one run is not carried to another", async () => {
  const user = userEvent.setup();
  const h = hold(all);
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  await h.reply("after000", run("after000"));
  await click(user, /Open .*before00/);
  await user.selectOptions(screen.getByLabelText(/^Compare with/), "before00");
  await h.reply(
    "before00",
    run("before00", { started_at: "2026-12-21T11:00:00+00:00" }),
  );
  expect(heading()).toHaveTextContent("before00");
  expect(screen.getByRole("button", { name: /^Compare runs/ })).toBeDisabled();
});
test("a failed open keeps the earlier run chosen", async () => {
  const user = userEvent.setup();
  const h = hold(all);
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*after000/ }),
  );
  await h.reply("after000", run("after000"));
  await user.selectOptions(screen.getByLabelText(/^Compare with/), "before00");
  await click(user, /Open .*live0000/);
  await h.refuse("live0000", new TypeError("network down"));
  expect(screen.getByLabelText(/^Compare with/)).toHaveValue("before00");
});
test("a late cancel reply does not take focus from another run", async () => {
  const user = userEvent.setup();
  const h = hold(all);
  mount();
  await user.click(
    await screen.findByRole("button", { name: /Open .*live0000/ }),
  );
  await h.reply("live0000", liveRun("live0000", "running"));
  await click(user, /^Cancel run/);
  await h.reply("cancel", {}, true);
  await click(user, /Open .*after000/);
  await h.reply("after000", run("after000"));
  await h.reply("live0000", liveRun("live0000", "cancelled"));
  expect(heading()).toHaveTextContent("after000");
  expect(heading()).not.toHaveFocus();
});
test.each(["Start run", "cancel"])(
  "after %s nothing is read once the account changes",
  async (what) => {
    const user = userEvent.setup();
    const h = hold(all);
    mount();
    await user.click(
      await screen.findByRole("button", { name: /Open .*live0000/ }),
    );
    await h.reply("live0000", liveRun("live0000", "running"));
    await click(user, what === "cancel" ? /^Cancel run/ : what);
    h.holdList.on = true;
    await h.reply("", { run_id: "new00000" }, true);
    sessionStorage.setItem("platform-token", "bob");
    await h.reply("", all());
    expect(h.calls.map((c) => c.path)).toEqual([]);
  },
);

test("an ended session signs out from the list", async () => {
  request.mockRejectedValue(new RequestError("Sign in required", 401));
  const { signOut } = mount();
  await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
});

test("an imported namespace is offered offline only", async () => {
  const id = "0a1b2c3d-3c1d-4e8a-9f60-7d2c41a5e913";
  const reply = {
    namespace_id: id,
    dataset_version: "shared-1",
    case_count: 2,
    attachment_count: 0,
  };
  const saved = { ...reply, byte_size: 9, created_at: "2026-12-23T10:00:00Z" };
  const started = { ...summary("new00000"), manifest_id: id };
  const calls = serveRoutes({
    "GET /evaluation-runs": inTurn(listing(), listing(), listing(started)),
    "GET /evaluation-namespaces": inTurn(noNamespaces, noNamespaces, {
      namespaces: [saved],
      namespaces_truncated: false,
    }),
    "POST /evaluation-bundles/import/preview": {
      ...saved,
      split_counts: {},
      cases: [],
    },
    "POST /evaluation-bundles/import": reply,
    "POST /evaluation-runs": { run_id: "new00000" },
    "GET /evaluation-runs/new00000": run("new00000", {
      manifest_id: id,
      manifest: { ...run("new00000").manifest, synthetic: false },
    }),
  });
  const user = userEvent.setup();
  renderEvaluations();
  await user.click(await screen.findByRole("button", { name: "Import cases" }));
  const file = new File(["bundle"], "bundle.json");
  file.arrayBuffer = async () => new TextEncoder().encode("bundle").buffer;
  await user.upload(screen.getByLabelText(/^Bundle file/), file);
  await user.click(
    await screen.findByRole("button", { name: "Import 2 cases" }),
  );
  await screen.findByText(/^Imported shared-1/);
  await user.click(screen.getByRole("button", { name: "Close import" }));

  const name = "Imported shared-1, 2 cases, 0a1b2c3d";
  const offline = await screen.findByLabelText("Manifest");
  await user.selectOptions(
    offline,
    await within(offline).findByRole("option", { name }),
  );
  const live = screen.getByRole("group", { name: "Live run on local AI" });
  expect(live).toHaveTextContent(
    "Imported cases replay offline only, so they are not offered here.",
  );
  expect(
    within(screen.getByLabelText("Manifest for the live run"))
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["p09"]);

  await user.click(screen.getByRole("button", { name: "Start run" }));
  const opened = await screen.findByRole("region", { name: "Opened run" });
  expect(sent(calls, "POST /evaluation-runs")[0].body.manifest_id).toBe(id);
  expect(opened).toHaveTextContent(
    "platform_cards on imported cases 0a1b2c3d, new00000",
  );
  expect(opened).toHaveTextContent("Measured on imported cases");
  expect(opened).not.toHaveTextContent("Synthetic fixture measurement");
});

// --- The new look ------------------------------------------------------------
const compareModels = () => renderPanel(<EvaluationPanel comparing />);
/** The boxes and words around `text` that look like a failure. */
const looksFailed = (text: HTMLElement, within_: HTMLElement) => {
  for (
    let box: HTMLElement | null = text;
    box && box !== within_.parentElement;
    box = box.parentElement
  )
    if (/\b(text|border)-bad\b/.test(box.className)) return true;
  return false;
};

test("only a changed case is marked", async () => {
  const user = userEvent.setup();
  serve(compared, summary("after000"), summary("before00"));
  mount();
  const view = await compare(user);
  const marks = within(view).getAllByText("≠");
  expect(marks.map((mark) => mark.closest("li")!.ariaLabel)).toEqual([
    "Comparison of eggs",
  ]);
  // A case of one offline run is compared with nothing.
  expect(
    within(screen.getByRole("region", { name: "Opened run" })).getAllByText(
      "≠",
    ),
  ).toHaveLength(1);
});

test("unknown values and open states look plain", async () => {
  const user = userEvent.setup();
  serveLive("cancelled", {
    attempts: [
      attempt("eggs", 1, { state: "pending", score: null, raw: null }),
      attempt("eggs", 2, { state: "cancelled", score: null, raw: null }),
    ],
    measurements: {
      independent: 0,
      calls: 0,
      failures: 0,
      active: spread(null, null, 0),
      queue: spread(null, null, 0),
    },
  });
  mount();
  const opened = await openLive(user);
  for (const words of [
    "State: Cancelled",
    "Cancelled. Nothing was waiting at the queue.",
    "Ran: unknown. The queue reported no model.",
    "Active time: Unknown (0 known, 6 unknown)",
    "Pass 1: Waiting",
    "Pass 2: Cancelled",
  ])
    expect(looksFailed(within(opened).getByText(words), opened), words).toBe(
      false,
    );
  expect(within(opened).queryByRole("alert")).toBeNull();
  expect(opened).not.toHaveTextContent(/Failed:|Not passed/);
});

test("the list, the run and the choice follow a run", async () => {
  for (const show of [mount, compareModels]) {
    const user = fake();
    let state = "pending";
    request.mockImplementation(async (path) =>
      path === "/evaluation-qualifications"
        ? { qualifications: [savedRow], qualifications_truncated: false }
        : path === "/evaluation-qualifications/q1000000"
          ? {
              ...savedRow,
              created_by: "alice",
              rationale: null,
              saved: { verdict: "insufficient_evidence", rules: "r/1" },
              report: emptyReport,
            }
          : path === "/evaluation-runs"
            ? listing(liveSummary("live0000", state))
            : liveRun("live0000", state),
    );
    const view = show();
    if (show === mount) {
      await user.click(
        await screen.findByRole("button", { name: "Compare two models" }),
      );
      await user.click(screen.getByRole("button", { name: /Open .*live0000/ }));
    } else {
      await user.click(
        await screen.findByRole("button", { name: /^Open qualification/ }),
      );
      await user.click(
        await screen.findByRole("button", { name: /^Open baseline run/ }),
      );
    }
    const words = [
      ["pending", "Waiting to start"],
      ["running", "Running"],
      ["complete", "Complete"],
    ];
    for (const [next, said] of words) {
      state = next;
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText("State: " + said)).toBeVisible();
      expect(
        screen.getByText(
          `Constrained selection on p09, live0000, no exact model · ${said}`,
        ),
      ).toBeVisible();
      if (show === mount)
        expect(
          screen.getByRole("button", { name: /Open .*live0000/ }).closest("li"),
        ).toHaveTextContent(said);
    }
    view.unmount();
    vi.useRealTimers();
  }
});

test("offers only what the server takes", async () => {
  const user = userEvent.setup();
  const served = serveLive("running", uncertain);
  mount();
  await openLive(user);
  const offered = () =>
    screen
      .queryAllByRole("button", { name: /^(Cancel run|Send again|Mark as)/ })
      .map((control) => control.textContent);
  expect(offered()).toEqual(["Send again", "Mark as failed", "Cancel run"]);
  for (const [state, extra, left] of [
    ["running", {}, ["Cancel run"]],
    ["pending", {}, ["Cancel run"]],
    // The request is still named, but its run has ended.
    ["cancelled", uncertain, []],
    ["complete", uncertain, []],
    ["failed", uncertain, []],
  ] as const) {
    served.run = liveRun("live0000", state, extra);
    await user.click(screen.getByRole("button", { name: "Refresh runs" }));
    await waitFor(() => expect(offered(), state).toEqual(left));
  }
});

test("cancelling a run that has ended", async () => {
  const user = userEvent.setup();
  const served = serveLive("running");
  mount();
  const opened = await openLive(user);
  request.mockImplementationOnce(async () => {
    served.run = liveRun("live0000");
    throw new RequestError("This run has already ended", 409);
  });
  await user.click(screen.getByRole("button", { name: /^Cancel run/ }));
  expect(await within(opened).findByRole("alert")).toHaveTextContent(
    "The run could not be cancelled. This run has already ended",
  );
  expect(await within(opened).findByText("State: Complete")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Cancel run/ })).toBeNull();
});

test.each([
  ["Start run", "The run could not be started."],
  ["Start live run", "The live run could not be started."],
])("a start without an answer · %s", async (name, said) => {
  const user = userEvent.setup();
  serveLive();
  mount();
  const start = await screen.findByRole("button", { name });
  const more =
    "If it started anyway, “Refresh runs” shows it. Starting it again makes no second run.";
  request.mockImplementationOnce(async () => {
    throw new TypeError("network down");
  });
  await user.click(start);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    `${said} network down. ${more}`,
  );
  request.mockImplementationOnce(async () => {
    throw new RequestError("Too many runs", 409);
  });
  await user.click(start);
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("Too many runs"),
  );
  expect(screen.getByRole("alert")).not.toHaveTextContent("Starting it again");
  const [first, second] = posts().map(([, , body]) => body);
  expect(second).toEqual(first);
});

test.each([
  ["both", mount],
  ["comparing", compareModels],
])("each part loads and is empty by itself · %s", async (_, show) => {
  const user = userEvent.setup();
  const h = hold(listing, { on: true });
  show();
  expect(screen.getByText("Loading runs…")).toBeVisible();
  await h.refuse("/evaluation-runs", new TypeError("network down"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The saved runs could not be loaded. network down",
  );
  await click(user, "Retry loading runs");
  await h.reply("/evaluation-runs", listing());
  expect(screen.getByText("No runs saved.")).toBeVisible();
  if (show === mount) await click(user, "Compare two models");
  expect(screen.getByText("There is no live run to choose.")).toBeVisible();
  expect(screen.getByText("Loading saved qualifications…")).toBeVisible();
  await h.refuse("/evaluation-qualifications", new TypeError("gone"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The saved qualifications could not be loaded. gone",
  );
  await click(user, "Retry loading saved qualifications");
  await h.reply("/evaluation-qualifications", {
    qualifications: [],
    qualifications_truncated: false,
  });
  expect(screen.getByText("No qualifications saved.")).toBeVisible();
  // A list that cannot be read again stays.
  await click(user, "Refresh runs");
  await h.refuse("/evaluation-runs", new TypeError("offline"));
  expect(screen.getByRole("alert")).toHaveTextContent("offline");
  expect(screen.getByText("No runs saved.")).toBeVisible();
});

test("comparing alone has no form that starts a run", async () => {
  serveLive();
  compareModels();
  await screen.findByLabelText(/^Use of run/);
  expect(screen.queryByRole("button", { name: /^Start/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Import cases" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Open Cons/ })).toBeNull();
});

test("a late refusal never shows on another run", async () => {
  const user = userEvent.setup();
  const h = hold(() =>
    listing(
      liveSummary("live0000", "running"),
      liveSummary("other000", "running"),
    ),
  );
  mount();
  await screen.findByRole("button", { name: /^Open .*live0000/ });
  await click(user, /^Open .*live0000/);
  await h.reply("/live0000", liveRun("live0000", "running"));
  await click(user, /^Cancel run/);
  await click(user, /^Open .*other000/);
  await h.reply("/other000", liveRun("other000", "running"));
  await act(async () =>
    h
      .find("/live0000/cancel", true)
      .reject(new RequestError("This run has already ended", 409)),
  );
  const opened = screen.getByRole("region", { name: "Opened run" });
  expect(within(opened).getByRole("heading", { level: 3 })).toHaveTextContent(
    "other000",
  );
  expect(within(opened).queryByRole("alert")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Run live0000: The run could not be cancelled. This run has already ended",
  );
});

test("the saved qualifications do not wait for the runs", async () => {
  const user = userEvent.setup();
  const h = hold(listing, { on: true });
  compareModels();
  await h.reply("/evaluation-qualifications", {
    qualifications: [
      {
        qualification_id: "saved000",
        verdict: "blocked",
        created_at: "2026-12-20T10:00:00Z",
        baseline_run_ids: ["one"],
        candidate_run_ids: ["two"],
      },
    ],
    qualifications_truncated: false,
  });
  expect(screen.getByText("Loading runs…")).toBeVisible();
  // Nothing is said about runs that are not known yet.
  expect(screen.queryByText("There is no live run to choose.")).toBeNull();
  await h.refuse("/evaluation-runs", new TypeError("network down"));
  await click(user, /^Open qualification/);
  await h.refuse("/saved000", new TypeError("gone"));
  // Opening one that fails leaves the way to read the runs again.
  expect(
    screen.getByRole("button", { name: "Retry loading runs" }),
  ).toBeVisible();
  expect(
    screen.getAllByRole("alert").map((alert) => alert.textContent),
  ).toEqual([
    expect.stringContaining("The saved runs could not be loaded. network down"),
    expect.stringContaining("gone"),
  ]);
});

const oneSet = (run_id: string) => ({
  model: null,
  runtime_builds: [],
  runs: [
    {
      run_id,
      state: "complete",
      requested_model: "model-a",
      verified: true,
      reasons: [],
    },
  ],
  measurements: {
    independent_pass_count: 2,
    independent_answer_count: 2,
    saved_answer_count: 0,
    call_count: 2,
    failures: { rejected: 0, no_answer: 0, not_sent: 0 },
    active: spread(null, null, 0),
    queue: spread(null, null, 0),
    correction_effort: null,
  },
});

test("a run opened before the list says nothing about other runs", async () => {
  const user = userEvent.setup();
  const h = hold(listing, { on: true });
  compareModels();
  await h.reply("/evaluation-qualifications", {
    qualifications: [
      {
        qualification_id: "saved000",
        verdict: "blocked",
        created_at: "2026-12-20T10:00:00Z",
        baseline_run_ids: ["base0000"],
        candidate_run_ids: ["cand0000"],
      },
    ],
    qualifications_truncated: false,
  });
  await h.refuse("/evaluation-runs", new TypeError("network down"));
  await click(user, /^Open qualification/);
  await h.reply("/saved000", {
    qualification_id: "saved000",
    created_at: "2026-12-20T10:00:00Z",
    created_by: "alice",
    rationale: null,
    saved: { verdict: "blocked", rules: "1" },
    report: {
      verdict: "blocked",
      rules: "1",
      dataset: null,
      workflow: null,
      versions: null,
      baseline: oneSet("base0000"),
      candidate: oneSet("cand0000"),
      failed_prerequisites: [],
      blockers: [],
      drops: [],
      findings: [],
      cautions: [],
      not_measured: [],
      not_sent: [],
      cases: [],
      splits: null,
    },
  });
  await click(user, /^Open baseline run/);
  await h.reply("/base0000", liveRun("base0000"));
  const opened = screen.getByRole("region", { name: "Opened run" });
  expect(opened).toHaveTextContent("The other runs are not loaded.");
  expect(opened).not.toHaveTextContent("There is no other complete run");
  await click(user, "Retry loading runs");
  await h.reply("/evaluation-runs", listing(liveSummary("base0000")));
  expect(opened).toHaveTextContent("There is no other complete run");
});

test.each([
  ["both", mount],
  ["comparing", compareModels],
])("a list cut at its limit says so · %s", async (_, show) => {
  request.mockImplementation(async (path) =>
    path === "/evaluation-runs"
      ? { ...listing(summary("offline0")), runs_truncated: true }
      : { qualifications: [], qualifications_truncated: false },
  );
  show();
  expect(await screen.findByText("Showing the latest 1 runs.")).toBeVisible();
});

test("a run that cannot be read again says so and keeps its state", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const served = serveLive("running");
  mount();
  const opened = await openLive(user);
  request.mockImplementationOnce(async () => {
    throw new TypeError("network down");
  });
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(within(opened).getByRole("alert")).toHaveTextContent(
    "The run could not be read again. network down",
  );
  expect(within(opened).getByText("State: Running")).toBeVisible();
  // The next poll answers, and the message goes.
  served.run = liveRun("live0000");
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(await within(opened).findByText("State: Complete")).toBeVisible();
  expect(within(opened).queryByRole("alert")).toBeNull();
  vi.useRealTimers();
});

test("says when the imported cases cannot be listed", async () => {
  serveRoutes({
    "GET /evaluation-runs": listing(),
    "GET /evaluation-namespaces": inTurn(refuse(503), noNamespaces),
  });
  const user = userEvent.setup();
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The imported cases could not be listed.",
  );
  await user.click(await screen.findByRole("button", { name: "Refresh runs" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
