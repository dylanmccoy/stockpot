import { useRef, type ReactNode } from "react";
import { Button } from "./parts/Button";
import { Close, Dialog } from "./parts/Dialog";

export type Asked = {
  title: string;
  /** What goes with it. */
  words: ReactNode;
  /** The button that does it. */
  yes: string;
  /** The one that changes nothing, if “Keep it” does not say it. */
  no?: string;
  /** Nothing goes with a yes, so its button is the one to press next. */
  safe?: boolean;
  act: () => void;
};

/** Asks before something goes that cannot come back by itself. Anything but the yes changes nothing. */
export function Question({
  asked,
  onClose,
  goTo,
}: {
  /** The question, or null while none is open. */
  asked: Asked | null;
  onClose: () => void;
  /** Where the focus goes after a yes. Otherwise it goes back to the button that asked. */
  goTo?: () => HTMLElement | null;
}) {
  // Its words stay while it fades.
  const last = useRef(asked);
  if (asked) last.current = asked;
  const agreed = useRef(false);
  const shown = last.current;
  return (
    <Dialog
      open={!!asked}
      onOpenChange={(open) => open || onClose()}
      title={shown?.title ?? ""}
      description={shown?.words}
      returnTo={() => {
        const next = agreed.current ? goTo?.() : null;
        agreed.current = false;
        return next ?? null;
      }}
      actions={
        <>
          <Close>
            <Button>{shown?.no ?? "Keep it"}</Button>
          </Close>
          <Button
            look={shown?.safe ? "main" : "danger"}
            onClick={() => {
              if (!asked) return;
              agreed.current = true;
              onClose();
              asked.act();
            }}
          >
            {shown?.yes}
          </Button>
        </>
      }
    />
  );
}
