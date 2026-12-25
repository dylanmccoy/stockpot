import { useState, type ReactNode } from "react";
import { RequestError } from "./api";
import { Button } from "./parts/Button";
import { Problem } from "./parts/Section";
import { usePanelRequest } from "./usePanelRequest";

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
  preview_digest: string;
  previous_version: Record<string, string> | null;
  previous_result: Result | null;
  current_version: Record<string, string>;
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
  draftId?: string;
  stage: Stage;
  onRegenerated: (result: Regenerated) => void;
};

/**
 * Preview, then confirm, a rerun of one stage from retained evidence. Nothing is
 * started by the preview, and cancelling it sends nothing.
 */
export function RegenerateStage(props: Props) {
  // A new import, draft or stage starts over, and drops replies for the old one.
  const { importId, draftId, stage } = props;
  return (
    <StageRerun key={JSON.stringify([importId, draftId, stage])} {...props} />
  );
}

function StageRerun({ importId, draftId, stage, onRegenerated }: Props) {
  const [shown, setShown] = useState<{
    draft_id: string;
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
        draftId ?? (await read<{ draft_id: string }>(base))?.draft_id;
      if (!head) return;
      const value = await read<Preview>(`${base}/regenerate/preview`, {
        draft_id: head,
        task: stage,
      });
      if (value) setShown({ draft_id: head, preview: value });
    });

  const confirm = () =>
    run(async () => {
      if (!shown) return;
      const result = await write<Regenerated>(`${base}/regenerate`, "POST", {
        draft_id: shown.draft_id,
        task: stage,
        preview_digest: shown.preview.preview_digest,
      });
      if (!result) return;
      setShown(null);
      onRegenerated(result);
    });

  const blocked = shown?.preview.blocked_reason ?? null;
  const about = `regenerate-${stage}`;
  return (
    <div
      data-ui
      className="grid w-full min-w-0 justify-items-start gap-3 wrap-anywhere"
    >
      {!shown && (
        <Button
          disabled={removed || busy}
          focusableWhenDisabled
          aria-describedby={removed ? about : undefined}
          onClick={() => void preview()}
        >
          Preview {name} regeneration
        </Button>
      )}
      {removed && (
        <p id={about} role="status">
          {REMOVED}
        </p>
      )}
      {error && <Problem>{error}</Problem>}
      {shown && (
        <section
          aria-label={`Regenerate ${name}`}
          className="grid w-full justify-items-start gap-3"
        >
          <h4 className="font-bold">
            Regenerate {name} of “{shown.preview.selected.title}”
          </h4>
          <dl className="grid gap-2">
            <Fact name="Input digest">{shown.preview.input_digest}</Fact>
            <Fact name="Previous version">
              {versions(shown.preview.previous_version)}
            </Fact>
            <Fact name="Version to run">
              {versions(shown.preview.current_version)}
            </Fact>
            <Fact name="Previous result">
              {resultLines(shown.preview.previous_result).length ? (
                <ul className="list-disc pl-5">
                  {resultLines(shown.preview.previous_result).map(
                    (text, index) => (
                      <li key={index}>{text}</li>
                    ),
                  )}
                </ul>
              ) : (
                "No result"
              )}
            </Fact>
          </dl>
          <p>{sentText(stage, shown.preview.selected.title)}</p>
          {blocked && (
            <p id={about} role="status">
              {blocked}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              look="main"
              disabled={busy || !!blocked}
              focusableWhenDisabled
              aria-describedby={blocked ? about : undefined}
              onClick={() => void confirm()}
            >
              Regenerate {name}
            </Button>
            <Button onClick={() => setShown(null)}>
              Cancel {name} regeneration
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="text-sm text-quiet">{name}</dt>
    <dd>{children}</dd>
  </div>
);
