import { useState } from "react";
import { useGo } from "../pages/address";
import { Button } from "../parts/Button";
import { Close, Dialog } from "../parts/Dialog";
import { Problem } from "../parts/Section";
import { say } from "../parts/Toast";
import { RequestError } from "../api";
import { removePrivateDrafts } from "../draftStorage";
import { usePanelRequest, whyRefused } from "../usePanelRequest";
import { pathOf, type ImageSource } from "./image";

/** Deletes the image with its text, after a question. Once a recipe was made of it, only without that one. */
export function RemoveImage({
  source,
  closed,
  version,
  onStale,
  onRemoved,
}: {
  source: ImageSource;
  /** It was saved as a recipe, which is gone. */
  closed: boolean;
  /** The version of the text on screen, so that a newer one is never deleted unseen. */
  version: string;
  /** Shows what the server has now. */
  onStale: () => Promise<unknown>;
  onRemoved: () => void;
}) {
  const go = useGo();
  const { write, run, busy, error, setError } = usePanelRequest();
  const [open, setOpen] = useState(false);
  const [changed, setChanged] = useState(false);
  // A request can have arrived although its reply never did.
  const copied = source.recognition || source.local.images;

  function removed(words: string) {
    onRemoved();
    for (const kind of ["image:", "image-review:"])
      removePrivateDrafts(kind + source.id);
    if (source.recognition)
      removePrivateDrafts("reading:" + source.recognition.job_id);
    go("/images", { replace: true });
    say(words);
  }
  const remove = () =>
    run(async () => {
      try {
        const body = { version: Number(version) };
        if (await write(pathOf(source.id), "DELETE", body))
          removed(
            closed
              ? "The image was deleted."
              : "The image was deleted. No recipe was saved.",
          );
      } catch (e) {
        if (e instanceof RequestError && e.status === 404)
          return removed("The image was already deleted on another device.");
        const why = whyRefused(e);
        if (!why?.stale && why?.code !== "blocked") throw e;
        await onStale();
        setOpen(false);
        setChanged(true);
      }
    });
  return (
    <section
      aria-label={closed ? "Remove" : "Reject"}
      className="grid justify-items-start gap-3 border-t border-line pt-5"
    >
      {changed && (
        <Problem>
          This image was changed meanwhile, so nothing was deleted. Look at it
          again first.
        </Problem>
      )}
      <Dialog
        title={closed ? "Remove this image?" : "Reject this image?"}
        description={
          (closed
            ? "The image and its text are deleted. This cannot be undone."
            : "The image, its text and your edits are deleted. There will be no recipe, and this cannot be undone.") +
          (copied ? " The local AI may keep its own copy." : "")
        }
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          setError("");
          setChanged(false);
        }}
        trigger={
          <Button look="danger">
            {closed ? "Remove the image" : "Reject"}
          </Button>
        }
        actions={
          <>
            <Close>
              <Button>Keep it</Button>
            </Close>
            <Button
              look="danger"
              busy={busy && "Deleting…"}
              onClick={() => void remove()}
            >
              Delete it
            </Button>
          </>
        }
      >
        {error && <Problem>{error}</Problem>}
      </Dialog>
    </section>
  );
}
