import { useEffect, useState } from "react";
import { startedAt, type CookSessionSummary } from "./cookSessionApi";
import { Band } from "./parts/Band";
import { Button } from "./parts/Button";
import { Empty, Failed, Loading } from "./parts/States";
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
    <section aria-label="What is cooking now">
      <Band title="Cooking now">
        <div className="flex flex-wrap gap-2">
          <Button onClick={onClose}>Back to library</Button>
        </div>
      </Band>
      <div className="mx-auto grid max-w-page gap-4 px-4 py-5 md:px-6">
        {error && (
          <Failed
            title="What is cooking now could not load."
            onRetry={() => void load()}
          >
            <p>{error}</p>
          </Failed>
        )}
        {!found && busy && <Loading words="Loading what is cooking now…" />}
        {found && !found.length && (
          <Empty title="Nothing is being cooked.">
            <p>Open a recipe and press Cook, or start from a meal.</p>
          </Empty>
        )}
        <ul className="grid gap-2">
          {found?.map((entry) => (
            <li key={entry.id}>
              <Button onClick={() => onOpen(entry.id)}>
                Resume {entry.meal_name ? entry.meal_name + ": " : ""}
                {entry.dish_titles.join(", ")} · started{" "}
                {startedAt(entry.started_at)} by {entry.started_by}
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
