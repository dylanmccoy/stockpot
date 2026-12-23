import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { conversionDraftsApi as api } from "../api/conversionDrafts";
import { Button } from "../components";

const queueKey = (draftId: number) => ["local-ai-queue", draftId];

/** The draft's outstanding local request, checked again while it can change. */
export function useLocalQueue(draftId: number, draftRevision: number) {
  return useQuery({
    queryKey: [...queueKey(draftId), draftRevision],
    queryFn: () => api.localQueue(draftId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === "unavailable" || status === "unknown") return 30000;
      if (status === "queued" || status === "paused") return 15000;
      return status === "running" ? 5000 : false;
    },
  });
}

export function useRefreshLocalQueue(draftId: number) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queueKey(draftId) });
}

export function LocalQueue({
  draftId,
  draftRevision,
  onApply,
  canApply,
}: {
  draftId: number;
  draftRevision: number;
  onApply?: () => Promise<void>;
  canApply: boolean;
}) {
  const queue = useLocalQueue(draftId, draftRevision);
  const refreshQueue = useRefreshLocalQueue(draftId);
  const discard = useMutation({
    mutationFn: () => api.discardLocalQueue(draftId),
    onSuccess: refreshQueue,
  });
  const apply = useMutation({
    mutationFn: async () => {
      if (onApply) await onApply();
    },
    onSettled: refreshQueue,
  });

  return (
    <>
      {queue.error && (
        <p role="alert">
          Could not check the local queue.{" "}
          <button type="button" onClick={() => void queue.refetch()}>
            Retry queue status
          </button>
        </p>
      )}
      {queue.data && (
        <section aria-label="Local conversion queue">
          <p role="status">
            Local request · {queue.data.provider} · {queue.data.status}
          </p>
          <p>
            The local AI queue stores prompts and results on the host PC. You
            can close this page and return later.
          </p>
          {queue.data.status === "paused" && (
            <p>
              The resource governor has paused this request. It will resume when
              resources are available.
            </p>
          )}
          {queue.data.status === "stale" && (
            <p>
              The draft or provider changed. Discard this request and submit
              again.
            </p>
          )}
          {queue.data.status === "unknown" && (
            <p>Submission could not be confirmed. Discard before retrying.</p>
          )}
          {queue.data.status === "unavailable" && (
            <p role="alert">
              The local queue is unavailable. Status will be checked again, or
              you can discard this request.
            </p>
          )}
          {queue.data.status === "completed" && (
            <Button
              disabled={!canApply || !onApply || apply.isPending}
              onClick={() => apply.mutate()}
            >
              Retrieve draft for review
            </Button>
          )}
          {queue.data.status === "completed" && !canApply && (
            <p>
              Reload the saved draft before retrieving to avoid losing unsaved
              edits.
            </p>
          )}
          <Button
            variant="secondary"
            disabled={discard.isPending || apply.isPending}
            onClick={() => discard.mutate()}
          >
            Discard local request
          </Button>
          <p>
            Discard attempts to cancel queued work. Running work may continue on
            the local server.
          </p>
          {apply.error && <p role="alert">{apply.error.message}</p>}
          {discard.error && <p role="alert">{discard.error.message}</p>}
        </section>
      )}
    </>
  );
}
