import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  useHref,
  useLinkClickHandler,
  useLocation,
  useNavigate,
  useNavigationType,
  type NavigateOptions,
} from "react-router-dom";

/** The name of the page in the tab and the browser's history. Never say what a cook wrote. */
export function usePageTitle(title: string) {
  useEffect(() => {
    window.document.title = title + " · Stockpot";
  }, [title]);
}

/** What makes an `<a>` open a page without loading the app again. */
export function useLinkTo(address: string) {
  const press = useLinkClickHandler<HTMLAnchorElement>(address);
  return { href: useHref(address), onClick: press };
}

/**
 * Opens another page for something done on this one. It does nothing once this address was left, so
 * a late reply never moves anyone.
 */
export function useGo() {
  const navigate = useNavigate();
  const { key } = useLocation();
  const current = useRef<string | null>(null);
  useLayoutEffect(() => {
    current.current = key;
    return () => {
      current.current = null;
    };
  }, [key]);
  return (address: string | -1, options?: NavigateOptions) => {
    if (current.current !== key) return;
    if (address === -1) navigate(-1);
    else navigate(address, options);
  };
}

/**
 * Opens a page for something above all pages, such as Undo in a message. Someone asked for it, so it
 * moves them wherever they are by now.
 */
export function useOpen() {
  const navigate = useNavigate();
  return (address: string) => navigate(address);
}

/**
 * Leaves what was just removed, whichever page asked for that. It moves nobody who is on another
 * address by now.
 */
export function useLeaveRemoved() {
  const navigate = useNavigate();
  return (removed: string[], address: string) => {
    const { pathname } = window.location;
    if (
      removed.some(
        (each) => pathname === each || pathname.startsWith(each + "/"),
      )
    )
      navigate(address, { replace: true });
  };
}

/**
 * For a panel that opens records of its own, such as an import from its list. `open` goes to one
 * and leaves the panel as it is. Any other way to a page, such as Back, changes `key`, so give it
 * to the panel. It then starts anew, and a late reply for the last record finds nobody.
 */
export function useOwnPanel() {
  const go = useGo();
  const { key, state } = useLocation();
  const byPanel =
    useNavigationType() !== "POP" &&
    !!(state as { byPanel?: boolean } | null)?.byPanel;
  const [panel, setPanel] = useState({ at: key, key });
  if (panel.at !== key) setPanel({ at: key, key: byPanel ? panel.key : key });
  return {
    key: panel.key,
    open: (address: string, replace?: boolean) =>
      go(address, { replace, state: { byPanel: true } }),
  };
}

/**
 * For a page inside another one, such as the editor of a recipe. `enter` remembers where it was
 * opened from, and `leave` goes back there, so Back never opens a page that is done.
 */
export function useInside() {
  const go = useGo();
  const { pathname, state } = useLocation();
  const from = (state as { from?: string } | null)?.from;
  return {
    /** The page it was opened from, if that is known. */
    from,
    enter: (address: string) => go(address, { state: { from: pathname } }),
    leave: (address: string) =>
      from === address ? go(-1) : go(address, { replace: true }),
  };
}
