import { useCallback, useLayoutEffect, useRef } from "react";
import { request } from "./api";
import type { Amount } from "./IngredientReview";

export type Convention = "us_customary" | "metric" | "uk";
export type Basis = "purchase" | "consumption" | "usable";
export type Provenance =
  "measured" | "reviewed_reference" | "derived" | "accepted_estimate";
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
export type Evidence = {
  id: string;
  version: string;
  food: string;
  food_id?: string | null;
  state: string;
  form: string;
  convention: Convention;
  context: string;
  source: string;
  unit_kind?: "item" | "package" | null;
  from_amount: Amount;
  to_amount: Amount;
  certainty: "exact" | "estimated";
  provenance: Provenance;
  basis: Basis;
  package_size?: Amount | null;
  supersedes?: string | null;
};

type Accounting = {
  food: string;
  food_id: string | null;
  state: string;
  basis: Basis;
  unit: string;
};
export type EvidenceInput = Omit<Evidence, "id" | "version">;

export const listEvidence = () => request<Evidence[]>("/measurements/evidence");
export const listCandidates = () =>
  request<Candidate[]>("/measurements/candidates");

// Retire the old revision during commit, before a late 401 can sign out its replacement.
export function useMeasurementSession() {
  const token = sessionStorage.getItem("platform-token");
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback(
    () => mounted.current && token === sessionStorage.getItem("platform-token"),
    [token],
  );
}

// Each form owns its pending submission. Only an acknowledged save consumes its key.
export function useWrite<Input, Result>(path: string) {
  const pending = useRef<{ signature: string; id: string } | null>(null);
  return async (data: Input) => {
    const signature = JSON.stringify(data);
    if (pending.current?.signature !== signature) {
      pending.current = { signature, id: crypto.randomUUID() };
    }
    const result = await request<Result>(path, "POST", {
      ...data,
      operation_id: pending.current.id,
    });
    pending.current = null;
    return result;
  };
}

export const useSaveEvidence = () =>
  useWrite<EvidenceInput, Evidence>("/measurements/evidence");
export const useSaveAccounting = () =>
  useWrite<Accounting, Accounting>("/measurements/accounting");
export const useSavePolicy = () =>
  useWrite<{ enabled: boolean }, { enabled: boolean }>(
    "/preferences/trusted-estimates",
  );
