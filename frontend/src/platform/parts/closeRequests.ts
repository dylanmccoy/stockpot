import { useEffect, useRef } from "react";

/** Android's Back, and in some browsers Escape. TypeScript does not know it yet. */
type Watcher = { onclose: (() => void) | null; destroy: () => void };
type HasWatcher = { CloseWatcher?: new () => Watcher };

/** What is open over the page, the newest last. */
const opened: Array<{ close: () => void }> = [];
/** One for all of them, because a browser may close several with one request. */
let watcher: Watcher | null = null;

function watch() {
  watcher?.destroy();
  watcher = null;
  const { CloseWatcher } = window as HasWatcher;
  if (!opened.length || !CloseWatcher) return;
  watcher = new CloseWatcher();
  watcher.onclose = () => {
    // It ends with its first request. A popup can stay open and then takes the next one too.
    watcher = null;
    const newest = opened[opened.length - 1];
    watch();
    newest?.close();
  };
}

/**
 * While `open`, the browser's own way to close something closes this first and leaves the page as it
 * is. `onClose` may leave it open, such as for a question. Where the browser has no `CloseWatcher`
 * nothing changes. It adds nothing to the history.
 */
export function useCloseRequests(open: boolean, onClose: () => void) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    if (!open) return;
    const own = { close: () => latest.current() };
    opened.push(own);
    if (!watcher) watch();
    return () => {
      opened.splice(opened.indexOf(own), 1);
      if (!opened.length) watch();
    };
  }, [open]);
}
