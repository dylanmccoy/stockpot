import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { conversionDraftsApi as api } from "../api/conversionDrafts";
import { Button } from "../components";
import { conversionPrompt } from "../lib/conversionPrompt";
import styles from "./ConversionDrafts.module.css";

export function ManualConversionPrompt({
  source,
  savedRecipe,
}: {
  source: string;
  savedRecipe: boolean;
}) {
  const [material, setMaterial] = useState(source);
  const previousSource = useRef(source);
  useEffect(() => {
    const previous = previousSource.current;
    previousSource.current = source;
    setMaterial((current) => (current === previous ? source : current));
  }, [source]);
  const [feedback, setFeedback] = useState("");
  const preview = useRef<HTMLTextAreaElement>(null);
  const [requested, setRequested] = useState(material);
  useEffect(() => {
    const timer = setTimeout(() => setRequested(material), 250);
    return () => clearTimeout(timer);
  }, [material]);
  const redaction = useQuery({
    queryKey: ["manual-prompt-redaction", requested],
    queryFn: () => api.redactManualSource(requested),
    enabled: !!requested.trim(),
    retry: false,
    gcTime: 0,
  });
  const prompt =
    material === requested && !redaction.isFetching && redaction.data
      ? conversionPrompt(redaction.data.source, savedRecipe)
      : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setFeedback("Prompt copied.");
    } catch {
      preview.current?.focus();
      preview.current?.select();
      setFeedback("Select and copy the prompt from the preview.");
    }
  }

  function download() {
    const url = URL.createObjectURL(
      new Blob([prompt], { type: "text/plain;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "recipe-conversion-prompt.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    setFeedback("Prompt download started.");
  }

  return (
    <section className={styles.form}>
      <h2>Manual AI prompt</h2>
      <p>
        Common credentials are removed from the preview. Review and remove any
        other private details before sharing this material with an external
        chat.
      </p>
      <label>
        Material to include
        <textarea
          value={material}
          onChange={(event) => {
            setMaterial(event.target.value);
            setFeedback("");
          }}
        />
      </label>
      <label>
        Portable prompt preview
        <textarea
          ref={preview}
          className={styles.code}
          value={prompt}
          readOnly
        />
      </label>
      {redaction.error && (
        <p role="alert">
          Unable to prepare the prompt. Retry before exporting.
        </p>
      )}
      {redaction.error && (
        <Button variant="secondary" onClick={() => void redaction.refetch()}>
          Retry prompt
        </Button>
      )}
      <div className={styles.actions}>
        <Button variant="secondary" disabled={!prompt} onClick={copy}>
          Copy prompt
        </Button>
        <Button variant="secondary" disabled={!prompt} onClick={download}>
          Download prompt
        </Button>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      <p>
        Paste or import the returned JSON below, then review it before approval.
      </p>
    </section>
  );
}
