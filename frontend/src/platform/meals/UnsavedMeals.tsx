import { useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import * as drafts from "../mealDrafts";
import { buttonLook } from "../parts/Button";
import { Card } from "../parts/Card";

/** The meals that only this tab has: one that was never saved, and changes to saved ones. */
export function UnsavedMeals() {
  const { works } = useSyncExternalStore(drafts.subscribe, drafts.mealDrafts);
  const open = works.filter((work) => work.saving || drafts.isUnsaved(work));
  if (!open.length) return null;
  return (
    <Card
      tone="notice"
      role="region"
      aria-label="Not saved yet"
      className="grid gap-1 p-4"
    >
      {open.map(({ key, base, draft }) => (
        <div
          key={key}
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
        >
          <p>
            {base
              ? `“${base.name}” has changes that are not saved.`
              : draft.name.trim()
                ? `“${draft.name.trim()}” is not saved yet.`
                : "You have a meal that is not saved yet."}
          </p>
          <Link
            to={"/meals/" + (base?.id ?? "new")}
            className={buttonLook()}
            aria-label={
              "Go on with " + (base?.name ?? (draft.name.trim() || "the meal"))
            }
          >
            Go on
          </Link>
        </div>
      ))}
    </Card>
  );
}
