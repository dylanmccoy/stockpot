import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { cva } from "class-variance-authority";
import { useState, type ReactElement, type ReactNode } from "react";
import { Button } from "./Button";
import { useCloseRequests } from "./closeRequests";
import { keepsPulls } from "./pulls";

const popup = cva(
  // It scrolls as a whole. On a low screen its parts would else shrink and lie over each other.
  // The page behind it never takes over the scroll. That is not enough for Safari, see `keepsPulls`.
  "fixed z-50 flex flex-col gap-4 overflow-y-auto overscroll-contain *:shrink-0 border-edge bg-raised p-5 shadow-raised motion-safe:transition motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:opacity-0",
  {
    variants: {
      side: {
        middle:
          "top-edge-top right-[calc(--spacing(4)+var(--spacing-edge-right))] bottom-edge-bottom left-[calc(--spacing(4)+var(--spacing-edge-left))] m-auto h-fit max-h-[calc(100dvh-var(--spacing-edge-top)-var(--spacing-edge-bottom))] max-w-dialog rounded-xl border",
        // From the bottom on a phone, from the right on a desktop. Its color goes to the edge of the
        // screen, and what is in it stops at the insets. What stays at its end uses `--sheet-end` too.
        edge: "inset-x-0 bottom-0 max-h-10/12 scroll-pb-edge-bottom pr-[calc(--spacing(5)+var(--spacing-edge-right))] [--sheet-end:calc(--spacing(5)+var(--spacing-edge-bottom))] pb-(--sheet-end) max-md:pl-[calc(--spacing(5)+var(--spacing-edge-left))] md:scroll-pt-edge-top md:pt-[calc(--spacing(5)+var(--spacing-edge-top))] md:w-[calc(var(--container-dialog)+var(--spacing-edge-right))] rounded-t-xl border-t md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:rounded-none md:border-t-0 md:border-l motion-safe:duration-slow motion-safe:max-md:data-ending-style:translate-y-10 motion-safe:max-md:data-starting-style:translate-y-10 motion-safe:md:data-ending-style:translate-x-10 motion-safe:md:data-starting-style:translate-x-10",
      },
    },
  },
);

type Props = {
  title: string;
  /** What will happen, read out together with the title. */
  description?: ReactNode;
  children?: ReactNode;
  /** The buttons at the end. Wrap the one that only closes in `Close`. */
  actions?: ReactNode;
  /** The button that opens it. Leave it out when `open` is set from elsewhere. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Where the focus goes after closing, if not back to what opened it. Null means back. */
  returnTo?: () => HTMLElement | null;
};

function Popup({
  side,
  title,
  description,
  children,
  actions,
  trigger,
  open,
  onOpenChange,
  returnTo,
}: Props & { side: "middle" | "edge" }) {
  // One that opens from its own button.
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const change = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  useCloseRequests(shown, () => change(false));
  return (
    <BaseDialog.Root open={shown} onOpenChange={(next) => change(next)}>
      {trigger && <BaseDialog.Trigger render={trigger} />}
      <BaseDialog.Portal>
        <BaseDialog.Backdrop
          // Also over a sheet, or a press beside a question reaches the sheet. That one has no color.
          forceRender
          ref={keepsPulls}
          data-beside
          className="fixed inset-0 z-50 bg-backdrop in-[[data-base-ui-portal]_[data-base-ui-portal]]:bg-transparent motion-safe:transition motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:opacity-0"
        />
        <BaseDialog.Popup
          data-ui
          ref={keepsPulls}
          className={popup({ side })}
          data-sheet={side === "edge" || undefined}
          // A function takes the focus back even from a control that has it by now.
          finalFocus={returnTo && (() => returnTo() ?? true)}
        >
          <div className="flex items-start justify-between gap-4">
            <BaseDialog.Title className="py-2 text-xl leading-snug font-bold">
              {title}
            </BaseDialog.Title>
            <Close>
              <Button look="bare" icon aria-label="Close">
                ×
              </Button>
            </Close>
          </div>
          {description && (
            <BaseDialog.Description>{description}</BaseDialog.Description>
          )}
          {children}
          {actions && (
            <div className="flex flex-wrap justify-end gap-2">{actions}</div>
          )}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

/** A question that has to be answered first. Escape and a press outside mean no. */
export const Dialog = (props: Props) => <Popup {...props} side="middle" />;

/** More about one thing, beside the page. */
export const Sheet = (props: Props) => <Popup {...props} side="edge" />;

/** Makes the button inside it close the dialog or sheet. */
export const Close = ({ children }: { children: ReactElement }) => (
  <BaseDialog.Close render={children} />
);
