import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { conversionDraftsApi as api } from "../api/conversionDrafts";
import { Button } from "../components";
import styles from "./ConversionDrafts.module.css";

export function HostedConversion({
  draftId,
  onGenerate,
}: {
  draftId: number;
  onGenerate: (provider: string, token: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState("");
  const [consent, setConsent] = useState("");
  const providers = useQuery({
    queryKey: ["hosted-ai-providers"],
    queryFn: api.hostedProviders,
    enabled: open,
  });
  const preview = useQuery({
    queryKey: ["hosted-ai-preview", draftId, provider],
    queryFn: () => api.hostedPreview(draftId, provider),
    enabled: open && !!provider,
  });
  const generate = useMutation({
    mutationFn: (token: string) => onGenerate(provider, token),
    onSettled: () => setConsent(""),
  });

  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Use a hosted provider
      </Button>
    );

  return (
    <section className={styles.form}>
      <h2>Hosted AI conversion</h2>
      <p>
        Sending recipe material to an external provider requires your approval.
      </p>
      {providers.isPending && <p role="status">Loading hosted providers…</p>}
      {providers.error && (
        <div>
          <p role="alert">{providers.error.message}</p>
          <Button variant="secondary" onClick={() => void providers.refetch()}>
            Retry providers
          </Button>
        </div>
      )}
      {providers.data?.length === 0 && (
        <p>No hosted providers enabled. Continue manually or locally.</p>
      )}
      {!!providers.data?.length && (
        <label>
          Hosted provider
          <select
            value={provider}
            disabled={generate.isPending}
            onChange={(event) => {
              setProvider(event.target.value);
              setConsent("");
              generate.reset();
            }}
          >
            <option value="">Choose a provider</option>
            {providers.data.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name} · {item.model}
              </option>
            ))}
          </select>
        </label>
      )}
      {provider && (
        <>
          {preview.isPending && <p role="status">Loading request preview…</p>}
          {preview.error && <p role="alert">{preview.error.message}</p>}
          <Button
            variant="secondary"
            disabled={preview.isFetching || generate.isPending}
            onClick={() => {
              setConsent("");
              generate.reset();
              void preview.refetch();
            }}
          >
            Refresh hosted preview
          </Button>
          {preview.data && (
            <>
              <p>Destination · {preview.data.endpoint}</p>
              <label>
                Payload to send
                <textarea
                  className={styles.code}
                  readOnly
                  value={JSON.stringify(preview.data.payload, null, 2)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={consent === preview.data.token}
                  disabled={preview.isFetching || generate.isPending}
                  onChange={(event) =>
                    setConsent(event.target.checked ? preview.data.token : "")
                  }
                />
                I consent to send this payload to this destination
              </label>
              <Button
                loading={generate.isPending}
                disabled={
                  consent !== preview.data.token ||
                  preview.isFetching ||
                  preview.isError ||
                  generate.isPending
                }
                onClick={() => generate.mutate(preview.data.token)}
              >
                Request hosted draft
              </Button>
            </>
          )}
          {generate.error && <p role="alert">{generate.error.message}</p>}
        </>
      )}
      <Button
        variant="secondary"
        disabled={generate.isPending}
        onClick={() => {
          setOpen(false);
          setProvider("");
          setConsent("");
          generate.reset();
        }}
      >
        Cancel hosted request
      </Button>
    </section>
  );
}
