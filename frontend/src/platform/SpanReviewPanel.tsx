import { useEffect, useState, type ReactNode } from "react";
import { RequestError, type Line, type Recipe } from "./api";
import { sliceCodePoints } from "./codePoints";
import type { Amount } from "./IngredientReview";
import {
  useMeasurementSession,
  useSaveEvidence,
  type Convention,
} from "./measurementApi";
import { refusedDetail, useGuardedRequest } from "./useGuardedRequest";
import "./SpanReviewPanel.css";

type Field =
  | "quantity"
  | "unit"
  | "size"
  | "food"
  | "preparation"
  | "equivalent"
  | "yield"
  | "other";
export type Term = {
  id: number;
  field: Field;
  start: number;
  end: number;
  /** Cut from the frozen line. Null when the offsets lie outside it. */
  text: string | null;
  kind: string;
  value: string | null;
  reason: "unfamiliar" | "ambiguous" | "conflicting" | "unsupported" | null;
  state: "accepted" | "unresolved" | "rejected";
  code: string | null;
  message: string | null;
  opaque: boolean;
  can_retry: boolean;
};
export type SpanReview = {
  id: string;
  revision_id: string;
  occurrence_id: string;
  state: "open" | "approved" | "cancelled" | "superseded";
  stale: boolean;
  frozen: {
    text: string;
    conflict: { visible: string; structured: string[] } | null;
  };
  ranking: {
    state: string;
    attempt: number;
    problem: string | null;
    reason: string | null;
    can_rank: boolean;
  };
  worker: { alive: boolean };
  review: { terms: Term[] } | null;
  suggestions: {
    knowledge: null | {
      food: string;
      food_id: string | null;
      form: string;
      state: string;
      basis: "consumption";
      convention: Convention | null;
      context: string;
      source: string;
      from_amount: Amount;
      to_amount: Amount;
    };
    tracking: null | { food_id: string; name: string; mode: "presence" };
  };
  challenge: { id: string } | null;
};
type LineReview = { blocked: string | null; problem: string | null };

const TASK = "measurement-spans";
const DISCLOSURE =
  "Sends this line to the local AI queue on this computer, which may keep it.";
const LIVE = ["queued", "sending", "submitted"];
const POLL_MS = 3000;
const FIELDS: Record<Field, string> = {
  quantity: "Amount",
  unit: "Unit",
  size: "Size",
  food: "Food",
  preparation: "Preparation",
  equivalent: "Equivalent",
  yield: "Yield",
  other: "Other",
};
const REASONS = {
  unfamiliar: "This wording is not known.",
  ambiguous: "This could mean more than one thing.",
  conflicting: "The line gives more than one amount or unit.",
  unsupported: "This needs evidence before it can be used.",
};

function statusText({ state, problem, reason }: SpanReview["ranking"]) {
  switch (state) {
    case "not_sent":
      return reason || "Not reviewed.";
    case "queued":
      return problem === "queue_unreachable"
        ? "Waiting for the local queue to be reachable."
        : "Queued to send.";
    case "sending":
      return "Sending to the local queue.";
    case "submitted":
      return problem === "poll_failed"
        ? "Cannot reach the local queue. Still waiting."
        : "Waiting in the local queue.";
    case "complete":
      return "Review complete.";
    case "uncertain":
      return "Needs attention. The queue may already hold this request. Retrying may run it twice.";
    case "cancelled":
      return "Review cancelled.";
    case "superseded":
      return "The recipe changed before the review was sent.";
    default:
      return (
        (problem === "invalid_result"
          ? "The answer was rejected. "
          : "Review failed. ") + (reason ?? "")
      ).trim();
  }
}

const named = (term: Term) =>
  FIELDS[term.field] +
  (term.text === null ? " outside the line" : " “" + term.text + "”");
const measure = (amount: Amount) =>
  (amount.approximate ? "about " : "") + amount.value + " " + amount.unit;

/** The line with one mark per term. A term that overlaps an earlier mark is only listed. */
function marked(line: string, terms: Term[]) {
  const order = { accepted: 0, unresolved: 1, rejected: 2 };
  const marks: Term[] = [];
  for (const term of [...terms].sort(
    (a, b) => order[a.state] - order[b.state],
  )) {
    if (
      term.text !== null &&
      !marks.some((other) => term.start < other.end && other.start < term.end)
    )
      marks.push(term);
  }
  const parts: ReactNode[] = [];
  let at = 0;
  for (const term of marks.sort((a, b) => a.start - b.start)) {
    parts.push(
      sliceCodePoints(line, at, term.start),
      <mark key={term.id} data-state={term.state}>
        {sliceCodePoints(line, term.start, term.end)}
      </mark>,
    );
    at = term.end;
  }
  parts.push(sliceCodePoints(line, at));
  return parts;
}

/** A saved reading that still describes its line, null without one and undefined when it is out of date. */
function currentReading(line: Line) {
  const reading = line.interpretation;
  if (!reading) return null;
  const stale =
    reading.needs_review ||
    (!!reading.source_text && reading.source_text !== line.text);
  return stale ? undefined : reading;
}

export function SpanReviewPanel({
  recipe,
  line,
  hideActions,
  onChange,
  onEdit,
  onUnauthorized,
}: {
  recipe: Recipe;
  line: Line;
  /** Kitchen view hides editing and keeps it mounted. */
  hideActions?: boolean;
  onChange: (recipe: Recipe) => void;
  onEdit: () => void;
  onUnauthorized: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<LineReview | null>(null);
  const [view, setView] = useState<SpanReview | null>(null);
  const [ticked, setTicked] = useState<number[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(0);
  const [saved, setSaved] = useState(false);
  const [moved, setMoved] = useState(false);
  const [convention, setConvention] = useState<Convention>("us_customary");
  const [estimated, setEstimated] = useState("");
  const [preview, setPreview] = useState<{
    token: string;
    mode: string;
    next: string;
  } | null>(null);
  const busy = pending > 0;
  const { send, write, mounted } = useGuardedRequest(onUnauthorized);
  const saveEvidence = useSaveEvidence();
  const alive = useMeasurementSession();
  const base = "/recipes/" + recipe.id + "/food-proposals";

  /** Controls stay disabled while anything is in flight. A refusal keeps what was ticked. */
  async function run(action: () => Promise<void>) {
    setPending((count) => count + 1);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      if (!mounted.current || !alive()) return;
      if (e instanceof RequestError && e.status === 401) onUnauthorized();
      const detail = refusedDetail(e) as
        | {
            proposal_id?: string;
            state?: string;
            current_revision?: string;
            applied_revision?: string | null;
          }
        | undefined;
      if (detail?.current_revision || detail?.applied_revision) setMoved(true);
      // Closed somewhere else. Its parts and ticks stay on screen, with nothing left to do to it.
      const state = detail?.state as SpanReview["state"] | undefined;
      if (state) setView((shown) => shown && { ...shown, state });
      try {
        if (detail?.proposal_id) {
          const existing = await send<SpanReview>(
            "/food-proposals/" + detail.proposal_id,
          );
          if (existing) setView(existing);
        } else setError(e instanceof Error ? e.message : "Request failed");
      } catch (failed) {
        if (mounted.current)
          setError(failed instanceof Error ? failed.message : "Request failed");
      }
    } finally {
      if (mounted.current) setPending((count) => count - 1);
    }
  }

  async function load() {
    const listed = await send<{ proposals: SpanReview[]; line: LineReview }>(
      base + "?task=" + TASK + "&occurrence_id=" + encodeURIComponent(line.id!),
    );
    if (!listed) return;
    setFound(listed.line);
    setView(
      listed.proposals.find(
        (p) => p.state === "open" && p.occurrence_id === line.id,
      ) ?? null,
    );
  }

  async function reload(afterSave: boolean) {
    try {
      const latest = await send<Recipe>("/recipes/" + recipe.id);
      if (latest) onChange(latest);
    } catch {
      if (mounted.current)
        setError(
          afterSave
            ? "The measurement was saved, but this page could not reload the recipe."
            : "Could not load the latest recipe.",
        );
    }
  }

  function toggle() {
    setOpen(!open);
    if (open) setSaved(false);
    if (!open && !busy) void run(load);
  }

  const start = () =>
    run(async () => {
      const next = await write<SpanReview>(base, "POST", {
        revision_id: recipe.revision_id,
        occurrence_id: line.id,
        task: TASK,
        choice: null,
        rank: true,
      });
      if (!next) return;
      setView(next);
      setTicked([]);
      setReviewed(false);
    });

  const act = (action: "rank" | "cancel" | "retry-term", body: object) =>
    run(async () => {
      const next = await write<SpanReview>(
        "/food-proposals/" + view!.id + "/" + action,
        "POST",
        body,
      );
      if (!next) return;
      if (next.state === "open") setView(next);
      else {
        setView(null);
        setTicked([]);
      }
    });

  const approve = (terms: number[]) =>
    run(async () => {
      if (view!.frozen.conflict && !reviewed) {
        setError("Review the conflicting source evidence below, then approve.");
        return;
      }
      const done = await write<SpanReview>(
        "/food-proposals/" + view!.id + "/approve-terms",
        "POST",
        {
          base_revision: view!.revision_id,
          terms,
          reviewed_conflict: !!view!.frozen.conflict && reviewed,
        },
      );
      if (!done) return;
      setSaved(true);
      setView(null);
      setTicked([]);
      await reload(true);
    });

  const estimate = () =>
    run(async () => {
      const offered = view!.suggestions.knowledge!;
      await saveEvidence({
        ...offered,
        convention: offered.convention ?? convention,
        certainty: "estimated",
        provenance: "accepted_estimate",
        unit_kind: null,
        package_size: null,
        supersedes: null,
      });
      if (alive()) setEstimated(view!.id);
    });

  const tracking = () => ({
    scope: "food",
    target: view!.suggestions.tracking!.food_id,
    mode: view!.suggestions.tracking!.mode,
  });

  const previewTracking = () =>
    run(async () => {
      const result = await send<{
        token: string;
        affected: Array<{ mode: string; next_mode: string }>;
      }>("/stock/settings/preview", "POST", {
        operation_id: crypto.randomUUID(),
        ...tracking(),
      });
      if (result)
        setPreview({
          token: result.token,
          mode: result.affected[0].mode,
          next: result.affected[0].next_mode,
        });
    });

  const confirmTracking = () =>
    run(async () => {
      let done;
      try {
        done = await write("/stock/settings", "POST", {
          ...tracking(),
          preview_token: preview!.token,
        });
      } catch (e) {
        // A refusal retires the preview. A lost reply keeps it, so the retry reuses its key.
        if (e instanceof RequestError && e.status < 500) setPreview(null);
        throw e;
      }
      if (!done) return;
      setPreview(null);
      setNotice("Tracking changed.");
      const next = await send<SpanReview>("/food-proposals/" + view!.id);
      if (next) setView(next);
    });

  const live =
    open && view?.state === "open" && LIVE.includes(view.ranking.state);
  const viewId = view?.id;
  // What was ticked belongs to one review. Another one numbers its own terms.
  useEffect(() => {
    setTicked([]);
    setReviewed(false);
    setPreview(null);
  }, [viewId]);
  useEffect(() => {
    if (!live || !viewId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = await send<SpanReview>("/food-proposals/" + viewId);
        if (!active || !next) return;
        setView(next.state === "open" ? next : null);
      } catch {
        // The last state stays on screen until the server answers again.
      }
      if (active) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // `send` reads only refs and the callback for a lost session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, viewId]);

  const reading = currentReading(line);
  const offered =
    reading !== undefined &&
    (!reading?.requirements.length || !!reading.unresolved.length);
  // `outdated`: the review is for another revision than this page. `behind`: the recipe was saved elsewhere.
  const outdated = !!view && view.revision_id !== recipe.revision_id;
  const behind = !!view && view.stale && !outdated;
  const closed = !!view && view.state !== "open";
  const stale = outdated || behind || closed;
  const terms = view?.review?.terms ?? [];
  const accepted = terms.filter((term) => term.state === "accepted");
  const selected = accepted.filter((term) => ticked.includes(term.id));
  const unresolved = terms.filter((term) => term.state === "unresolved");
  const rejected = terms.filter((term) => term.state === "rejected");
  const knowledge = closed ? null : view?.suggestions.knowledge;
  const suggested = closed ? null : view?.suggestions.tracking;

  if (!open && !offered) return null;
  return (
    <div className="span-review" hidden={hideActions}>
      <button
        type="button"
        disabled={!!recipe.archived}
        aria-expanded={open}
        aria-label={"Review measurement: " + line.text}
        onClick={toggle}
      >
        Review measurement
      </button>
      {open && (
        <section aria-label={"Measurement of " + line.text}>
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {saved && <p role="status">Measurement saved.</p>}
          {behind && (
            <p role="status">
              The recipe was saved somewhere else. Load it before approving.
            </p>
          )}
          {((saved && error) || moved || behind) && (
            <button
              type="button"
              aria-label={"Load the latest recipe for " + line.text}
              onClick={() => void run(() => reload(saved))}
            >
              Load the latest recipe
            </button>
          )}
          {found?.problem && <p role="status">{found.problem}</p>}
          {!saved && found && !found.problem && (
            <>
              {(!view || outdated || closed) && (
                <>
                  {outdated && (
                    <p role="status">
                      The recipe changed since this review. Review it again.
                    </p>
                  )}
                  {closed && !outdated && (
                    <p role="status">This review was closed somewhere else.</p>
                  )}
                  <p>{DISCLOSURE}</p>
                  <button
                    type="button"
                    disabled={busy || !!found.blocked}
                    aria-label={"Review with local AI: " + line.text}
                    onClick={() => void start()}
                  >
                    Review with local AI
                  </button>
                  {found.blocked && <p>{found.blocked}</p>}
                </>
              )}
              {view && !outdated && (
                <>
                  {view.frozen.conflict && (
                    <fieldset>
                      <legend>The source page and its metadata disagree</legend>
                      <p>Page: “{view.frozen.conflict.visible}”</p>
                      <p>
                        Metadata:{" "}
                        {view.frozen.conflict.structured
                          .map((text) => "“" + text + "”")
                          .join(", ")}
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          checked={reviewed}
                          onChange={(e) => setReviewed(e.target.checked)}
                        />
                        I reviewed the conflicting evidence for {line.text}
                      </label>
                    </fieldset>
                  )}
                  <p role="status">{statusText(view.ranking)}</p>
                  {LIVE.includes(view.ranking.state) && !view.worker.alive && (
                    <p>
                      The background worker is not running, so nothing will
                      progress.
                    </p>
                  )}
                  {!behind &&
                    !closed &&
                    view.ranking.state !== "complete" &&
                    !LIVE.includes(view.ranking.state) && (
                      <button
                        type="button"
                        disabled={busy || !view.ranking.can_rank}
                        aria-label={
                          (view.ranking.attempt
                            ? "Retry review: "
                            : "Send for review: ") + line.text
                        }
                        onClick={() =>
                          void act("rank", {
                            after_attempt: view.ranking.attempt,
                          })
                        }
                      >
                        {view.ranking.attempt
                          ? "Retry review"
                          : "Send for review"}
                      </button>
                    )}
                  {!!terms.length && (
                    <>
                      <p className="span-review-line">
                        {marked(view.frozen.text, terms)}
                      </p>
                      {!!accepted.length && (
                        <>
                          <h4>Accepted</h4>
                          <ul>
                            {accepted.map((term) => (
                              <li key={term.id}>
                                <label className="span-review-part">
                                  <input
                                    type="checkbox"
                                    disabled={busy || stale}
                                    checked={ticked.includes(term.id)}
                                    onChange={(e) =>
                                      setTicked(
                                        e.target.checked
                                          ? [...ticked, term.id]
                                          : ticked.filter(
                                              (id) => id !== term.id,
                                            ),
                                      )
                                    }
                                  />
                                  {named(term)}
                                </label>
                                {term.opaque && (
                                  <p>Kept as written. Nothing converts it.</p>
                                )}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                      {!!unresolved.length && (
                        <>
                          <h4>Not resolved</h4>
                          <ul>
                            {unresolved.map((term) => (
                              <li key={term.id}>
                                {named(term)} · {REASONS[term.reason!]}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                      {!!rejected.length && (
                        <>
                          <h4>Rejected</h4>
                          <ul>
                            {rejected.map((term) => (
                              <li key={term.id}>
                                {named(term)} · {term.message}
                                {term.can_retry && !stale && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    aria-label={
                                      "Retry this part: " + named(term)
                                    }
                                    onClick={() =>
                                      void act("retry-term", {
                                        after_attempt: view.ranking.attempt,
                                        term: term.id,
                                      })
                                    }
                                  >
                                    Retry this part
                                  </button>
                                )}
                              </li>
                            ))}
                          </ul>
                        </>
                      )}
                      {view.challenge && (
                        <p>Kept on this computer as an unverified example.</p>
                      )}
                      {knowledge && (
                        <fieldset>
                          <legend>Suggested estimate for {line.text}</legend>
                          <p>
                            {measure(knowledge.from_amount)} ={" "}
                            {measure(knowledge.to_amount)} of {knowledge.food}
                          </p>
                          {!knowledge.convention && (
                            <label>
                              Convention for this estimate
                              <select
                                aria-label={
                                  "Convention for this estimate: " + line.text
                                }
                                value={convention}
                                onChange={(e) =>
                                  setConvention(e.target.value as Convention)
                                }
                              >
                                <option value="us_customary">
                                  US customary
                                </option>
                                <option value="metric">Metric</option>
                                <option value="uk">UK imperial</option>
                              </select>
                            </label>
                          )}
                          {estimated === view.id ? (
                            <p role="status">Estimate saved.</p>
                          ) : (
                            <button
                              type="button"
                              disabled={busy || stale}
                              aria-label={"Save as an estimate: " + line.text}
                              onClick={() => void estimate()}
                            >
                              Save as an estimate
                            </button>
                          )}
                        </fieldset>
                      )}
                      {suggested && (
                        <fieldset>
                          <legend>
                            Suggested tracking for {suggested.name}
                          </legend>
                          <p>
                            {suggested.name} is tracked by quantity, and this
                            unit cannot be counted. You can track only whether
                            you have it.
                          </p>
                          {preview ? (
                            <>
                              <p>
                                {suggested.name}: {preview.mode} →{" "}
                                {preview.next}
                              </p>
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={
                                  "Confirm tracking change for " +
                                  suggested.name
                                }
                                onClick={() => void confirmTracking()}
                              >
                                Confirm
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              aria-label={
                                "Preview tracking change for " + suggested.name
                              }
                              onClick={() => void previewTracking()}
                            >
                              Preview tracking change
                            </button>
                          )}
                        </fieldset>
                      )}
                      {!!selected.length && !closed && (
                        <fieldset>
                          <legend>
                            Confirm the measurement for {line.text}
                          </legend>
                          <p>
                            Line: “{view.frozen.text}”. Its wording stays as it
                            is.
                          </p>
                          <p>
                            Parts:{" "}
                            {[...selected]
                              .sort((a, b) => a.start - b.start)
                              .map((term) => "“" + term.text + "”")
                              .join(", ")}
                          </p>
                          <button
                            type="button"
                            disabled={busy || stale}
                            aria-label={
                              "Approve selected parts of " + line.text
                            }
                            onClick={() =>
                              void approve(selected.map((term) => term.id))
                            }
                          >
                            Approve selected parts
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={"Clear selection for " + line.text}
                            onClick={() => setTicked([])}
                          >
                            Clear selection
                          </button>
                        </fieldset>
                      )}
                    </>
                  )}
                  {!closed && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={"Keep unresolved measurement: " + line.text}
                      onClick={() => void act("cancel", {})}
                    >
                      Keep unresolved
                    </button>
                  )}
                </>
              )}
            </>
          )}
          <button
            type="button"
            disabled={!!recipe.archived}
            aria-label={"Edit in the ingredient editor: " + line.text}
            onClick={onEdit}
          >
            Edit in the ingredient editor
          </button>
        </section>
      )}
    </div>
  );
}
