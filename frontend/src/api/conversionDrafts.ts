import { client } from "./client";
import type {
  ConversionDraft,
  HostedAIPreview,
  LocalAIProvider,
  LocalQueueStatus,
  LocalAIPreview,
  LocalAITest,
} from "../types";

export const conversionDraftsApi = {
  imagePreview: (body: {
    data: string;
    media_type: string;
    filename: string;
    source_text?: string;
    source_url?: string;
    attribution?: string;
  }) => client.post<ConversionDraft>("/image-import/preview", body),
  mapImage: (id: number, revision: number) =>
    client.post<ConversionDraft>(`/conversion-drafts/${id}/image-map`, {
      revision,
    }),
  resume: (id: number, revision: number) =>
    client.post<ConversionDraft>(`/conversion-drafts/${id}/resume`, {
      revision,
    }),
  websitePreview: (url: string) =>
    client.post<ConversionDraft>("/website-import/preview", { url }),
  redactManualSource: (source: string) =>
    client.post<{ source: string }>("/conversion-drafts/manual-prompt/redact", {
      source,
    }),
  hostedProviders: () =>
    client.get<LocalAIProvider[]>("/conversion-drafts/hosted-ai/providers"),
  hostedPreview: (id: number, name: string) =>
    client.get<HostedAIPreview>(
      "/conversion-drafts/" +
        id +
        "/hosted-ai/preview?provider=" +
        encodeURIComponent(name),
    ),
  hostedConvert: (
    id: number,
    revision: number,
    provider: string,
    previewToken: string,
  ) =>
    client.post<ConversionDraft>("/conversion-drafts/" + id + "/hosted-ai", {
      revision,
      provider,
      preview_token: previewToken,
      consent: true,
    }),
  localProviders: () =>
    client.get<LocalAIProvider[]>("/conversion-drafts/local-ai/providers"),
  testLocalProvider: (name: string) =>
    client.post<LocalAITest>(
      "/conversion-drafts/local-ai/providers/" +
        encodeURIComponent(name) +
        "/test",
      {},
    ),
  localPreview: (id: number, name: string) =>
    client.get<LocalAIPreview>(
      "/conversion-drafts/" +
        id +
        "/local-ai/preview?provider=" +
        encodeURIComponent(name),
    ),
  localQueue: (id: number) =>
    client.get<LocalQueueStatus | null>(
      `/conversion-drafts/${id}/local-ai/queue`,
    ),
  queueLocal: (id: number, revision: number, provider: string, token: string) =>
    client.post<LocalQueueStatus>(`/conversion-drafts/${id}/local-ai/queue`, {
      revision,
      provider,
      preview_token: token,
    }),
  applyLocalQueue: (id: number, revision: number) =>
    client.post<ConversionDraft>(
      `/conversion-drafts/${id}/local-ai/queue/apply`,
      { revision },
    ),
  discardLocalQueue: (id: number) =>
    client.post<{ cancelled: boolean }>(
      `/conversion-drafts/${id}/local-ai/queue/discard`,
      {},
    ),
  localConvert: (
    id: number,
    revision: number,
    provider: string,
    previewToken: string,
  ) =>
    client.post<ConversionDraft>("/conversion-drafts/" + id + "/local-ai", {
      revision,
      provider,
      preview_token: previewToken,
    }),
  list: () => client.get<ConversionDraft[]>("/conversion-drafts"),
  cancelled: () =>
    client.get<ConversionDraft[]>("/conversion-drafts?state=cancelled"),
  get: (id: number) => client.get<ConversionDraft>(`/conversion-drafts/${id}`),
  start: (body: {
    recipe_id?: number;
    source_text?: string;
    source_url?: string;
    attribution?: string;
  }) => client.post<ConversionDraft>("/conversion-drafts", body),
  edit: (
    id: number,
    revision: number,
    proposal: Record<string, unknown>,
    reviewed_flags: number[],
    source_text?: string,
  ) =>
    client.patch<ConversionDraft>(`/conversion-drafts/${id}`, {
      revision,
      proposal,
      reviewed_flags,
      source_text,
    }),
  importResponse: (
    id: number,
    revision: number,
    response: Record<string, unknown>,
  ) =>
    client.post<ConversionDraft>(`/conversion-drafts/${id}/import`, {
      revision,
      response,
    }),
  approve: (id: number, revision: number) =>
    client.post<ConversionDraft>(`/conversion-drafts/${id}/approve`, {
      revision,
    }),
  cancel: (id: number, revision: number) =>
    client.post<ConversionDraft>(`/conversion-drafts/${id}/cancel`, {
      revision,
    }),
};

export interface ConversionProvenance {
  source_text: string;
  source_url: string | null;
  attribution: string | null;
  conversion_metadata: ConversionDraft["conversion_metadata"];
}

export const getConversionProvenance = (recipeId: number) =>
  client.get<ConversionProvenance | null>(
    "/conversion-drafts/provenance/" + recipeId,
  );
