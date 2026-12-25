import type { ComponentProps } from "react";
import { LocalCheckPanel } from "../LocalCheckPanel";
import { Button } from "../parts/Button";
import { More } from "../parts/More";
import { PlainLines } from "./Lines";
import type { Review } from "./useReview";
import { nameOf } from "./words";

/** What only dev mode shows of an import, also once it is closed. */
export function ImportTools({
  review,
  onCheck,
  paused,
}: {
  review: Review;
  onCheck: ComponentProps<typeof LocalCheckPanel>["onCheck"];
  paused: boolean;
}) {
  const { newest, closed, newer, saveCorrections, busy } = review;
  const { source, original_document: first } = newest;
  return (
    <More title="Tools" className="border-t border-line pt-3">
      {!closed && !newer && (
        <div className="grid justify-items-start gap-1">
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={() => void saveCorrections()}
          >
            Save corrections
          </Button>
          <p className="text-sm text-quiet">
            Keeps them on the server and makes no recipe.
          </p>
        </div>
      )}
      <p className="wrap-anywhere">Source digest · {source.digest}</p>
      {source.origin && (
        <p className="wrap-anywhere">Origin · {source.origin}</p>
      )}
      <More title="First reading">
        <p className="font-bold">{nameOf(first.title)}</p>
        <PlainLines document={first} field="ingredients" />
        <PlainLines document={first} field="steps" />
      </More>
      <div data-old>
        <LocalCheckPanel
          key={newest.id}
          importId={newest.id}
          draftId={newest.draft_id}
          importState={newest.state}
          onCheck={onCheck}
          paused={paused}
        />
      </div>
    </More>
  );
}
