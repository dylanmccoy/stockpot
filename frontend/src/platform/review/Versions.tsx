import { isImage } from "../images/image";
import { Button } from "../parts/Button";
import { Card } from "../parts/Card";
import { closeBox, untouched, type Draft } from "./draft";
import { PlainLines } from "./Lines";
import type { Review } from "./useReview";
import { nameOf } from "./words";

/** Both lists of a recipe, only to read. */
const Reading = ({ draft }: { draft: Draft }) => {
  const { document: doc } = closeBox(draft);
  return (
    <>
      <p className="text-lg font-bold">{nameOf(doc.title)}</p>
      <PlainLines document={doc} field="ingredients" />
      <PlainLines document={doc} field="steps" />
    </>
  );
};

/** Someone changed the import elsewhere. Both versions show until the cook chooses. */
export function Newer({ review }: { review: Review }) {
  const { newest, draft, keepMine, takeNewest } = review;
  return (
    <>
      <Card tone="notice" role="alert" className="grid gap-3 p-4">
        <p className="font-bold">
          {isImage(newest)
            ? "The text of this image was changed."
            : "This import was changed somewhere else."}{" "}
          Your edits are still here.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={keepMine}>Keep my edits</Button>
          <Button onClick={takeNewest}>Use the newer version</Button>
        </div>
      </Card>
      <div className="grid gap-8 md:grid-cols-2">
        <section aria-label="Your edits" className="grid content-start gap-4">
          <h2 className="text-xl font-bold">Your edits</h2>
          {draft && <Reading draft={draft} />}
        </section>
        <section
          aria-label="The newer version"
          className="grid content-start gap-4"
        >
          <h2 className="text-xl font-bold">The newer version</h2>
          <Reading draft={untouched(newest)} />
        </section>
      </div>
    </>
  );
}

/** Edits that a finished import did not take. */
export function LeftOver({ review }: { review: Review }) {
  const { draft, edited, takeNewest } = review;
  if (!edited || !draft) return null;
  return (
    <section
      aria-label="Your edits that were not saved"
      className="grid justify-items-start gap-4 rounded-xl border border-line p-4"
    >
      <h2 className="text-xl font-bold">Your edits that were not saved</h2>
      <Reading draft={draft} />
      <Button onClick={takeNewest}>Put these edits away</Button>
    </section>
  );
}
