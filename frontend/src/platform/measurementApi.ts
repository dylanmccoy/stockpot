import type { Body, Reply } from "./api";
import type { Amount } from "./IngredientReview";

export type Evidence = Reply<"SavedEvidence">;
export type EvidenceInput = Body<"ObservationInput">;
export type Convention = Evidence["convention"];
export type Basis = Evidence["basis"];
export type Provenance = Evidence["provenance"];
export type Candidate = {
  id: string;
  food: string;
  state: string;
  form: string;
  convention: Convention | null;
  from_amount: Amount;
  to_amount: Amount;
  context: string;
  evidence_state: string;
  sources: Array<{
    recipe_id: string;
    revision_id: string;
    source: string;
    title: string;
  }>;
};
