import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { QualificationReport } from "./QualificationReport";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

const A = "base0000";
const B = "cand0000";
const runs = [A, B, "more0000"].map((run_id) => ({
  run_id,
  name: `Validated generation on p09, ${run_id}`,
  state: "Complete",
}));
const COMPARE = "POST /evaluation-runs/compare";
const LIST = "GET /evaluation-qualifications";
const SAVE = "POST /evaluation-qualifications";

const spread = (known: number) => ({
  known,
  unknown: 0,
  median: known ? 2 : null,
  p95: known ? 3 : null,
});
const set = (run_id: string, alias: string, extra: object = {}) => ({
  model: { alias, revision: alias + ":1", sha256: alias.slice(-1).repeat(64) },
  runtime_builds: ["build-1"],
  runs: [
    {
      run_id,
      kind: "queued",
      state: "complete",
      started_at: "",
      requested_model: alias,
      verified: true,
      reasons: [],
    },
  ],
  measurements: {
    independent_pass_count: 2,
    independent_answer_count: 6,
    saved_answer_count: 0,
    call_count: 7,
    failures: { rejected: 1, no_answer: 0, not_sent: 2 },
    active: spread(6),
    queue: spread(0),
    correction_effort: null,
  },
  ...extra,
});
const scores = (passed: number, recall: number) => ({
  passed: { hits: passed, total: 2 },
  ingredient_precision: { hits: recall, total: recall, value: 1 },
  ingredient_recall: { hits: recall, total: 6, value: recall / 6 },
  step_precision: { hits: 6, total: 6, value: 1 },
  step_recall: { hits: 6, total: 6, value: 1 },
  group_retention: { hits: 0, total: 0, value: null },
});
const link = (run_id: string, repetition: number) => ({
  run_id,
  repetition,
  attempt_id: `${run_id}-${repetition}`,
});
const scored = {
  case_count: 1,
  baseline: scores(2, 6),
  candidate: scores(0, 4),
};
const report = (verdict: string, extra: object = {}) => ({
  variable: "model",
  verdict,
  rules: "qualification/1",
  dataset: {
    manifest_id: "p09",
    dataset_version: "p09-synthetic-1",
    manifest_sha256: "b00b",
  },
  workflow: "structured-generation",
  versions: { prompt: "1", scorer: "recipe-lines/1" },
  baseline: set(A, "model-a"),
  candidate: set(B, "model-b"),
  failed_prerequisites: [],
  blockers: [],
  drops: [],
  findings: [],
  cautions: [],
  not_measured: [
    { code: "regression", label: "Regressions" },
    { code: "unsafe_merge", label: "Unsafe merges" },
  ],
  not_sent: [
    {
      case_id: "custard",
      split: "regression",
      source_family: "family-e",
      reason: "Source has no text to check.",
    },
  ],
  cases: [
    {
      id: "soup",
      split: "representative",
      source_family: "family-soup-b",
      changed: true,
      baseline: {
        passed: { hits: 2, total: 2 },
        consistency: "same",
        evidence: [1, 2].map((n) => ({ ...link(A, n), passed: true })),
      },
      candidate: {
        passed: { hits: 1, total: 2 },
        consistency: "changed",
        evidence: [1, 2].map((n) => ({ ...link(B, n), passed: n === 1 })),
      },
    },
  ],
  splits: {
    representative: {
      ...scored,
      sources: [
        { ...scored, source_family: "family-soup-b", changed_cases: ["soup"] },
      ],
    },
  },
  ...extra,
});
const drop = {
  code: "ingredient_recall",
  message: "Ingredient recall fell from 100.00% to 66.67%.",
  case_id: "soup",
  split: "representative",
  source_family: "family-soup-b",
  baseline: 1,
  candidate: 0.6667,
  evidence: [link(B, 2)],
};
const needsReason = report("needs_rationale", { drops: [drop] });
const saved = {
  qualification_id: "qual0000",
  variable: "model",
  verdict: "needs_rationale",
  created_at: "2026-12-23T10:00:00+00:00",
  baseline_run_ids: [A],
  candidate_run_ids: [B],
};
const list = (...qualifications: object[]) => ({
  qualifications,
  qualifications_truncated: false,
});
const kept = (extra: object = {}) => ({
  qualification_id: "qual0000",
  created_at: saved.created_at,
  created_by: "alice",
  rationale: "Salt is optional.",
  saved: { verdict: "needs_rationale", rules: "qualification/1" },
  report: needsReason,
  ...extra,
});

function open(routes: Record<string, unknown> = {}) {
  const calls = serve({
    [LIST]: list(),
    [COMPARE]: needsReason,
    ...routes,
  });
  const onOpenRun = vi.fn();
  const view = renderPanel(
    <QualificationReport runs={runs} onOpenRun={onOpenRun} />,
  );
  return { calls, onOpenRun, ...view, user: userEvent.setup() };
}
type User = ReturnType<typeof userEvent.setup>;
const choose = (user: User, run: string, side: string) =>
  user.selectOptions(
    screen.getByLabelText(`Use of run Validated generation on p09, ${run}`),
    side,
  );
const button = (name: string | RegExp) => screen.getByRole("button", { name });
async function compare(user: User) {
  await choose(user, A, "Baseline");
  await choose(user, B, "Candidate");
  await user.click(button("Compare the two sets"));
}
const result = () =>
  screen.findByRole("region", { name: "Comparison of the two sets" });
const noResult = () =>
  expect(
    screen.queryByRole("region", { name: "Comparison of the two sets" }),
  ).toBeNull();

test("shows counts by source and opens the evidence", async () => {
  const { user, calls, onOpenRun } = open();
  expect(screen.getByText(/^Comparing: model\./)).toBeVisible();
  await compare(user);

  const view = await result();
  expect(sent(calls, COMPARE)[0].body).toEqual({
    variable: "model",
    baseline_run_ids: [A],
    candidate_run_ids: [B],
    findings: [],
  });
  const split = within(view).getByRole("region", {
    name: "Split representative",
  });
  expect(split).toHaveTextContent("Ingredient recall: 6/6 → 4/6");
  expect(split).toHaveTextContent("Passed: 2/2 → 0/2");
  expect(split).toHaveTextContent("Group retention: Unavailable → Unavailable");
  expect(split).toHaveTextContent("family-soup-b, 1 of 1 changed or blocking");

  // The case that changed between passes leads to each of its answers.
  const soup = within(view).getByRole("listitem", {
    name: "Compared case soup",
  });
  expect(soup).toHaveTextContent("passed 1 of 2. Changed between passes");
  await user.click(
    within(soup).getByRole("button", {
      name: "Open run cand0000, pass 1, for soup",
    }),
  );
  expect(onOpenRun).toHaveBeenLastCalledWith(B);
  await user.click(
    within(
      within(view).getByRole("region", { name: "Lower quality" }),
    ).getByRole("button", { name: "Open run cand0000, pass 2, for soup" }),
  );
  expect(onOpenRun).toHaveBeenCalledTimes(2);
  // Looking at evidence keeps the comparison.
  expect(view).toBeVisible();
});

test("shows both models and versions", async () => {
  const { user } = open();
  await compare(user);
  const view = await result();
  for (const line of [
    "Model: model-a, revision model-a:1, as the queue reported",
    "Model: model-b, revision model-b:1, as the queue reported",
    `Model file SHA-256: ${"b".repeat(64)}`,
    "Dataset: p09-synthetic-1 (p09)",
    "scorer: recipe-lines/1",
    "Rules: qualification/1",
  ])
    expect(view).toHaveTextContent(line);
});

test("writes what was not measured", async () => {
  const { user } = open();
  await compare(user);
  const view = await result();
  const unmeasured = within(view).getByRole("list", { name: "Not measured" });
  expect(unmeasured).toHaveTextContent("Regressions: Not measured");
  expect(unmeasured).toHaveTextContent("Unsafe merges: Not measured");
  const candidate = within(view).getByRole("region", { name: "Candidate set" });
  for (const line of [
    "Rejected answers: 1",
    "Requests without an answer: 0",
    "Not sent, page without text: 2",
    "Active time: median 2 s, p95 3 s (6 known, 0 unknown)",
    "Queue delay: Unknown (0 known, 0 unknown)",
    "Correction effort: Not measured",
  ])
    expect(within(candidate).getByText(line)).toBeVisible();
  expect(view).toHaveTextContent(
    "custard · regression · Source has no text to check.",
  );
});

test.each([
  ["insufficient_evidence", "Not enough evidence"],
  ["blocked", "Blocked"],
  ["needs_rationale", "Needs a written reason"],
  ["eligible_for_review", "Eligible for human review"],
])("writes the verdict %s in words, as advice", async (verdict, words) => {
  const { user } = open({ [COMPARE]: report(verdict) });
  await compare(user);
  const box = within(await result()).getByRole("status", { name: "Verdict" });
  expect(within(box).getByRole("heading")).toHaveTextContent(words);
  expect(box).toHaveTextContent(
    "Advice from synthetic fixtures. Nothing here changes a model.",
  );
  expect(box.textContent?.includes("A person still decides.")).toBe(
    verdict === "eligible_for_review",
  );
  // No control promotes, applies or selects a model.
  for (const control of screen.getAllByRole("button"))
    expect(control.textContent).not.toMatch(
      /promote|apply|activate|use model/i,
    );
});

test("names each missing prerequisite and its run", async () => {
  const { user, onOpenRun } = open({
    [COMPARE]: report("insufficient_evidence", {
      candidate: set(B, "model-b", { model: null }),
      cases: [],
      splits: null,
      failed_prerequisites: [
        {
          code: "too_few_passes",
          message: "The candidate set has 1 of the 2 independent passes.",
          side: "candidate",
          run_id: null,
        },
        {
          code: "identity_unverified",
          message: "The model of a candidate run is not verified.",
          side: "candidate",
          run_id: B,
          reasons: [
            {
              code: "identity_missing",
              message: "At least one request reported no file hash.",
            },
          ],
        },
      ],
    }),
  });
  await compare(user);
  const missing = within(await result()).getByRole("region", {
    name: "Missing evidence",
  });
  expect(missing).toHaveTextContent("1 of the 2 independent passes");
  expect(missing).toHaveTextContent("reported no file hash");
  await user.click(
    within(missing).getByRole("button", { name: "Open run cand0000" }),
  );
  expect(onOpenRun).toHaveBeenCalledWith(B);
  expect(screen.getByText("Model: Not verified")).toBeVisible();
});

test("says what is missing before it can compare or save", async () => {
  const { user } = open();
  const action = button("Compare the two sets");
  expect(action).toBeDisabled();
  expect(screen.getByText("Choose at least one baseline run.")).toBeVisible();
  expect(screen.getByText("Choose at least one candidate run.")).toBeVisible();
  await choose(user, A, "Baseline");
  await choose(user, B, "Candidate");
  expect(action).toBeEnabled();
  await user.click(button("Add a finding"));
  expect(action).toBeDisabled();
  expect(
    screen.getByText("Write what was seen for finding 1, or remove it."),
  ).toBeVisible();
  await user.click(button("Remove finding 1"));

  await user.click(action);
  await result();
  expect(button("Save this qualification")).toBeDisabled();
  expect(
    screen.getByText("Write why the lower quality is acceptable."),
  ).toBeVisible();
  await user.type(
    screen.getByLabelText("Why the lower quality is acceptable"),
    "  ",
  );
  expect(button("Save this qualification")).toBeDisabled();
});

test("a verdict on unfinished runs cannot be saved", async () => {
  const running = set(B, "model-b");
  running.runs[0].state = "running";
  const { user } = open({
    [COMPARE]: report("insufficient_evidence", { candidate: running }),
  });
  await compare(user);
  await result();
  expect(button("Save this qualification")).toBeDisabled();
  expect(
    screen.getByText(
      "Wait until every chosen run has ended, then compare again.",
    ),
  ).toBeVisible();
});

test("a changed run or finding removes the verdict", async () => {
  const { user, calls } = open();
  await compare(user);
  await result();
  await choose(user, "more0000", "Candidate");
  noResult();
  await choose(user, "more0000", "Not used");
  noResult();

  await user.click(button("Compare the two sets"));
  await result();
  await user.click(button("Add a finding"));
  noResult();
  await user.type(
    screen.getByLabelText("What was seen for finding 1"),
    "It named a guest.",
  );
  await user.selectOptions(
    screen.getByLabelText("Kind of finding 1"),
    "Privacy failure",
  );
  await user.click(button("Compare the two sets"));
  await result();
  expect(sent(calls, COMPARE).slice(-1)[0].body.findings).toEqual([
    { kind: "privacy_failure", reason: "It named a guest." },
  ]);
});

test("drops a late verdict for other runs or another account", async () => {
  const replies: Array<(value: unknown) => void> = [];
  const { user } = open({
    [COMPARE]: () => new Promise((resolve) => replies.push(resolve)),
  });
  await compare(user);
  await choose(user, B, "Not used");
  await choose(user, "more0000", "Candidate");
  await act(async () => replies[0](report("eligible_for_review")));
  noResult();

  await user.click(button("Compare the two sets"));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => replies[1](report("eligible_for_review")));
  noResult();
});

test("saves the reason and opens what was saved", async () => {
  const { user, calls } = open({
    [LIST]: inTurn(list(), list(saved)),
    [SAVE]: { qualification_id: "qual0000", verdict: "needs_rationale" },
    "GET /evaluation-qualifications/qual0000": kept(),
  });
  await compare(user);
  await result();
  await user.type(
    screen.getByLabelText("Why the lower quality is acceptable"),
    "Salt is optional.",
  );
  await user.click(button("Save this qualification"));

  const opened = await screen.findByRole("region", {
    name: "Saved qualification",
  });
  expect(sent(calls, SAVE)[0].body).toEqual({
    operation_id: expect.any(String),
    variable: "model",
    baseline_run_ids: [A],
    candidate_run_ids: [B],
    findings: [],
    rationale: "Salt is optional.",
  });
  expect(opened).toHaveTextContent("Written reason: Salt is optional.");
  expect(opened).toHaveTextContent("Needs a written reason");
  expect(opened).not.toHaveTextContent("The rules have changed");
  await waitFor(() =>
    expect(
      within(opened).getByRole("heading", { name: /^Saved qualification/ }),
    ).toHaveFocus(),
  );
  noResult();
  expect(
    button("Open qualification: Needs a written reason, qual0000"),
  ).toHaveAttribute("aria-current", "true");
});

test("a refused save keeps the runs, findings and reason", async () => {
  const { user, calls } = open({
    [SAVE]: inTurn(
      lost,
      refuse(409, { message: "Wait until every chosen run has ended" }),
    ),
  });
  await user.click(button("Add a finding"));
  await user.type(
    screen.getByLabelText("What was seen for finding 1"),
    "Two salts became one.",
  );
  await compare(user);
  await result();
  await user.type(
    screen.getByLabelText("Why the lower quality is acceptable"),
    "Known.",
  );
  await user.click(button("Save this qualification"));
  // The reply was lost, so the panel does not claim that nothing was saved.
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The qualification may not have been saved. Saving it again keeps one copy.",
  );
  await user.click(button("Save this qualification"));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The qualification was not saved. Wait until every chosen run has ended",
    ),
  );
  const [first, second] = sent(calls, SAVE);
  expect(second.body).toEqual(first.body);
  expect(
    screen.getByLabelText("Why the lower quality is acceptable"),
  ).toHaveValue("Known.");
  expect(screen.getByLabelText("What was seen for finding 1")).toHaveValue(
    "Two salts became one.",
  );
  expect(
    screen.getByLabelText("Use of run Validated generation on p09, base0000"),
  ).toHaveValue("baseline");
});

test("a reason belongs to the sets it was written about", async () => {
  const { user } = open();
  const label = "Why the lower quality is acceptable";
  await compare(user);
  await result();
  await user.type(screen.getByLabelText(label), "Salt is optional.");

  await choose(user, B, "Not used");
  await choose(user, "more0000", "Candidate");
  await user.click(button("Compare the two sets"));
  await result();
  expect(screen.getByLabelText(label)).toHaveValue("");
  expect(button("Save this qualification")).toBeDisabled();

  // Going back to the first two sets brings their reason back.
  await choose(user, "more0000", "Not used");
  await choose(user, B, "Candidate");
  await user.click(button("Compare the two sets"));
  await result();
  expect(screen.getByLabelText(label)).toHaveValue("Salt is optional.");
});

test("a case that blocks without a difference says so", async () => {
  const [soup] = needsReason.cases;
  const { user } = open({
    [COMPARE]: report("blocked", {
      blockers: [
        {
          code: "invented_number",
          message: "A baseline answer has it too.",
          case_id: "soup",
          split: "representative",
          ...link(B, 1),
          line: "2 cups lentils",
        },
      ],
      cases: [soup, { ...soup, id: "bread" }],
    }),
  });
  await compare(user);
  const view = await result();
  expect(
    within(view).getByRole("listitem", { name: "Compared case soup" }),
  ).toHaveTextContent("soup · representative · Blocks the verdict");
  expect(
    within(view).getByRole("listitem", { name: "Compared case bread" }),
  ).toHaveTextContent("Differs between the sets");
});

test("a saved page that cannot be opened is still reported as saved", async () => {
  const { user } = open({
    [COMPARE]: report("eligible_for_review"),
    [SAVE]: { qualification_id: "qual0000", verdict: "eligible_for_review" },
    "GET /evaluation-qualifications/qual0000": refuse(503, "Busy"),
  });
  await compare(user);
  await result();
  await user.click(button("Save this qualification"));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The qualification was saved, but it could not be opened. Busy",
  );
  noResult();
});

test("shows the saved verdict beside the one newer rules give", async () => {
  const { user } = open({
    [LIST]: list(saved),
    "GET /evaluation-qualifications/qual0000": kept({
      report: { ...report("blocked"), rules: "qualification/2" },
    }),
  });
  await user.click(
    await screen.findByRole("button", { name: /^Open qualification/ }),
  );
  const opened = await screen.findByRole("region", {
    name: "Saved qualification",
  });
  expect(opened).toHaveTextContent(
    "Saved as “Needs a written reason” under rules qualification/1. The rules have changed since. Under qualification/2 the same runs give:",
  );
  expect(
    within(opened).getByRole("status", { name: "Verdict" }),
  ).toHaveTextContent("Blocked");
});

test("retries a list that did not load", async () => {
  const { user } = open({ [LIST]: inTurn(refuse(503, "Busy"), list(saved)) });
  const retry = await screen.findByRole("button", {
    name: "Retry loading saved qualifications",
  });
  // Other work in the panel does not hide that the list is missing.
  await choose(user, A, "Baseline");
  expect(screen.getByRole("alert")).toHaveTextContent("Busy");
  await user.click(retry);
  expect(
    await screen.findByRole("button", { name: /^Open qualification/ }),
  ).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("only a changed case is marked", async () => {
  const [soup] = needsReason.cases;
  const { user } = open({
    [COMPARE]: report("needs_rationale", {
      cases: [soup, { ...soup, id: "bread", changed: false }],
    }),
  });
  await compare(user);
  const marks = within(await result()).getAllByText("≠");
  expect(marks.map((mark) => mark.closest("li")!.ariaLabel)).toEqual([
    "Compared case soup",
  ]);
});

test("only a blocked verdict looks like a failure", async () => {
  for (const verdict of [
    "insufficient_evidence",
    "needs_rationale",
    "eligible_for_review",
    "blocked",
  ]) {
    const { user, unmount } = open({ [COMPARE]: report(verdict) });
    await compare(user);
    const box = within(await result()).getByRole("status", { name: "Verdict" });
    expect(box.className.includes("border-bad"), verdict).toBe(
      verdict === "blocked",
    );
    unmount();
  }
});

test("comparing saves nothing", async () => {
  const { user, calls } = open();
  await user.click(button("Add a finding"));
  await user.type(screen.getByLabelText("What was seen for finding 1"), "Salt");
  await compare(user);
  await result();
  expect(sent(calls, SAVE)).toEqual([]);
  expect(calls.map(({ method, path }) => method + " " + path)).toEqual([
    LIST,
    COMPARE,
  ]);
});
