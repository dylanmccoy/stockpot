import { useRef, useState } from "react";
import { Button } from "../parts/Button";
import { Close, Dialog } from "../parts/Dialog";
import { Problem } from "../parts/Section";
import { errorText } from "../usePanelRequest";

/** Asks once more before a cook is dropped, because only its own page can still show it then. */
export function DropCook({
  name,
  recorded,
  open,
  onClose,
  onDrop,
  returnTo,
}: {
  name: string;
  /** Some of it is in a cook record already. */
  recorded: boolean;
  open: boolean;
  onClose: () => void;
  onDrop: () => Promise<void>;
  returnTo?: () => HTMLElement | null;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const asking = useRef(open);
  asking.current = open;
  const drop = async () => {
    setBusy(true);
    setError("");
    try {
      await onDrop();
      onClose();
    } catch (e) {
      // Whoever closed the question meanwhile would find it in the next one.
      if (asking.current) setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        setError("");
        onClose();
      }}
      returnTo={returnTo}
      title={`Drop ${name}?`}
      description={
        "Its place and its timers are gone then. " +
        (recorded
          ? "What you recorded stays recorded, with its stock changes. Nothing else is taken from your stock."
          : "Nothing is taken from your stock, and it does not count as cooked.")
      }
      actions={
        <>
          <Close>
            <Button>Keep it</Button>
          </Close>
          <Button
            look="danger"
            busy={busy && "Dropping…"}
            onClick={() => void drop()}
          >
            Yes, drop it
          </Button>
        </>
      }
    >
      {error && <Problem>{error}</Problem>}
    </Dialog>
  );
}
