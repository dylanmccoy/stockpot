import { client } from "./client";
import type { ConversionDraft } from "../types";

export const conversionDraftsApi = {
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
