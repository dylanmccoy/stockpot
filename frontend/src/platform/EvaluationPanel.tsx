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
  CaseRow,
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
import { Button } from "./parts/Button";
import { Card, CardButton } from "./parts/Card";
import { Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem, Section } from "./parts/Section";
import { Empty, Failed, Loading } from "./parts/States";
import { TrainingExport } from "./TrainingExport";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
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
      <h6 className="text-base font-semibold">{label}</h6>
      <ul className="grid gap-1">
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
      <ul className="grid gap-3">
        {comparison.cases.map((item) => (
          <CaseRow
            key={item.id}
            name={"Comparison of " + item.id}
            changed={item.changed}
            title={
              <>
                <strong className="font-bold">{item.id}</strong> · {item.split}{" "}
                · {item.changed ? "Changed" : "Unchanged"}
                {(comparison.passes_compared ?? 1) > 1 &&
                  `, shown for pass ${item.repetition}`}
              </>
            }
          >
            <p>
              Earlier: {casePassed(item.prior)} · Opened:{" "}
              {casePassed(item.current)}
            </p>
            <More title={"Compare " + item.id} open={item.changed}>
              <ul className="grid gap-1">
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
            </More>
          </CaseRow>
        ))}
      </ul>
      <h5 className="text-base font-semibold">By split</h5>
      <p>Counts are summed over cases. Percentages are the mean per case.</p>
      <ul className="grid gap-3">
        {Object.entries(comparison.splits).map(([split, sides]) => (
          <li key={split} aria-label={"Split " + split}>
            <strong className="font-bold">{split}</strong>
            <ul className="grid gap-1">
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
      <ul className="grid gap-1">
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
      {run.error && <Problem>{run.error.message}</Problem>}
      {children}
      <More title="Frozen manifest and versions">
        <ul className="grid gap-1">
          <li>Dataset: {manifest.dataset_version}</li>
          <li>Manifest hash: {manifest.manifest_sha256}</li>
          {Object.entries(manifest.versions).map(([name, version]) => (
            <li key={name}>
              {name.replace(/_/g, " ")}: {version}
            </li>
          ))}
          {run.report && <li>code: {run.report.code_version}</li>}
        </ul>
        <h5 className="text-base font-semibold">Input hashes</h5>
        <ul className="grid gap-1">
          {manifest.inputs.map((input) => (
            <li key={input.id}>
              {input.id}: {input.input_sha256}
            </li>
          ))}
        </ul>
      </More>
      <h4 className="text-lg font-bold">
        Excluded cases ({manifest.exclusions.length})
      </h4>
      <ul className="grid gap-1">
        {manifest.exclusions.map((item) => (
          <li key={item.id}>
            {item.id} · {item.split} · {item.reason.replace(/_/g, " ")}
          </li>
        ))}
      </ul>
      {run.report && (
        <>
          <h4 className="text-lg font-bold">
            Eligible cases ({run.report.cases.length})
          </h4>
          <ul className="grid gap-3">
            {run.report.cases.map((item) => (
              <CaseRow
                key={item.id}
                name={"Case " + item.id}
                changed={false}
                title={
                  <>
                    <strong className="font-bold">{item.id}</strong> ·{" "}
                    {item.split} · {item.score.passed ? "Passed" : "Not passed"}
                  </>
                }
              >
                <More title={"Results for " + item.id}>
                  <ul className="grid gap-1">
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
                </More>
              </CaseRow>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

const MAY_HAVE_STARTED =
  " If it started anyway, “Refresh runs” shows it. Starting it again makes no second run.";

/** What a message is about: a form, the list, or one run by its ID. */
type Place = "offline" | "live" | "runs" | (string & {});

/**
 * The saved runs, with the forms that start one. With `comparing` it holds only the comparison of
 * two models, already open, and the run opened from it.
 */
export function EvaluationPanel({
  onClose,
  comparing = false,
}: {
  onClose?: () => void;
  comparing?: boolean;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [manifest, setManifest] = useState("");
  const [baseline, setBaseline] = useState("");
  const [run, setRun] = useState<Run | null>(null);
  const [prior, setPrior] = useState("");
  const { read, error, setError } = usePanelRequest();
  // Until the list is there, its own failure stays apart from every other message.
  const [listError, setListError] = useState("");
  const listed = useRef(false);
  // The opened run may have moved on since. The next reply clears it.
  const [pollError, setPollError] = useState("");
  const [place, setPlace] = useState<Place>("runs");
  const imported = useNamespaces();
  // These may overlap, so each has its own lock. They share the one message above.
  const offlineStart = usePanelRequest();
  const liveStart = usePanelRequest();
  const decision = usePanelRequest();
  const [comparingModels, setComparingModels] = useState(comparing);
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
    (e: unknown, context: string, about: Place) => {
      setPlace(about);
      setError(`${context} ${errorText(e)}`);
    },
    [setError],
  );

  /** False once this panel has closed or the sign-in has changed, so nothing more is read. */
  const load = useCallback(async () => {
    const ticket = ++latestList.current;
    try {
      const result = await read<Listing>("/evaluation-runs");
      if (!result) return false;
      if (ticket !== latestList.current) return true;
      listed.current = true;
      setListing(result);
      setListError("");
      setManifest((chosen) => chosen || result.manifest_ids[0] || "");
      setBaseline((chosen) => chosen || result.baselines[0] || "");
    } catch (e) {
      const context = "The saved runs could not be loaded.";
      if (ticket !== latestList.current) return true;
      if (listed.current) fail(e, context, "runs");
      else setListError(`${context} ${errorText(e)}`);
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
        setPollError("");
      }
    } catch (e) {
      if (ticket === latest.current) {
        requested.current = shown.current;
        fail(
          e,
          compareTo
            ? "The runs could not be compared."
            : "The run could not be opened.",
          compareTo ? runId : "runs",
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
      try {
        const next = await read<Run>(runPath(last.runId, last.compareTo));
        return ticket === latest.current ? next : null;
      } catch (e) {
        if (ticket === latest.current) throw e;
        return null;
      }
    },
    fail: (e) =>
      setPollError("The run could not be read again. " + errorText(e)),
    show: (next) => {
      setRun(next);
      setPollError("");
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
    about: Place,
  ) =>
    once(async () => {
      const chosen = ++choice.current;
      setError("");
      try {
        const started = await write<{ run_id: string }>(path, "POST", body);
        if (started) await openStarted(started.run_id, chosen);
      } catch (e) {
        const said = `${context} ${errorText(e)}`;
        setPlace(about);
        setError(
          isFinal(e) ? said : said.replace(/\.?$/, ".") + MAY_HAVE_STARTED,
        );
      }
    });

  const decide = (
    runId: string,
    send: () => Promise<unknown>,
    context: string,
  ) =>
    decision.run(async () => {
      setError("");
      const sent = await send().catch((e) => fail(e, context, runId));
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
      : !listing
        ? "The other runs are not loaded."
        : others.length === 0
          ? "There is no other complete run to compare with."
          : earlier.length === 0
            ? "No complete run started before this one. Open a later run to compare."
            : !prior
              ? "Choose an earlier run."
              : "";

  // A late message about a run that is no longer open shows at the list, never on another run.
  const shownAt =
    ["offline", "live"].includes(place) || place === run?.run_id
      ? place
      : "runs";
  const unnamed = ["offline", "live", "runs", run?.run_id].includes(place);
  const problem = (about: Place) =>
    error &&
    shownAt === about && (
      <Problem>
        {!unnamed && `Run ${place.slice(0, 8)}: `}
        {error}
      </Problem>
    );

  const refresh = (
    <>
      <Button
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
      </Button>
      {problem("runs")}
      {listing?.runs.length === 0 && (
        <div className="w-full">
          <Empty title="No runs saved." />
        </div>
      )}
      {listing?.runs_truncated && (
        <p>Showing the latest {listing.runs.length} runs.</p>
      )}
    </>
  );

  return (
    <section
      data-ui
      aria-label={comparing ? "Compare two models" : "Evaluation runs"}
      className="grid gap-4 wrap-anywhere"
    >
      {!comparing && (
        <>
          <p className="max-w-text">
            Offline replay of synthetic fixtures or imported cases. The results
            measure those cases, not household accuracy.
          </p>
          <Button className="justify-self-start" onClick={onClose}>
            Back to library
          </Button>
        </>
      )}
      {!listing && problem("runs")}
      {!listing ? (
        listError ? (
          <Failed title={listError}>
            <Button
              onClick={() => {
                setListError("");
                void load();
              }}
            >
              Retry loading runs
            </Button>
          </Failed>
        ) : (
          <Loading words="Loading runs…" />
        )
      ) : (
        <>
          {!comparing && (
            <div className="grid items-start gap-4 md:grid-cols-2">
              <Section title="Offline run">
                <Select
                  label="Manifest"
                  className="w-full"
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
                </Select>
                <Select
                  label="Baseline"
                  className="w-full"
                  value={baseline}
                  onChange={(e) => setBaseline(e.target.value)}
                >
                  {listing.baselines.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </Select>
                <Button
                  look="main"
                  disabled={inProgress}
                  onClick={() =>
                    void begin(
                      offlineStart,
                      "/evaluation-runs",
                      { manifest_id: manifest, baseline },
                      "The run could not be started.",
                      "offline",
                    )
                  }
                >
                  Start run
                </Button>
                {startBlocked && <p role="status">{startBlocked}</p>}
                {problem("offline")}
              </Section>
              <LiveRunForm
                manifests={listing.manifest_ids}
                workflows={listing.workflows}
                policies={listing.model_policies}
                eligible={listing.eligible_cases}
                workerAlive={listing.worker.alive}
                starting={liveStart.busy}
                problem={problem("live")}
                onStart={(selection) =>
                  void begin(
                    liveStart,
                    "/evaluation-runs/live",
                    selection,
                    "The live run could not be started.",
                    "live",
                  )
                }
              />
            </div>
          )}
          {comparing ? (
            <div className="grid justify-items-start gap-4">{refresh}</div>
          ) : (
            <Section title="Saved runs">
              {refresh}
              <ul className="grid w-full gap-2 md:grid-cols-2">
                {listing.runs.map((item) => (
                  <li key={item.run_id} className="grid">
                    <Card opens className="p-3">
                      <CardButton
                        aria-current={item.run_id === run?.run_id || undefined}
                        onClick={() => choose(item.run_id)}
                      >
                        Open {runName(item)}
                      </CardButton>
                      <p>
                        {item.model ? `${item.model} · ` : ""}
                        {stateWords[item.state]} ·{" "}
                        {new Date(item.started_at).toLocaleString()}
                      </p>
                    </Card>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {!comparing && (
            <Button
              className="justify-self-start"
              aria-expanded={comparingModels}
              onClick={() => setComparingModels((open) => !open)}
            >
              Compare two models
            </Button>
          )}
        </>
      )}
      {comparingModels && (
        <QualificationReport
          title={comparing ? "Two sets of runs" : "Compare two models"}
          runs={listing?.runs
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
          <Card className="grid gap-4 p-4 md:p-5">
            <h3
              ref={stateLine}
              tabIndex={-1}
              className="text-xl leading-snug font-bold"
            >
              {runName(run)}
            </h3>
            {problem(run.run_id)}
            {pollError && <Problem>{pollError}</Problem>}
            <Select
              label="Compare with"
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
            </Select>
            <Button
              className="justify-self-start"
              aria-label={"Compare runs for " + runName(run)}
              disabled={compareBlocked !== ""}
              onClick={() => choose(run.run_id, prior)}
            >
              Compare runs
            </Button>
            {compareBlocked && <p>{compareBlocked}</p>}
            {run.comparison && (
              <section
                aria-label="Comparison"
                className="grid gap-3 rounded-lg border border-line p-3"
              >
                <h4 className="text-lg font-bold">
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
                  // Unknown until the list is there, and then nothing is said.
                  workerAlive={listing?.worker.alive ?? true}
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
          </Card>
        </section>
      )}
      {!comparing && (
        // U17B gives each of these an address of its own.
        <div data-old className="min-w-0 p-3">
          <BundlePanel />
          <BundleImport imported={imported} />
          <TrainingExport />
          <ChallengePanel />
        </div>
      )}
    </section>
  );
}
