import type { Document, Reply } from "../api";
import type { Import } from "../review/draft";
import type { usePanelRequest } from "../usePanelRequest";

export type ImageSource = Reply<"StoredImage">;
export type Transcript = Reply<"ImageTranscript">;
export type Recognition = NonNullable<ImageSource["recognition"]>;
/** An image and the text saved for it. */
export type Saved = { source: ImageSource; transcript: Transcript };

type Read = ReturnType<typeof usePanelRequest>["read"];

export const pathOf = (id: string) =>
  "/image-sources/" + encodeURIComponent(id);

/** Both as they are now. Someone can save another text between the two answers, so then it asks again. */
export async function readSaved(read: Read, id: string) {
  for (let tries = 3; ; tries--) {
    const [source, transcript] = await Promise.all([
      read<ImageSource>(pathOf(id)),
      read<Transcript>(pathOf(id) + "/transcript"),
    ]);
    if (!source || !transcript) return null;
    if (source.version === transcript.version || !tries)
      return { source, transcript };
  }
}

/** Approval closes the text without giving it a new version. */
export const revisionOf = ({ source, transcript }: Saved) =>
  transcript.version + (source.state === "review" ? "" : ":approved");

export const hasText = ({ transcript }: Saved) => !!transcript.text.trim();

/** The recipe of a saved text in the shape of an import, for the page that checks either. */
export function asImport({ source, transcript }: Saved): Import {
  const { reading } = transcript;
  const document = reading.document as Document;
  return {
    id: source.id,
    state: source.state,
    draft_id: String(transcript.version),
    recipe_id: source.recipe_id,
    recipe_removed: source.recipe_removed,
    document,
    original_document: document,
    original_revision: String(transcript.version),
    source: {
      source_id: source.id,
      digest: source.digest,
      origin: source.origin,
      method: "image",
      encoding: "utf-8",
      media_type: source.media_type,
      captured_at: source.captured_at,
    },
    evidence: {
      version: reading.rules,
      spans: reading.lines.map(({ locator, text }) => ({
        locator,
        kind: "text",
        text,
      })),
      ingredients: [],
      steps: [],
      unassigned: reading.lines
        .filter(({ unused }) => unused)
        .map(({ locator }) => locator),
      warnings: reading.warnings,
    },
    drawing: transcript.drawing,
    doubts: transcript.doubts,
    split_lines: transcript.split_lines,
    review_reasons: transcript.review_reasons,
    reason_lines: transcript.reason_lines,
    // The words of `reading.unassigned`, each once.
    left_out_lines: [
      ...new Set(
        reading.lines.filter(({ unused }) => unused).map(({ text }) => text),
      ),
    ],
  };
}
export const isImage = ({ source }: Import) => source.method === "image";

/** Its attribution and address, in one line. */
export const whereFrom = ({
  attribution,
  origin,
}: Pick<ImageSource, "attribution" | "origin">) =>
  [attribution, origin].filter(Boolean).join(" · ");

/** A part of a side of the image, as CSS has it. */
export const percent = (value: number) => value * 100 + "%";
