import { Button } from "../parts/Button";
import { Tag } from "../parts/Tag";
import type { Doubt } from "./doubts";
import { settledWith } from "./leftOut";
import { isModels } from "./review";
import type { Check } from "./useCheck";

/** What stands at the place of a doubt, with the answers if a new version of the recipe left it out. */
export function DoubtWords({
  doubt: { id, words, conflict },
  check,
  marked,
  why,
}: {
  doubt: Doubt;
  check: Check;
  marked: boolean;
  /** Why it cannot be settled now. */
  why: string;
}) {
  const { closed, newer, busy, seen, settle } = check;
  const names =
    conflict && isModels(conflict)
      ? ["Use it", "Keep it as it is"]
      : // It was already left out, and only the first undoes that.
        ["Put it back", ...(conflict?.resolution ? [] : ["Leave it out"])];
  return (
    <div className="grid justify-items-start gap-1 border-l-4 border-accent pl-3">
      <p id={"doubt-" + id}>
        {marked && (
          <>
            <Tag strong>Look here</Tag>{" "}
          </>
        )}
        {words}
      </p>
      {conflict && !closed && !newer && (
        <>
          <div className="flex flex-wrap gap-2">
            {names.map((name, n) =>
              settledWith(conflict, seen, !n) ? (
                <Button
                  key={name}
                  aria-label={`${name}: ${conflict.label}`}
                  disabled={busy || !!why}
                  focusableWhenDisabled
                  onClick={() => void settle(conflict, !n)}
                >
                  {name}
                </Button>
              ) : null,
            )}
          </div>
          {why && <p className="text-sm">{why}</p>}
        </>
      )}
    </div>
  );
}
