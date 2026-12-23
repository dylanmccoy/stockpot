import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { conversionDraftsApi as api } from "../api/conversionDrafts";
import { Button } from "../components";
import { AiConversionPanel } from "./AiConversionPanel";
import styles from "./ConversionDrafts.module.css";
import { LocalQueue, useLocalQueue, useRefreshLocalQueue } from "./LocalQueue";

export function LocalConversion({
  draftId,
  draftRevision,
  onGenerate,
  onQueue,
  onApply,
  canApply = true,
}: {
  draftId: number;
  draftRevision: number;
  onGenerate: (provider: string, token: string) => Promise<void>;
  onQueue?: (provider: string, token: string) => Promise<void>;
  onApply?: () => Promise<void>;
  canApply?: boolean;
}) {
  const [tested, setTested] = useState("");
  const test = useMutation({
    mutationFn: api.testLocalProvider,
    onSuccess: (_result, name) => setTested(name),
    onError: () => setTested(""),
  });

  // The panel loads the providers; this reads its result.
  const providers = useQuery({
    queryKey: ["local-ai-providers"],
    queryFn: api.localProviders,
    enabled: false,
  });
  const isQueued = (name: string) =>
    !!providers.data?.find((item) => item.name === name)?.queued;
  const refreshQueue = useRefreshLocalQueue(draftId);

  return (
    <AiConversionPanel
      draftId={draftId}
      previewRevision={draftRevision}
      status={
        <LocalQueue
          draftId={draftId}
          draftRevision={draftRevision}
          onApply={onApply}
          canApply={canApply}
        />
      }
      openLabel="Use a local provider"
      heading="Local AI conversion"
      description="Choose a configured local provider. Manual editing remains available."
      providersQueryKey={["local-ai-providers"]}
      fetchProviders={api.localProviders}
      loadingProvidersLabel="Loading local providers…"
      emptyProvidersLabel="No local providers configured."
      providerLabel="Local provider"
      previewQueryKeyPrefix="local-ai-preview"
      fetchPreview={api.localPreview}
      refreshLabel="Refresh preview"
      showPreviewRetry
      destinationText={(data) =>
        `Destination · ${data.endpoint} · ${data.model}`
      }
      materialLabel="Material to send"
      materialValue={(data) => data.prompt}
      busy={test.isPending}
      onResetGate={() => {
        setTested("");
        test.reset();
      }}
      onGenerate={(provider, token) =>
        isQueued(provider) && onQueue
          ? onQueue(provider, token)
          : onGenerate(provider, token)
      }
      onGenerateSettled={() => void refreshQueue()}
      renderActions={({ provider, preview, generate }) => (
        <>
          {isQueued(provider) && (
            <p>
              The local AI queue stores prompts and results on the host PC.
              Requests can wait while its resource governor is paused.
            </p>
          )}
          <div className={styles.actions}>
            <Button
              variant="secondary"
              disabled={test.isPending || generate.isPending}
              onClick={() => {
                setTested("");
                test.mutate(provider);
              }}
            >
              Test local provider
            </Button>
            <RequestButton
              draftId={draftId}
              draftRevision={draftRevision}
              queued={isQueued(provider)}
              canQueue={!!onQueue}
              disabled={
                tested !== provider ||
                !preview.data ||
                preview.isError ||
                preview.isFetching ||
                test.isPending ||
                generate.isPending
              }
              loading={generate.isPending}
              onClick={() => {
                if (preview.data) generate.mutate(preview.data.token);
              }}
            />
          </div>
          {tested === provider && (
            <p role="status">Local provider is available.</p>
          )}
          {test.error && <p role="alert">{test.error.message}</p>}
        </>
      )}
    />
  );
}

/** Requests a draft. A queued provider holds one request per draft. */
function RequestButton({
  draftId,
  draftRevision,
  queued,
  canQueue,
  disabled,
  loading,
  onClick,
}: {
  draftId: number;
  draftRevision: number;
  queued: boolean;
  canQueue: boolean;
  disabled: boolean;
  loading: boolean;
  onClick: () => void;
}) {
  const queue = useLocalQueue(draftId, draftRevision);
  const queueBusy =
    !!queue.data || queue.isPending || queue.isError || !canQueue;
  return (
    <Button
      disabled={disabled || (queued && queueBusy)}
      loading={loading}
      onClick={onClick}
    >
      {queued ? "Queue local draft" : "Request local draft"}
    </Button>
  );
}
