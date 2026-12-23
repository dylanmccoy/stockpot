import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { RequestError } from "./api";
import { EntryView, save, type Entry, type Removal } from "./BundlePanel";
import {
  AnswerView,
  Parts,
  type Answer,
  type RecordedPart,
} from "./ChallengeAnswer";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";

const FILE_NAME = "stockpot-challenges-v1.json";

export type Chosen = { id: string; name: string };
type ChallengeEntry = Omit<Entry, "expected"> & {
  task?: string;
  expected: Answer;
  recorded_answer?: { terms: RecordedPart[] };
};
type Preview = {
  bundle: { entries: ChallengeEntry[] } | null;
  byte_size: number;
  preview_digest: string | null;
  removals: Removal[];
  exclusions: Array<{ id: string; message: string }>;
};

/**
 * The file of the chosen cases: what it will hold, a review of each case, then the download.
 * Another choice drops the preview and any reply still on its way.
 */
export function ChallengeExport({
  picks,
  onRemove,
  onGone,
}: {
  picks: Chosen[];
  onRemove: (id: string) => void;
  /** A chosen case no longer exists. The server does not say which. */
  onGone: () => void;
}) {
  const { read, download, error, setError } = usePanelRequest();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewed, setReviewed] = useState<string[]>([]);
  const [working, setWorking] = useState<"preview" | "export" | null>(null);
  const [status, setStatus] = useState("");
  // Counts what the person did. A reply to anything but the latest is ignored.
  const latest = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (preview) heading.current?.focus();
  }, [preview]);

  const entries = preview?.bundle?.entries ?? [];
  const nameOf = (id: string) =>
    picks.find((pick) => pick.id === id)?.name ?? "case " + id;

  const forget = useCallback(() => {
    latest.current++;
    setWorking(null);
    setPreview(null);
    setReviewed([]);
    setStatus("");
    setError("");
  }, [setError]);
  useLayoutEffect(forget, [picks, forget]);

  async function act<T>(
    kind: "preview" | "export",
    send: () => Promise<T | null>,
    show: (result: T) => void,
    context: string,
  ) {
    const ticket = ++latest.current;
    setWorking(kind);
    setStatus("");
    setError("");
    try {
      const result = await send();
      if (result === null || ticket !== latest.current) return;
      setWorking(null);
      show(result);
    } catch (e) {
      if (ticket !== latest.current) return;
      setWorking(null);
      // Without an answer nothing is known to have changed, so the review stays for another try.
      if (isFinal(e) || (e instanceof RequestError && e.status === 503)) {
        forget();
        previewButton.current?.focus();
      }
      if (e instanceof RequestError && e.status === 404) onGone();
      else setError(context + " " + errorText(e));
    }
  }

  const showPreview = () => {
    forget();
    return act(
      "preview",
      () =>
        read<Preview>("/challenges/export/preview", {
          challenge_ids: picks.map((pick) => pick.id),
        }),
      setPreview,
      "The challenge file could not be previewed.",
    );
  };

  // The IDs in the file, because a chosen case may have joined another since it was listed.
  const exportFile = (digest: string) =>
    act(
      "export",
      () =>
        download("/challenges/export", {
          challenge_ids: entries.map((entry) => entry.case_id),
          preview_digest: digest,
          reviewed_challenge_ids: reviewed,
        }),
      (file) => {
        save(file, FILE_NAME);
        setStatus(`${FILE_NAME} went to your browser’s downloads.`);
      },
      "The challenge file could not be downloaded.",
    );

  function review(id: string) {
    if (working === "export") {
      latest.current++;
      setWorking(null);
    }
    setStatus("");
    setReviewed((now) =>
      now.includes(id) ? now.filter((other) => other !== id) : [...now, id],
    );
  }

  const previewBlocked =
    picks.length === 0
      ? "Choose at least one verified case to export."
      : working === "preview"
        ? "Preparing the preview…"
        : "";
  const unread = entries.length - reviewed.length;
  const downloadBlocked =
    unread > 0
      ? `${unread} of ${entries.length} still to review.`
      : working === "export"
        ? "Preparing the file…"
        : "";

  return (
    <section aria-label="Challenge file">
      <h4 ref={title} tabIndex={-1}>
        Challenge file
      </h4>
      {error && <p role="alert">{error}</p>}
      {picks.length > 0 && (
        <ul aria-label="Chosen for the file">
          {picks.map((pick) => (
            <li key={pick.id}>
              {pick.name}{" "}
              <button
                type="button"
                onClick={() => {
                  onRemove(pick.id);
                  title.current?.focus();
                }}
              >
                Leave out {pick.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* Not `disabled`, which would drop the focus when a request starts or is refused. */}
      <button
        type="button"
        ref={previewButton}
        aria-disabled={previewBlocked !== ""}
        aria-describedby="challenge-preview-blocked"
        onClick={() => {
          if (!previewBlocked) void showPreview();
        }}
      >
        Preview challenge file
      </button>
      <p id="challenge-preview-blocked" role="status">
        {previewBlocked}
      </p>
      {preview && (
        <section aria-label="Challenge preview">
          <h4 ref={heading} tabIndex={-1}>
            Challenge preview
          </h4>
          {preview.exclusions.length > 0 && (
            <>
              <h5>Left out</h5>
              <ul>
                {preview.exclusions.map((item) => (
                  <li key={item.id}>
                    {nameOf(item.id)}: {item.message}
                  </li>
                ))}
              </ul>
            </>
          )}
          {entries.length === 0 ? (
            <p>No case is left, so there is nothing to download.</p>
          ) : (
            <>
              <p>
                {entries.length} {entries.length === 1 ? "case" : "cases"},{" "}
                {preview.byte_size.toLocaleString()} bytes. Everything the file
                will hold is shown below.
              </p>
              {entries.map((entry) => (
                <EntryView
                  key={entry.case_id}
                  entry={entry}
                  name={nameOf(entry.case_id)}
                  removals={preview.removals.filter(
                    (item) => item.id === entry.case_id,
                  )}
                  reviewed={reviewed.includes(entry.case_id)}
                  onReview={() => review(entry.case_id)}
                >
                  <h6>Expected answer</h6>
                  <AnswerView answer={entry.expected} text={entry.input.text} />
                  {entry.recorded_answer && (
                    <>
                      <h6>Recorded answer</h6>
                      <Parts
                        parts={entry.recorded_answer.terms}
                        text={entry.input.text}
                      />
                    </>
                  )}
                </EntryView>
              ))}
              <p>
                The file is saved to this device. Stockpot sends it nowhere.
              </p>
              <button
                type="button"
                aria-disabled={downloadBlocked !== ""}
                aria-describedby="challenge-download-blocked"
                onClick={() => {
                  if (!downloadBlocked)
                    void exportFile(preview.preview_digest!);
                }}
              >
                Download challenge file
              </button>
              <p id="challenge-download-blocked" role="status">
                {downloadBlocked || status}
              </p>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              forget();
              previewButton.current?.focus();
            }}
          >
            Cancel challenge preview
          </button>
        </section>
      )}
    </section>
  );
}
