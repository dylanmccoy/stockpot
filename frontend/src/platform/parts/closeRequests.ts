import { useEffect, useRef } from "react";
import { backEntry } from "./backEntry";

/** Android's Back, and in some browsers Escape. TypeScript does not know it yet. */
type Watcher = { onclose: (() => void) | null; destroy: () => void };
type HasWatcher = { CloseWatcher?: new () => Watcher };

/** What is open over the page, the newest last. */
const opened: Array<{ close: () => void }> = [];
/** One for all of them, because a browser may close several with one request. */
let watcher: Watcher | null = null;
/** A swipe on an iPhone and Back on a desktop only go through the history. */
export const {
  /** What the router of the app takes for its window. */
  router: windowOfPages,
  /** Also for a popup that stays open while the page below it changes. */
  settle: followPage,
  rename: renamePage,
} = backEntry(() => opened[opened.length - 1]);
/** Later, so that one popup can close and another open in one go. */
const settleSoon = () => queueMicrotask(followPage);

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
 * is. That is a close request of Android, or a step back through the history. `onClose` may leave
 * it open, such as for a question.
 */
export function useCloseRequests(open: boolean, onClose: () => void) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    if (!open) return;
    const own = { close: () => latest.current() };
    opened.push(own);
    if (!watcher) watch();
    settleSoon();
    return () => {
      opened.splice(opened.indexOf(own), 1);
      if (!opened.length) watch();
      settleSoon();
    };
  }, [open]);
}
