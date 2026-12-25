import { useCallback, useEffect, useRef, useState } from "react";
import {
  CaseRow,
  consistencyWords,
  seconds,
  workflowNames,
  type Reason,
  type Spread,
} from "./QueuedRun";
import { Button } from "./parts/Button";
import { Card, CardButton } from "./parts/Card";
import { Select, TextArea } from "./parts/Field";
import { More } from "./parts/More";
import { Problem, Section } from "./parts/Section";
import { Empty, Failed, Loading } from "./parts/States";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";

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
    <Button
      className="justify-self-start"
      onClick={() => onOpenRun(link.run_id)}
    >
      Open run {short(link.run_id)}, pass {link.repetition}, for {about}
    </Button>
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
    <section aria-label={title} className="grid gap-2">
      <h4 className="text-lg font-bold">{title}</h4>
      <ul className="grid gap-3">
        {items.map((item, index) => {
          const { run_id, repetition, attempt_id, case_id } = item;
          const own =
            run_id && repetition && attempt_id
              ? [{ run_id, repetition, attempt_id }]
              : [];
          return (
            <li key={index} className="grid gap-2 border-t border-line pt-3">
              <p>
                {case_id && (
                  <>
                    <strong className="font-bold">{case_id}</strong> ·{" "}
                    {item.split} ·{" "}
                  </>
                )}
                {item.message}
                {item.reason && ` ${item.reason}`}
              </p>
              {item.line && (
                <blockquote className="border-l-4 border-edge pl-3">
                  {item.line}
                </blockquote>
              )}
              {!!item.reasons?.length && (
                <ul className="grid gap-1">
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
                <Button
                  className="justify-self-start"
                  onClick={() => onOpenRun(run_id)}
                >
                  Open run {short(run_id)}
                </Button>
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
    <section
      aria-label={sideNames[name] + " set"}
      className="grid content-start gap-2"
    >
      <h4 className="text-lg font-bold">{sideNames[name]}</h4>
      <ul className="grid gap-1">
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
        <Button
          key={run.run_id}
          className="justify-self-start"
          onClick={() => onOpenRun(run.run_id)}
        >
          Open {name} run {short(run.run_id)},{" "}
          {run.requested_model ?? "no exact model"},{" "}
          {run.verified ? "verified" : "not verified"}
        </Button>
      ))}
    </section>
  );
}

function ScoreChanges({ scored }: { scored: Scored }) {
  return (
    <ul className="grid gap-1">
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
      <h4 className="text-lg font-bold">Not measured</h4>
      <ul aria-label="Not measured" className="grid gap-1">
        {report.not_measured.map((item) => (
          <li key={item.code}>{item.label}: Not measured</li>
        ))}
      </ul>
      {report.findings.length > 0 && (
        <>
          <h4 className="text-lg font-bold">Recorded findings</h4>
          <ul className="grid gap-1">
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
          <h4 className="text-lg font-bold">Cases that were not sent</h4>
          <ul className="grid gap-1">
            {report.not_sent.map((item) => (
              <li key={item.case_id}>
                {item.case_id} · {item.split} · {item.reason}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {sides.map((name) => (
          <SetDetails
            key={name}
            name={name}
            set={report[name]}
            onOpenRun={onOpenRun}
          />
        ))}
      </div>
      {splits && (
        <>
          <h4 className="text-lg font-bold">By split and source</h4>
          <p>
            Baseline → candidate. Each count covers every answer in the set, so
            two passes count a line twice.
          </p>
          {Object.entries(splits).map(([split, scored]) => (
            <section
              key={split}
              aria-label={"Split " + split}
              className="grid gap-2 border-t border-line pt-3"
            >
              <h5 className="text-base font-semibold">
                {split} ({scored.case_count}{" "}
                {scored.case_count === 1 ? "case" : "cases"})
              </h5>
              <ScoreChanges scored={scored} />
              {scored.sources.map((source) => (
                <More
                  key={source.source_family}
                  title={`${source.source_family}, ${source.changed_cases.length} of ${source.case_count} changed or blocking`}
                >
                  <ScoreChanges scored={source} />
                  {source.changed_cases.length > 0 && (
                    <p>
                      Changed or blocking: {source.changed_cases.join(", ")}
                    </p>
                  )}
                </More>
              ))}
            </section>
          ))}
        </>
      )}
      {report.cases.length > 0 && (
        <>
          <h4 className="text-lg font-bold">Cases</h4>
          <ul className="grid gap-3">
            {report.cases.map((item) => (
              <CaseRow
                key={item.id}
                name={"Compared case " + item.id}
                changed={item.changed}
                title={
                  <>
                    <strong className="font-bold">{item.id}</strong> ·{" "}
                    {item.split} ·{" "}
                    {report.blockers.some(
                      (blocker) => blocker.case_id === item.id,
                    )
                      ? "Blocks the verdict"
                      : item.changed
                        ? "Differs between the sets"
                        : "Same in both sets"}
                  </>
                }
              >
                {sides.map((name) => {
                  const answers = item[name];
                  const open = answers.consistency === "changed";
                  return (
                    <More
                      key={name}
                      open={open}
                      title={`${sideNames[name]} answers for ${item.id}: passed ${answers.passed.hits} of ${answers.passed.total}. ${consistencyWords[answers.consistency]}`}
                    >
                      <ul className="grid gap-2">
                        {answers.evidence.map((link) => (
                          <li
                            key={link.attempt_id}
                            className="flex flex-wrap items-center gap-2"
                          >
                            {link.passed ? "Passed" : "Not passed"}{" "}
                            <OpenAnswer
                              link={link}
                              about={item.id}
                              onOpenRun={onOpenRun}
                            />
                          </li>
                        ))}
                      </ul>
                    </More>
                  );
                })}
              </CaseRow>
            ))}
          </ul>
        </>
      )}
      <More title="Dataset, workflow and versions">
        <ul className="grid gap-1">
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
      </More>
    </>
  );
}

function VerdictBox({ verdict }: { verdict: Verdict }) {
  return (
    <Card
      // Only “Blocked” looks like a failure. The verdict is always written out.
      tone={verdict === "blocked" ? "bad" : "notice"}
      role="status"
      aria-label="Verdict"
      className="grid gap-2 p-4"
    >
      <h3 className="text-xl font-bold">{verdictWords[verdict]}</h3>
      {verdict === "eligible_for_review" && (
        <p>
          No worse than the baseline on these fixtures. A person still decides.
        </p>
      )}
      <p>Advice from synthetic fixtures. Nothing here changes a model.</p>
    </Card>
  );
}

/** Chooses two sets of saved runs, shows the server's advice about them and keeps it. */
export function QualificationReport({
  title = "Compare two models",
  runs,
  onOpenRun,
}: {
  title?: string;
  /** Undefined until they are known. The saved qualifications do not wait for them. */
  runs: RunChoice[] | undefined;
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
  const listed = new Set(runs?.map((run) => run.run_id));
  const choices = [
    ...(runs ?? []),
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
    <Section title={title}>
      <p>
        Comparing: model. Each set needs two passes of an exact run, without
        saved answers.
      </p>
      {error && <Problem>{error}</Problem>}
      {runs && (
        <>
          <fieldset disabled={saving.busy} className="grid w-full gap-3">
            <legend className="mb-2 text-lg font-bold">Runs</legend>
            {choices.length === 0 && <p>There is no live run to choose.</p>}
            {choices.map((run) => (
              <Select
                key={run.run_id}
                label={`${run.name} · ${run.state}`}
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
              </Select>
            ))}
          </fieldset>
          <fieldset disabled={saving.busy} className="grid w-full gap-3">
            <legend className="mb-2 text-lg font-bold">
              What you saw in the candidate’s answers
            </legend>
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
                <fieldset
                  key={finding.key}
                  className="grid gap-3 rounded-lg border border-line p-3"
                >
                  <legend className="px-2 font-semibold">
                    Finding {index + 1}
                  </legend>
                  <Select
                    label={`Kind of finding ${index + 1}`}
                    value={finding.kind}
                    onChange={(e) => change({ kind: e.target.value })}
                  >
                    {findingKinds.map(([kind, label]) => (
                      <option key={kind} value={kind}>
                        {label}
                      </option>
                    ))}
                  </Select>
                  <TextArea
                    label={`What was seen for finding ${index + 1}`}
                    value={finding.reason}
                    maxLength={2000}
                    onChange={(e) => change({ reason: e.target.value })}
                  />
                  <Button
                    className="justify-self-start"
                    disabled={saving.busy}
                    onClick={() => {
                      setFindings((all) =>
                        all.filter((item) => item.key !== finding.key),
                      );
                      changed();
                    }}
                  >
                    Remove finding {index + 1}
                  </Button>
                </fieldset>
              );
            })}
            <Button
              className="justify-self-start"
              disabled={saving.busy || findings.length >= MOST_FINDINGS}
              onClick={() => {
                setFindings((all) => [
                  ...all,
                  {
                    key: nextKey.current++,
                    kind: findingKinds[0][0],
                    reason: "",
                  },
                ]);
                changed();
              }}
            >
              Add a finding
            </Button>
            {findings.length >= MOST_FINDINGS && (
              <p>{MOST_FINDINGS} findings is the most one comparison takes.</p>
            )}
          </fieldset>
          <Button
            look="main"
            disabled={saving.busy || comparing || blocked.length > 0}
            onClick={() => void compare()}
          >
            Compare the two sets
          </Button>
          {blocked.map((reason) => (
            <p role="status" key={reason}>
              {reason}
            </p>
          ))}
        </>
      )}
      {comparing && <p role="status">Comparing the two sets.</p>}
      {report && (
        <section
          aria-label="Comparison of the two sets"
          className="grid w-full gap-4"
        >
          <VerdictBox verdict={report.verdict} />
          <ReportView report={report} onOpenRun={onOpenRun} />
          {needsReason && (
            <TextArea
              label="Why the lower quality is acceptable"
              value={rationale}
              maxLength={2000}
              disabled={saving.busy}
              onChange={(e) =>
                setRationales((all) => ({ ...all, [about]: e.target.value }))
              }
            />
          )}
          <Button
            look="main"
            className="justify-self-start"
            disabled={saving.busy || saveBlocked !== ""}
            onClick={() => void save()}
          >
            Save this qualification
          </Button>
          {saveBlocked && <p role="status">{saveBlocked}</p>}
          {saving.busy && <p role="status">Saving the qualification.</p>}
        </section>
      )}
      {saving.error && <Problem>{saving.error}</Problem>}
      <h3 className="text-lg font-bold">Saved qualifications</h3>
      {!saved ? (
        <div className="w-full">
          {listError ? (
            <Failed title={listError}>
              <Button
                onClick={() => {
                  setListError("");
                  void load();
                }}
              >
                Retry loading saved qualifications
              </Button>
            </Failed>
          ) : (
            <Loading words="Loading saved qualifications…" />
          )}
        </div>
      ) : (
        <>
          {listError && <Problem>{listError}</Problem>}
          {saved.length === 0 && (
            <div className="w-full">
              <Empty title="No qualifications saved." />
            </div>
          )}
          {truncated && (
            <p>Showing the latest {saved.length} qualifications.</p>
          )}
          <ul className="grid w-full gap-2 md:grid-cols-2">
            {saved.map((item) => (
              <li key={item.qualification_id} className="grid">
                <Card opens className="p-3">
                  <CardButton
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
                  </CardButton>
                  <p>{new Date(item.created_at).toLocaleString()}</p>
                </Card>
              </li>
            ))}
          </ul>
        </>
      )}
      {opened && (
        <section
          aria-label="Saved qualification"
          className="grid w-full gap-4 border-t border-line pt-4"
        >
          <h3
            ref={openedLine}
            tabIndex={-1}
            className="text-xl leading-snug font-bold"
          >
            Saved qualification {short(opened.qualification_id)}
          </h3>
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
    </Section>
  );
}
