import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { conversionDraftsApi as api } from "../api/conversionDrafts";
import { Button } from "../components";
import styles from "./ConversionDrafts.module.css";

export function LocalConversion({
  draftId,
  onGenerate,
}: {
  draftId: number;
  onGenerate: (provider: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState("");
  const [tested, setTested] = useState("");
  const providers = useQuery({
    queryKey: ["local-ai-providers"],
    queryFn: api.localProviders,
    enabled: open,
  });
  const preview = useQuery({
    queryKey: ["local-ai-preview", draftId, provider],
    queryFn: () => api.localPreview(draftId, provider),
    enabled: open && !!provider,
  });
  const test = useMutation({
    mutationFn: api.testLocalProvider,
    onSuccess: (_result, name) => setTested(name),
    onError: () => setTested(""),
  });
  const generate = useMutation({ mutationFn: onGenerate });

  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Use a local provider
      </Button>
    );

  return (
    <section className={styles.form}>
      <h2>Local AI conversion</h2>
      <p>Choose a configured local provider. Manual editing remains available.</p>
      {providers.isPending && <p role="status">Loading local providers…</p>}
      {providers.error && <p role="alert">{providers.error.message}</p>}
      {providers.data?.length === 0 && <p>No local providers configured.</p>}
      {!!providers.data?.length && (
        <label>
          Local provider
          <select
            value={provider}
            disabled={test.isPending || generate.isPending}
            onChange={(event) => {
              setProvider(event.target.value);
              setTested("");
              test.reset();
              generate.reset();
            }}
          >
            <option value="">Choose a provider</option>
            {providers.data.map((item) => (
              <option key={item.name} value={item.name}>{item.name} · {item.model}</option>
            ))}
          </select>
        </label>
      )}
      {provider && (
        <>
          {preview.isPending && <p role="status">Loading request preview…</p>}
          {preview.error && <p role="alert">{preview.error.message}</p>}
          {preview.data && (
            <>
              <p>Destination · {preview.data.endpoint} · {preview.data.model}</p>
              <label>
                Material to send
                <textarea className={styles.code} readOnly value={preview.data.prompt} />
              </label>
            </>
          )}
          <div className={styles.actions}>
            <Button
              variant="secondary"
              disabled={test.isPending || generate.isPending}
              onClick={() => { setTested(""); test.mutate(provider); }}
            >
              Test local provider
            </Button>
            <Button
              disabled={tested !== provider || !preview.data || test.isPending || generate.isPending}
              loading={generate.isPending}
              onClick={() => generate.mutate(provider)}
            >
              Request local draft
            </Button>
          </div>
          {tested === provider && <p role="status">Local provider is available.</p>}
          {test.error && <p role="alert">{test.error.message}</p>}
          {generate.error && <p role="alert">{generate.error.message}</p>}
        </>
      )}
    </section>
  );
}
