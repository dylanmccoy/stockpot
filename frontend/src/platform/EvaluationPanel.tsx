import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QualificationReport } from "./QualificationReport";
import {
  awaitingCancel,
  LiveRunForm,
  QueuedRunDetails,
  ran,
  requestedModel,
  workflowNames,
  type Identity,
  type PolicyChoice,
  type Queued,
  type WorkflowChoice,
} from "./QueuedRun";
import { BundleImport } from "./BundleImport";
import { BundlePanel } from "./BundlePanel";
import { ChallengePanel } from "./ChallengePanel";
import { datasetName, namespaceName, useNamespaces } from "./namespaces";
import { TrainingExport } from "./TrainingExport";
import { errorText, usePanelRequest } from "./usePanelRequest";
import { usePoll } from "./usePoll";

type State = "pending" | "running" | "complete" | "failed" | "cancelled";
type Summary = {
  run_id: string;
  kind: "offline" | "queued";
  manifest_id: string;
  baseline: string;
  state: State;
  started_at: string;
  finished_at: string | null;
  /** The name an exact run asked for. */
  model?: string | null;
};
type Listing = {
  manifest_ids: string[];
  baselines: string[];
  runs: Summary[];
  runs_truncated: boolean;
  workflows: WorkflowChoice[];
  model_policies: PolicyChoice[];
  eligible_cases: Record<string, number | null>;
  configured: boolean;
  worker: { alive: boolean };
};
type Check = { status: string; reason: string };
type Checks = { units: Check; dom_location: Check };
type Metric = { hits: number; total: number; value: number | null };
const metrics = [
  ["ingredient_precision", "Ingredient precision"],
  ["ingredient_recall", "Ingredient recall"],
  ["step_precision", "Step precision"],
  ["step_recall", "Step recall"],
  ["group_retention", "Group retention"],
] as const;
type MetricName = (typeof metrics)[number][0];
type Metrics = Record<MetricName, Metric>;
type ReportCase = {
  id: string;
  split: string;
  elapsed_ms: number;
  error: string | null;
  score: Record<MetricName, number | null> & {
    passed: boolean;
    denominators: Record<string, number>;
  };
  checks: Checks;
};
type CaseSide = Metrics & {
  passed: boolean | null;
  error: string | null;
  elapsed_ms: number | null;
  checks: Checks;
};
type Provenance = {
  kind: "offline" | "queued";
  workflow: string;
  versions: Record<string, string>;
  identity: Identity | null;
};
type Comparison = {
  prior_run_id: string;
  status: "compared" | "manifest_mismatch" | "unavailable";
  reason: string | null;
  result: { changed_cases: string[] } | null;
  cases: Array<{
    id: string;
    split: string;
    changed: boolean;
    repetition?: number;
    prior: CaseSide | null;
    current: CaseSide | null;
  }>;
  splits: Record<string, { prior: Metrics; current: Metrics }>;
  passes_compared?: number;
  provenance?: { prior: Provenance; current: Provenance };
};
type Run = Summary & {
  manifest: {
    synthetic: boolean;
    dataset_version: string;
    manifest_sha256: string;
    inputs: Array<{ id: string; input_sha256: string }>;
    exclusions: Array<{ id: string; split: string; reason: string }>;
    versions: Record<string, string>;
  };
  report: { code_version: string; cases: ReportCase[] } | null;
  error: { code: string; message: string } | null;
  comparison?: Comparison;
  queued?: Queued;
};

const stateWords: Record<State, string> = {
  pending: "Waiting to start",
  running: "Running",
  complete: "Complete",
  failed: "Failed",
  cancelled: "Cancelled",
};

const workflowName = (id: string) => workflowNames[id] ?? id;

const runName = (run: Summary) =>
  `${workflowName(run.baseline)} on ${datasetName(run.manifest_id)}, ${run.run_id.slice(0, 8)}`;

/** A run that will change by itself, or a queue that has not yet answered a cancel. */
const moving = (run: Run) =>
  !!run.queued &&
  (run.state === "pending" ||
    run.state === "running" ||
    awaitingCancel(run.queued));

// Each scored ratio beside the denominator it was divided by.
const denominators: Record<MetricName, string> = {
  ingredient_precision: "actual_ingredients",
  ingredient_recall: "expected_ingredients",
  step_precision: "actual_steps",
  step_recall: "expected_steps",
  group_retention: "expected_groups",
};

const counted = (metric: Metric) =>
  metric.value === null ? "Unavailable" : `${metric.hits}/${metric.total}`;

const checkWords = (check: Check) =>
  (check.status === "unscorable" ? "Unscorable" : "Missing") +
  ` (${check.reason.replace(/_/g, " ")})`;

const casePassed = (side: CaseSide | null) =>
  !side
    ? "Not run"
    : side.passed === null
      ? "No answer"
      : side.passed
        ? "Passed"
        : "Not passed";

function Evidence({ checks }: { checks: Checks }) {
  return (
    <>
      <li>Units: {checkWords(checks.units)}</li>
      <li>DOM location: {checkWords(checks.dom_location)}</li>
    </>
  );
}

function CaseSideDetails({ label, side }: { label: string; side: CaseSide }) {
  return (
    <>
      <h6>{label}</h6>
      <ul>
        <li>{casePassed(side)}</li>
        <li>Error: {side.error ?? "None"}</li>
        <li>
          Time: {side.elapsed_ms === null ? "Unknown" : `${side.elapsed_ms} ms`}
        </li>
        <Evidence checks={side.checks} />
      </ul>
    </>
  );
}

function ComparisonView({ comparison }: { comparison: Comparison }) {
  if (comparison.status === "manifest_mismatch")
    return (
      <p role="status">
        Mismatch: these runs used different manifests, so no changes are shown.
      </p>
    );
  if (comparison.status === "unavailable")
    return (
      <p role="status">
        Unavailable: the{" "}
        {comparison.reason === "prior_not_complete" ? "earlier" : "opened"} run
        has no report to compare.
      </p>
    );
  const changed = comparison.cases.filter((c) => c.changed).length;
  return (
    <>
      <p role="status">
        {changed} of {comparison.cases.length} cases changed
      </p>
      {comparison.provenance && (
        <ProvenanceView
          prior={comparison.provenance.prior}
          current={comparison.provenance.current}
          passes={comparison.passes_compared ?? 1}
        />
      )}
      <ul>
        {comparison.cases.map((item) => (
          <li
            key={item.id}
            aria-label={"Comparison of " + item.id}
            className={item.changed ? "evaluation-changed" : undefined}
          >
            <strong>{item.id}</strong> · {item.split} ·{" "}
            {item.changed ? "Changed" : "Unchanged"}
            {(comparison.passes_compared ?? 1) > 1 &&
              `, shown for pass ${item.repetition}`}
            <p>
              Earlier: {casePassed(item.prior)} · Opened:{" "}
              {casePassed(item.current)}
            </p>
            <details open={item.changed}>
              <summary>Compare {item.id}</summary>
              <ul>
                {metrics.map(([name, label]) => (
                  <li key={name}>
                    {label}:{" "}
                    {item.prior ? counted(item.prior[name]) : "Unavailable"} →{" "}
                    {item.current ? counted(item.current[name]) : "Unavailable"}
                  </li>
                ))}
              </ul>
              {item.prior && (
                <CaseSideDetails label="Earlier run" side={item.prior} />
              )}
              {item.current && (
                <CaseSideDetails label="Opened run" side={item.current} />
              )}
            </details>
          </li>
        ))}
      </ul>
      <h5>By split</h5>
      <p>Counts are summed over cases. Percentages are the mean per case.</p>
      <ul>
        {Object.entries(comparison.splits).map(([split, sides]) => (
          <li key={split} aria-label={"Split " + split}>
            <strong>{split}</strong>
            <ul>
              {metrics.map(([name, label]) => (
                <li key={name}>
                  {label}: {splitValue(sides.prior[name])} →{" "}
                  {splitValue(sides.current[name])}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </>
  );
}

function ProvenanceView({
  prior,
  current,
  passes,
}: {
  prior: Provenance;
  current: Provenance;
  passes: number;
}) {
  const versions = (run: Provenance) =>
    Object.entries(run.versions)
      .map(([name, version]) => `${name} ${version}`)
      .join(", ");
  const rows: Array<[string, (run: Provenance) => string]> = [
    ["Workflow", (run) => workflowName(run.workflow)],
    ["Versions", versions],
    [
      "Requested",
      (run) =>
        run.identity
          ? requestedModel(run.identity)
          : "No model, offline replay",
    ],
    [
      "Models",
      (run) => (run.identity ? ran(run.identity) : "No model, offline replay"),
    ],
  ];
  return (
    <>
      <p>Passes compared: {passes}</p>
      <ul>
        {rows.map(([label, read]) => (
          <li key={label}>
            {label}: Earlier: {read(prior)} · Opened: {read(current)}
          </li>
        ))}
      </ul>
    </>
  );
}

const splitValue = (metric: Metric) =>
  metric.value === null
    ? "Unavailable"
    : `${counted(metric)} (${Math.round(metric.value * 100)}% mean per case)`;

const runPath = (runId: string, compareTo?: string) =>
  "/evaluation-runs/" +
  encodeURIComponent(runId) +
  (compareTo ? "?compare_to=" + encodeURIComponent(compareTo) : "");

function RunDetails({ run, children }: { run: Run; children?: ReactNode }) {
  const { manifest } = run;
  return (
    <>
      <p>State: {stateWords[run.state]}</p>
      {manifest.synthetic ? (
        <p>Synthetic fixture measurement, not household accuracy.</p>
      ) : (
        <p>
          Measured on imported cases, not on household accuracy. Their file says
          they were verified. Stockpot has not checked that.
        </p>
      )}
      {run.error && <p role="alert">{run.error.message}</p>}
      {children}
      <details>
        <summary>Frozen manifest and versions</summary>
        <ul>
          <li>Dataset: {manifest.dataset_version}</li>
          <li>Manifest hash: {manifest.manifest_sha256}</li>
          {Object.entries(manifest.versions).map(([name, version]) => (
            <li key={name}>
              {name.replace(/_/g, " ")}: {version}
            </li>
          ))}
          {run.report && <li>code: {run.report.code_version}</li>}
        </ul>
        <h5>Input hashes</h5>
        <ul>
          {manifest.inputs.map((input) => (
            <li key={input.id}>
              {input.id}: {input.input_sha256}
            </li>
          ))}
        </ul>
      </details>
      <h4>Excluded cases ({manifest.exclusions.length})</h4>
      <ul>
        {manifest.exclusions.map((item) => (
          <li key={item.id}>
            {item.id} · {item.split} · {item.reason.replace(/_/g, " ")}
          </li>
        ))}
      </ul>
      {run.report && (
        <>
          <h4>Eligible cases ({run.report.cases.length})</h4>
          <ul>
            {run.report.cases.map((item) => (
              <li key={item.id} aria-label={"Case " + item.id}>
                <strong>{item.id}</strong> · {item.split} ·{" "}
                {item.score.passed ? "Passed" : "Not passed"}
                <details>
                  <summary>Results for {item.id}</summary>
                  <ul>
                    <li>Error: {item.error ?? "None"}</li>
                    <li>Time: {item.elapsed_ms} ms</li>
                    {metrics.map(([name, label]) => {
                      const value = item.score[name];
                      const total = item.score.denominators[denominators[name]];
                      return (
                        <li key={name}>
                          {label}:{" "}
                          {counted({
                            value,
                            total,
                            hits: Math.round((value ?? 0) * total),
                          })}
                        </li>
                      );
                    })}
                    <Evidence checks={item.checks} />
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function EvaluationPanel({ onClose }: { onClose: () => void }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [manifest, setManifest] = useState("");
  const [baseline, setBaseline] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [prior, setPrior] = useState("");
  const { read, error, setError } = usePanelRequest();
  const imported = useNamespaces();
  // These may overlap, so each has its own lock. They share the one message above.
  const offlineStart = usePanelRequest();
  const liveStart = usePanelRequest();
  const decision = usePanelRequest();
  const [comparingModels, setComparingModels] = useState(false);
  const stateLine = useRef<HTMLHeadingElement>(null);
  // The run a report led to. It is opened far below, so focus follows once it is shown.
  const followed = useRef("");
  useEffect(() => {
    if (!run || followed.current !== run.run_id) return;
    followed.current = "";
    stateLine.current?.focus();
  }, [run]);
  const latest = useRef(0);
  // The last thing the user chose to see. A re-read is not a choice.
  const choice = useRef(0);
  const requested = useRef<{ runId: string; compareTo?: string }>(undefined);
  // What is on screen. A failed open goes back to it, so it keeps being polled.
  const shown = useRef<{ runId: string; compareTo?: string }>(undefined);
  const latestList = useRef(0);

  const fail = useCallback(
    (e: unknown, context: string) => setError(`${context} ${errorText(e)}`),
    [setError],
  );

  /** False once this panel has closed or the sign-in has changed, so nothing more is read. */
  const load = useCallback(async () => {
    const ticket = ++latestList.current;
    try {
      const result = await read<Listing>("/evaluation-runs");
      if (!result) return false;
      if (ticket !== latestList.current) return true;
      setListing(result);
      setManifest((chosen) => chosen || result.manifest_ids[0] || "");
      setBaseline((chosen) => chosen || result.baselines[0] || "");
    } catch (e) {
      if (ticket === latestList.current)
        fail(e, "The saved runs could not be loaded.");
    }
    return true;
  }, [fail, read]);

  useEffect(() => {
    void load();
  }, [load]);

  // Only the reply to the latest open or comparison is shown.
  async function show(runId: string, compareTo?: string) {
    const ticket = ++latest.current;
    const target = { runId, compareTo };
    requested.current = target;
    try {
      const result = await read<Run>(runPath(runId, compareTo));
      if (result && ticket === latest.current) {
        // An earlier run chosen for one opened run means nothing for another.
        if (shown.current?.runId !== runId) setPrior("");
        shown.current = target;
        setRun(result);
      }
    } catch (e) {
      if (ticket === latest.current) {
        requested.current = shown.current;
        fail(
          e,
          compareTo
            ? "The runs could not be compared."
            : "The run could not be opened.",
        );
      }
    }
  }

  /** A user's own open or comparison. It outranks a start that is still in flight. */
  function choose(runId: string, compareTo?: string) {
    choice.current++;
    followed.current = "";
    setError("");
    void show(runId, compareTo);
  }

  /** Lists a started run, and opens it unless the user chose something else since. */
  async function openStarted(runId: string, chosen: number) {
    if ((await load()) && chosen === choice.current) await show(runId);
  }

  // Poll while the opened run can still change. A newer open or comparison wins.
  const live = run !== null && moving(run);
  usePoll({
    watch: live ? run.run_id + ":" + run.state : null,
    ask: async () => {
      const last = requested.current;
      const ticket = latest.current;
      // An open still loading has its own reply, so only a settled screen polls.
      if (!last || last !== shown.current) return null;
      const next = await read<Run>(runPath(last.runId, last.compareTo));
      return ticket === latest.current ? next : null;
    },
    show: (next) => {
      setRun(next);
      // The list has the worker's state, and shows the run's state too.
      void load();
    },
  });

  /** Starts a run and opens it. The run stays listed if its reply was lost. */
  const begin = (
    { run: once, write }: ReturnType<typeof usePanelRequest>,
    path: string,
    body: object,
    context: string,
  ) =>
    once(async () => {
      const chosen = ++choice.current;
      setError("");
      try {
        const started = await write<{ run_id: string }>(path, "POST", body);
        if (started) await openStarted(started.run_id, chosen);
      } catch (e) {
        fail(e, context);
      }
    });

  const decide = (
    runId: string,
    send: () => Promise<unknown>,
    context: string,
  ) =>
    decision.run(async () => {
      setError("");
      const sent = await send().catch((e) => fail(e, context));
      // Also after a refusal, because the run may have moved on.
      if (sent === null || !(await load())) return;
      const last = requested.current;
      if (last?.runId !== runId) return;
      await show(last.runId, last.compareTo);
      // The button that was used has gone, so focus moves to the run.
      if (requested.current?.runId === runId) stateLine.current?.focus();
    });

  // A live run has its own limit on the server, so it does not block an offline one.
  const inProgress =
    offlineStart.busy ||
    (listing?.runs.some((r) => r.kind !== "queued" && r.state === "running") ??
      false);
  const startBlocked = inProgress
    ? "A run is in progress. Refresh the runs to see when it ends."
    : "";
  const others =
    listing?.runs.filter(
      (r) => r.state === "complete" && r.run_id !== run?.run_id,
    ) ?? [];
  // The comparison reads from the earlier run to the opened one.
  const earlier = others.filter(
    (r) => run !== null && r.started_at < run.started_at,
  );
  const compareBlocked =
    run?.state !== "complete"
      ? "Only a complete run can be compared."
      : others.length === 0
        ? "There is no other complete run to compare with."
        : earlier.length === 0
          ? "No complete run started before this one. Open a later run to compare."
          : !prior
            ? "Choose an earlier run."
            : "";

  return (
    <section aria-label="Evaluation runs">
      <h2>Evaluation runs</h2>
      <button type="button" onClick={onClose}>
        Back to library
      </button>
      <p>
        Offline replay of synthetic fixtures or imported cases. The results
        measure those cases, not household accuracy.
      </p>
      <BundlePanel />
      <BundleImport imported={imported} />
      <TrainingExport />
      <ChallengePanel />
      {error && <p role="alert">{error}</p>}
      {!listing ? (
        error ? (
          <button
            type="button"
            onClick={() => {
              setError("");
              void load();
            }}
          >
            Retry loading runs
          </button>
        ) : (
          <p>Loading runs…</p>
        )
      ) : (
        <>
          <label>
            Manifest
            <select
              value={manifest}
              onChange={(e) => setManifest(e.target.value)}
            >
              {listing.manifest_ids.map((id) => (
                <option key={id}>{id}</option>
              ))}
              {imported.items.map((item) => (
                <option key={item.namespace_id} value={item.namespace_id}>
                  Imported {namespaceName(item)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Baseline
            <select
              value={baseline}
              onChange={(e) => setBaseline(e.target.value)}
            >
              {listing.baselines.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={inProgress}
            onClick={() =>
              void begin(
                offlineStart,
                "/evaluation-runs",
                { manifest_id: manifest, baseline },
                "The run could not be started.",
              )
            }
          >
            Start run
          </button>
          {startBlocked && <p role="status">{startBlocked}</p>}
          <LiveRunForm
            manifests={listing.manifest_ids}
            workflows={listing.workflows}
            policies={listing.model_policies}
            eligible={listing.eligible_cases}
            workerAlive={listing.worker.alive}
            starting={liveStart.busy}
            onStart={(selection) =>
              void begin(
                liveStart,
                "/evaluation-runs/live",
                selection,
                "The live run could not be started.",
              )
            }
          />
          <h3>Saved runs</h3>
          <button
            type="button"
            onClick={() => {
              setError("");
              void load();
              void imported.reload();
              // Repeat the last open or comparison, even one still loading.
              const last = requested.current;
              if (last) void show(last.runId, last.compareTo);
            }}
          >
            Refresh runs
          </button>
          {listing.runs.length === 0 && <p>No runs saved.</p>}
          {listing.runs_truncated && (
            <p>Showing the latest {listing.runs.length} runs.</p>
          )}
          <ul>
            {listing.runs.map((item) => (
              <li key={item.run_id}>
                <button
                  type="button"
                  aria-current={item.run_id === run?.run_id || undefined}
                  onClick={() => choose(item.run_id)}
                >
                  Open {runName(item)}
                </button>{" "}
                {item.model ? `${item.model} · ` : ""}
                {stateWords[item.state]} ·{" "}
                {new Date(item.started_at).toLocaleString()}
              </li>
            ))}
          </ul>
          <button
            type="button"
            aria-expanded={comparingModels}
            onClick={() => setComparingModels((open) => !open)}
          >
            Compare two models
          </button>
          {comparingModels && (
            <QualificationReport
              runs={listing.runs
                .filter((item) => item.kind === "queued")
                .map((item) => ({
                  run_id: item.run_id,
                  name: `${runName(item)}, ${item.model ?? "no exact model"}`,
                  state: stateWords[item.state],
                }))}
              onOpenRun={(runId) => {
                choose(runId);
                followed.current = runId;
              }}
            />
          )}
          {run && (
            <section aria-label="Opened run">
              <h3 ref={stateLine} tabIndex={-1}>
                {runName(run)}
              </h3>
              <label>
                Compare with
                <select
                  aria-label={"Compare with, for " + runName(run)}
                  value={prior}
                  disabled={run.state !== "complete" || earlier.length === 0}
                  onChange={(e) => setPrior(e.target.value)}
                >
                  <option value="">Choose an earlier run</option>
                  {earlier.map((item) => (
                    <option key={item.run_id} value={item.run_id}>
                      {runName(item)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                aria-label={"Compare runs for " + runName(run)}
                disabled={compareBlocked !== ""}
                onClick={() => choose(run.run_id, prior)}
              >
                Compare runs
              </button>
              {compareBlocked && <p>{compareBlocked}</p>}
              {run.comparison && (
                <section aria-label="Comparison">
                  <h4>
                    Changes from {run.comparison.prior_run_id.slice(0, 8)}
                  </h4>
                  <ComparisonView comparison={run.comparison} />
                </section>
              )}
              <RunDetails run={run}>
                {run.queued && (
                  <QueuedRunDetails
                    runId={run.run_id}
                    name={runName(run)}
                    state={run.state}
                    queued={run.queued}
                    workerAlive={listing.worker.alive}
                    busy={decision.busy}
                    onCancel={() =>
                      void decide(
                        run.run_id,
                        () =>
                          decision.write(
                            `/evaluation-runs/${encodeURIComponent(run.run_id)}/cancel`,
                            "POST",
                            {},
                          ),
                        "The run could not be cancelled.",
                      )
                    }
                    onResolve={(send) =>
                      void decide(
                        run.run_id,
                        send,
                        "The request could not be resolved.",
                      )
                    }
                  />
                )}
              </RunDetails>
            </section>
          )}
        </>
      )}
    </section>
  );
}
