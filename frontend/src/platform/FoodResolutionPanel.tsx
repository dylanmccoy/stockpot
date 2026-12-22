import { useEffect, useRef, useState } from "react";
import { FoodPicker } from "./Catalog";
import { request, RequestError, type Line, type Recipe } from "./api";
import type { Interpretation } from "./IngredientReview";
import "./FoodResolutionPanel.css";

type Position = { requirement: number; choice: number };
type OpenChoice = Position & { food: string; ranking_blocked: string | null };
/** What the server says a comparison of this line could be about. */
type LineChoices = { choices: OpenChoice[]; problem: string | null };
type Candidate = {
  food_id: string;
  name: string;
  form: string;
  match: "exact" | "satisfies" | "similar";
};
export type FoodProposal = {
  id: string;
  revision_id: string;
  occurrence_id: string;
  choice: Position;
  state: "open" | "approved" | "cancelled" | "superseded";
  stale: boolean;
  frozen: {
    text: string;
    wanted: string;
    reading: Interpretation;
    saves_reading: boolean;
    alternatives: Array<{ food: string; food_id: string | null }>;
    candidates: Candidate[];
    excluded: Array<{
      food_id: string;
      name: string;
      form: string;
      message: string;
    }>;
    substitutes: Array<{
      food_id: string;
      name: string;
      form: string;
      quantity_factor: string;
      requested_unit: string;
      substitute_unit: string;
    }>;
    conflict: { visible: string; structured: string[] } | null;
  };
  unavailable: Record<string, string>;
  /** A count whose unit nobody could read, as in "1 head". Approval leaves it unresolved. */
  unread_amount?: string | null;
  ranking: {
    state: string;
    attempt: number;
    problem: string | null;
    reason: string | null;
    can_rank: boolean;
    result:
      | { decision: "ranked"; food_ids: string[] }
      | { decision: "none" | "unknown" }
      | null;
  };
  configured: boolean;
  worker: { alive: boolean };
};
type Selected = { food_id: string; name: string; form: string; how: string };

const DISCLOSURE =
  "Ranking sends this line, its alternatives and the candidate names to the local AI queue on this " +
  "computer, which may keep them.";
const samePosition = (a: Position, b: Position) =>
  a.requirement === b.requirement && a.choice === b.choice;
const LIVE = ["queued", "sending", "submitted"];
const POLL_MS = 3000;
const MATCH_GROUPS = [
  ["exact", "Same food", "The same food"],
  [
    "satisfies",
    "More specific foods",
    "A more specific food than the line names",
  ],
  ["similar", "Similar names", "A similar name. No relationship is claimed"],
] as const;

const label = (food: { name: string; form: string }) =>
  food.name + (food.form ? " (" + food.form + ")" : "");
const ordinal = (rank: number) =>
  "Ranked " +
  rank +
  (["st", "nd", "rd"][((((rank + 90) % 100) - 10) % 10) - 1] ?? "th");

function statusText(ranking: FoodProposal["ranking"]) {
  const reason = ranking.reason ?? "";
  switch (ranking.state) {
    case "not_sent":
      return reason || "Not ranked.";
    case "queued":
      return ranking.problem === "queue_unreachable"
        ? "Waiting for the local queue to be reachable."
        : "Queued to send.";
    case "sending":
      return "Sending to the local queue.";
    case "submitted":
      return ranking.problem === "poll_failed"
        ? "Cannot reach the local queue. Still waiting."
        : "Waiting in the local queue.";
    case "complete":
      if (ranking.result?.decision === "none")
        return "The ranking found no matching food. The line is unchanged.";
      if (ranking.result?.decision === "unknown")
        return "The ranking could not tell which food this is. The line is unchanged.";
      return "Ranking complete.";
    case "uncertain":
      return "Needs attention. The queue may already hold this request. Retrying may run it twice.";
    case "cancelled":
      return "Ranking cancelled.";
    case "superseded":
      return "The recipe changed before the ranking was sent.";
    default:
      return (
        (ranking.problem === "invalid_result"
          ? "The answer was rejected. "
          : "Ranking failed. ") + reason
      ).trim();
  }
}

function readingText(reading: Interpretation) {
  return reading.requirements
    .map(
      (requirement) =>
        requirement.choices
          .map((choice) => {
            const amount =
              choice.amount.value ??
              (choice.amount.min
                ? choice.amount.min + "–" + choice.amount.max
                : choice.amount.kind.replace("_", " "));
            return [
              amount,
              choice.amount.unit,
              choice.food,
              choice.preparation.join(", "),
            ]
              .filter(Boolean)
              .join(" ");
          })
          .join(" or ") + (requirement.optional ? " (optional)" : ""),
    )
    .join("; ");
}

/** A saved reading that still describes its line, or null when the line has none. */
function currentReading(line: Line) {
  const reading = line.interpretation;
  if (!reading) return null;
  const stale =
    reading.needs_review ||
    (!!reading.source_text && reading.source_text !== line.text);
  return stale ? undefined : reading;
}

export function FoodResolutionPanel({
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
  const reading = currentReading(line);
  const choices = (reading?.requirements ?? []).flatMap((requirement, r) =>
    requirement.choices.map((choice, c) => ({
      ...choice,
      requirement: r,
      choice: c,
    })),
  );
  const chosen = choices.filter(
    (choice) => choice.food_id && choice.selection_evidence,
  );
  const unfilled = choices.filter((choice) => !choice.food_id);
  const [open, setOpen] = useState(false);
  const [compared, setCompared] = useState<LineChoices | null>(null);
  const [position, setPosition] = useState(0);
  const [view, setView] = useState<FoodProposal | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(0);
  const [saved, setSaved] = useState(false);
  const [moved, setMoved] = useState(false);
  const mounted = useRef(true);
  const keys = useRef(new Map<string, string>());
  const busy = pending > 0;
  const asked = compared?.choices ?? [];
  const target = asked[position];
  const base = "/recipes/" + recipe.id + "/food-proposals";

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Null when the answer arrives after sign-out or after this panel was replaced. */
  async function send<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T | null> {
    const owner = sessionStorage.getItem("platform-token");
    const current = () =>
      mounted.current && owner === sessionStorage.getItem("platform-token");
    try {
      const result = await request<T>(path, method, body);
      return current() ? result : null;
    } catch (e) {
      if (!current()) return null;
      if (e instanceof RequestError && e.status === 401) onUnauthorized();
      throw e;
    }
  }

  /** A retry after a lost response keeps its key. A settled request releases it. */
  async function write<T>(path: string, body: object): Promise<T | null> {
    const signature = path + JSON.stringify(body);
    const id = keys.current.get(signature) ?? crypto.randomUUID();
    keys.current.set(signature, id);
    try {
      const result = await send<T>(path, "POST", { operation_id: id, ...body });
      keys.current.delete(signature);
      return result;
    } catch (e) {
      if (e instanceof RequestError && e.status < 500)
        keys.current.delete(signature);
      throw e;
    }
  }

  const message = (e: unknown) =>
    e instanceof Error ? e.message : "Request failed";

  /** Controls stay disabled while anything is in flight, so an answer cannot land on another choice. */
  async function run(action: () => Promise<void>) {
    setPending((count) => count + 1);
    setError("");
    try {
      await action();
    } catch (e) {
      if (!mounted.current) return;
      const detail =
        e instanceof RequestError
          ? (e.detail as {
              proposal_id?: string;
              state?: string;
              current_revision?: string;
              applied_revision?: string | null;
            })
          : undefined;
      if (detail?.current_revision || detail?.applied_revision) setMoved(true);
      // The comparison was closed somewhere else, so it leaves the screen.
      if (detail?.state) setView(null);
      try {
        if (detail?.proposal_id) {
          const existing = await send<FoodProposal>(
            "/food-proposals/" + detail.proposal_id,
          );
          if (existing) setView(existing);
        } else setError(message(e));
      } catch (failed) {
        if (mounted.current) setError(message(failed));
      }
    } finally {
      if (mounted.current) setPending((count) => count - 1);
    }
  }

  /** Reads the line's open choices and their comparisons. Without `at`, shows the newest one. */
  async function load(at?: Position) {
    const found = await send<{ proposals: FoodProposal[]; line: LineChoices }>(
      base + "?occurrence_id=" + encodeURIComponent(line.id!),
    );
    if (!found) return;
    const proposals = found.proposals.filter(
      (p) => p.state === "open" && p.occurrence_id === line.id,
    );
    const choices = found.line.choices;
    const wantedChoice =
      at ??
      proposals.find((p) => choices.some((c) => samePosition(c, p.choice)))
        ?.choice;
    const index = Math.max(
      0,
      wantedChoice
        ? choices.findIndex((c) => samePosition(c, wantedChoice))
        : 0,
    );
    setCompared(found.line);
    setPosition(index);
    setView(
      choices[index]
        ? (proposals.find((p) => samePosition(p.choice, choices[index])) ??
            null)
        : null,
    );
  }

  function toggle() {
    setOpen(!open);
    // A request still in flight answers for the choice on screen, so nothing is loaded over it.
    if (!open && !busy) void run(() => load());
  }

  const create = (rank: boolean) =>
    write<FoodProposal>(base, {
      revision_id: recipe.revision_id,
      occurrence_id: line.id,
      choice: target
        ? { requirement: target.requirement, choice: target.choice }
        : null,
      rank,
    });

  const compare = (rank: boolean) =>
    run(async () => {
      const next = await create(rank);
      if (next) {
        setView(next);
        setSelected(null);
        setReviewed(false);
      }
    });

  const act = (action: "rank" | "cancel", body: object) =>
    run(async () => {
      const next = await write<FoodProposal>(
        "/food-proposals/" + view!.id + "/" + action,
        body,
      );
      if (!next) return;
      if (next.state === "open") setView(next);
      else {
        setView(null);
        setSelected(null);
      }
    });

  const approve = () =>
    run(async () => {
      // Choosing by hand without a comparison opens one that sends nothing, then approves it.
      const proposal =
        view && view.revision_id === recipe.revision_id
          ? view
          : await create(false);
      if (!proposal) return;
      setView(proposal);
      if (proposal.frozen.conflict && !reviewed) {
        setError("Review the conflicting source evidence below, then approve.");
        return;
      }
      // The note about the amount has not been on screen yet.
      if (proposal.unread_amount && proposal !== view) return;
      const done = await write<FoodProposal>(
        "/food-proposals/" + proposal.id + "/approve",
        {
          base_revision: proposal.revision_id,
          food_id: selected!.food_id,
          reviewed_conflict: !!proposal.frozen.conflict && reviewed,
        },
      );
      if (!done) return;
      setSaved(true);
      setView(null);
      setSelected(null);
      await reload(true);
    });

  async function reload(afterSave: boolean) {
    try {
      const latest = await send<Recipe>("/recipes/" + recipe.id);
      if (latest) onChange(latest);
    } catch {
      if (mounted.current)
        setError(
          afterSave
            ? "The food was saved, but this page could not reload the recipe."
            : "Could not load the latest recipe.",
        );
    }
  }

  const live = open && !!view && LIVE.includes(view.ranking.state);
  const viewId = view?.id;
  useEffect(() => {
    if (!live || !viewId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = await send<FoodProposal>("/food-proposals/" + viewId);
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

  const ranked =
    view?.ranking.result?.decision === "ranked"
      ? view.ranking.result.food_ids
      : [];
  // `outdated`: the comparison is for another revision than this page. `behind`: the recipe was saved elsewhere.
  const outdated = !!view && view.revision_id !== recipe.revision_id;
  const behind = !!view && view.stale && !outdated;
  const stale = outdated || behind;
  const wanted = view?.frozen.wanted ?? target?.food ?? line.text;
  const blocked = target?.ranking_blocked ?? null;
  const foodName = (identity: string) =>
    view?.frozen.candidates.find((food) => food.food_id === identity)?.name ??
    identity;
  const offer = (
    food: { food_id: string; name: string; form: string },
    how: string,
  ) => (
    <button
      type="button"
      disabled={busy}
      aria-label={"Choose " + label(food) + " for " + line.text}
      onClick={() => setSelected({ ...food, how })}
    >
      Choose {food.name}
    </button>
  );

  if (reading === undefined) return null;
  return (
    <div className="food-resolution">
      {!!chosen.length && (
        <p>Food: {chosen.map((choice) => choice.food).join(", ")}</p>
      )}
      <div hidden={hideActions}>
        {(!reading || !!unfilled.length) && !saved && (
          // It stays while the panel is open, so keyboard focus has somewhere to stand.
          <button
            type="button"
            disabled={!!recipe.archived}
            aria-expanded={open}
            aria-label={"Find a food for " + line.text}
            onClick={toggle}
          >
            Find a food
          </button>
        )}
        {open && (
          <section aria-label={"Food for " + line.text}>
            {error && <p role="alert">{error}</p>}
            {saved && <p role="status">Food saved.</p>}
            {behind && (
              <p role="status">
                The recipe was saved somewhere else. Load it before choosing a
                food.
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
            {compared?.problem && <p role="status">{compared.problem}</p>}
            {!saved && compared && !compared.problem && (
              <>
                {asked.length > 1 && (
                  <label>
                    Which food in {line.text}?
                    <select
                      value={position}
                      disabled={busy}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setPosition(next);
                        setView(null);
                        setSelected(null);
                        setReviewed(false);
                        void run(() => load(asked[next]));
                      }}
                    >
                      {asked.map((choice, index) => (
                        <option
                          key={choice.requirement + ":" + choice.choice}
                          value={index}
                        >
                          {choice.food}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {(!view || outdated) && (
                  <>
                    {outdated && (
                      <p role="status">
                        The recipe changed since this comparison. Compare again
                        to choose a food.
                      </p>
                    )}
                    <p>{DISCLOSURE}</p>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={"Compare without AI: " + line.text}
                      onClick={() => void compare(false)}
                    >
                      Compare without AI
                    </button>
                    <button
                      type="button"
                      disabled={busy || !!blocked}
                      aria-label={"Rank with local AI: " + line.text}
                      onClick={() => void compare(true)}
                    >
                      Rank with local AI
                    </button>
                    {blocked && <p>{blocked}</p>}
                  </>
                )}
                {view && (
                  <>
                    {view.frozen.conflict && (
                      <fieldset>
                        <legend>
                          The source page and its metadata disagree
                        </legend>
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
                    {LIVE.includes(view.ranking.state) &&
                      !view.worker.alive && (
                        <p>
                          The background worker is not running, so nothing will
                          progress.
                        </p>
                      )}
                    {!!ranked.length && (
                      <>
                        <h4>Local AI ranking</h4>
                        <ol>
                          {ranked.map((identity) => (
                            <li key={identity}>
                              {foodName(identity)}
                              {view.unavailable[identity] &&
                                ". Unavailable: " + view.unavailable[identity]}
                            </li>
                          ))}
                        </ol>
                      </>
                    )}
                    {!stale &&
                      view.ranking.state !== "complete" &&
                      !LIVE.includes(view.ranking.state) && (
                        <>
                          {!view.ranking.attempt && view.ranking.can_rank && (
                            <p>{DISCLOSURE}</p>
                          )}
                          <button
                            type="button"
                            disabled={busy || !view.ranking.can_rank}
                            aria-label={
                              (view.ranking.attempt
                                ? "Retry ranking: "
                                : "Rank with local AI: ") + line.text
                            }
                            onClick={() =>
                              void act("rank", {
                                after_attempt: view.ranking.attempt,
                              })
                            }
                          >
                            {view.ranking.attempt
                              ? "Retry ranking"
                              : "Rank with local AI"}
                          </button>
                        </>
                      )}
                    {MATCH_GROUPS.map(([match, heading, how]) => {
                      const foods = view.frozen.candidates.filter(
                        (food) => food.match === match,
                      );
                      return (
                        !!foods.length && (
                          <div key={match}>
                            <h4>{heading}</h4>
                            <ul>
                              {foods.map((food) => (
                                <li key={food.food_id}>
                                  {label(food)}
                                  {ranked.includes(food.food_id) &&
                                    " · " +
                                      ordinal(ranked.indexOf(food.food_id) + 1)}
                                  {view.unavailable[food.food_id]
                                    ? " · Unavailable: " +
                                      view.unavailable[food.food_id]
                                    : !stale && offer(food, how)}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )
                      );
                    })}
                    {!view.frozen.candidates.length && (
                      <p>
                        No catalog food matches. You can keep this unresolved.
                      </p>
                    )}
                    {!!view.frozen.alternatives.length && (
                      <>
                        <h4>Alternatives in this recipe</h4>
                        <ul>
                          {view.frozen.alternatives.map((other) => (
                            <li key={other.food}>{other.food}</li>
                          ))}
                        </ul>
                      </>
                    )}
                    {!!view.frozen.substitutes.length && (
                      <>
                        <h4>Substitutes</h4>
                        <ul>
                          {view.frozen.substitutes.map((food) => (
                            <li key={food.food_id}>
                              {label(food)} · {food.quantity_factor}{" "}
                              {food.substitute_unit} per {food.requested_unit}
                              <button
                                type="button"
                                onClick={onEdit}
                                aria-label={
                                  "Review in the ingredient editor: " +
                                  food.name +
                                  " as a substitute for " +
                                  line.text
                                }
                              >
                                Review in the ingredient editor
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {!!view.frozen.excluded.length && (
                      <>
                        <h4>Not suitable</h4>
                        <ul>
                          {view.frozen.excluded.map((food) => (
                            <li key={food.food_id}>
                              {label(food)} · {food.message}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {view.frozen.saves_reading && (
                      <p>
                        Approving also saves this reading of the line:{" "}
                        {readingText(view.frozen.reading)}
                      </p>
                    )}
                  </>
                )}
                <h4>Choose by hand</h4>
                {/* Keyed by the choice, so a new comparison keeps what was typed and found. */}
                <FoodPicker
                  key={position}
                  initial={wanted}
                  subject={line.text}
                  onSelect={(food) => {
                    if (food.relationship?.kind === "substitute") onEdit();
                    else {
                      setSelected({
                        food_id: food.id,
                        name: food.name,
                        form: food.form,
                        how: "Chosen by hand",
                      });
                      // A food created here can name the word that made the amount unreadable.
                      if (view?.unread_amount)
                        void run(async () => {
                          const next = await send<FoodProposal>(
                            "/food-proposals/" + view.id,
                          );
                          if (next?.state === "open") setView(next);
                        });
                    }
                  }}
                />
                {selected && (
                  <fieldset>
                    <legend>
                      Confirm the food for {line.text}
                      {asked.length > 1 && ": " + target.food}
                    </legend>
                    <p>
                      {label(selected)} · {selected.how}. The wording of the
                      line stays as it is.
                    </p>
                    {view?.unread_amount && !stale && (
                      <p role="status">
                        “{view.unread_amount}” is not an amount Stockpot can
                        read. The food is saved and the amount stays unresolved
                        until you edit the ingredient.
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={busy || behind}
                      onClick={() => void approve()}
                    >
                      Approve {selected.name}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={"Cancel selection of " + selected.name}
                      onClick={() => setSelected(null)}
                    >
                      Cancel selection
                    </button>
                  </fieldset>
                )}
                {view && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={"Keep unresolved: " + line.text}
                    onClick={() => void act("cancel", {})}
                  >
                    Keep unresolved
                  </button>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
