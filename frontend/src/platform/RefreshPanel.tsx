import { useEffect, useRef, useState } from "react";
import { request, RequestError, type Recipe } from "./api";

type Status = "unchanged" | "household" | "same" | "incoming" | "conflict";
type FieldView = {
  field: string;
  status: Status;
  default: "incoming" | "household" | null;
  choices: Array<"incoming" | "household">;
  incoming: string[];
  household: string[];
};
type Proposal = {
  import: { id: string; revision: string; state: string };
  preview: { base_revision: string; fields: FieldView[]; conflicts: string[] };
};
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

export function RefreshPanel({
  recipe,
  onChange,
}: {
  recipe: Recipe;
  onChange: (recipe: Recipe) => void;
}) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [choices, setChoices] = useState<
    Record<string, "incoming" | "household">
  >({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const base = "/recipes/" + recipe.id;

  function adopt(next: Proposal | null) {
    setProposal(next);
    setChoices(
      Object.fromEntries(
        (next?.preview.fields ?? [])
          .filter((f) => f.default)
          .map((f) => [f.field, f.default as "incoming" | "household"]),
      ),
    );
  }

  useEffect(() => {
    let active = true;
    request<{ proposal: Proposal | null }>(base + "/refresh")
      .then((data) => {
        if (active) adopt(data.proposal);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [base, recipe.revision_id]);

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

  async function applyChoices() {
    if (!proposal) return;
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
      adopt(null);
      setMessage(
        result.outcome === "merged"
          ? "Applied source changes as a new revision."
          : "No recipe change needed.",
      );
      onChange(result.recipe);
    } catch (e) {
      pending.current = null;
      setError(e instanceof Error ? e.message : "Request failed");
      if (e instanceof RequestError && e.status === 409)
        request<{ proposal: Proposal | null }>(base + "/refresh")
          .then((d) => adopt(d.proposal))
          .catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!proposal) return;
    setBusy(true);
    setError("");
    try {
      await request("/imports/" + proposal.import.id + "/reject", "POST", {
        operation_id: keyFor("cancel", {}),
        revision: proposal.import.revision,
      });
      pending.current = null;
      adopt(null);
      setMessage("Proposal cancelled. Saved recipe unchanged.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  const unresolved =
    proposal?.preview.conflicts.filter((f) => !choices[f]) ?? [];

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
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {proposal && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void applyChoices();
          }}
          aria-label="Source changes"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Status</th>
                <th scope="col">Source</th>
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
                    <td>{f.incoming.join(" · ") || "—"}</td>
                    <td>{f.household.join(" · ") || "—"}</td>
                    <td>
                      {f.choices.includes("incoming") && (
                        <label>
                          <input
                            type="radio"
                            name={"use-" + f.field}
                            checked={choices[f.field] === "incoming"}
                            onChange={() =>
                              setChoices({ ...choices, [f.field]: "incoming" })
                            }
                          />{" "}
                          Use source
                        </label>
                      )}
                      <label>
                        <input
                          type="radio"
                          name={"use-" + f.field}
                          checked={choices[f.field] === "household"}
                          onChange={() =>
                            setChoices({ ...choices, [f.field]: "household" })
                          }
                        />{" "}
                        Keep household
                      </label>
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
          <button disabled={busy || unresolved.length > 0}>
            Apply selected changes
          </button>
          <button type="button" disabled={busy} onClick={() => void cancel()}>
            Cancel proposal
          </button>
        </form>
      )}
    </section>
  );
}
