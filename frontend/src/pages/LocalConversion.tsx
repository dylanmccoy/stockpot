import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { conversionDraftsApi as api } from "../api/conversionDrafts";
import { Button } from "../components";
import { AiConversionPanel } from "./AiConversionPanel";
import styles from "./ConversionDrafts.module.css";

export function LocalConversion({
  draftId,
  onGenerate,
}: {
  draftId: number;
  onGenerate: (provider: string, token: string) => Promise<void>;
}) {
  const [tested, setTested] = useState("");
  const test = useMutation({
    mutationFn: api.testLocalProvider,
    onSuccess: (_result, name) => setTested(name),
    onError: () => setTested(""),
  });

  return (
    <AiConversionPanel
      draftId={draftId}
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
      onGenerate={onGenerate}
      renderActions={({ provider, preview, generate }) => (
        <>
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
            <Button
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
            >
              Request local draft
            </Button>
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
