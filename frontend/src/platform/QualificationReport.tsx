import { useCallback, useEffect, useRef, useState } from "react";
import {
  consistencyWords,
  seconds,
  workflowNames,
  type Reason,
  type Spread,
} from "./QueuedRun";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
import "./QualificationReport.css";

type SideName = "baseline" | "candidate";
type Verdict =
  | "insufficient_evidence"
  | "blocked"
  | "needs_rationale"
  | "eligible_for_review";
type Link = { run_id: string; repetition: number; attempt_id: string };
type Finding = { kind: string; reason: string };
type Count = { hits: number; total: number };
/** One reason. It is about a run, a case or neither, and links to the answers behind it. */
type Item = Reason &
  Partial<Link> & {
    side?: SideName | null;
    run_id?: string | null;
    case_id?: string;
    split?: string;
    line?: string;
    reason?: string;
    reasons?: Reason[];
    evidence?: Link[];
  };
type Scores = Record<"passed" | (typeof metrics)[number][0], Count>;
type Scored = { case_count: number; baseline: Scores; candidate: Scores };
type CaseSide = {
  passed: Count;
  consistency: keyof typeof consistencyWords;
  evidence: Array<Link & { passed: boolean }>;
};
type RunSet = {
  model: { alias: string; revision: string; sha256: string } | null;
  runtime_builds: string[];
  runs: Array<{
    run_id: string;
    state: string;
    requested_model: string | null;
    verified: boolean;
    reasons: Reason[];
  }>;
  measurements: {
    independent_pass_count: number;
    independent_answer_count: number;
    saved_answer_count: number;
    call_count: number;
    failures: { rejected: number; no_answer: number; not_sent: number };
    active: Spread;
    queue: Spread;
    correction_effort: number | null;
  };
};
export type Report = Record<SideName, RunSet> & {
  verdict: Verdict;
  rules: string;
  dataset: {
    manifest_id: string;
    dataset_version: string;
    manifest_sha256: string;
  } | null;
  workflow: string | null;
  versions: Record<string, string> | null;
  failed_prerequisites: Item[];
  blockers: Item[];
  drops: Item[];
  findings: Finding[];
  cautions: Reason[];
  not_measured: Array<{ code: string; label: string }>;
  not_sent: Array<{ case_id: string; split: string; reason: string }>;
  cases: Array<
    { id: string; split: string; changed: boolean } & Record<SideName, CaseSide>
  >;
  splits: Record<
    string,
    Scored & {
      sources: Array<
        Scored & { source_family: string; changed_cases: string[] }
      >;
    }
  > | null;
};
type Saved = {
  qualification_id: string;
  verdict: Verdict;
  created_at: string;
  baseline_run_ids: string[];
  candidate_run_ids: string[];
};
type Qualification = {
  qualification_id: string;
  created_at: string;
  created_by: string;
  rationale: string | null;
  saved: { verdict: Verdict; rules: string };
  report: Report;
};
type RunChoice = { run_id: string; name: string; state: string };

const sides = ["baseline", "candidate"] as const;
const sideNames = { baseline: "Baseline", candidate: "Candidate" };
const metrics = [
  ["ingredient_precision", "Ingredient precision"],
  ["ingredient_recall", "Ingredient recall"],
  ["step_precision", "Step precision"],
  ["step_recall", "Step recall"],
  ["group_retention", "Group retention"],
] as const;
const verdictWords: Record<Verdict, string> = {
  insufficient_evidence: "Not enough evidence",
  blocked: "Blocked",
  needs_rationale: "Needs a written reason",
  eligible_for_review: "Eligible for human review",
};
const findingKinds = [
  ["unsafe_merge", "Unsafe merge"],
  ["privacy_failure", "Privacy failure"],
  ["overwritten_correction", "Overwritten correction"],
] as const;
const findingName = (kind: string) =>
  findingKinds.find(([id]) => id === kind)?.[1] ?? kind;
const MOST_RUNS = 10;
const MOST_FINDINGS = 20;

const short = (id: string) => id.slice(0, 8);
const count = ({ hits, total }: Count) =>
  total ? `${hits}/${total}` : "Unavailable";
const named = (saved: Saved) =>
  `${verdictWords[saved.verdict]}, ${short(saved.qualification_id)}`;

type OpenRun = (runId: string) => void;

function OpenAnswer({
  link,
  about,
  onOpenRun,
}: {
  link: Link;
  about: string;
  onOpenRun: OpenRun;
}) {
  return (
    <button type="button" onClick={() => onOpenRun(link.run_id)}>
      Open run {short(link.run_id)}, pass {link.repetition}, for {about}
    </button>
  );
}

function Reasons({
  title,
  items,
  onOpenRun,
}: {
  title: string;
  items: Item[];
  onOpenRun: OpenRun;
}) {
  if (!items.length) return null;
  return (
    <section aria-label={title}>
      <h5>{title}</h5>
      <ul>
        {items.map((item, index) => {
          const { run_id, repetition, attempt_id, case_id } = item;
          const own =
            run_id && repetition && attempt_id
              ? [{ run_id, repetition, attempt_id }]
              : [];
          return (
            <li key={index}>
              {case_id && (
                <>
                  <strong>{case_id}</strong> · {item.split} ·{" "}
                </>
              )}
              {item.message}
              {item.reason && ` ${item.reason}`}
              {item.line && <blockquote>{item.line}</blockquote>}
              {!!item.reasons?.length && (
                <ul>
                  {item.reasons.map((reason) => (
                    <li key={reason.code}>{reason.message}</li>
                  ))}
                </ul>
              )}
              {case_id &&
                [...own, ...(item.evidence ?? [])].map((link) => (
                  <OpenAnswer
                    key={link.attempt_id}
                    link={link}
                    about={case_id}
                    onOpenRun={onOpenRun}
                  />
                ))}
              {!case_id && run_id && (
                <button type="button" onClick={() => onOpenRun(run_id)}>
                  Open run {short(run_id)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SetDetails({
  name,
  set,
  onOpenRun,
}: {
  name: SideName;
  set: RunSet;
  onOpenRun: OpenRun;
}) {
  const { measurements, model } = set;
  const { failures } = measurements;
  return (
    <section aria-label={sideNames[name] + " set"}>
      <h5>{sideNames[name]}</h5>
      <ul>
        <li>
          Model:{" "}
          {model
            ? `${model.alias}, revision ${model.revision}, as the queue reported`
            : "Not verified"}
        </li>
        {model && <li>Model file SHA-256: {model.sha256}</li>}
        <li>Runtime: {set.runtime_builds.join(", ") || "Unknown"}</li>
        <li>Independent passes: {measurements.independent_pass_count}</li>
        <li>Independent answers: {measurements.independent_answer_count}</li>
        <li>Saved answers, not counted: {measurements.saved_answer_count}</li>
        <li>Provider calls: {measurements.call_count}</li>
        <li>Rejected answers: {failures.rejected}</li>
        <li>Requests without an answer: {failures.no_answer}</li>
        <li>Not sent, page without text: {failures.not_sent}</li>
        <li>Active time: {seconds(measurements.active)}</li>
        <li>Queue delay: {seconds(measurements.queue)}</li>
        <li>
          Correction effort: {measurements.correction_effort ?? "Not measured"}
        </li>
      </ul>
      {set.runs.map((run) => (
        <button
          type="button"
          key={run.run_id}
          onClick={() => onOpenRun(run.run_id)}
        >
          Open {name} run {short(run.run_id)},{" "}
          {run.requested_model ?? "no exact model"},{" "}
          {run.verified ? "verified" : "not verified"}
        </button>
      ))}
    </section>
  );
}

function ScoreChanges({ scored }: { scored: Scored }) {
  return (
    <ul>
      <li>
        Passed: {count(scored.baseline.passed)} →{" "}
        {count(scored.candidate.passed)}
      </li>
      {metrics.map(([name, label]) => (
        <li key={name}>
          {label}: {count(scored.baseline[name])} →{" "}
          {count(scored.candidate[name])}
        </li>
      ))}
    </ul>
  );
}

/** Everything the server found, with the verdict first. `onOpenRun` shows the evidence. */
function ReportView({
  report,
  onOpenRun,
}: {
  report: Report;
  onOpenRun: OpenRun;
}) {
  const { splits, dataset, versions } = report;
  return (
    <>
      <Reasons
        title="Missing evidence"
        items={report.failed_prerequisites}
        onOpenRun={onOpenRun}
      />
      <Reasons
        title="What blocks it"
        items={report.blockers}
        onOpenRun={onOpenRun}
      />
      <Reasons
        title="Lower quality"
        items={report.drops}
        onOpenRun={onOpenRun}
      />
      {report.cautions.map((caution) => (
        <p key={caution.code}>Caution: {caution.message}</p>
      ))}
      <h5>Not measured</h5>
      <ul aria-label="Not measured">
        {report.not_measured.map((item) => (
          <li key={item.code}>{item.label}: Not measured</li>
        ))}
      </ul>
      {report.findings.length > 0 && (
        <>
          <h5>Recorded findings</h5>
          <ul>
            {report.findings.map((finding, index) => (
              <li key={index}>
                {findingName(finding.kind)}: {finding.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      {report.not_sent.length > 0 && (
        <>
          <h5>Cases that were not sent</h5>
          <ul>
            {report.not_sent.map((item) => (
              <li key={item.case_id}>
                {item.case_id} · {item.split} · {item.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      {sides.map((name) => (
        <SetDetails
          key={name}
          name={name}
          set={report[name]}
          onOpenRun={onOpenRun}
        />
      ))}
      {splits && (
        <>
          <h5>By split and source</h5>
          <p>
            Baseline → candidate. Each count covers every answer in the set, so
            two passes count a line twice.
          </p>
          {Object.entries(splits).map(([split, scored]) => (
            <section key={split} aria-label={"Split " + split}>
              <h6>
                {split} ({scored.case_count}{" "}
                {scored.case_count === 1 ? "case" : "cases"})
              </h6>
              <ScoreChanges scored={scored} />
              {scored.sources.map((source) => (
                <details key={source.source_family}>
                  <summary>
                    {source.source_family}, {source.changed_cases.length} of{" "}
                    {source.case_count} changed or blocking
                  </summary>
                  <ScoreChanges scored={source} />
                  {source.changed_cases.length > 0 && (
                    <p>
                      Changed or blocking: {source.changed_cases.join(", ")}
                    </p>
                  )}
                </details>
              ))}
            </section>
          ))}
        </>
      )}
      {report.cases.length > 0 && (
        <>
          <h5>Cases</h5>
          <ul>
            {report.cases.map((item) => (
              <li
                key={item.id}
                aria-label={"Compared case " + item.id}
                className={item.changed ? "evaluation-changed" : undefined}
              >
                <strong>{item.id}</strong> · {item.split} ·{" "}
                {report.blockers.some((blocker) => blocker.case_id === item.id)
                  ? "Blocks the verdict"
                  : item.changed
                    ? "Differs between the sets"
                    : "Same in both sets"}
                {sides.map((name) => {
                  const answers = item[name];
                  const open = answers.consistency === "changed";
                  return (
                    <details key={name} open={open}>
                      <summary>
                        {sideNames[name]} answers for {item.id}: passed{" "}
                        {answers.passed.hits} of {answers.passed.total}.{" "}
                        {consistencyWords[answers.consistency]}
                      </summary>
                      <ul>
                        {answers.evidence.map((link) => (
                          <li key={link.attempt_id}>
                            {link.passed ? "Passed" : "Not passed"}{" "}
                            <OpenAnswer
                              link={link}
                              about={item.id}
                              onOpenRun={onOpenRun}
                            />
                          </li>
                        ))}
                      </ul>
                    </details>
                  );
                })}
              </li>
            ))}
          </ul>
        </>
      )}
      <details>
        <summary>Dataset, workflow and versions</summary>
        <ul>
          <li>
            Dataset:{" "}
            {dataset
              ? `${dataset.dataset_version} (${dataset.manifest_id})`
              : "Differs between the runs"}
          </li>
          {dataset && <li>Manifest hash: {dataset.manifest_sha256}</li>}
          <li>
            Workflow:{" "}
            {report.workflow
              ? (workflowNames[report.workflow] ?? report.workflow)
              : "Differs between the runs, or no model ran"}
          </li>
          {versions ? (
            Object.entries(versions).map(([name, version]) => (
              <li key={name}>
                {name}: {version}
              </li>
            ))
          ) : (
            <li>Versions: differ between the runs, or no model ran</li>
          )}
          <li>Rules: {report.rules}</li>
        </ul>
      </details>
    </>
  );
}

function VerdictBox({ verdict }: { verdict: Verdict }) {
  return (
    <div
      className="qualification-verdict"
      data-verdict={verdict}
      role="status"
      aria-label="Verdict"
    >
      <h4>{verdictWords[verdict]}</h4>
      {verdict === "eligible_for_review" && (
        <p>
          No worse than the baseline on these fixtures. A person still decides.
        </p>
      )}
      <p>Advice from synthetic fixtures. Nothing here changes a model.</p>
    </div>
  );
}

/** Chooses two sets of saved runs, shows the server's advice about them and keeps it. */
export function QualificationReport({
  runs,
  onOpenRun,
}: {
  runs: RunChoice[];
  onOpenRun: OpenRun;
}) {
  const [chosen, setChosen] = useState<
    Record<string, { side: SideName; run: RunChoice }>
  >({});
  const [findings, setFindings] = useState<Array<Finding & { key: number }>>(
    [],
  );
  const [report, setReport] = useState<Report | null>(null);
  const [comparing, setComparing] = useState(false);
  // Each reason is kept for the choice it was written about.
  const [rationales, setRationales] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Saved[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [listError, setListError] = useState("");
  const [opened, setOpened] = useState<Qualification | null>(null);
  const { read, error, setError } = usePanelRequest();
  const saving = usePanelRequest();
  // Counts changes to the choice, so a reply about an earlier one is dropped.
  const choice = useRef(0);
  const latestOpen = useRef(0);
  const latestList = useRef(0);
  const nextKey = useRef(0);
  const openedLine = useRef<HTMLHeadingElement>(null);

  /** The shown verdict belongs to the runs and findings it was asked for. */
  function changed() {
    choice.current++;
    setReport(null);
    setComparing(false);
    setError("");
    saving.setError("");
  }

  const load = useCallback(async () => {
    const ticket = ++latestList.current;
    try {
      const reply = await read<{
        qualifications: Saved[];
        qualifications_truncated: boolean;
      }>("/evaluation-qualifications");
      if (!reply || ticket !== latestList.current) return;
      setSaved(reply.qualifications);
      setTruncated(reply.qualifications_truncated);
      setListError("");
    } catch (e) {
      if (ticket === latestList.current)
        setListError(
          "The saved qualifications could not be loaded. " + errorText(e),
        );
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (opened) openedLine.current?.focus();
  }, [opened]);

  // A chosen run stays listed when newer runs push it off the panel's list.
  const listed = new Set(runs.map((run) => run.run_id));
  const choices = [
    ...runs,
    ...Object.values(chosen)
      .map(({ run }) => run)
      .filter((run) => !listed.has(run.run_id)),
  ];
  const idsOf = (side: SideName) =>
    choices
      .filter((run) => chosen[run.run_id]?.side === side)
      .map((run) => run.run_id);
  const body = {
    variable: "model",
    baseline_run_ids: idsOf("baseline"),
    candidate_run_ids: idsOf("candidate"),
    findings: findings.map(({ kind, reason }) => ({ kind, reason })),
  };
  const about = JSON.stringify(body);
  const rationale = rationales[about] ?? "";
  const blocked = [
    ...sides.flatMap((side) => {
      const { length } = idsOf(side);
      if (length === 0) return [`Choose at least one ${side} run.`];
      return length > MOST_RUNS
        ? [`Choose at most ${MOST_RUNS} ${side} runs.`]
        : [];
    }),
    ...findings.flatMap((finding, index) =>
      finding.reason.trim()
        ? []
        : [`Write what was seen for finding ${index + 1}, or remove it.`],
    ),
  ];

  async function compare() {
    const ticket = ++choice.current;
    setReport(null);
    setComparing(true);
    setError("");
    saving.setError("");
    try {
      const reply = await read<Report>("/evaluation-runs/compare", body);
      if (reply && ticket === choice.current) setReport(reply);
    } catch (e) {
      if (ticket === choice.current)
        setError("The sets could not be compared. " + errorText(e));
    } finally {
      if (ticket === choice.current) setComparing(false);
    }
  }

  async function open(id: string, context: string) {
    const ticket = ++latestOpen.current;
    setError("");
    try {
      const reply = await read<Qualification>(
        "/evaluation-qualifications/" + encodeURIComponent(id),
      );
      if (reply && ticket === latestOpen.current) setOpened(reply);
    } catch (e) {
      if (ticket === latestOpen.current) setError(`${context} ${errorText(e)}`);
    }
  }

  const needsReason = report?.verdict === "needs_rationale";
  const unfinished =
    !!report &&
    sides.some((side) =>
      report[side].runs.some((run) =>
        ["pending", "running"].includes(run.state),
      ),
    );
  const saveBlocked = unfinished
    ? "Wait until every chosen run has ended, then compare again."
    : needsReason && !rationale.trim()
      ? "Write why the lower quality is acceptable."
      : "";

  const save = () =>
    saving.run(async () => {
      const ticket = choice.current;
      const result = await saving
        .write<{ qualification_id: string }>(
          "/evaluation-qualifications",
          "POST",
          { ...body, ...(needsReason && { rationale }) },
        )
        .catch((e) => {
          throw new Error(
            (isFinal(e)
              ? "The qualification was not saved. "
              : "The qualification may not have been saved. Saving it again keeps one copy. ") +
              errorText(e),
          );
        });
      if (!result) return;
      if (ticket === choice.current) {
        choice.current++;
        setReport(null);
        setRationales(({ [about]: _, ...rest }) => rest);
      }
      void load();
      await open(
        result.qualification_id,
        "The qualification was saved, but it could not be opened.",
      );
    });

  const outdated =
    opened &&
    (opened.saved.verdict !== opened.report.verdict ||
      opened.saved.rules !== opened.report.rules);

  return (
    <section aria-label="Compare two models" className="qualification">
      <h3>Compare two models</h3>
      <p>
        Comparing: model. Each set needs two passes of an exact run, without
        saved answers.
      </p>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={saving.busy}>
        <legend>Runs</legend>
        {choices.length === 0 && <p>There is no live run to choose.</p>}
        {choices.map((run) => (
          <label key={run.run_id}>
            {run.name} · {run.state}
            <select
              aria-label={"Use of run " + run.name}
              value={chosen[run.run_id]?.side ?? ""}
              onChange={(e) => {
                const side = e.target.value as SideName | "";
                setChosen(({ [run.run_id]: _, ...rest }) =>
                  side ? { ...rest, [run.run_id]: { side, run } } : rest,
                );
                changed();
              }}
            >
              <option value="">Not used</option>
              {sides.map((side) => (
                <option key={side} value={side}>
                  {sideNames[side]}
                </option>
              ))}
            </select>
          </label>
        ))}
      </fieldset>
      <fieldset disabled={saving.busy}>
        <legend>What you saw in the candidate’s answers</legend>
        <p>
          Runs do not measure these. With any one recorded, the candidate is
          never eligible.
        </p>
        {findings.map((finding, index) => {
          const change = (values: Partial<Finding>) => {
            setFindings((all) =>
              all.map((item) =>
                item.key === finding.key ? { ...item, ...values } : item,
              ),
            );
            changed();
          };
          return (
            <fieldset key={finding.key} className="qualification-finding">
              <legend>Finding {index + 1}</legend>
              <label>
                Kind of finding {index + 1}
                <select
                  value={finding.kind}
                  onChange={(e) => change({ kind: e.target.value })}
                >
                  {findingKinds.map(([kind, label]) => (
                    <option key={kind} value={kind}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                What was seen for finding {index + 1}
                <textarea
                  value={finding.reason}
                  maxLength={2000}
                  onChange={(e) => change({ reason: e.target.value })}
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  setFindings((all) =>
                    all.filter((item) => item.key !== finding.key),
                  );
                  changed();
                }}
              >
                Remove finding {index + 1}
              </button>
            </fieldset>
          );
        })}
        <button
          type="button"
          disabled={findings.length >= MOST_FINDINGS}
          onClick={() => {
            setFindings((all) => [
              ...all,
              { key: nextKey.current++, kind: findingKinds[0][0], reason: "" },
            ]);
            changed();
          }}
        >
          Add a finding
        </button>
        {findings.length >= MOST_FINDINGS && (
          <p>{MOST_FINDINGS} findings is the most one comparison takes.</p>
        )}
      </fieldset>
      <button
        type="button"
        disabled={saving.busy || comparing || blocked.length > 0}
        onClick={() => void compare()}
      >
        Compare the two sets
      </button>
      {blocked.map((reason) => (
        <p role="status" key={reason}>
          {reason}
        </p>
      ))}
      {comparing && <p role="status">Comparing the two sets.</p>}
      {report && (
        <section aria-label="Comparison of the two sets">
          <VerdictBox verdict={report.verdict} />
          <ReportView report={report} onOpenRun={onOpenRun} />
          {needsReason && (
            <label>
              Why the lower quality is acceptable
              <textarea
                value={rationale}
                maxLength={2000}
                disabled={saving.busy}
                onChange={(e) =>
                  setRationales((all) => ({ ...all, [about]: e.target.value }))
                }
              />
            </label>
          )}
          <button
            type="button"
            disabled={saving.busy || saveBlocked !== ""}
            onClick={() => void save()}
          >
            Save this qualification
          </button>
          {saveBlocked && <p role="status">{saveBlocked}</p>}
          {saving.busy && <p role="status">Saving the qualification.</p>}
        </section>
      )}
      {saving.error && <p role="alert">{saving.error}</p>}
      <h4>Saved qualifications</h4>
      {listError && <p role="alert">{listError}</p>}
      {!saved ? (
        listError ? (
          <button
            type="button"
            onClick={() => {
              setListError("");
              void load();
            }}
          >
            Retry loading saved qualifications
          </button>
        ) : (
          <p>Loading saved qualifications…</p>
        )
      ) : (
        <>
          {saved.length === 0 && <p>No qualifications saved.</p>}
          {truncated && (
            <p>Showing the latest {saved.length} qualifications.</p>
          )}
          <ul>
            {saved.map((item) => (
              <li key={item.qualification_id}>
                <button
                  type="button"
                  aria-current={
                    item.qualification_id === opened?.qualification_id ||
                    undefined
                  }
                  onClick={() =>
                    void open(
                      item.qualification_id,
                      "The qualification could not be opened.",
                    )
                  }
                >
                  Open qualification: {named(item)}
                </button>{" "}
                {new Date(item.created_at).toLocaleString()}
              </li>
            ))}
          </ul>
        </>
      )}
      {opened && (
        <section aria-label="Saved qualification">
          <h4 ref={openedLine} tabIndex={-1}>
            Saved qualification {short(opened.qualification_id)}
          </h4>
          <p>
            Saved by {opened.created_by} on{" "}
            {new Date(opened.created_at).toLocaleString()}
          </p>
          {outdated && (
            <p>
              Saved as “{verdictWords[opened.saved.verdict]}” under rules{" "}
              {opened.saved.rules}. The rules have changed since. Under{" "}
              {opened.report.rules} the same runs give:
            </p>
          )}
          <VerdictBox verdict={opened.report.verdict} />
          <p>Written reason: {opened.rationale ?? "None"}</p>
          <ReportView report={opened.report} onOpenRun={onOpenRun} />
        </section>
      )}
    </section>
  );
}
