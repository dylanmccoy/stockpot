import { useCallback, useEffect, useRef, useState } from "react";
import { request, RequestError, type Recipe } from "./api";
import { RegenerateStage, type Regenerated } from "./RegenerateStage";
import "./RefreshPanel.css";

type Status = "unchanged" | "household" | "same" | "incoming" | "conflict";
type FieldView = {
  field: string;
  status: Status;
  default: "incoming" | "household" | null;
  choices: Array<"incoming" | "household">;
  previous?: string[];
  incoming: string[];
  household: string[];
};
type Proposal = {
  import: { id: string; revision: string; state: string };
  preview: { base_revision: string; fields: FieldView[]; conflicts: string[] };
  blocked_reason?: string | null;
};
type Loaded = { proposal: Proposal | null; regenerated?: Proposal | null };
type Choices = Record<string, "incoming" | "household">;

/** Choices already made on this proposal stay, so a refused merge loses nothing. */
function choicesFor(next: Proposal, kept: Choices) {
  return Object.fromEntries(
    next.preview.fields.flatMap((f) => {
      const choice = kept[f.field] ?? f.default;
      return choice && f.choices.includes(choice) ? [[f.field, choice]] : [];
    }),
  );
}
type Outcome = {
  outcome: "unchanged" | "no_source_change" | "proposed";
} & Partial<Proposal>;

const LABELS: Record<string, string> = {
  title: "Title",
  convention: "Measurement convention",
  ingredients: "Ingredients",
  steps: "Steps",
  engineering: "Engineering structure",
};
const NOTES: Record<Status, string> = {
  unchanged: "No change from source",
  household: "Kept household edit",
  same: "Already matches source",
  incoming: "Source changed",
  conflict: "Source and household both changed. Choose one.",
};

function ProposalForm({
  proposal,
  regenerated = false,
  choices,
  busy,
  onChoose,
  onApply,
  onCancel,
}: {
  proposal: Proposal;
  regenerated?: boolean;
  choices: Choices;
  busy: boolean;
  onChoose: (choices: Choices) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const unresolved = proposal.preview.conflicts.filter((f) => !choices[f]);
  const blocked = proposal.blocked_reason;
  const radio = (f: FieldView, choice: "incoming" | "household") => (
    <label>
      <input
        type="radio"
        name={(regenerated ? "regenerated-" : "use-") + f.field}
        aria-label={
          regenerated
            ? `${choice === "incoming" ? "Use regenerated" : "Keep household"} ${LABELS[f.field]}`
            : undefined
        }
        checked={choices[f.field] === choice}
        onChange={() => onChoose({ ...choices, [f.field]: choice })}
      />{" "}
      {choice === "incoming"
        ? regenerated
          ? "Use regenerated"
          : "Use source"
        : "Keep household"}
    </label>
  );
  return (
    <form
      className="proposal-form"
      onSubmit={(e) => {
        e.preventDefault();
        onApply();
      }}
      aria-label={regenerated ? "Regenerated extraction" : "Source changes"}
    >
      {regenerated && (
        <p>Extracted again from the saved source. Nothing was fetched.</p>
      )}
      <table>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Status</th>
            {regenerated && <th scope="col">Previous</th>}
            <th scope="col">{regenerated ? "Proposed" : "Source"}</th>
            <th scope="col">Household</th>
            <th scope="col">Use</th>
          </tr>
        </thead>
        <tbody>
          {proposal.preview.fields
            .filter((f) => f.status !== "unchanged")
            .map((f) => (
              <tr key={f.field}>
                <th scope="row">{LABELS[f.field]}</th>
                <td>{NOTES[f.status]}</td>
                {regenerated && (
                  <td data-label="Previous">
                    {f.previous?.join(" · ") || "—"}
                  </td>
                )}
                <td data-label={regenerated ? "Proposed" : "Source"}>
                  {f.incoming.join(" · ") || "—"}
                </td>
                <td data-label="Household">{f.household.join(" · ") || "—"}</td>
                <td>
                  {f.choices.includes("incoming") && radio(f, "incoming")}
                  {radio(f, "household")}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      {unresolved.length > 0 && (
        <p role="status">
          Choose a value for: {unresolved.map((f) => LABELS[f]).join(", ")}
        </p>
      )}
      <button disabled={busy || unresolved.length > 0 || !!blocked}>
        {regenerated ? "Apply regenerated fields" : "Apply selected changes"}
      </button>
      {blocked && <p>{blocked}</p>}
      <button type="button" disabled={busy} onClick={onCancel}>
        {regenerated ? "Cancel regeneration proposal" : "Cancel proposal"}
      </button>
    </form>
  );
}

export function RefreshPanel({
  recipe,
  onChange,
}: {
  recipe: Recipe;
  onChange: (recipe: Recipe) => void;
}) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [regenerated, setRegenerated] = useState<Proposal | null>(null);
  const [choices, setChoices] = useState<Choices>({});
  const [regeneratedChoices, setRegeneratedChoices] = useState<Choices>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const shown = useRef<{ refresh?: string; regenerated?: string }>({});
  const base = "/recipes/" + recipe.id;

  function adopt(next: Proposal | null) {
    const same = !!next && shown.current.refresh === next.import.id;
    shown.current.refresh = next?.import.id;
    setProposal(next);
    setChoices((kept) => (next ? choicesFor(next, same ? kept : {}) : {}));
  }

  function adoptRegenerated(next: Proposal | null) {
    const same = !!next && shown.current.regenerated === next.import.id;
    shown.current.regenerated = next?.import.id;
    setRegenerated(next);
    setRegeneratedChoices((kept) =>
      next ? choicesFor(next, same ? kept : {}) : {},
    );
  }

  const load = useCallback(() => request<Loaded>(base + "/refresh"), [base]);

  // Uses only refs and state setters, so it never changes.
  const adoptBoth = useCallback((data: Loaded) => {
    adopt(data.proposal);
    adoptRegenerated(data.regenerated ?? null);
  }, []);

  useEffect(() => {
    let active = true;
    load()
      .then((data) => {
        if (active) adoptBoth(data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [load, adoptBoth, recipe.revision_id]);

  function keyFor(action: string, fields: object) {
    const signature = JSON.stringify([
      recipe.id,
      action,
      recipe.revision_id,
      fields,
    ]);
    if (pending.current?.signature !== signature)
      pending.current = { signature, id: crypto.randomUUID() };
    return pending.current.id;
  }

  async function check() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await request<Outcome>(base + "/refresh", "POST", {
        operation_id: keyFor("refresh", {}),
      });
      pending.current = null;
      if (result.outcome === "proposed") {
        adopt({ import: result.import!, preview: result.preview! });
        setMessage("Source changed. Review the proposal.");
      } else {
        adopt(null);
        setMessage(
          result.outcome === "unchanged"
            ? "Source unchanged."
            : "Source text changed, recipe content did not.",
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function regeneratedResult(result: Regenerated) {
    setError("");
    setMessage(
      result.outcome === "proposed"
        ? "Extraction regenerated. Review the proposal."
        : "The current extractor reads the saved source the same way.",
    );
    try {
      adoptBoth(await load());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    }
  }

  async function applyChoices(
    proposal: Proposal,
    choices: Choices,
    done: (next: Proposal | null) => void,
  ) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const body = {
        revision: proposal.import.revision,
        base_revision: proposal.preview.base_revision,
        choices,
      };
      const result = await request<{ recipe: Recipe; outcome: string }>(
        "/imports/" + proposal.import.id + "/merge",
        "POST",
        { operation_id: keyFor("merge", body), ...body },
      );
      pending.current = null;
      done(null);
      setMessage(
        result.outcome === "merged"
          ? "Applied source changes as a new revision."
          : "No recipe change needed.",
      );
      onChange(result.recipe);
    } catch (e) {
      // Only a final answer ends this merge. Otherwise it may be saved, and a retry must replay it.
      if (
        e instanceof RequestError &&
        e.status >= 400 &&
        e.status < 500 &&
        ![401, 408, 429].includes(e.status)
      )
        pending.current = null;
      setError(e instanceof Error ? e.message : "Request failed");
      if (e instanceof RequestError && e.status === 409)
        load()
          .then(adoptBoth)
          .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function cancel(
    proposal: Proposal,
    done: (next: Proposal | null) => void,
  ) {
    setBusy(true);
    setError("");
    try {
      await request("/imports/" + proposal.import.id + "/reject", "POST", {
        operation_id: keyFor("cancel", { id: proposal.import.id }),
        revision: proposal.import.revision,
      });
      pending.current = null;
      done(null);
      setMessage("Proposal cancelled. Saved recipe unchanged.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="refresh-heading">
      <h3 id="refresh-heading">Source refresh</h3>
      <p>
        Fetches the source only when you ask. Nothing changes until you apply.
      </p>
      {!proposal && (
        <button type="button" disabled={busy} onClick={() => void check()}>
          Check source
        </button>
      )}
      {recipe.source_import_id && (
        <RegenerateStage
          // A preview of an earlier recipe revision, and its late replies, are dropped.
          key={recipe.revision_id}
          importId={recipe.source_import_id}
          stage="extraction"
          onRegenerated={(result) => void regeneratedResult(result)}
        />
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {proposal && (
        <ProposalForm
          proposal={proposal}
          choices={choices}
          busy={busy}
          onChoose={setChoices}
          onApply={() => void applyChoices(proposal, choices, adopt)}
          onCancel={() => void cancel(proposal, adopt)}
        />
      )}
      {regenerated && (
        <ProposalForm
          regenerated
          proposal={regenerated}
          choices={regeneratedChoices}
          busy={busy}
          onChoose={setRegeneratedChoices}
          onApply={() =>
            void applyChoices(regenerated, regeneratedChoices, adoptRegenerated)
          }
          onCancel={() => void cancel(regenerated, adoptRegenerated)}
        />
      )}
    </section>
  );
}
