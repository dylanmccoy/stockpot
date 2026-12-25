import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Line, Recipe, Reply } from "./api";
import { sliceCodePoints } from "./codePoints";
import type { Amount } from "./IngredientReview";
import type { Convention, EvidenceInput } from "./measurementApi";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { Select } from "./parts/Field";
import { Problem } from "./parts/Section";
import { Failed, Loading } from "./parts/States";
import {
  errorText,
  isFinal,
  LateSaveContext,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";
import { usePoll } from "./usePoll";

export type SpanReview = Reply<"WordingReview">;
export type Term = Reply<"MeasuredTerm">;
type Field = Term["field"];

/** A review as its recipe lists it. */
type ReviewSummary = Pick<SpanReview, "id" | "state" | "ingredient_id">;
type LineReview = { blocked: string | null; problem: string | null };

const TASK = "measurement-spans";
const DISCLOSURE =
  "Sends this line to the local AI queue on this computer, which may keep it.";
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

function statusText({ ranking, ranking_blocked }: SpanReview) {
  if (!ranking) return ranking_blocked ?? "Not reviewed.";
  const { state, problem, reason } = ranking;
  switch (state) {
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

const CONVENTIONS: Array<[Convention, string]> = [
  ["us_customary", "US customary"],
  ["metric", "Metric"],
  ["uk", "UK imperial"],
];
/** How a food is tracked, in the words of a cook. */
const TRACKED: Record<string, string> = {
  quantity: "by amount",
  presence: "only whether you have it",
  always: "always there",
  untracked: "not at all",
};

/**
 * Checks how the amount in a line was read, with the local AI if the cook asks for it. It reads
 * what is open once it is on screen.
 */
export function SpanReviewPanel({
  recipe,
  line,
  onChange,
  onSaved,
}: {
  recipe: Recipe;
  line: Line;
  onChange: (recipe: Recipe) => void;
  /** The measurement was saved, and the recipe on the page is the new one. */
  onSaved: () => void;
}) {
  const [found, setFound] = useState<LineReview | null>(null);
  const [view, setView] = useState<SpanReview | null>(null);
  const [ticked, setTicked] = useState<number[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [notice, setNotice] = useState("");
  const [convention, setConvention] = useState<Convention>("us_customary");
  const [estimated, setEstimated] = useState("");
  const [preview, setPreview] = useState<{
    digest: string;
    mode: string;
    next: string;
  } | null>(null);
  const {
    read,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  const base = "/recipes/" + recipe.id + "/food-proposals";
  /** For a reply that comes after this was closed. */
  const reloadPage = useContext(LateSaveContext);
  /** The recipe on the page is known to be old. */
  const [unloaded, setUnloaded] = useState(false);

  /** The recipe as it is now goes on the page. */
  async function reload(problem: string) {
    try {
      const latest = await read<Recipe>("/recipes/" + recipe.id);
      setUnloaded(false);
      if (latest) onChange(latest);
      else reloadPage();
      return true;
    } catch {
      setUnloaded(true);
      setError(problem);
      return false;
    }
  }

  /** Controls stay disabled while anything is in flight. A refusal keeps what was ticked. */
  const run = (action: () => Promise<void>) =>
    runOnce(async () => {
      setNotice("");
      try {
        await action();
      } catch (e) {
        const why = whyRefused(e);
        if (why?.code === "recipe_changed" || why?.applied_revision) {
          const changed = why.code === "recipe_changed";
          const loaded = await reload(
            changed
              ? "Someone else changed this recipe, so nothing was saved. Their version could not be loaded."
              : "The recipe has changed and could not be loaded.",
          );
          if (changed)
            return loaded
              ? setNotice(
                  "Someone else changed this recipe, so nothing was saved. The page shows their version now.",
                )
              : undefined;
        }
        // Closed somewhere else. Its parts and ticks stay on screen, with nothing left to do to it.
        const state = why?.state as SpanReview["state"] | undefined;
        if (state) setView((shown) => shown && { ...shown, state });
        if (!why?.proposal_id) throw e;
        const existing = await read<SpanReview>(
          "/food-proposals/" + why.proposal_id,
        );
        if (existing) setView(existing);
      }
    });

  const reading = currentReading(line);
  const offered =
    reading !== undefined &&
    (!reading?.requirements.length || !!reading.unresolved.length);

  const [failed, setFailed] = useState("");
  const load = useCallback(async () => {
    setFailed("");
    try {
      const found = await read<{
        proposals: ReviewSummary[];
        line: LineReview;
      }>(
        base +
          "?task=" +
          TASK +
          "&ingredient_id=" +
          encodeURIComponent(line.id!),
      );
      if (!found) return;
      const listed = found.proposals.find(
        (p) => p.state === "open" && p.ingredient_id === line.id,
      );
      const shown = listed
        ? await read<SpanReview>("/food-proposals/" + listed.id)
        : null;
      if (listed && !shown) return;
      setFound(found.line);
      setView(shown);
    } catch (e) {
      setFailed(errorText(e));
    }
  }, [read, base, line.id]);
  useEffect(() => {
    if (offered) void load();
  }, [load, offered, recipe.revision_id]);

  const start = () =>
    run(async () => {
      const next = await write<SpanReview>(base, "POST", {
        base_revision: recipe.revision_id,
        ingredient_id: line.id,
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
        setError("Look at both versions of the line below, then approve.");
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
      setView(null);
      setTicked([]);
      onSaved();
      await reload(
        "The measurement was saved, but this page could not reload the recipe.",
      );
    });

  const estimate = () =>
    run(async () => {
      const offered = view!.suggestions.knowledge!;
      const evidence: EvidenceInput = {
        ...offered,
        convention: offered.convention ?? convention,
        certainty: "estimated",
        provenance: "accepted_estimate",
        unit_kind: null,
        package_size: null,
        supersedes: null,
      };
      if (await write("/measurements/evidence", "POST", evidence))
        setEstimated(view!.id);
    });

  const tracking = () => ({
    scope: "food",
    target: view!.suggestions.tracking!.food_id,
    mode: view!.suggestions.tracking!.mode,
  });

  const previewTracking = () =>
    run(async () => {
      const result = await read<{
        preview_digest: string;
        affected: Array<{ mode: string; next_mode: string }>;
      }>("/stock/settings/preview", tracking());
      if (result)
        setPreview({
          digest: result.preview_digest,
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
          preview_digest: preview!.digest,
        });
      } catch (e) {
        // A refusal retires the preview. A lost reply keeps it, so the retry reuses its key.
        if (isFinal(e)) setPreview(null);
        throw e;
      }
      if (!done) return;
      setPreview(null);
      setNotice("Tracking changed.");
      const next = await read<SpanReview>("/food-proposals/" + view!.id);
      if (next) setView(next);
    });

  const live = view?.state === "open" && view.ranking?.done === false;
  const viewId = view?.id;
  // What was ticked belongs to one review. Another one numbers its own terms.
  useEffect(() => {
    setTicked([]);
    setReviewed(false);
    setPreview(null);
  }, [viewId]);
  usePoll({
    watch: live && viewId ? viewId : null,
    ask: () => read<SpanReview>("/food-proposals/" + viewId),
    show: (next) => setView(next.state === "open" ? next : null),
  });

  // The pressed button can be gone after an answer, and then the focus stays here.
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (busy)
      pressed.current ||= !!box.current?.contains(document.activeElement);
    else if (pressed.current) {
      pressed.current = false;
      if (!box.current?.contains(document.activeElement)) box.current?.focus();
    }
  }, [busy]);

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

  if (!offered)
    return (
      <p className="text-quiet">
        {reading === undefined
          ? "This line changed after it was read. Check it in the editor."
          : "All of this line was read, so there is nothing to check."}
      </p>
    );
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-label={"Measurement of " + line.text}
      className="grid justify-items-start gap-3"
    >
      {error && <Problem>{error}</Problem>}
      {notice && <p role="status">{notice}</p>}
      {(unloaded || behind) && (
        <Button
          aria-label={"Load the latest recipe for " + line.text}
          onClick={() =>
            void run(async () => {
              await reload("The recipe could not be loaded.");
            })
          }
        >
          Load the latest recipe
        </Button>
      )}
      {failed && (
        <Failed title="This could not load." onRetry={() => void load()}>
          <p>{failed}</p>
        </Failed>
      )}
      {!found && !failed && <Loading words="Looking for an earlier check…" />}
      {found?.problem && <p role="status">{found.problem}</p>}
      {found && !found.problem && (
        <>
          {(!view || stale) && (
            <>
              {(outdated || behind) && (
                <p role="status">
                  The recipe changed since this review. Review it again.
                </p>
              )}
              {closed && !outdated && (
                <p role="status">This review was closed somewhere else.</p>
              )}
              <p>{DISCLOSURE}</p>
              <Button
                disabled={busy || !!found.blocked || behind}
                focusableWhenDisabled={busy}
                aria-label={"Review with local AI: " + line.text}
                onClick={() => void start()}
              >
                Review with local AI
              </Button>
              {found.blocked && <p>{found.blocked}</p>}
            </>
          )}
          {view && !outdated && (
            <>
              {view.frozen.conflict && (
                <fieldset className="grid gap-2">
                  <legend className="float-left font-semibold">
                    The web page and its data disagree
                  </legend>
                  <p>The page says “{view.frozen.conflict.visible}”.</p>
                  <p>
                    Its data says{" "}
                    {view.frozen.conflict.structured
                      .map((text) => "“" + text + "”")
                      .join(", ")}
                    .
                  </p>
                  <Checkbox
                    checked={reviewed}
                    onChange={(e) => setReviewed(e.target.checked)}
                  >
                    I looked at both versions of {line.text}
                  </Checkbox>
                </fieldset>
              )}
              <p role="status">{statusText(view)}</p>
              {live && !view.worker.alive && (
                <p>
                  The part of Stockpot that asks the local AI is not running, so
                  this waits.
                </p>
              )}
              {!stale &&
                view.ranking?.state !== "complete" &&
                view.ranking?.done !== false && (
                  <Button
                    disabled={busy || !view.can_rank}
                    focusableWhenDisabled={busy}
                    aria-label={
                      (view.ranking ? "Retry review: " : "Send for review: ") +
                      line.text
                    }
                    onClick={() =>
                      void act("rank", { job_id: view.ranking?.job_id ?? null })
                    }
                  >
                    {view.ranking ? "Retry review" : "Send for review"}
                  </Button>
                )}
              {!!terms.length && (
                <>
                  <p>{marked(view.frozen.text, terms)}</p>
                  {!!accepted.length && (
                    <>
                      <h4 className="font-semibold">Accepted</h4>
                      <ul>
                        {accepted.map((term) => (
                          <li key={term.id}>
                            <Checkbox
                              disabled={busy || stale}
                              checked={ticked.includes(term.id)}
                              onChange={(e) =>
                                setTicked(
                                  e.target.checked
                                    ? [...ticked, term.id]
                                    : ticked.filter((id) => id !== term.id),
                                )
                              }
                            >
                              {named(term)}
                            </Checkbox>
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
                      <h4 className="font-semibold">Not resolved</h4>
                      <ul className="grid gap-1">
                        {unresolved.map((term) => (
                          <li key={term.id}>
                            {named(term)} ·{" "}
                            {REASONS[term.reason as keyof typeof REASONS]}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                  {!!rejected.length && (
                    <>
                      <h4 className="font-semibold">Rejected</h4>
                      <ul className="grid gap-2">
                        {rejected.map((term) => (
                          <li
                            key={term.id}
                            className="grid justify-items-start gap-2"
                          >
                            <span>
                              {named(term)} · {term.message}
                            </span>
                            {term.can_retry && !stale && (
                              <Button
                                disabled={busy}
                                focusableWhenDisabled
                                aria-label={"Retry this part: " + named(term)}
                                onClick={() =>
                                  void act("retry-term", {
                                    job_id: view.ranking?.job_id ?? null,
                                    term: term.id,
                                  })
                                }
                              >
                                Retry this part
                              </Button>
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
                    <Card className="w-full p-4">
                      <fieldset className="grid justify-items-start gap-3">
                        <legend className="float-left font-semibold">
                          Suggested estimate for {line.text}
                        </legend>
                        <p>
                          {measure(knowledge.from_amount)} ={" "}
                          {measure(knowledge.to_amount)} of {knowledge.food}
                        </p>
                        {!knowledge.convention && (
                          <Select
                            label={"Convention for this estimate: " + line.text}
                            value={convention}
                            onChange={(e) =>
                              setConvention(e.target.value as Convention)
                            }
                          >
                            {CONVENTIONS.map(([value, name]) => (
                              <option key={value} value={value}>
                                {name}
                              </option>
                            ))}
                          </Select>
                        )}
                        {estimated === view.id ? (
                          <p role="status">Estimate saved.</p>
                        ) : (
                          <Button
                            disabled={busy || stale}
                            focusableWhenDisabled={busy}
                            aria-label={"Save as an estimate: " + line.text}
                            onClick={() => void estimate()}
                          >
                            Save as an estimate
                          </Button>
                        )}
                      </fieldset>
                    </Card>
                  )}
                  {suggested && (
                    <Card className="w-full p-4">
                      <fieldset className="grid justify-items-start gap-3">
                        <legend className="float-left font-semibold">
                          Suggested tracking for {suggested.name}
                        </legend>
                        <p>
                          {suggested.name} is tracked by amount, and this unit
                          cannot be counted. You can track only whether you have
                          it.
                        </p>
                        {preview ? (
                          <>
                            <p>
                              Now {TRACKED[preview.mode] ?? preview.mode}, then{" "}
                              {TRACKED[preview.next] ?? preview.next}.
                            </p>
                            <Button
                              disabled={busy}
                              focusableWhenDisabled
                              aria-label={
                                "Confirm tracking change for " + suggested.name
                              }
                              onClick={() => void confirmTracking()}
                            >
                              Confirm
                            </Button>
                          </>
                        ) : (
                          <Button
                            disabled={busy}
                            focusableWhenDisabled
                            aria-label={
                              "Preview tracking change for " + suggested.name
                            }
                            onClick={() => void previewTracking()}
                          >
                            Preview tracking change
                          </Button>
                        )}
                      </fieldset>
                    </Card>
                  )}
                  {!!selected.length && !closed && (
                    <Card tone="notice" className="w-full p-4">
                      <fieldset className="grid gap-3">
                        <legend className="float-left font-semibold">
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
                        <div className="flex flex-wrap gap-2">
                          <Button
                            look="main"
                            disabled={busy || stale}
                            focusableWhenDisabled={busy}
                            aria-label={
                              "Approve selected parts of " + line.text
                            }
                            onClick={() =>
                              void approve(selected.map((term) => term.id))
                            }
                          >
                            Approve selected parts
                          </Button>
                          <Button
                            disabled={busy}
                            aria-label={"Clear selection for " + line.text}
                            onClick={() => {
                              setTicked([]);
                              box.current?.focus();
                            }}
                          >
                            Clear selection
                          </Button>
                        </div>
                      </fieldset>
                    </Card>
                  )}
                </>
              )}
              {!closed && (
                <Button
                  look="bare"
                  disabled={busy}
                  focusableWhenDisabled
                  aria-label={"Keep unresolved measurement: " + line.text}
                  onClick={() => void act("cancel", {})}
                >
                  Keep unresolved
                </Button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
