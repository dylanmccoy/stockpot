import { type ReactNode, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "../components";
import type { LocalAIProvider } from "../types";
import styles from "./ConversionDrafts.module.css";

export interface AiPreviewContext<TPreview> {
  provider: string;
  preview: {
    data: TPreview | undefined;
    isFetching: boolean;
    isError: boolean;
  };
  generate: {
    isPending: boolean;
    mutate: (token: string) => void;
  };
}

interface AiConversionPanelProps<
  TPreview extends { endpoint: string; token: string },
> {
  draftId: number;
  openLabel: string;
  heading: string;
  description: string;
  providersQueryKey: readonly unknown[];
  fetchProviders: () => Promise<LocalAIProvider[]>;
  loadingProvidersLabel: string;
  emptyProvidersLabel: string;
  providerLabel: string;
  previewQueryKeyPrefix: string;
  previewRevision?: number;
  fetchPreview: (draftId: number, provider: string) => Promise<TPreview>;
  refreshLabel: string;
  showPreviewRetry?: boolean;
  destinationText: (preview: TPreview) => string;
  materialLabel: string;
  materialValue: (preview: TPreview) => string;
  cancelLabel?: string;
  busy?: boolean;
  /** Shown while the panel is open, whichever provider is chosen. */
  status?: ReactNode;
  onResetGate: () => void;
  onGenerate: (provider: string, token: string) => Promise<void>;
  onGenerateSettled?: () => void;
  renderActions: (ctx: AiPreviewContext<TPreview>) => ReactNode;
}

export function AiConversionPanel<
  TPreview extends { endpoint: string; token: string },
>({
  draftId,
  openLabel,
  heading,
  description,
  providersQueryKey,
  fetchProviders,
  loadingProvidersLabel,
  emptyProvidersLabel,
  providerLabel,
  previewQueryKeyPrefix,
  previewRevision,
  fetchPreview,
  refreshLabel,
  showPreviewRetry = false,
  destinationText,
  materialLabel,
  materialValue,
  cancelLabel,
  busy = false,
  status,
  onResetGate,
  onGenerate,
  onGenerateSettled,
  renderActions,
}: AiConversionPanelProps<TPreview>) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState("");
  const providers = useQuery({
    queryKey: providersQueryKey,
    queryFn: fetchProviders,
    enabled: open,
  });
  const preview = useQuery({
    queryKey: [previewQueryKeyPrefix, draftId, provider, previewRevision],
    queryFn: () => fetchPreview(draftId, provider),
    enabled: open && !!provider,
  });
  const generate = useMutation({
    mutationFn: (token: string) => onGenerate(provider, token),
    onSettled: onGenerateSettled,
  });

  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {openLabel}
      </Button>
    );

  return (
    <section className={styles.form}>
      <h2>{heading}</h2>
      <p>{description}</p>
      {providers.isPending && <p role="status">{loadingProvidersLabel}</p>}
      {providers.error && (
        <div>
          <p role="alert">{providers.error.message}</p>
          <Button variant="secondary" onClick={() => void providers.refetch()}>
            Retry providers
          </Button>
        </div>
      )}
      {providers.data?.length === 0 && <p>{emptyProvidersLabel}</p>}
      {!!providers.data?.length && (
        <label>
          {providerLabel}
          <select
            value={provider}
            disabled={busy || generate.isPending}
            onChange={(event) => {
              setProvider(event.target.value);
              onResetGate();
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
      {status}
      {provider && (
        <>
          {preview.isPending && <p role="status">Loading request preview…</p>}
          {preview.error && (
            <div>
              <p role="alert">{preview.error.message}</p>
              {showPreviewRetry && (
                <Button
                  variant="secondary"
                  onClick={() => void preview.refetch()}
                >
                  Retry preview
                </Button>
              )}
            </div>
          )}
          <Button
            variant="secondary"
            disabled={preview.isFetching || generate.isPending}
            onClick={() => {
              onResetGate();
              generate.reset();
              void preview.refetch();
            }}
          >
            {refreshLabel}
          </Button>
          {preview.data && (
            <>
              <p>{destinationText(preview.data)}</p>
              <label>
                {materialLabel}
                <textarea
                  className={styles.code}
                  readOnly
                  value={materialValue(preview.data)}
                />
              </label>
            </>
          )}
          {renderActions({
            provider,
            preview: {
              data: preview.data,
              isFetching: preview.isFetching,
              isError: preview.isError,
            },
            generate: {
              isPending: generate.isPending,
              mutate: generate.mutate,
            },
          })}
          {generate.error && <p role="alert">{generate.error.message}</p>}
        </>
      )}
      {cancelLabel && (
        <Button
          variant="secondary"
          disabled={generate.isPending}
          onClick={() => {
            setOpen(false);
            setProvider("");
            onResetGate();
            generate.reset();
          }}
        >
          {cancelLabel}
        </Button>
      )}
    </section>
  );
}
