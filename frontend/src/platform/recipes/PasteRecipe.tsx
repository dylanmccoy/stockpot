import { useCallback, useEffect, useRef, useState } from "react";
import type { Reply } from "../api";
import { useAnswerText } from "../chat/ChatHelp";
import { ChatText } from "../chat/ChatText";
import { useVisit } from "../pages/visit";
import { Button } from "../parts/Button";
import { Sheet } from "../parts/Dialog";
import { Input } from "../parts/Field";
import { Problem } from "../parts/Section";
import { say } from "../parts/Toast";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "../usePanelRequest";
import { useKept } from "./useKept";
import { sentence } from "./words";

/** What the text stands in for. That is dismissed once the text was imported. */
export type PanelFor =
  | { link: string; job: string; site: string | null }
  | { paste: string; site: string }
  | null;
export type Captured = Reply<"CapturedImport">;

const HOLDS_CREDENTIAL =
  "This page holds something that looks like a password or key, so it was not kept. Paste its link, or copy only the text of the recipe.";
const LARGEST = 20 * 1024 * 1024;
/** `key` belongs to a text that was sent. Another text gets another one. */
type Draft = { text: string; key?: string };
type Drafts = Record<string, Draft>;
const NO_DRAFTS: Drafts = {};
const NO_DRAFT: Draft = { text: "" };

/** Each link that failed has a text of its own, so none is imported in place of another. */
export const draftName = (about: PanelFor) =>
  !about ? "" : "link" in about ? about.link : about.paste;

/** The texts in the panel. Each stays in this tab until it was imported. */
export function useTextDrafts() {
  const kept = useKept("pasted-text", NO_DRAFTS);
  const { change } = kept;
  const set = useCallback(
    (name: string, next: (draft: Draft) => Draft) =>
      change((all) => ({ ...all, [name]: next(all[name] ?? NO_DRAFT) })),
    [change],
  );
  return { ...kept, set };
}

/** Takes a recipe's text or a saved page. The server saves it at once if nothing has to be checked. */
export function PasteRecipe({
  open,
  about,
  drafts,
  onClose,
  onSaved,
  onDone,
  returnTo,
}: {
  open: boolean;
  about: PanelFor;
  drafts: ReturnType<typeof useTextDrafts>;
  onClose: () => void;
  /** The server has it. The page can be gone by now. */
  onSaved: (made: Captured) => void;
  /** Then, if the panel still belongs to this import. `more` was added to the text meanwhile. */
  onDone: (made: Captured, more: boolean) => void;
  returnTo: () => HTMLElement | null;
}) {
  const { library } = useVisit();
  const { shown, latest, set } = drafts;
  const name = draftName(about);
  const { text } = shown[name] ?? NO_DRAFT;
  const answer = useAnswerText("text");
  const { upload, run, busy, error, setError } = usePanelRequest();
  const [file, setFile] = useState<File | null>(null);
  const fileKey = useRef<{ file: File; key: string } | null>(null);
  const chooser = useRef<HTMLInputElement>(null);
  const opened = useRef(open);
  opened.current = open;

  function forget() {
    setFile(null);
    fileKey.current = null;
    if (chooser.current) chooser.current.value = "";
  }
  useEffect(() => {
    // The next time it opens, the chooser is empty.
    if (!open && !busy) forget();
  }, [open, busy]);

  const send = () =>
    run(async () => {
      const typed = new TextEncoder().encode(text);
      const size = file ? file.size : text.trim() && typed.length;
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
        key = latest()[name]?.key ?? crypto.randomUUID();
        // Before it is sent, so that a reload sends it under the same key.
        set(name, (draft) => ({ ...draft, key }));
      }
      const bytes = file ? await file.arrayBuffer() : typed.buffer;
      let made: Captured | null;
      try {
        made = await upload<Captured>(
          "/imports",
          bytes,
          {
            "Content-Type": file ? "text/html" : "text/plain",
            "X-Operation-Key": key,
            "X-Source-Method": file ? "upload" : "paste",
            "X-Save-When-Clear": "true",
          },
          (result) => {
            // A text beside the file was not sent, nor what was pasted since.
            if (!file)
              set(name, (draft) => ({
                text: draft.text.startsWith(text)
                  ? draft.text.slice(text.length).replace(/^\n+/, "")
                  : draft.text,
              }));
            answer.change(() => "");
            onSaved(result);
          },
        );
      } catch (e) {
        if (isFinal(e)) {
          fileKey.current = null;
          if (!file) set(name, (draft) => ({ text: draft.text }));
        }
        const why =
          whyRefused(e)?.code === "holds_credential"
            ? HOLDS_CREDENTIAL
            : errorText(e);
        if (!opened.current)
          say("Your recipe was not imported. " + sentence(why));
        throw why === HOLDS_CREDENTIAL ? new Error(why) : e;
      }
      // Another visit of the page may show the recipes by now.
      if (!made) return library.current.look?.();
      forget();
      onDone(made, !file && !!latest()[name]?.text);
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
      {about?.site && <p>It takes the place of the page from {about.site}.</p>}
      <label className="grid gap-1 font-semibold">
        Text of the recipe
        <textarea
          rows={10}
          className="max-h-[30dvh] min-h-30 w-full rounded-lg border border-edge bg-card px-4 py-2 font-normal text-ink disabled:border-dashed disabled:text-quiet"
          value={text}
          disabled={!!file}
          readOnly={busy}
          onChange={(e) => set(name, () => ({ text: e.target.value }))}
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
      <ChatText
        answer={answer}
        why={
          file
            ? "Press “Use the text instead” first."
            : busy
              ? "Wait until the recipe is imported."
              : ""
        }
        current={() => latest()[name]?.text ?? ""}
        put={(next) => {
          const before = latest()[name] ?? NO_DRAFT;
          set(name, () => ({ text: next }));
          return () => set(name, () => before);
        }}
      />
      {error && <Problem>{error}</Problem>}
    </Sheet>
  );
}
