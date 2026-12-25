import { useEffect, useState } from "react";
import type { Document } from "./api";
import type { Conflict, Conversion } from "./ConversionReview";
import { actionText } from "./conversionText";
import { Points } from "./Points";
import { Button } from "./parts/Button";
import { Problem, Section } from "./parts/Section";
import { Loading } from "./parts/States";
import { typedAmount } from "./readableAmount";
import { usePanelRequest, whyRefused } from "./usePanelRequest";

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
    <section
      aria-label={name}
      className="grid content-start gap-2 border-t border-line pt-3"
    >
      <h3 className="text-lg font-bold">{name}</h3>
      <p>{document.title}</p>
      <h4 className="font-bold">Ingredients</h4>
      <Points>
        {document.ingredients.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </Points>
      <h4 className="font-bold">Steps</h4>
      <ol className="grid list-decimal gap-1 pl-6">
        {document.steps.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </ol>
      <h4 className="font-bold">Totals and actions</h4>
      {graph?.actions.length ? (
        <Points>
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
        </Points>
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
    <Section title="Carry corrections to the latest revision">
      {error && <Problem>{error}</Problem>}
      {!shown && busy && <Loading words="Comparing the versions…" />}
      {shown && (
        <>
          <div className="grid w-full gap-4 md:grid-cols-3">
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
          <h3 className="text-lg font-bold">Carried over unchanged</h3>
          {shown.matches.length ? (
            <Points>
              {shown.matches.map((item) => (
                <li key={item.kind + item.id}>{item.label}</li>
              ))}
            </Points>
          ) : (
            <p>Nothing carries over on its own.</p>
          )}
          <h3 className="text-lg font-bold">
            Conflicts to resolve in the new draft
          </h3>
          {shown.conflicts.length ? (
            <Points>
              {shown.conflicts.map((item) => (
                <li key={item.id}>
                  Conflict · {item.label}: {item.reason}
                </li>
              ))}
            </Points>
          ) : (
            <p>No conflicts.</p>
          )}
        </>
      )}
      {!shown && !busy && (
        <p>Transfer needs a comparison of the newest versions first.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          look="main"
          disabled={busy || !shown}
          busy={!!shown && busy && "Opening the new draft…"}
          onClick={() => void run(confirm)}
        >
          Transfer to a new draft
        </Button>
        {!shown && (
          <Button
            disabled={busy}
            onClick={() => void run(() => compare(target))}
          >
            Compare again
          </Button>
        )}
        <Button disabled={busy} onClick={onCancel}>
          Keep this draft
        </Button>
      </div>
    </Section>
  );
}
