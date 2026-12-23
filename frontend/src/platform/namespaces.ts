import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, usePanelRequest } from "./usePanelRequest";

/** The cases of one imported bundle, as `GET /evaluation-namespaces` lists them. */
export type Namespace = {
  namespace_id: string;
  dataset_version: string;
  case_count: number;
  attachment_count: number;
  byte_size: number;
  created_at: string;
};
type Listing = { namespaces: Namespace[]; namespaces_truncated: boolean };

export const counted = (count: number, one: string) =>
  `${count.toLocaleString()} ${one}${count === 1 ? "" : "s"}`;

const short = (id: string) => id.slice(0, 8);

/** Two imports can hold the same cases, so the name has part of the ID. */
export const namespaceName = (
  item: Pick<Namespace, "namespace_id" | "dataset_version" | "case_count">,
) =>
  `${item.dataset_version}, ${counted(item.case_count, "case")}, ${short(item.namespace_id)}`;

/** What a run was measured on. A registered dataset has a word for a name, an import a UUID. */
export const datasetName = (manifestId: string) =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(manifestId)
    ? "imported cases " + short(manifestId)
    : manifestId;

/** The household's imported cases, for the panel that imports them and the one that replays them. */
export function useNamespaces() {
  const { read, error, setError } = usePanelRequest();
  const [listing, setListing] = useState<Listing | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const next = await read<Listing>("/evaluation-namespaces");
      if (!next || ticket !== latest.current) return;
      setError("");
      setListing(next);
    } catch (e) {
      if (ticket === latest.current)
        setError("The imported cases could not be listed. " + errorText(e));
    }
  }, [read, setError]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return {
    items: listing?.namespaces ?? [],
    truncated: listing?.namespaces_truncated ?? false,
    loading: listing === null && !error,
    error,
    reload,
  };
}
