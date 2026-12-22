import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  pendingRecording,
  recordingInFlight,
  recordingSnapshot,
  sendRecording,
  subscribeRecording,
} from "../api/recordingRetry";

export function RecordingRecovery({
  id,
  onRecovered,
}: {
  id: number;
  onRecovered: () => void;
}) {
  const cache = useQueryClient();
  const [recovering, setRecovering] = useState(false);
  const failure = useRef<HTMLParagraphElement>(null);
  const snapshot = useSyncExternalStore(
    subscribeRecording,
    () => recordingSnapshot(id),
    () => null,
  );
  const pending = snapshot ? pendingRecording(id) : null;
  const retry = useMutation({
    mutationFn: () => {
      if (!pending) throw new Error("No pending recording.");
      return sendRecording(id, pending);
    },
    onSettled: () => {
      setRecovering(false);
      for (const key of [
        ["cooking-session", id],
        ["cooking-sessions"],
        ["completion-review", id],
        ["meal-history"],
        ["inventory"],
        ["prepared-stock"],
      ]) {
        void cache.invalidateQueries({ queryKey: key });
      }
    },
    onSuccess: onRecovered,
  });
  const hasPending = Boolean(pending);
  useEffect(() => {
    if (retry.isError && !hasPending) failure.current?.focus();
  }, [retry.isError, hasPending]);
  if (recordingInFlight(id) && !recovering) return null;
  if (!pending)
    return retry.isError ? (
      <p ref={failure} tabIndex={-1} role="alert">
        {retry.error.message} The session has been refreshed.
      </p>
    ) : null;
  return (
    <section aria-label="Pending recording">
      <p role="alert">
        The recording response was lost or interrupted. Retry the same recording
        to safely recover its result.
      </p>
      {retry.isError && <p role="alert">{retry.error.message}</p>}
      <button
        aria-disabled={retry.isPending}
        onClick={() => {
          if (!retry.isPending) {
            setRecovering(true);
            retry.mutate();
          }
        }}
      >
        {retry.isPending ? "Recovering…" : "Recover recording"}
      </button>
    </section>
  );
}
