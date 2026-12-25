import type { Body, Reply } from "./api";

export type Evidence = Reply<"SavedEvidence">;
export type EvidenceInput = Body<"ObservationInput">;
export type Convention = Evidence["convention"];
export type Basis = Evidence["basis"];
export type Provenance = Evidence["provenance"];
