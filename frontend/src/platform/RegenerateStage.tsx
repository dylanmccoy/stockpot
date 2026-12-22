import { useEffect, useRef, useState } from "react";
import { request, RequestError } from "./api";
import "./RegenerateStage.css";

export type Stage = "extraction" | "source-selection" | "supplemental-notes";
export type Regenerated = {
  outcome: "proposed" | "no_change" | "queued";
  proposal_import_id: string | null;
};

type Line = { text: string };
type Result = {
  title?: string | null;
  ingredients?: Line[];
  steps?: Line[];
  recipes?: Array<{ title: Line | null; ingredients: Line[]; steps: Line[] }>;
  notes?: Line[];
};
type Preview = {
  selected: { index: number; title: string };
  input_digest: string;
  previous_id: string | null;
  previous_version: Record<string, string> | null;
  previous_result: Result | null;
  current_version: Record<string, string>;
  base_revision: string | null;
  blocked_reason: string | null;
};

const NAMES: Record<Stage, string> = {
  extraction: "extraction",
  "source-selection": "source selection",
  "supplemental-notes": "notes",
};
const REMOVED = "The saved source was removed.";

function sentText(stage: Stage, title: string) {
  if (stage === "extraction")
    return "Reads the saved copy of the page again on this computer. Nothing is fetched or sent.";
  if (stage === "supplemental-notes")
    return `Sends the saved text of the “${title}” card and the text around it to the local AI queue on this computer.`;
  return `Sends the saved headings and list items of the “${title}” card to the local AI queue on this computer. If something stays unresolved, the text around the card is sent once.`;
}

function versions(value: Record<string, string> | null) {
  return value
    ? Object.entries(value)
        .map(([name, version]) => `${name} ${version}`)
        .join(" · ")
    : "None";
}

function resultLines(result: Result | null): string[] {
  if (!result) return [];
  if (result.notes) return result.notes.map((line) => line.text);
  const recipes = result.recipes ?? [
    {
      title: result.title ? { text: result.title } : null,
      ingredients: result.ingredients ?? [],
      steps: result.steps ?? [],
    },
  ];
  return recipes.flatMap((recipe) =>
    [
      ...(recipe.title ? [recipe.title] : []),
      ...recipe.ingredients,
      ...recipe.steps,
    ].map((line) => line.text),
  );
}

/**
 * Preview, then confirm, a rerun of one stage from retained evidence. Nothing is
 * started by the preview, and cancelling it sends nothing.
 */
export function RegenerateStage({
  importId,
  revision,
  stage,
  onRegenerated,
  requestFn = request,
}: {
  importId: string;
  /** The import's draft head. Read on preview when the caller does not hold it. */
  revision?: string;
  stage: Stage;
  onRegenerated: (result: Regenerated) => void;
  requestFn?: typeof request;
}) {
  const [shown, setShown] = useState<{
    revision: string;
    preview: Preview;
  } | null>(null);
  const [error, setError] = useState("");
  const [removed, setRemoved] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ signature: string; id: string } | null>(null);
  // A reply for an import, revision or account that is no longer open changes nothing.
  const generation = useRef(0);
  const name = NAMES[stage];
  const base = `/imports/${importId}`;

  useEffect(() => {
    generation.current += 1;
    setShown(null);
    setError("");
    setRemoved(false);
    setBusy(false);
    return () => {
      generation.current += 1;
    };
  }, [importId, revision, stage]);

  async function run(work: (current: () => boolean) => Promise<void>) {
    const owner = sessionStorage.getItem("platform-token");
    const mine = generation.current;
    const current = () =>
      mine === generation.current &&
      owner === sessionStorage.getItem("platform-token");
    setBusy(true);
    setError("");
    try {
      await work(current);
    } catch (e) {
      if (!current()) return;
      if (e instanceof RequestError && e.status === 404) {
        setShown(null);
        setRemoved(true);
      } else setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      if (current()) setBusy(false);
    }
  }

  const preview = () =>
    run(async (current) => {
      const head =
        revision ?? (await requestFn<{ revision: string }>(base)).revision;
      const value = await requestFn<Preview>(
        `${base}/regenerate/preview`,
        "POST",
        { revision: head, stage },
      );
      if (current()) setShown({ revision: head, preview: value });
    });

  const confirm = () =>
    run(async (current) => {
      if (!shown) return;
      const body = {
        revision: shown.revision,
        stage,
        input_digest: shown.preview.input_digest,
        previous_id: shown.preview.previous_id,
        base_revision: shown.preview.base_revision,
      };
      const signature = JSON.stringify([importId, body]);
      if (operation.current?.signature !== signature)
        operation.current = { signature, id: crypto.randomUUID() };
      const result = await requestFn<Regenerated>(
        `${base}/regenerate`,
        "POST",
        { operation_id: operation.current.id, ...body },
      );
      if (!current()) return;
      operation.current = null;
      setShown(null);
      onRegenerated(result);
    });

  const blocked = shown?.preview.blocked_reason ?? null;
  return (
    <div className="regenerate-stage">
      {removed ? (
        <>
          <button type="button" disabled>
            Preview {name} regeneration
          </button>
          <p role="status">{REMOVED}</p>
        </>
      ) : (
        !shown && (
          <button type="button" disabled={busy} onClick={() => void preview()}>
            Preview {name} regeneration
          </button>
        )
      )}
      {error && <p role="alert">{error}</p>}
      {shown && (
        <section aria-label={`Regenerate ${name}`}>
          <h4>
            Regenerate {name} of “{shown.preview.selected.title}”
          </h4>
          <dl>
            <dt>Input digest</dt>
            <dd>{shown.preview.input_digest}</dd>
            <dt>Previous version</dt>
            <dd>{versions(shown.preview.previous_version)}</dd>
            <dt>Version to run</dt>
            <dd>{versions(shown.preview.current_version)}</dd>
            <dt>Previous result</dt>
            <dd>
              {resultLines(shown.preview.previous_result).length ? (
                <ul>
                  {resultLines(shown.preview.previous_result).map(
                    (text, index) => (
                      <li key={index}>{text}</li>
                    ),
                  )}
                </ul>
              ) : (
                "No result"
              )}
            </dd>
          </dl>
          <p>{sentText(stage, shown.preview.selected.title)}</p>
          <button
            type="button"
            disabled={busy || !!blocked}
            onClick={() => void confirm()}
          >
            Regenerate {name}
          </button>
          {blocked && <p role="status">{blocked}</p>}
          <button type="button" onClick={() => setShown(null)}>
            Cancel {name} regeneration
          </button>
        </section>
      )}
    </div>
  );
}
