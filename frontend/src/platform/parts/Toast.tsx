import { Toast as BaseToast } from "@base-ui/react/toast";
import { Button } from "./Button";

const messages = BaseToast.createToastManager();

/**
 * Says what was done, with Undo if that can be taken back. It stays for 10 seconds, and for as
 * long as the pointer or focus is on it (U02-D1). Undo closes it.
 */
export function say(words: string, undo?: () => void) {
  const id = messages.add({
    title: words,
    timeout: 10_000,
    actionProps: undo && {
      children: "Undo",
      onClick: () => {
        messages.close(id);
        undo();
      },
    },
  });
}

function Messages() {
  const { toasts } = BaseToast.useToastManager();
  return toasts.map((toast) => (
    <BaseToast.Root
      key={toast.id}
      toast={toast}
      className="rounded-xl border border-bar-edge bg-bar text-on-bar shadow-raised motion-safe:transition motion-safe:data-ending-style:opacity-0 motion-safe:data-starting-style:translate-y-6 motion-safe:data-starting-style:opacity-0"
    >
      <BaseToast.Content className="flex items-center gap-1 py-1 pr-1 pl-4">
        <BaseToast.Title render={<p />} className="flex-1 py-2" />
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
  ));
}

/** Shows what `say` says. Once on the page, near its root. */
export function Toaster() {
  return (
    // An older message is never pushed out before its time.
    <BaseToast.Provider toastManager={messages} limit={Infinity}>
      <BaseToast.Portal>
        <BaseToast.Viewport
          data-ui
          className="fixed inset-x-3 bottom-20 z-50 mx-auto flex max-w-dialog flex-col-reverse gap-2 md:bottom-6"
        >
          <Messages />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}
