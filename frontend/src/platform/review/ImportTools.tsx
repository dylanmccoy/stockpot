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
  onSaved,
  onCheck,
  paused,
}: {
  review: Review;
  onSaved: Parameters<Review["saveCorrections"]>[0];
  onCheck: ComponentProps<typeof LocalCheckPanel>["onCheck"];
  paused: boolean;
}) {
  const { newest, closed, newer, saveCorrections, busy, draft } = review;
  const answer = !!draft?.chat;
  const { source, original_document: first } = newest;
  return (
    <More title="Tools" className="border-t border-line pt-3">
      {!closed && !newer && (
        <div className="grid justify-items-start gap-1">
          <Button
            disabled={busy || answer}
            focusableWhenDisabled
            aria-describedby="save-corrections-about"
            onClick={() => void saveCorrections(onSaved)}
          >
            Save corrections
          </Button>
          <p id="save-corrections-about" className="text-sm text-quiet">
            {answer
              ? "Not while a chat’s answer is in use. Save the recipe, or go back to the recipe before the answer."
              : "Keeps them on the server and makes no recipe."}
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
      <LocalCheckPanel
        key={newest.id}
        importId={newest.id}
        draftId={newest.draft_id}
        importState={newest.state}
        onCheck={onCheck}
        paused={paused}
      />
    </More>
  );
}
