import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { conversionDraftsApi } from "../api/conversionDrafts";
import { Button } from "../components";
import styles from "./ConversionDrafts.module.css";

const types = ["image/png", "image/jpeg", "image/webp"];
const maxBytes = 4 * 1024 * 1024;

export function ImageImport() {
  const navigate = useNavigate();
  const [image, setImage] = useState<{
    data: string;
    media_type: string;
    filename: string;
  } | null>(null);
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [attribution, setAttribution] = useState("");
  const [error, setError] = useState("");
  const generation = useRef(0);
  const preview = useMutation({
    mutationFn: conversionDraftsApi.imagePreview,
  });

  function selectFile(file?: File) {
    const current = ++generation.current;
    setImage(null);
    setError("");
    preview.reset();
    if (!file) return;
    if (!types.includes(file.type) || file.size > maxBytes) {
      setError("Choose a PNG, JPEG or WebP image up to 4 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (generation.current !== current) return;
      const result = String(reader.result);
      setImage({
        data: result.slice(result.indexOf(",") + 1),
        media_type: file.type,
        filename: file.name,
      });
    };
    reader.onerror = () => {
      if (generation.current === current)
        setError("Could not read the selected image.");
    };
    reader.readAsDataURL(file);
  }

  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        if (image)
          preview.mutate(
            {
              ...image,
              source_text: text.trim() || undefined,
              source_url: url || undefined,
              attribution: attribution || undefined,
            },
            { onSuccess: (draft) => navigate("/conversions/" + draft.id) },
          );
      }}
    >
      <h2>Import a photo or scan</h2>
      <p>
        The selected image is sent to this app's server for local recognition.
        No hosted provider receives it. You can enter the text manually instead.
      </p>
      <label>
        Recipe image
        <input
          type="file"
          accept={types.join(",")}
          disabled={preview.isPending}
          aria-invalid={!!error || preview.isError}
          aria-describedby={
            error || preview.isError ? "image-import-error" : undefined
          }
          onChange={(event) => selectFile(event.target.files?.[0])}
        />
      </label>
      {image && (
        <img
          src={`data:${image.media_type};base64,${image.data}`}
          alt="Selected recipe source"
          className={styles.sourceImage}
        />
      )}
      {error && (
        <p id="image-import-error" role="alert">
          {error}
        </p>
      )}
      <label>
        Manual transcription (optional)
        <textarea
          disabled={preview.isPending}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label>
        Image source URL{" "}
        <input
          disabled={preview.isPending}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <label>
        Image attribution{" "}
        <input
          disabled={preview.isPending}
          value={attribution}
          onChange={(event) => setAttribution(event.target.value)}
        />
      </label>
      <Button type="submit" loading={preview.isPending} disabled={!image}>
        Preview image recipe
      </Button>
      {preview.isPending && <p role="status">Recognizing image locally…</p>}
      {preview.error && (
        <p id="image-import-error" role="alert">
          {preview.error.message} You can enter the transcription and retry.
        </p>
      )}
    </form>
  );
}
