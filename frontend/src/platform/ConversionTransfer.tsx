import { useEffect, useState } from "react";
import type { Document } from "./api";
import type { Conflict, Conversion } from "./ConversionReview";
import { actionText } from "./conversionText";
import { typedAmount } from "./readableAmount";
import { usePanelRequest, whyRefused } from "./usePanelRequest";
import "./ConversionTransfer.css";

type Comparison = {
  source: Document;
  corrected: Document;
  latest: Document;
  matches: Array<{ kind: string; id: string; label: string }>;
  conflicts: Conflict[];
  preview_digest: string;
};

function Version({
  name,
  document,
  wider,
}: {
  name: string;
  document: Document;
  wider: Document;
}) {
  const graph = document.engineering;
  return (
    <section aria-label={name}>
      <h4>{name}</h4>
      <p>{document.title}</p>
      <h5>Ingredients</h5>
      <ul>
        {document.ingredients.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </ul>
      <h5>Steps</h5>
      <ol>
        {document.steps.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </ol>
      <h5>Totals and actions</h5>
      {graph?.actions.length ? (
        <ul>
          {graph.totals.map((total) => (
            <li key={total.ingredient_id}>
              Total {typedAmount(total.quantity, total.unit)} {total.unit} of{" "}
              {document.ingredients.find(
                (line) => line.id === total.ingredient_id,
              )?.text ?? "a missing ingredient"}
            </li>
          ))}
          {graph.actions.map((action) => (
            <li key={action.id}>{actionText(action, document, wider)}</li>
          ))}
        </ul>
      ) : (
        <p>No actions.</p>
      )}
    </section>
  );
}

/** Compare a stale review with the latest revision and open a separate draft from the two. */
export function ConversionTransfer({
  review,
  onTransferred,
  onCancel,
}: {
  review: Conversion;
  onTransferred: (draft: Conversion) => void;
  onCancel: () => void;
}) {
  const { read, write, run: runOnce, busy, error } = usePanelRequest();
  // The comparison and the draft version it was made from.
  const [shown, setShown] = useState<(Comparison & { version: number }) | null>(
    null,
  );
  const [target, setTarget] = useState(review.current_revision);
  const url = "/engineering-conversions/" + review.id + "/transfer";

  const run = (action: () => Promise<void>) =>
    runOnce(async () => {
      try {
        await action();
      } catch (e) {
        const why = whyRefused(e);
        if (why?.stale) setShown(null);
        if (!why?.current_revision) throw e;
        setTarget(why.current_revision);
        throw new Error(
          "The recipe changed again. Compare with the newest revision.",
        );
      }
    });

  async function compare(revision: string) {
    // The draft may have been saved elsewhere since this panel opened.
    const latest = await read<Conversion>(
      "/engineering-conversions/" + review.id,
    );
    if (!latest) return;
    const next = await read<Comparison>(url + "/preview", {
      version: latest.version,
      target_revision: revision,
    });
    if (next) setShown({ ...next, version: latest.version });
  }

  useEffect(() => {
    void run(() => compare(review.current_revision));
    // Compare once when the panel opens. Later comparisons are asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirm() {
    const draft = await write<Conversion>(url, "POST", {
      version: shown!.version,
      target_revision: target,
      preview_digest: shown!.preview_digest,
    });
    if (draft) onTransferred(draft);
  }

  return (
    <section aria-label="Carry corrections to the latest revision">
      <h3>Carry corrections to the latest revision</h3>
      {error && <p role="alert">{error}</p>}
      <fieldset disabled={busy} className="session">
        {shown && (
          <>
            <div className="transfer-columns">
              <Version
                name="Pinned source"
                document={shown.source}
                wider={shown.corrected}
              />
              <Version
                name="Your corrections"
                document={shown.corrected}
                wider={shown.source}
              />
              <Version
                name="Latest revision"
                document={shown.latest}
                wider={shown.source}
              />
            </div>
            <h4>Carried over unchanged</h4>
            {shown.matches.length ? (
              <ul>
                {shown.matches.map((item) => (
                  <li key={item.kind + item.id}>{item.label}</li>
                ))}
              </ul>
            ) : (
              <p>Nothing carries over on its own.</p>
            )}
            <h4>Conflicts to resolve in the new draft</h4>
            {shown.conflicts.length ? (
              <ul>
                {shown.conflicts.map((item) => (
                  <li key={item.id}>
                    Conflict · {item.label}: {item.reason}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No conflicts.</p>
            )}
          </>
        )}
        <button
          type="button"
          disabled={!shown}
          onClick={() => void run(confirm)}
        >
          Transfer to a new draft
        </button>
        {!shown && (
          <button type="button" onClick={() => void run(() => compare(target))}>
            Compare again
          </button>
        )}
        {!shown && (
          <p>Transfer needs a comparison of the newest versions first.</p>
        )}
        <button type="button" onClick={onCancel}>
          Keep this draft
        </button>
      </fieldset>
    </section>
  );
}
