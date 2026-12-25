import { useRef, useState } from "react";
import type { Reply } from "../api";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "../draftStorage";
import { Button } from "../parts/Button";
import { Sheet } from "../parts/Dialog";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { tabToken } from "../signIn";
import { isFinal, usePanelRequest } from "../usePanelRequest";

/** What the text stands in for. That is dismissed once the text was imported. */
export type PanelFor = { link: string; job: string } | { paste: string } | null;
export type Captured = Reply<"CapturedImport">;

const LARGEST = 20 * 1024 * 1024;
const SCOPE = "pasted-text";
/** `key` belongs to a text that was sent. Another text gets another one. */
type Draft = { text: string; about: PanelFor; key?: string };
const EMPTY: Draft = { text: "", about: null };

/** The text in the panel. It stays in this tab until it was imported. */
export function useTextDraft() {
  const owner = useRef(tabToken()).current;
  const [draft, setDraft] = useState(
    () => readPrivateDraft<Draft>(SCOPE, "", owner)?.value ?? EMPTY,
  );
  return {
    draft,
    keep(next: Draft) {
      setDraft(next);
      writePrivateDraft(SCOPE, "", owner, next);
    },
    clear() {
      removePrivateDraft(SCOPE, "");
      setDraft(EMPTY);
    },
  };
}

/** Takes a recipe's text or a saved page. The server saves it at once if nothing has to be checked. */
export function PasteRecipe({
  open,
  text,
  onClose,
  onDone,
  returnTo,
}: {
  open: boolean;
  text: ReturnType<typeof useTextDraft>;
  onClose: () => void;
  onDone: (made: Captured, about: PanelFor) => void;
  returnTo: () => HTMLElement | null;
}) {
  const { draft, keep, clear } = text;
  const { upload, run, busy, error, setError } = usePanelRequest();
  const [file, setFile] = useState<File | null>(null);
  const fileKey = useRef<{ file: File; key: string } | null>(null);
  const chooser = useRef<HTMLInputElement>(null);

  function forget() {
    setFile(null);
    fileKey.current = null;
    if (chooser.current) chooser.current.value = "";
  }
  const send = () =>
    run(async () => {
      const typed = new TextEncoder().encode(draft.text);
      const size = file ? file.size : draft.text.trim() && typed.length;
      if (!size)
        throw new Error("Paste the text of a recipe or choose a file first.");
      if (size > LARGEST)
        throw new Error("That is over 20 MB. Paste only the recipe itself.");
      let key: string;
      if (file) {
        if (fileKey.current?.file !== file)
          fileKey.current = { file, key: crypto.randomUUID() };
        key = fileKey.current.key;
      } else {
        key = draft.key ?? crypto.randomUUID();
        // Before it is sent, so that a reload sends it under the same key.
        keep({ ...draft, key });
      }
      const bytes = file ? await file.arrayBuffer() : typed.buffer;
      let made: Captured | null;
      try {
        made = await upload<Captured>("/imports", bytes, {
          "Content-Type": file ? "text/html" : "text/plain",
          "X-Operation-Key": key,
          "X-Source-Method": file ? "upload" : "paste",
          "X-Save-When-Clear": "true",
        });
      } catch (e) {
        if (isFinal(e)) {
          fileKey.current = null;
          if (!file) keep({ ...draft, key: undefined });
        }
        throw e;
      }
      if (!made) return;
      forget();
      // A text beside the file was not sent.
      if (file) keep({ ...draft, about: null });
      else clear();
      onDone(made, draft.about);
    });

  return (
    <Sheet
      title="Paste or upload a recipe"
      description="Copy the title, ingredients and steps from anywhere. What needs a look is shown to you, and the rest is saved at once."
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        setError("");
        onClose();
      }}
      returnTo={returnTo}
      actions={
        <Button
          look="main"
          busy={busy && "Importing…"}
          onClick={() => void send()}
        >
          Import
        </Button>
      }
    >
      <label className="grid gap-1 font-semibold">
        Text of the recipe
        <textarea
          rows={10}
          className="w-full rounded-lg border border-edge bg-card px-4 py-2 font-normal text-ink disabled:border-dashed disabled:text-quiet"
          value={draft.text}
          disabled={!!file}
          readOnly={busy}
          onChange={(e) =>
            keep({ text: e.target.value, about: draft.about, key: undefined })
          }
        />
      </label>
      <Input
        ref={chooser}
        type="file"
        label="Or a saved web page"
        hint="A file that ends in .html"
        accept=".html,.htm,text/html"
        disabled={busy}
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      {file && (
        <Button className="self-start" onClick={forget}>
          Use the text instead
        </Button>
      )}
      {error && <Problem>{error}</Problem>}
    </Sheet>
  );
}
