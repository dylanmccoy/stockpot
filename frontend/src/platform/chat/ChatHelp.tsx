import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Reply } from "../api";
import { useOnline } from "../pages/useOnline";
import { Button } from "../parts/Button";
import { TextArea } from "../parts/Field";
import { More } from "../parts/More";
import { Problem } from "../parts/Section";
import { useKept } from "../recipes/useKept";
import { errorText, usePanelRequest } from "../usePanelRequest";

/** What the server gives to copy. Only the request about a page has more than its words. */
type Asking = Reply<"GeneralRequest"> &
  Partial<Pick<Reply<"PageRequest">, "cut" | "removed_count">>;

/** The words to copy, loaded as soon as they can be needed: an iPhone copies only during the press. */
function useRequest(path: string, wanted: boolean) {
  const { read } = usePanelRequest();
  const online = useOnline();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [problem, setProblem] = useState("");
  const load = useCallback(() => {
    setProblem("");
    read<Asking>(path).then(
      (reply) => reply && setAsking(reply),
      (e: unknown) => setProblem(errorText(e)),
    );
  }, [read, path]);
  const missing = wanted && online && !asking;
  useEffect(() => {
    if (missing) load();
  }, [missing, load]);
  return { asking, problem, load, online };
}

/** The button that copies the request, and the words of it to read or to copy by hand. */
function Request({
  path,
  wanted,
  sends,
}: {
  path: string;
  wanted: boolean;
  sends: ReactNode;
}) {
  const { asking, problem, load, online } = useRequest(path, wanted);
  const [copied, setCopied] = useState<"" | "yes" | "refused">("");
  const words = useRef<HTMLTextAreaElement>(null);
  const why = useId();
  const byHand = copied === "refused";
  useEffect(() => {
    if (!byHand) return;
    words.current?.focus();
    words.current?.select();
  }, [byHand]);

  /** Called straight from the press, which is the only time that a browser may copy. */
  function copy() {
    setCopied("");
    const refused = () => setCopied("refused");
    try {
      void navigator.clipboard
        .writeText(asking!.text)
        .then(() => setCopied("yes"), refused);
    } catch {
      refused();
    }
  }
  const taken = asking?.removed_count ?? 0;
  return (
    <div className="grid justify-items-start gap-2">
      <p className="max-w-text">{sends}</p>
      {asking?.cut && (
        <p className="max-w-text">
          This page is too long, so its end is not in the request.
        </p>
      )}
      {taken > 0 && (
        <p className="max-w-text">
          {taken === 1
            ? "One private thing, such as a username, was taken out."
            : `${taken} private things, such as usernames, were taken out.`}
        </p>
      )}
      <Button
        disabled={!asking}
        focusableWhenDisabled
        aria-describedby={asking ? undefined : why}
        onClick={copy}
      >
        Copy the request
      </Button>
      {!asking &&
        (problem && online ? (
          <div id={why} className="grid justify-items-start gap-1">
            <Problem>The request could not be loaded. {problem}</Problem>
            <Button look="link" className="-ml-2" onClick={load}>
              Try again
            </Button>
          </div>
        ) : (
          <p id={why} role="status">
            {online
              ? "Loading the request…"
              : "You are offline. The request loads once there is a connection."}
          </p>
        ))}
      <p role="status" className={copied === "yes" ? "font-semibold" : ""}>
        {copied === "yes" &&
          "Copied. Paste it into ChatGPT or Claude, and bring the answer back here."}
      </p>
      {byHand && (
        <Problem>
          The browser did not let Stockpot copy. The words are selected below,
          so copy them by hand.
        </Problem>
      )}
      {asking &&
        (byHand ? (
          <TextArea
            ref={words}
            label="The request"
            className="w-full"
            rows={6}
            readOnly
            value={asking.text}
          />
        ) : (
          <More title="Read the request" className="w-full">
            <pre
              tabIndex={0}
              role="region"
              aria-label="The request"
              className="max-h-80 overflow-auto rounded-lg border border-line bg-card p-3 font-sans text-sm whitespace-pre-wrap wrap-anywhere"
            >
              {asking.text}
            </pre>
          </More>
        ))}
    </div>
  );
}

/** What a chat answered, as it was pasted. This tab keeps it until it was saved. */
export const useAnswerText = (place: string) =>
  useKept("chat-answer:" + place, "");

/**
 * Lets the cook have ChatGPT or Claude read a recipe: a request to copy, and a place for the answer.
 * Stockpot itself sends nothing there.
 */
export function ChatHelp({
  title,
  path,
  sends,
  answer,
  why = "",
  onUse,
}: {
  title: string;
  path: string;
  /** What is in the request and who gets it, said before the press. */
  sends: ReactNode;
  answer: ReturnType<typeof useAnswerText>;
  /** Why an answer cannot be used now. */
  why?: string;
  /** Rejects with the reason when the answer cannot be used. */
  onUse: (text: string) => Promise<void>;
}) {
  const { shown: text, change } = answer;
  const [open, setOpen] = useState(!!text);
  /** What is inside stays once it was opened. */
  const [seen, setSeen] = useState(open);
  const { run, busy, error, setError } = usePanelRequest();
  const reason = useId();
  const stops = why || (text.trim() ? "" : "Paste the answer first.");
  return (
    <More
      title={title}
      open={open}
      onToggle={(event) => {
        // The one inside opens by itself.
        if (event.target !== event.currentTarget) return;
        setOpen(event.currentTarget.open);
        if (event.currentTarget.open) setSeen(true);
      }}
    >
      {seen && (
        <>
          <Request path={path} wanted={open} sends={sends} />
          <TextArea
            label="The answer of the chat"
            hint="Paste all of it. What is not the recipe is left out."
            rows={4}
            className="max-w-text"
            value={text}
            readOnly={busy}
            onChange={(event) => {
              const { value } = event.target;
              setError("");
              change(() => value);
            }}
          />
          <div className="grid justify-items-start gap-2">
            <Button
              busy={busy && "Reading the answer…"}
              disabled={!!stops}
              focusableWhenDisabled
              aria-describedby={stops ? reason : undefined}
              onClick={() => void run(() => onUse(text))}
            >
              Use this answer
            </Button>
            {stops && <p id={reason}>{stops}</p>}
            {error && <Problem>{error}</Problem>}
          </div>
        </>
      )}
    </More>
  );
}
