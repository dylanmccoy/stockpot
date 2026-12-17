import { client } from "./client";
import type {
  ConversionDraft,
  HostedAIPreview,
  LocalAIProvider,
  LocalAIPreview,
  LocalAITest,
} from "../types";

export const conversionDraftsApi = {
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
  ) =>
    client.patch<ConversionDraft>(`/conversion-drafts/${id}`, {
      revision,
      proposal,
      reviewed_flags,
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
  conversion_metadata: { method: string; imports: number };
}

export const getConversionProvenance = (recipeId: number) =>
  client.get<ConversionProvenance | null>(
    "/conversion-drafts/provenance/" + recipeId,
  );
