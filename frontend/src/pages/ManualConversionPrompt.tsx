import { useRef, useState } from "react";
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
  const [feedback, setFeedback] = useState("");
  const preview = useRef<HTMLTextAreaElement>(null);
  const prompt = conversionPrompt(material, savedRecipe);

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
      <div className={styles.actions}>
        <Button variant="secondary" disabled={!material.trim()} onClick={copy}>
          Copy prompt
        </Button>
        <Button
          variant="secondary"
          disabled={!material.trim()}
          onClick={download}
        >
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
