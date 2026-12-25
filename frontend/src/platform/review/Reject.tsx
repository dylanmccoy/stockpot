import { useState } from "react";
import { useGo } from "../pages/address";
import { Button } from "../parts/Button";
import { Select } from "../parts/Field";
import { say } from "../parts/Toast";
import type { Review } from "./useReview";
import { nameOf, WHY } from "./words";

/** Ends the import without a recipe. The reason is sent with it if there is one. */
export function Reject({ review }: { review: Review }) {
  const go = useGo();
  const { reject, draft, busy } = review;
  const [why, setWhy] = useState("");
  const title = nameOf(draft!.document.title);
  return (
    <section
      aria-label="Reject"
      className="flex flex-wrap items-end gap-3 border-t border-line pt-5"
    >
      <Select
        label="Why (optional)"
        className="w-full max-w-72"
        value={why}
        onChange={(e) => setWhy(e.target.value)}
      >
        <option value="">No reason</option>
        {WHY.map(([reason, words]) => (
          <option key={reason} value={reason}>
            {words}
          </option>
        ))}
      </Select>
      <Button
        look="danger"
        disabled={busy}
        focusableWhenDisabled
        onClick={() =>
          void reject((why || null) as (typeof WHY)[number][0] | null, () => {
            go("/recipes", { replace: true });
            say(title + " was not saved");
          })
        }
      >
        Reject
      </Button>
    </section>
  );
}
