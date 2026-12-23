import { useCallback, useEffect, useRef, useState } from "react";
import { Facts } from "./BundlePanel";
import {
  AnswerEditor,
  answerOf,
  AnswerView,
  draftOf,
  draftProblem,
  LINE_TASK,
  Parts,
  type Answer,
  type AnswerDraft,
  type LineAnswer,
  type RecordedPart,
} from "./ChallengeAnswer";
import { ChallengeExport, type Chosen } from "./ChallengeExport";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import "./ChallengePanel.css";

const REASONS = {
  disputed: "Disputed",
  invalid: "Invalid answer",
  unfamiliar: "Unfamiliar wording",
  repeatedly_corrected: "Corrected repeatedly",
  expensive: "Took more than one call",
} as const;
const STATES = {
  unverified: "Not verified",
  verified: "Verified",
  rejected: "Rejected",
} as const;
const KINDS = {
  food_proposal: "A measurement review of a recipe line",
  evaluation_attempt: "An evaluation attempt",
  import: "An import that was corrected",
} as const;

type Summary = {
  challenge_id: string;
  task: "recipe" | "measurement_spans";
  title: string | null;
  state: keyof typeof STATES;
  reasons: Array<keyof typeof REASONS>;
  risk: "high" | "normal";
  evidence_count: number;
  call_count: number;
  source_family: string;
  source_available: boolean;
  sealed: boolean;
  version: string;
};
type Decision = {
  state: "verified" | "rejected";
  expected: Answer | null;
  reason: string;
  correction_origin: string | null;
  decided_by: string;
  decided_at: string;
  evidence_id: string;
};
type Evidence = {
  kind: keyof typeof KINDS;
  id: string;
  reasons: Summary["reasons"];
  source_family: string;
  call_count: number;
  source_available: boolean;
  run_id?: string;
  manifest_id?: string;
  case_id?: string;
};
type Case = Summary & {
  input: { media_type: string; origin: string | null; text: string } | null;
  suggested_answer: Answer | null;
  recorded_answer: Answer | { terms: RecordedPart[] } | null;
  evidence: Evidence[];
  decision: Decision | null;
  earlier_decisions: Decision[];
};
type Saved = Pick<Summary, "challenge_id" | "state" | "version">;
type Filters = { reason: string; state: string };

const reasonWords = (reasons: Summary["reasons"]) =>
  reasons.map((reason) => REASONS[reason]).join(", ");
const counted = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? "" : "s"}`;

/** What to call a case. A sealed one has no title. */
const plainName = (item: Summary) =>
  item.sealed
    ? "sealed case " + item.challenge_id.slice(0, 8)
    : item.title || "untitled page";

/** Two sources can hold the same line, so a repeated name also gets its family, then part of its ID. */
function caseNames(items: Summary[]) {
  const named = [
    plainName,
    (item: Summary) => `${plainName(item)} from ${item.source_family}`,
    (item: Summary) => `${plainName(item)} (${item.challenge_id.slice(0, 8)})`,
  ];
  const names = new Map<string, string>();
  for (const name of named) {
    const left = items.filter((item) => !names.has(item.challenge_id));
    const count = new Map<string, number>();
    for (const item of left)
      count.set(name(item), (count.get(name(item)) ?? 0) + 1);
    for (const item of left)
      if (count.get(name(item)) === 1 || name === named[2])
        names.set(item.challenge_id, name(item));
  }
  return names;
}

/** A family that is still the name of a record here, which no file may hold. */
const unnamed = (family: string) => /^(recipe|digest):/i.test(family);

/** Why this case cannot go into a file, or an empty text. The preview has the last word. */
function exportBlocked(item: Summary) {
  if (item.sealed) return "Held back for final testing, so it is not exported.";
  if (item.state !== "verified") return "Verify it before you export it.";
  if (!item.source_available) return "Its source is gone or has changed.";
  if (unnamed(item.source_family))
    return "Assign it a source family before you export it.";
  return "";
}

function DecisionView({
  decision,
  text,
}: {
  decision: Decision;
  text: string | null;
}) {
  return (
    <>
      <p>
        {STATES[decision.state]} by {decision.decided_by} on{" "}
        {new Date(decision.decided_at).toLocaleString()}. Reason:{" "}
        {decision.reason}
        {decision.correction_origin &&
          " (what this household prefers, not what the source says)"}
      </p>
      {decision.expected && (
        <AnswerView answer={decision.expected} text={text} />
      )}
    </>
  );
}

function startingDraft(item: Case) {
  const answer = item.decision?.expected ?? item.suggested_answer;
  return item.input && answer ? draftOf(answer, item.input.text) : null;
}

/** One case. What a person typed belongs to this view, so a refusal or a newer version keeps it. */
function CaseReview({
  first,
  name: opened,
  onChanged,
  onClose,
}: {
  first: Case;
  name: string;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [item, setItem] = useState(first);
  // An assignment can seal the case that is open. Its name was its text.
  const name = item.sealed ? plainName(item) : opened;
  const [answer, setAnswer] = useState<AnswerDraft | null>(() =>
    startingDraft(first),
  );
  const [reason, setReason] = useState("");
  const [preference, setPreference] = useState(false);
  const [family, setFamily] = useState("");
  const [outdated, setOutdated] = useState(false);
  const [status, setStatus] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  async function load(id: string) {
    const next = await read<Case>("/challenges/" + id);
    if (!next) return false;
    setItem(next);
    setAnswer((now) => now ?? startingDraft(next));
    setOutdated(false);
    return true;
  }

  const reload = () =>
    run(async () => {
      setStatus("");
      if (await load(item.challenge_id)) {
        setStatus("This is the newest version. What you typed is still here.");
        heading.current?.focus();
      }
    });

  const send = (
    action: "verify" | "reject" | "assign-family",
    body: object,
    done: string,
    clear: () => void,
  ) =>
    run(async () => {
      setStatus("");
      let saved: Saved | null;
      try {
        saved = await write<Saved>(
          `/challenges/${item.challenge_id}/${action}`,
          "POST",
          { version: item.version, ...body },
          onChanged,
        );
      } catch (e) {
        if (whyRefused(e)?.stale) setOutdated(true);
        throw e;
      }
      if (!saved) return;
      clear();
      setItem((now) => ({ ...now, ...saved }));
      setStatus(done);
      // Now, because the reload may end after the person has moved on.
      heading.current?.focus();
      try {
        await load(saved.challenge_id);
      } catch (e) {
        setOutdated(true);
        setError(`${done} The case could not be reloaded. ${errorText(e)}`);
      }
    });

  const text = item.input?.text ?? null;
  const waiting = busy ? "Working…" : "";
  const noReason = reason.trim() ? "" : "Write the reason first.";
  const verifyBlocked =
    waiting ||
    (item.sealed
      ? "This case is held back for final testing, so nobody can verify it."
      : text === null || !answer
        ? "The source is gone or has changed, so there is nothing to check an answer against."
        : draftProblem(answer, text) ||
          (preference
            ? "A household preference can only be rejected."
            : noReason));
  const rejectBlocked = waiting || noReason;
  const familyBlocked = waiting || (family.trim() ? "" : "Type a name first.");
  // The source on screen. A decision made on another may be about a line that is spaced differently.
  const shown = item.evidence.find((one) => one.source_available);
  const assigned = item.evidence.some(
    (one) =>
      one.source_family.toLowerCase() !== item.source_family.toLowerCase(),
  );

  return (
    <section aria-label={"Review of " + name} className="challenge-review">
      <h4 ref={heading} tabIndex={-1}>
        Review of {name}
      </h4>
      <button type="button" onClick={onClose}>
        Back to the challenge cases
      </button>
      {error && <p role="alert">{error}</p>}
      {outdated && (
        <button
          type="button"
          aria-disabled={busy}
          onClick={() => void reload()}
        >
          Load the newest version of {name}
        </button>
      )}
      <p role="status">{status}</p>
      <Facts
        rows={[
          ["State", STATES[item.state]],
          ["Found because", reasonWords(item.reasons)],
          ["Risk", item.risk === "high" ? "High" : "Normal"],
          ["Source family", item.source_family],
          ["Seen", counted(item.evidence_count, "time")],
          ["Model calls", String(item.call_count)],
        ]}
      />
      {item.sealed && (
        <p>
          This source also belongs to a case held back for final testing. Its
          text and answers are hidden, and it stays out of every file. If the
          family is wrong, take the assignment back below.
        </p>
      )}
      {!item.sealed && !item.input && (
        <p>
          The source is gone or has changed, so its text cannot be shown.
          Earlier decisions stay below.
        </p>
      )}
      {item.input && (
        <>
          <h5>{item.task === LINE_TASK ? "Line" : "Page"}</h5>
          {item.input.origin && <p>From {item.input.origin}</p>}
          <pre
            className="exact-text"
            tabIndex={0}
            role="region"
            aria-label={"Source of " + name}
          >
            {item.input.text}
          </pre>
        </>
      )}
      {item.recorded_answer && (
        <details>
          <summary>What was first answered for {name}</summary>
          {"terms" in item.recorded_answer ? (
            <Parts
              parts={(item.recorded_answer as LineAnswer).terms}
              text={text}
            />
          ) : (
            <AnswerView answer={item.recorded_answer as Answer} text={text} />
          )}
        </details>
      )}
      <h5>Decision</h5>
      {item.decision ? (
        <DecisionView decision={item.decision} text={text} />
      ) : (
        <p>Nobody has decided about this case as it is now.</p>
      )}
      {item.earlier_decisions.length > 0 && (
        <details>
          <summary>Earlier decisions about {name}</summary>
          {item.earlier_decisions.map((decision, index) => (
            <DecisionView
              key={index}
              decision={decision}
              text={decision.evidence_id === shown?.id ? text : null}
            />
          ))}
        </details>
      )}

      <form onSubmit={(e) => e.preventDefault()}>
        <h5>Decide about {name}</h5>
        {!item.sealed && text !== null && answer && (
          <fieldset>
            <legend>The right answer for {name}</legend>
            <p>
              This is filled in to start from, and it may be wrong. Check it
              against the source and correct it.
            </p>
            <AnswerEditor draft={answer} text={text} onChange={setAnswer} />
          </fieldset>
        )}
        <label>
          Reason for the decision about {name}
          <textarea
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={preference}
            onChange={() => setPreference(!preference)}
          />
          This is what our household prefers, not what the source says
        </label>
        <button
          type="button"
          aria-disabled={verifyBlocked !== ""}
          aria-describedby="challenge-verify-blocked"
          onClick={() => {
            if (verifyBlocked || !answer || text === null) return;
            void send(
              "verify",
              { reason, expected: answerOf(answer, text) },
              "Verified.",
              () => setReason(""),
            );
          }}
        >
          Verify {name} with this answer
        </button>
        <p id="challenge-verify-blocked">{verifyBlocked}</p>
        <button
          type="button"
          aria-disabled={rejectBlocked !== ""}
          aria-describedby="challenge-reject-blocked"
          onClick={() => {
            if (rejectBlocked) return;
            void send(
              "reject",
              {
                reason,
                correction_origin: preference ? "household_preference" : null,
              },
              "Rejected.",
              () => {
                setReason("");
                setPreference(false);
              },
            );
          }}
        >
          Reject {name}
        </button>
        <p id="challenge-reject-blocked">{rejectBlocked}</p>
      </form>

      <h5>Where it came from</h5>
      <ul aria-label={"Evidence for " + name}>
        {item.evidence.map((one) => (
          <li key={one.id}>
            {KINDS[one.kind]}
            {one.manifest_id && ` (${one.case_id} in ${one.manifest_id})`}:{" "}
            {reasonWords(one.reasons)}. Source family {one.source_family}.{" "}
            {counted(one.call_count, "call")}.
            {!one.source_available && " Its source is gone or has changed."}
          </li>
        ))}
      </ul>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (familyBlocked) return;
          void send(
            "assign-family",
            { source_family: family.trim() },
            "The source family was assigned.",
            () => setFamily(""),
          );
        }}
      >
        <label>
          Source family of {name}
          <input
            value={family}
            maxLength={200}
            onChange={(e) => setFamily(e.target.value)}
          />
        </label>
        <p>
          Give sources that copy each other the same name. Every case from this
          source moves with it. If a case held back for final testing has that
          name, these cases also leave evaluation bundles and training examples.
        </p>
        <button
          type="submit"
          aria-disabled={familyBlocked !== ""}
          aria-describedby="challenge-family-blocked"
        >
          Assign the source family of {name}
        </button>
        <p id="challenge-family-blocked">{familyBlocked}</p>
        {assigned && (
          <button
            type="button"
            aria-disabled={busy}
            onClick={() =>
              void send(
                "assign-family",
                { source_family: null },
                "The assignment was taken back.",
                () => undefined,
              )
            }
          >
            Take back the assigned family of {name}
          </button>
        )}
      </form>
    </section>
  );
}

function ChallengeForm({ onClose }: { onClose: () => void }) {
  const { read, error, setError } = usePanelRequest();
  const [filters, setFilters] = useState<Filters>({ reason: "", state: "" });
  const [listing, setListing] = useState<{
    challenges: Summary[];
    challenges_truncated: boolean;
  } | null>(null);
  const [open, setOpen] = useState<{ item: Case; name: string } | null>(null);
  const [opening, setOpening] = useState("");
  const [notice, setNotice] = useState("");
  const [picks, setPicks] = useState<Chosen[]>([]);
  // A reply to anything but the latest request is ignored.
  const latestList = useRef(0);
  const latestCase = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const openers = useRef(new Map<string, HTMLButtonElement>());
  const returning = useRef("");
  const picked = useRef(picks);
  picked.current = picks;
  const chosen = useRef(filters);
  chosen.current = filters;

  const load = useCallback(async () => {
    const ticket = ++latestList.current;
    const query = new URLSearchParams(
      Object.entries(chosen.current).filter(([, value]) => value),
    ).toString();
    try {
      const next = await read<NonNullable<typeof listing>>(
        "/challenges" + (query && "?" + query),
      );
      if (!next || ticket !== latestList.current) return;
      setListing(next);
      setError("");
      // A sealed case can go into no file, and its name would show its text.
      const sealed = next.challenges
        .filter((item) => item.sealed)
        .map((item) => item.challenge_id);
      if (picked.current.some((pick) => sealed.includes(pick.id))) {
        setPicks((now) => now.filter((pick) => !sealed.includes(pick.id)));
        setNotice("A chosen case is held back now, so it was left out.");
      }
    } catch (e) {
      if (ticket !== latestList.current) return;
      // The list on screen answers other filters, so it goes.
      setListing(null);
      setError("The challenge cases could not be loaded. " + errorText(e));
    }
  }, [read, setError]);
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => void load(), [load, filters]);
  // Back in the list, the focus returns to the case that was open, or to the heading.
  useEffect(() => {
    if (open || !returning.current) return;
    (openers.current.get(returning.current) ?? heading.current)?.focus();
    returning.current = "";
  }, [open]);

  async function review(item: Summary, name: string) {
    const ticket = ++latestCase.current;
    setOpening(item.challenge_id);
    setError("");
    try {
      const found = await read<Case>("/challenges/" + item.challenge_id);
      if (!found || ticket !== latestCase.current) return;
      setOpen({ item: found, name });
    } catch (e) {
      if (ticket === latestCase.current)
        setError(`${name} could not be opened. ` + errorText(e));
    } finally {
      if (ticket === latestCase.current) setOpening("");
    }
  }

  function filter(change: Partial<Filters>) {
    // An opening on its way belongs to the list that goes.
    latestCase.current++;
    setOpening("");
    setFilters({ ...filters, ...change });
  }

  const names = caseNames(listing?.challenges ?? []);
  if (open)
    return (
      <section aria-label="Challenge cases" className="export-review">
        <CaseReview
          first={open.item}
          name={open.name}
          onChanged={() => void load()}
          onClose={() => {
            returning.current = open.item.challenge_id;
            setOpen(null);
          }}
        />
      </section>
    );
  return (
    <section aria-label="Challenge cases" className="export-review">
      <h3 ref={heading} tabIndex={-1}>
        Challenge cases
      </h3>
      <button type="button" onClick={onClose}>
        Close challenge cases
      </button>
      <p>
        Results worth a second look. Check one against its source, say what the
        right answer is, and export the verified ones to replay them offline.
        Nothing here changes a recipe or how Stockpot reads one.
      </p>
      {error && <p role="alert">{error}</p>}
      <p role="status">{notice}</p>
      <label>
        Show challenge cases found because
        <select
          value={filters.reason}
          onChange={(e) => filter({ reason: e.target.value })}
        >
          <option value="">Any reason</option>
          {Object.entries(REASONS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </select>
      </label>{" "}
      <label>
        Show challenge cases in state
        <select
          value={filters.state}
          onChange={(e) => filter({ state: e.target.value })}
        >
          <option value="">Any state</option>
          {Object.entries(STATES).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </select>
      </label>{" "}
      <button type="button" onClick={() => void load()}>
        Refresh challenge cases
      </button>
      {!listing && !error && <p>Loading challenge cases…</p>}
      {listing?.challenges.length === 0 && (
        <p>
          {filters.reason || filters.state
            ? "No case matches these filters."
            : "No case yet. Disputed, invalid, costly and corrected results appear here."}
        </p>
      )}
      {listing?.challenges.map((item, index) => {
        const id = item.challenge_id;
        const name = names.get(id)!;
        const blocked = exportBlocked(item);
        const isPicked = picks.some((pick) => pick.id === id);
        return (
          <div key={id} className="challenge-case">
            <label>
              <input
                type="checkbox"
                checked={isPicked}
                disabled={blocked !== "" && !isPicked}
                aria-describedby={"challenge-case-" + index}
                onChange={() => {
                  setNotice("");
                  setPicks((now) =>
                    isPicked
                      ? now.filter((pick) => pick.id !== id)
                      : [...now, { id, name }],
                  );
                }}
              />
              Export {name}
            </label>
            <p id={"challenge-case-" + index}>
              {STATES[item.state]} · {reasonWords(item.reasons)} ·{" "}
              {item.risk === "high" ? "High risk" : "Normal risk"} · Seen{" "}
              {counted(item.evidence_count, "time")} ·{" "}
              {counted(item.call_count, "call")} · {item.source_family}
              {blocked && (
                <>
                  <br />
                  <strong>{blocked}</strong>
                </>
              )}
            </p>
            <button
              type="button"
              ref={(node) => {
                if (node) openers.current.set(id, node);
                else openers.current.delete(id);
              }}
              onClick={() => void review(item, name)}
            >
              Review {name}
            </button>
            {opening === id && <span role="status"> Opening…</span>}
          </div>
        );
      })}
      {listing?.challenges_truncated && (
        <p>
          Showing the first {listing.challenges.length} cases. Filter to see
          others.
        </p>
      )}
      <ChallengeExport
        picks={picks}
        onRemove={(id) =>
          setPicks((now) => now.filter((pick) => pick.id !== id))
        }
        onGone={() => {
          setPicks([]);
          setNotice(
            "A chosen case no longer exists, so none is chosen now. Choose again.",
          );
          void load();
        }}
      />
    </section>
  );
}

/** Closed, this is one button. Closing drops everything typed and any reply on its way. */
export function ChallengePanel() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open && wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return open ? (
    <ChallengeForm onClose={() => setOpen(false)} />
  ) : (
    <button type="button" ref={opener} onClick={() => setOpen(true)}>
      Review challenge cases
    </button>
  );
}
