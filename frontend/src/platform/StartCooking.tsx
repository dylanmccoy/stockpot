import { useId, useState } from "react";
import type { MealPreview, PreviewBody } from "./mealApi";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { pathNames } from "./PlanBatches";
import {
  isFinal,
  usePanelRequest,
  whyRefused,
  type Refusal,
} from "./usePanelRequest";

/** A preview the cook has seen, with the request it answered. */
export type ReviewedPlan = { body: PreviewBody; result: MealPreview };

/** The refusal in the cook's words, naming the dish and linked recipes it is about. */
function explain(
  why: Refusal,
  { result }: ReviewedPlan,
  names: Record<string, string>,
) {
  const dish = names[why.dish_id ?? ""];
  const uses = result.plan?.dishes.find((d) => d.dish_id === why.dish_id)?.uses;
  const linked = why.paths
    ?.map((path) => pathNames(uses ?? []).get(JSON.stringify(path)))
    .filter(Boolean);
  return [
    dish && dish[0].toUpperCase() + dish.slice(1) + ".",
    why.message,
    !!linked?.length && "Review " + linked.join(", ") + ".",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * Starts cooking exactly what was reviewed. The plan stays as it is when the server refuses.
 * `onStale` works the preview out again, and the cook decides whether to start from it.
 */
export function StartCooking({
  reviewed,
  blocked,
  names,
  onStale,
  onStarted,
}: {
  reviewed: ReviewedPlan | null;
  /** Why cooking cannot start from what is on screen, or null. */
  blocked: string | null;
  /** Each dish as the screen calls it, by its ID. */
  names: Record<string, string>;
  onStale: () => void;
  onStarted: (id: string) => void;
}) {
  const { write, run, busy, error } = usePanelRequest();
  const [refused, setRefused] = useState("");
  // Starts the server never confirmed. Only the very same request finds one again.
  const [unanswered, setUnanswered] = useState<string[]>([]);
  const reason = useId();
  const digest = reviewed?.result.preview_digest;
  const why =
    blocked ??
    (digest ? null : "The plan is not ready. Settle what it names first.");
  const body = why ? null : { ...reviewed!.body, preview_digest: digest };
  const asked = JSON.stringify(body);
  // Saving the meal moves its version, not the plan. A start that nobody confirmed is
  // found again only as it was sent, and the server refuses it if it never arrived.
  const planOnly = (request: string) =>
    JSON.stringify({ ...JSON.parse(request), version: null });
  const sent = body
    ? (unanswered.find((other) => planOnly(other) === planOnly(asked)) ?? asked)
    : asked;
  const start = () =>
    run(async () => {
      setRefused("");
      try {
        const started = await write<{ id: string }>(
          "/cook-sessions",
          "POST",
          JSON.parse(sent) as object,
        );
        if (started) onStarted(started.id);
      } catch (e) {
        const others = unanswered.filter((other) => other !== sent);
        setUnanswered(isFinal(e) ? others : [...others, sent]);
        if (!isFinal(e)) return;
        const refusal = whyRefused(e);
        if (!refusal?.stale) throw e;
        setRefused(explain(refusal, reviewed!, names));
        onStale();
      }
    });
  return (
    <section
      data-ui
      aria-label="Start cooking"
      className="grid justify-items-start gap-3 py-2"
    >
      {!!unanswered.length && (
        <Card tone="notice" role="alert" className="p-4">
          The server did not confirm the start, so cooking may have started.{" "}
          {unanswered.every((other) => other === sent)
            ? "Start again to find out. It will not start twice."
            : "The plan or its stock changed since, so starting now can start another. Look first at what is cooking, at the bottom of the page."}
        </Card>
      )}
      {error && (
        <Card tone="bad" role="alert" className="p-4">
          Cooking did not start. {error}
        </Card>
      )}
      {refused && (
        <Card tone="bad" role="alert" className="p-4">
          Cooking did not start. {refused} Check the plan above, then start
          again.
        </Card>
      )}
      <Button
        disabled={!!why}
        busy={busy && "Starting…"}
        aria-describedby={why ? reason : undefined}
        onClick={() => void start()}
      >
        Start cooking
      </Button>
      {why && <p id={reason}>{why}</p>}
    </section>
  );
}
