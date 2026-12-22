import { useCallback, useEffect, useRef, useState } from "react";
import { request, RequestError } from "./api";
import "./EvaluationPanel.css";

type State = "running" | "complete" | "failed";
type Summary = {
  run_id: string;
  manifest_id: string;
  baseline: string;
  state: State;
  started_at: string;
  finished_at: string | null;
};
type Listing = { manifest_ids: string[]; baselines: string[]; runs: Summary[] };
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
  passed: boolean;
  error: string | null;
  elapsed_ms: number;
  checks: Checks;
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
    prior: CaseSide | null;
    current: CaseSide | null;
  }>;
  splits: Record<string, { prior: Metrics; current: Metrics }>;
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
};

const stateWords: Record<State, string> = {
  running: "Running",
  complete: "Complete",
  failed: "Failed",
};

const runName = (run: Summary) =>
  `${run.baseline} on ${run.manifest_id}, ${run.run_id.slice(0, 8)}`;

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
  !side ? "Not run" : side.passed ? "Passed" : "Not passed";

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
        <li>Time: {side.elapsed_ms} ms</li>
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
      <ul>
        {comparison.cases.map((item) => (
          <li
            key={item.id}
            aria-label={"Comparison of " + item.id}
            className={item.changed ? "evaluation-changed" : undefined}
          >
            <strong>{item.id}</strong> · {item.split} ·{" "}
            {item.changed ? "Changed" : "Unchanged"}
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

const splitValue = (metric: Metric) =>
  metric.value === null
    ? "Unavailable"
    : `${counted(metric)} (${Math.round(metric.value * 100)}% mean per case)`;

function RunDetails({ run }: { run: Run }) {
  const { manifest } = run;
  return (
    <>
      <p>State: {stateWords[run.state]}</p>
      {manifest.synthetic && (
        <p>Synthetic fixture measurement, not household accuracy.</p>
      )}
      {run.error && <p role="alert">{run.error.message}</p>}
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

export function EvaluationPanel({
  onClose,
  onUnauthorized,
}: {
  onClose: () => void;
  onUnauthorized: () => void;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [manifest, setManifest] = useState("");
  const [baseline, setBaseline] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [prior, setPrior] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(new Map<string, string>());
  const latest = useRef(0);
  const requested = useRef<{ runId: string; compareTo?: string }>();
  const latestList = useRef(0);
  const owner = useRef(sessionStorage.getItem("platform-token"));
  const mounted = useRef(false);
  const unauthorized = useRef(onUnauthorized);

  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  const isCurrent = useCallback(
    () =>
      mounted.current &&
      owner.current === sessionStorage.getItem("platform-token"),
    [],
  );

  const fail = useCallback(
    (e: unknown, context: string) => {
      if (!isCurrent()) return;
      if (e instanceof RequestError && e.status === 401) unauthorized.current();
      else setError(`${context} ${e instanceof Error ? e.message : String(e)}`);
    },
    [isCurrent],
  );

  const load = useCallback(async () => {
    const ticket = ++latestList.current;
    try {
      const result = await request<Listing>("/evaluation-runs");
      if (!isCurrent() || ticket !== latestList.current) return;
      setListing(result);
      setManifest((chosen) => chosen || result.manifest_ids[0] || "");
      setBaseline((chosen) => chosen || result.baselines[0] || "");
    } catch (e) {
      if (ticket === latestList.current)
        fail(e, "The saved runs could not be loaded.");
    }
  }, [fail, isCurrent]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  // Only the reply to the latest open or comparison is shown.
  async function show(runId: string, compareTo?: string) {
    const ticket = ++latest.current;
    requested.current = { runId, compareTo };
    try {
      const result = await request<Run>(
        "/evaluation-runs/" +
          encodeURIComponent(runId) +
          (compareTo ? "?compare_to=" + encodeURIComponent(compareTo) : ""),
      );
      if (isCurrent() && ticket === latest.current) setRun(result);
    } catch (e) {
      if (ticket === latest.current)
        fail(
          e,
          compareTo
            ? "The runs could not be compared."
            : "The run could not be opened.",
        );
    }
  }

  async function start() {
    const signature = JSON.stringify([manifest, baseline]);
    const operation = pending.current.get(signature) ?? crypto.randomUUID();
    pending.current.set(signature, operation);
    setStarting(true);
    setError("");
    try {
      const { run_id } = await request<{ run_id: string }>(
        "/evaluation-runs",
        "POST",
        { operation_id: operation, manifest_id: manifest, baseline },
      );
      if (!isCurrent()) return;
      pending.current.delete(signature);
      setPrior("");
      await load();
      await show(run_id);
    } catch (e) {
      fail(e, "The run could not be started.");
    } finally {
      if (isCurrent()) setStarting(false);
    }
  }

  const inProgress =
    starting || (listing?.runs.some((r) => r.state === "running") ?? false);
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
        Offline replay of synthetic fixtures. The results are fixture
        measurements, not household accuracy.
      </p>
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
            onClick={() => void start()}
          >
            Start run
          </button>
          {startBlocked && <p role="status">{startBlocked}</p>}
          <h3>Saved runs</h3>
          <button
            type="button"
            onClick={() => {
              setError("");
              void load();
              // Repeat the last open or comparison, even one still loading.
              const last = requested.current;
              if (last) void show(last.runId, last.compareTo);
            }}
          >
            Refresh runs
          </button>
          {listing.runs.length === 0 && <p>No runs saved.</p>}
          <ul>
            {listing.runs.map((item) => (
              <li key={item.run_id}>
                <button
                  type="button"
                  aria-current={item.run_id === run?.run_id || undefined}
                  onClick={() => {
                    setPrior("");
                    setError("");
                    void show(item.run_id);
                  }}
                >
                  Open {runName(item)}
                </button>{" "}
                {stateWords[item.state]} ·{" "}
                {new Date(item.started_at).toLocaleString()}
              </li>
            ))}
          </ul>
          {run && (
            <section aria-label="Opened run">
              <h3>{runName(run)}</h3>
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
                onClick={() => {
                  setError("");
                  void show(run.run_id, prior);
                }}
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
              <RunDetails run={run} />
            </section>
          )}
        </>
      )}
    </section>
  );
}
