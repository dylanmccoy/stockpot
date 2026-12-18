import { useState } from "react";
import { conversionDraftsApi as api } from "../api/conversionDrafts";
import { Button } from "../components";
import { AiConversionPanel } from "./AiConversionPanel";

export function HostedConversion({
  draftId,
  onGenerate,
}: {
  draftId: number;
  onGenerate: (provider: string, token: string) => Promise<void>;
}) {
  const [consent, setConsent] = useState("");

  return (
    <AiConversionPanel
      draftId={draftId}
      openLabel="Use a hosted provider"
      heading="Hosted AI conversion"
      description="Sending recipe material to an external provider requires your approval."
      providersQueryKey={["hosted-ai-providers"]}
      fetchProviders={api.hostedProviders}
      loadingProvidersLabel="Loading hosted providers…"
      emptyProvidersLabel="No hosted providers enabled. Continue manually or locally."
      providerLabel="Hosted provider"
      previewQueryKeyPrefix="hosted-ai-preview"
      fetchPreview={api.hostedPreview}
      refreshLabel="Refresh hosted preview"
      destinationText={(data) => `Destination · ${data.endpoint}`}
      materialLabel="Payload to send"
      materialValue={(data) => JSON.stringify(data.payload, null, 2)}
      cancelLabel="Cancel hosted request"
      onResetGate={() => setConsent("")}
      onGenerate={onGenerate}
      onGenerateSettled={() => setConsent("")}
      renderActions={({ preview, generate }) => {
        const data = preview.data;
        if (!data) return null;
        return (
          <>
            <label>
              <input
                type="checkbox"
                checked={consent === data.token}
                disabled={preview.isFetching || generate.isPending}
                onChange={(event) =>
                  setConsent(event.target.checked ? data.token : "")
                }
              />
              I consent to send this payload to this destination
            </label>
            <Button
              loading={generate.isPending}
              disabled={
                consent !== data.token ||
                preview.isFetching ||
                preview.isError ||
                generate.isPending
              }
              onClick={() => generate.mutate(data.token)}
            >
              Request hosted draft
            </Button>
          </>
        );
      }}
    />
  );
}
