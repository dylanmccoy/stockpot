import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { Recipe } from "../api";
import { Button } from "../parts/Button";
import { Problem } from "../parts/Section";
import type { DiagramDrafts } from "./useDiagramDrafts";

const ASLEEP = "The model is not running right now.";

/**
 * What a recipe without a diagram says in its place: that the model can make one, that it works on
 * one, or why there is none. With a diagram it only says that the list did not load.
 */
export function MakeDiagram({
  recipe,
  drafts,
}: {
  recipe: Recipe;
  drafts: DiagramDrafts;
}) {
  const { ready, draft, reading, local, failed, busy, error } = drafts;
  const place = useRef<HTMLDivElement>(null);
  /** A press here can take away the button that had the focus. */
  const pressed = useRef(false);
  const press = (action: () => Promise<void>) => () => {
    pressed.current = true;
    void action();
  };
  useLayoutEffect(() => {
    if (!pressed.current || busy) return;
    pressed.current = false;
    if (document.activeElement === document.body)
      place.current?.focus({ preventScroll: true });
  });

  const generation = draft?.generation;
  const awake = draft ? draft.local.worker.alive : !!local?.worker.alive;
  const stop = (words: string) => (
    <Button disabled={busy} focusableWhenDisabled onClick={press(drafts.stop)}>
      {words}
    </Button>
  );
  let says: ReactNode = null;
  if (failed)
    says = (
      <>
        <Problem>Whether a diagram waits could not be loaded.</Problem>
        <p className="text-sm">{failed}</p>
        <Button onClick={drafts.look}>Try again</Button>
      </>
    );
  else if (
    ready ||
    !local ||
    reading ||
    recipe.document.engineering?.actions.length
  )
    says = null;
  else if (generation && !generation.done)
    says = (
      <>
        <div role="status">
          <p>
            The model is making a diagram. This can take a few minutes, and you
            can leave this page.
          </p>
          {!awake && <p>{ASLEEP}</p>}
        </div>
        {stop("Stop waiting")}
      </>
    );
  else if (generation)
    says = (
      <>
        <p role="status">
          {generation.outcome === "abstained"
            ? "The model could not tell how these steps fit together."
            : "The model gave no usable answer."}
        </p>
        <div className="flex flex-wrap gap-2">
          {draft.local.can_generate && awake && (
            <Button busy={busy && "Asking…"} onClick={press(drafts.askAgain)}>
              Try again
            </Button>
          )}
          {stop("Leave it")}
        </div>
      </>
    );
  else if (draft?.document.engineering?.actions.length)
    says = <p>Someone is writing a diagram in dev mode.</p>;
  else if (!local.configured || !recipe.document.steps.length) says = null;
  else if (local.reason) says = <p>This recipe is too long for the model.</p>;
  else if (!awake) says = <p>{ASLEEP} Try again later.</p>;
  else
    says = (
      <>
        <Button
          look="main"
          busy={busy && "Asking…"}
          onClick={press(drafts.make)}
        >
          Make a diagram
        </Button>
        <p className="text-sm text-quiet">
          The model on this computer reads the recipe. The recipe changes only
          when you accept.
        </p>
      </>
    );
  return (
    <div
      ref={place}
      tabIndex={-1}
      className="grid justify-items-start gap-3 empty:hidden focus-visible:outline-none"
    >
      {says}
      {error && <Problem>{error}</Problem>}
    </div>
  );
}
