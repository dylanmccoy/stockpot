import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Reply } from "./api";
import { Action, BELOW, Choice, Facts } from "./BundlePanel";
import {
  AnswerEditor,
  answerOf,
  AnswerView,
  draftOf,
  draftProblem,
  LINE_TASK,
  Parts,
  type AnswerDraft,
} from "./ChallengeAnswer";
import { ChallengeExport, type Chosen } from "./ChallengeExport";
import { Button } from "./parts/Button";
import { Checkbox } from "./parts/Checkbox";
import { Input, Select, TextArea } from "./parts/Field";
import { More } from "./parts/More";
import { Problem, Section } from "./parts/Section";
import { Loading } from "./parts/States";
import { Exact } from "./QueuedRun";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";
import { focusInView } from "./steadyPage";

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

type Listing = Reply<"ChallengeList">;
type Summary = Reply<"ChallengeSummary">;
type Decision = Reply<"ChallengeDecision">;
type Case = Reply<"ChallengeCase">;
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
    <div className="grid gap-2">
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
    </div>
  );
}

function startingDraft(item: Case) {
  const answer = item.decision?.expected ?? item.suggested_answer;
  return item.input && answer ? draftOf(answer, item.input.text) : null;
}

type Step = "verify" | "reject" | "assign-family";

/** One case. What a person typed belongs to this view, so a refusal or a newer version keeps it. */
function CaseReview({
  first,
  name: opened,
  onChanged,
  onSealed,
  onClose,
}: {
  first: Case;
  name: string;
  onChanged: () => void;
  /** It is held back for final testing now, so nothing may show its text. */
  onSealed: () => void;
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
  // What was pressed last. A message about it stands beside its button.
  const [about, setAbout] = useState<"case" | "decision" | "family">("case");
  const [status, setStatus] = useState("");
  // What was sent and never got an answer. It may be saved, whatever a later try says.
  const lost = useRef(new Set<string>());
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  async function load(id: string) {
    const next = await read<Case>("/challenges/" + id);
    if (!next) return false;
    setItem(next);
    if (next.sealed) onSealed();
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

  const send = (action: Step, body: object, done: string, clear: () => void) =>
    run(async () => {
      setAbout(action === "assign-family" ? "family" : "decision");
      setStatus("");
      const sent = JSON.stringify([action, item.version, body]);
      let saved: Reply<"SavedChallenge"> | null;
      try {
        saved = await write<Reply<"SavedChallenge">>(
          `/challenges/${item.challenge_id}/${action}`,
          "POST",
          { version: item.version, ...body },
          onChanged,
        );
      } catch (e) {
        if (whyRefused(e)?.stale) setOutdated(true);
        if (isFinal(e)) lost.current.delete(sent);
        // A busy database says itself what it did to this try.
        else if (whyRefused(e)?.code !== "busy") lost.current.add(sent);
        if (!lost.current.has(sent)) throw e;
        throw new Error(
          errorText(e).replace(/\.?$/, ".") +
            " It may have been saved. Sending it again does not save it twice.",
        );
      }
      if (!saved) return;
      clear();
      setAbout("case");
      setItem((now) => ({ ...now, ...saved }));
      setStatus(done);
      // Now, because the reload may end after the person has moved on.
      focusInView(heading.current);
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

  const problem = (error || outdated) && (
    <>
      {error && <Problem>{error}</Problem>}
      {outdated && (
        <Action
          about="challenge-newest-blocked"
          blocked={waiting}
          onClick={() => void reload()}
        >
          Load the newest version of {name}
        </Action>
      )}
    </>
  );

  return (
    <section
      aria-label={"Review of " + name}
      className="grid gap-4 wrap-anywhere"
    >
      <Section title={"Review of " + name} headingRef={heading}>
        <Button onClick={onClose}>Back to the challenge cases</Button>
        {about === "case" && problem}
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
          <p className="max-w-text">
            This source also belongs to a case held back for final testing. Its
            text and answers are hidden, and it stays out of every file. If the
            family is wrong, take the assignment back below.
          </p>
        )}
        {!item.sealed && text === null && (
          <p className="max-w-text">
            The source is gone or has changed, so its text cannot be shown.
            Earlier decisions stay below.
          </p>
        )}
        {item.input && text !== null && (
          <>
            <h3 className="text-lg font-bold">
              {item.task === LINE_TASK ? "Line" : "Page"}
            </h3>
            {item.input.origin && <p>From {item.input.origin}</p>}
            <Exact label={"Source of " + name}>{text}</Exact>
          </>
        )}
        {item.recorded_answer && (
          <More title={"What was first answered for " + name}>
            {"steps" in item.recorded_answer ? (
              <AnswerView answer={item.recorded_answer} text={text} />
            ) : (
              <Parts parts={item.recorded_answer.terms} text={text} />
            )}
          </More>
        )}
        <h3 className="text-lg font-bold">Decision</h3>
        {item.decision ? (
          <DecisionView decision={item.decision} text={text} />
        ) : (
          <p>Nobody has decided about this case as it is now.</p>
        )}
        {item.earlier_decisions.length > 0 && (
          <More title={"Earlier decisions about " + name}>
            {item.earlier_decisions.map((decision, index) => (
              <DecisionView
                key={index}
                decision={decision}
                text={decision.evidence_id === shown?.id ? text : null}
              />
            ))}
          </More>
        )}
      </Section>

      <Section title={"Decide about " + name}>
        <form
          className="grid w-full max-w-text justify-items-start gap-4"
          onSubmit={(e) => e.preventDefault()}
        >
          {!item.sealed && text !== null && answer && (
            <fieldset className="grid w-full gap-4">
              <legend className="mb-2 text-lg font-bold">
                The right answer for {name}
              </legend>
              <p>
                This is filled in to start from, and it may be wrong. Check it
                against the source and correct it.
              </p>
              <AnswerEditor draft={answer} text={text} onChange={setAnswer} />
            </fieldset>
          )}
          <TextArea
            label={"Reason for the decision about " + name}
            className="w-full"
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Checkbox
            checked={preference}
            onChange={() => setPreference(!preference)}
          >
            This is what our household prefers, not what the source says
          </Checkbox>
          {about === "decision" && problem}
          <Action
            look="main"
            about="challenge-verify-blocked"
            quiet
            blocked={verifyBlocked}
            onClick={() => {
              if (!answer || text === null) return;
              void send(
                "verify",
                { reason, expected: answerOf(answer, text) },
                "Verified.",
                () => setReason(""),
              );
            }}
          >
            Verify {name} with this answer
          </Action>
          <Action
            about="challenge-reject-blocked"
            quiet
            blocked={rejectBlocked}
            onClick={() =>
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
              )
            }
          >
            Reject {name}
          </Action>
        </form>
      </Section>

      <Section title="Where it came from">
        <ul aria-label={"Evidence for " + name} className="list-disc pl-6">
          {item.evidence.map((one) => (
            <li key={one.id}>
              {KINDS[one.kind]}
              {one.manifest_id &&
                ` (${one.case_id} in ${one.manifest_id})`}:{" "}
              {reasonWords(one.reasons)}. Source family {one.source_family}.{" "}
              {counted(one.call_count, "call")}.
              {!one.source_available && " Its source is gone or has changed."}
            </li>
          ))}
        </ul>
        <form
          className="grid w-full max-w-text justify-items-start gap-4"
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
          <Input
            label={"Source family of " + name}
            className="w-full"
            value={family}
            maxLength={200}
            onChange={(e) => setFamily(e.target.value)}
          />
          <p>
            Give sources that copy each other the same name. Every case from
            this source moves with it. If a case held back for final testing has
            that name, these cases also leave evaluation bundles and training
            examples.
          </p>
          {about === "family" && problem}
          <Action
            type="submit"
            about="challenge-family-blocked"
            quiet
            blocked={familyBlocked}
          >
            Assign the source family of {name}
          </Action>
          {assigned && (
            <Action
              about="challenge-take-back-blocked"
              quiet
              blocked={waiting}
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
            </Action>
          )}
        </form>
      </Section>
    </section>
  );
}

/** The cases there are, one of them under review, and the file of the chosen ones. */
export function ChallengePanel({
  title,
  onReviewing,
}: {
  /** The heading of the page. It gets the focus if the case that was open is no longer listed. */
  title: RefObject<HTMLHeadingElement | null>;
  /** Told whether a case is open, because leaving the page then loses what was typed. */
  onReviewing: (reviewing: boolean) => void;
}) {
  const { read, error, setError } = usePanelRequest();
  const [filters, setFilters] = useState<Filters>({ reason: "", state: "" });
  const [listing, setListing] = useState<Listing | null>(null);
  const [open, setOpen] = useState<{ item: Case; name: string } | null>(null);
  const [opening, setOpening] = useState("");
  // The case that could not be opened. The message stands beside it.
  const [failed, setFailed] = useState("");
  const [notice, setNotice] = useState("");
  const [picks, setPicks] = useState<Chosen[]>([]);
  // A reply to anything but the latest request is ignored.
  const latestList = useRef(0);
  const latestCase = useRef(0);
  const openers = useRef(new Map<string, HTMLButtonElement>());
  const returning = useRef("");
  const picked = useRef(picks);
  picked.current = picks;
  const chosen = useRef(filters);
  chosen.current = filters;

  /** A sealed case can go into no file, and its name would show its text. */
  const keepOut = useCallback((sealed: string[]) => {
    if (!picked.current.some((pick) => sealed.includes(pick.id))) return;
    setPicks((now) => now.filter((pick) => !sealed.includes(pick.id)));
    setNotice("A chosen case is held back now, so it was left out.");
  }, []);

  const load = useCallback(async () => {
    const ticket = ++latestList.current;
    const query = new URLSearchParams(
      Object.entries(chosen.current).filter(([, value]) => value),
    ).toString();
    try {
      const next = await read<Listing>("/challenges" + (query && "?" + query));
      if (!next || ticket !== latestList.current) return;
      setListing(next);
      setError("");
      keepOut(
        next.challenges
          .filter((item) => item.sealed)
          .map((item) => item.challenge_id),
      );
    } catch (e) {
      if (ticket !== latestList.current) return;
      // The list on screen answers other filters, so it goes.
      setListing(null);
      setError("The challenge cases could not be loaded. " + errorText(e));
    }
  }, [read, setError, keepOut]);
  useEffect(() => void load(), [load, filters]);
  // Back in the list, the focus returns to the case that was open, or to the heading.
  useEffect(() => {
    onReviewing(open !== null);
    if (open || !returning.current) return;
    (openers.current.get(returning.current) ?? title.current)?.focus();
    returning.current = "";
  }, [open, onReviewing, title]);

  async function review(item: Summary, name: string) {
    const ticket = ++latestCase.current;
    setOpening(item.challenge_id);
    setError("");
    try {
      const found = await read<Case>("/challenges/" + item.challenge_id);
      if (!found || ticket !== latestCase.current) return;
      setOpen({ item: found, name });
    } catch (e) {
      if (ticket !== latestCase.current) return;
      setFailed(item.challenge_id);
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
      <CaseReview
        first={open.item}
        name={open.name}
        onChanged={() => void load()}
        onSealed={() => keepOut([open.item.challenge_id])}
        onClose={() => {
          returning.current = open.item.challenge_id;
          setOpen(null);
        }}
      />
    );
  const problem = error && <Problem>{error}</Problem>;
  return (
    <div className="grid gap-4 wrap-anywhere">
      <p className="max-w-text">
        Results worth a second look. Check one against its source, say what the
        right answer is, and export the verified ones to replay them offline.
        Nothing here changes a recipe or how Stockpot reads one.
      </p>
      {!names.has(failed) && problem}
      <p role="status">{notice}</p>
      <Section title="Cases to check">
        <div className="grid w-full gap-4 md:grid-cols-2">
          <Select
            label="Show challenge cases found because"
            value={filters.reason}
            onChange={(e) => filter({ reason: e.target.value })}
          >
            <option value="">Any reason</option>
            {Object.entries(REASONS).map(([value, words]) => (
              <option key={value} value={value}>
                {words}
              </option>
            ))}
          </Select>
          <Select
            label="Show challenge cases in state"
            value={filters.state}
            onChange={(e) => filter({ state: e.target.value })}
          >
            <option value="">Any state</option>
            {Object.entries(STATES).map(([value, words]) => (
              <option key={value} value={value}>
                {words}
              </option>
            ))}
          </Select>
        </div>
        <Button onClick={() => void load()}>Refresh challenge cases</Button>
        {!listing && !error && <Loading words="Loading challenge cases…" />}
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
            <Choice key={id}>
              <Checkbox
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
              >
                Export {name}
              </Checkbox>
              <div className={"grid justify-items-start gap-2 " + BELOW}>
                <p id={"challenge-case-" + index}>
                  {STATES[item.state]} · {reasonWords(item.reasons)} ·{" "}
                  {item.risk === "high" ? "High risk" : "Normal risk"} · Seen{" "}
                  {counted(item.evidence_count, "time")} ·{" "}
                  {counted(item.call_count, "call")} · {item.source_family}
                  {blocked && (
                    <>
                      <br />
                      <strong className="font-bold">{blocked}</strong>
                    </>
                  )}
                </p>
                <Button
                  ref={(node) => {
                    if (node) openers.current.set(id, node);
                    else openers.current.delete(id);
                  }}
                  onClick={() => void review(item, name)}
                >
                  Review {name}
                </Button>
                {opening === id && <span role="status">Opening…</span>}
                {failed === id && problem}
              </div>
            </Choice>
          );
        })}
        {listing?.challenges_truncated && (
          <p>
            Showing the first {listing.challenges.length} cases. Filter to see
            others.
          </p>
        )}
      </Section>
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
    </div>
  );
}
