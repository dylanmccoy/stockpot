import { useState } from "react";
import { RequestError } from "./api";
import { usePanelRequest } from "./usePanelRequest";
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

type Props = {
  importId: string;
  /** The import's draft head. Read on preview when the caller does not hold it. */
  revision?: string;
  stage: Stage;
  onRegenerated: (result: Regenerated) => void;
};

/**
 * Preview, then confirm, a rerun of one stage from retained evidence. Nothing is
 * started by the preview, and cancelling it sends nothing.
 */
export function RegenerateStage(props: Props) {
  // A new import, revision or stage starts over, and drops replies for the old one.
  const { importId, revision, stage } = props;
  return (
    <StageRerun key={JSON.stringify([importId, revision, stage])} {...props} />
  );
}

function StageRerun({ importId, revision, stage, onRegenerated }: Props) {
  const [shown, setShown] = useState<{
    revision: string;
    preview: Preview;
  } | null>(null);
  const [removed, setRemoved] = useState(false);
  const panel = usePanelRequest();
  const { read, write, busy, error } = panel;
  const name = NAMES[stage];
  const base = `/imports/${importId}`;

  const run = (action: () => Promise<void>) =>
    panel.run(async () => {
      try {
        await action();
      } catch (e) {
        if (!(e instanceof RequestError && e.status === 404)) throw e;
        setShown(null);
        setRemoved(true);
      }
    });

  const preview = () =>
    run(async () => {
      const head =
        revision ?? (await read<{ revision: string }>(base))?.revision;
      if (!head) return;
      const value = await read<Preview>(`${base}/regenerate/preview`, {
        revision: head,
        stage,
      });
      if (value) setShown({ revision: head, preview: value });
    });

  const confirm = () =>
    run(async () => {
      if (!shown) return;
      const result = await write<Regenerated>(`${base}/regenerate`, "POST", {
        revision: shown.revision,
        stage,
        input_digest: shown.preview.input_digest,
        previous_id: shown.preview.previous_id,
        base_revision: shown.preview.base_revision,
      });
      if (!result) return;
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
