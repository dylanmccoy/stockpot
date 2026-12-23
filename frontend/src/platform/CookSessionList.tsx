import { useEffect, useState } from "react";
import { startedAt, type CookSessionSummary } from "./cookSessionApi";
import { usePanelRequest } from "./usePanelRequest";

/** The cook sessions this household can resume. */
export function CookSessionList({
  onOpen,
  onClose,
}: {
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const { read, run, busy, error } = usePanelRequest();
  const [found, setFound] = useState<CookSessionSummary[] | null>(null);
  const load = () =>
    run(async () => {
      const reply = await read<{ cook_sessions: CookSessionSummary[] }>(
        "/cook-sessions",
      );
      if (reply) setFound(reply.cook_sessions);
    });
  useEffect(() => {
    void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section aria-label="Cook sessions">
      <h2>Cook sessions</h2>
      <button type="button" onClick={onClose}>
        Back to library
      </button>
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" disabled={busy} onClick={() => void load()}>
            Load cook sessions again
          </button>
        </>
      )}
      {!found && busy && <p role="status">Loading cook sessions…</p>}
      {found && !found.length && (
        <p>
          Nothing is being cooked. Start from a meal or from a recipe’s cooking
          plan.
        </p>
      )}
      <ul>
        {found?.map((entry) => (
          <li key={entry.id}>
            <button type="button" onClick={() => onOpen(entry.id)}>
              Resume {entry.meal_name ? entry.meal_name + ": " : ""}
              {entry.dish_titles.join(", ")} · started{" "}
              {startedAt(entry.started_at)} by {entry.started_by}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
