import { useEffect, useRef } from "react";

const MARK = "sheet";
const marked = () =>
  !!(window.history.state as Record<string, unknown> | null)?.[MARK];

/**
 * While something is open over a page, the browser's Back closes that and stays on the page. For
 * this it adds an entry to the history, with the state of the page's own, and takes it away again.
 * `onBack` may leave it open, for a question. One on a page: two would share the mark.
 */
export function useBackCloses(open: boolean, onBack: () => void) {
  const latest = useRef(onBack);
  latest.current = onBack;
  // A reload closes what was open, and then its entry would take a press of Back that does nothing.
  useEffect(() => {
    if (marked()) window.history.back();
  }, []);
  useEffect(() => {
    if (!open) return;
    const own = { ...(window.history.state as object | null), [MARK]: true };
    const add = () => window.history.pushState(own, "");
    add();
    const back = () => {
      add();
      latest.current();
    };
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      // Not once another page has opened, which has a state of its own.
      if (marked()) window.history.back();
    };
  }, [open]);
}
