import { Toast as BaseToast } from "@base-ui/react/toast";
import { useEffect, useRef } from "react";
import { Button } from "./Button";
import { followMouse, useMessageTime } from "./messageTime";
import { keepsPulls } from "./pulls";

type Time = { stays: boolean };
const messages = BaseToast.createToastManager<Time>();
/** What was said before there was a Toaster to show it. Null while there is one. */
let early: Array<() => void> | null = [];

/**
 * Says what was done, with Undo if that can be taken back. It stays for 10 seconds, and for as
 * long as a mouse or the visible focus is on a message (U02-D1). Undo runs once and closes it. Call the result
 * to take it away, once what it would undo is settled. With `stays` it waits for that, for something
 * that is on its way.
 */
export function say(
  words: string,
  undo?: () => void,
  stays = false,
): () => void {
  if (early) {
    let gone = false;
    let close = () => {
      gone = true;
    };
    early.push(() => {
      if (!gone) close = say(words, undo, stays);
    });
    return () => close();
  }
  let undone = false;
  const id = messages.add({
    title: words,
    // Its time is that of `useMessageTime`.
    timeout: 0,
    data: { stays },
    actionProps: undo && {
      children: "Undo",
      onClick: () => {
        // It still takes a second press while it fades.
        if (undone) return;
        undone = true;
        messages.close(id);
        undo();
      },
    },
  });
  return () => messages.close(id);
}

function Message({ toast }: { toast: BaseToast.Root.ToastObject<Time> }) {
  const root = useRef<HTMLDivElement>(null);
  useMessageTime(
    root,
    !toast.data?.stays && toast.transitionStatus !== "ending",
    () => messages.close(toast.id),
  );
  return (
    <BaseToast.Root
      ref={root}
      data-own={toast.id}
      toast={toast}
      // A finger scrolls them, which swiping away would prevent.
      swipeDirection={[]}
      className="pointer-events-auto shrink-0 rounded-xl border border-bar-edge bg-bar text-on-bar shadow-raised motion-safe:transition motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:translate-y-6 motion-safe:data-starting-style:opacity-0"
    >
      <BaseToast.Content className="flex flex-wrap items-center justify-end gap-1 py-1 pr-1 pl-4">
        {/* With large text the buttons go below, so the words are never squeezed. */}
        <BaseToast.Title render={<p />} className="grow basis-40 py-2" />
        {toast.actionProps && (
          <BaseToast.Action render={<Button look="bar" />} />
        )}
        <BaseToast.Close
          // By itself it hides from screen readers until the pointer or focus comes.
          aria-hidden={false}
          render={
            <Button look="bar" icon aria-label="Close message">
              ×
            </Button>
          }
        />
      </BaseToast.Content>
    </BaseToast.Root>
  );
}

function Messages() {
  const { toasts } = BaseToast.useToastManager<Time>();
  return toasts.map((toast) => <Message key={toast.id} toast={toast} />);
}

/** Shows what `say` says. Once on the page, near its root. */
export function Toaster() {
  useEffect(followMouse, []);
  // The provider below listens by now, because the effects of a child run first.
  useEffect(() => {
    const waiting = early ?? [];
    early = null;
    for (const speak of waiting) speak();
    return () => {
      early = [];
    };
  }, []);
  return (
    // An older message is never pushed out before its time.
    <BaseToast.Provider toastManager={messages} limit={Infinity}>
      <BaseToast.Portal>
        <BaseToast.Viewport
          data-ui
          ref={keepsPulls}
          // Above a dialog or sheet, which can say something too, and above what stays at the bottom.
          // A sheet on a phone is at the bottom too, so then it goes to the top and covers no box.
          // The messages scroll in the room above, the newest first in view. The padding is for
          // their shadow and focus line, and lets a press through to the page.
          className="pointer-events-none fixed right-edge-right bottom-[var(--below,var(--spacing-edge-bottom))] left-edge-left z-60 max-md:in-[body:has([data-sheet])]:top-edge-top max-md:in-[body:has([data-sheet])]:bottom-auto mx-auto flex max-h-[calc(100dvh-var(--below,var(--spacing-edge-bottom))-var(--spacing-edge-top))] max-w-dialog flex-col-reverse gap-2 overflow-y-auto overscroll-contain p-3"
        >
          <Messages />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}
