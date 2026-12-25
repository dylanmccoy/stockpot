import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { SavedMeal } from "./mealApi";
import { usePanelRequest, whyRefused } from "./usePanelRequest";

/** Deletes a saved meal once the cook confirms it. Give it a `key` per saved version. */
export function DeleteMeal({
  meal,
  edited,
  onStale,
  onDeleted,
}: {
  meal: SavedMeal;
  /** Whether this tab has changes to it that would go too. */
  edited: boolean;
  /** Shows the version that was saved elsewhere. */
  onStale: () => Promise<void>;
  /** Runs once it is gone, even if its screen has closed since. */
  onDeleted: (message: string) => void;
}) {
  const { write, run, busy, error, setError } = usePanelRequest();
  const [confirming, setConfirming] = useState(false);
  // Asking, or not, replaces the button that had focus.
  const control = useRef<HTMLElement | null>(null);
  const ask = (asking: boolean) => {
    setError("");
    flushSync(() => setConfirming(asking));
    control.current?.focus();
  };

  async function confirm() {
    try {
      await write(
        "/meals/" + encodeURIComponent(meal.id),
        "DELETE",
        { version: meal.version },
        () => onDeleted(`“${meal.name}” was deleted.`),
      );
    } catch (e) {
      const code = whyRefused(e)?.code;
      if (code === "not_found")
        return onDeleted(`“${meal.name}” was already deleted.`);
      // The button that was pressed is disabled, so focus would be lost.
      control.current?.focus();
      if (code === "meal_changed") await onStale().catch(() => undefined);
      throw e;
    }
  }

  if (!confirming)
    return (
      <button
        ref={(node) => void (control.current = node)}
        type="button"
        onClick={() => ask(true)}
      >
        Delete meal
      </button>
    );
  return (
    <div
      ref={(node) => void (control.current = node)}
      tabIndex={-1}
      role="group"
      aria-label={`Delete “${meal.name}”?`}
    >
      <p>
        Delete “{meal.name}” for everyone in your household? This cannot be
        undone. Its recipes, its cook records and what it put on the shopping
        list stay.
        {edited && " Your unsaved changes to it are lost."}
      </p>
      {error && <p role="alert">{error}</p>}
      <button type="button" disabled={busy} onClick={() => void run(confirm)}>
        Confirm delete meal
      </button>
      <button type="button" disabled={busy} onClick={() => ask(false)}>
        Keep meal
      </button>
    </div>
  );
}
