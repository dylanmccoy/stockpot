import { useEffect, useRef } from "react";
import { useHere } from "../pages/useOnline";
import { useVisit } from "../pages/visit";
import { Button } from "../parts/Button";
import { loadRelease, lookForRelease, useNewerRelease } from "./release";

const EVERY_MS = 4 * 60_000;
const RETRY_MS = 3000;
/** A page that opened longer ago can be older than the app when somebody signs in. */
const FRESH_MS = 60_000;

/** Looks for a newer release when the page is seen or connected again, and every few minutes. */
function useLooks() {
  const here = useHere();
  const { cutOff } = useVisit();
  const asks = here && !cutOff;
  /** Only the first time the page can have come just now. Later it was away. */
  const first = useRef(true);
  useEffect(() => {
    if (!asks) return;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const look = async () => {
      clearTimeout(timer);
      const answer = await lookForRelease();
      if (!active) return;
      clearTimeout(timer);
      timer = setTimeout(look, answer === null ? RETRY_MS : EVERY_MS);
    };
    if (first.current && performance.now() < FRESH_MS)
      timer = setTimeout(look, EVERY_MS);
    else void look();
    first.current = false;
    // Back in the browser can show a frozen page without telling that it is seen again.
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) void look();
    };
    window.addEventListener("pageshow", shown);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("pageshow", shown);
    };
  }, [asks]);
}

/**
 * Offers the new release on a page of the one before. It never loads by itself, because text that
 * nobody saved can be on the page. It stands above what stays at the bottom, so it moves nothing.
 */
export function NewVersion({ hidden }: { hidden: boolean }) {
  useLooks();
  const newer = useNewerRelease();
  if (!newer || hidden) return null;
  return (
    <div
      data-ui
      role="status"
      // With large text it scrolls, so that the timers and the menu keep their room.
      className="relative flex min-h-14 flex-wrap items-center gap-x-4 gap-y-1 overflow-y-auto overscroll-contain border-t border-line bg-notice px-4 py-2 bleeds-notice md:px-10"
    >
      <p>
        The app was updated. Save what you typed first, because unsaved text can
        be lost.
      </p>
      <Button onClick={loadRelease}>Load the new version</Button>
    </div>
  );
}
