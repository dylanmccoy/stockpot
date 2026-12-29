import { useSyncExternalStore } from "react";
import { inTime } from "../usePoll";

/** The files that a page of the app is made of. Their names change with what is in them. */
function filesOf(page: Document) {
  const named = page.querySelectorAll(
    'script[type="module"][src^="/assets/"], link[rel="stylesheet"][href^="/assets/"]',
  );
  return Array.from(
    named,
    (file) => file.getAttribute("src") ?? file.getAttribute("href"),
  )
    .sort()
    .join(" ");
}

/** Those of this page, before it loads any more. None in development, where nothing is compared. */
const own = filesOf(document);

let shown = { newer: false, held: false };
const listeners = new Set<() => void>();
function change(next: Partial<typeof shown>) {
  shown = { ...shown, ...next };
  listeners.forEach((tell) => tell());
}
const follow = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

/** Whether a press can load a newer release, and nothing on this page is about to load it by itself. */
export const useNewerRelease = () =>
  useSyncExternalStore(follow, () => shown.newer && !shown.held);

/** Settings loads the new release by itself after an update that it watched. */
export const holdBar = (held: boolean) => change({ held });

/**
 * Asks which files the app has now. The page can then belong to an older release: it was open, or
 * frozen in the background, while the app was updated. Null without an answer of the app.
 */
export async function lookForRelease(): Promise<boolean | null> {
  if (!own) return false;
  try {
    const text = await inTime(async (signal) => {
      // eslint-disable-next-line no-restricted-syntax -- the page itself, which needs no sign-in
      const reply = await fetch("/", {
        cache: "no-cache",
        headers: { Accept: "text/html" },
        signal,
      });
      return reply.ok ? reply.text() : "";
    });
    const now = filesOf(new DOMParser().parseFromString(text, "text/html"));
    // A proxy answers with a page of its own while the app is away.
    if (!now) return null;
    change({ newer: now !== own });
    return now !== own;
  } catch {
    return null;
  }
}

/** Loads the page anew, with the release that the app has now. */
export const loadRelease = () => window.location.reload();

const LOADED = "stockpot.loaded-update";
/** The update after which this tab loaded the page by itself. */
export function loadedAfter() {
  try {
    return sessionStorage.getItem(LOADED);
  } catch {
    return null;
  }
}
/** False if it did so before, or could not remember it. It would then load again and again. */
export function rememberLoaded(update: string) {
  if (loadedAfter() === update) return false;
  try {
    sessionStorage.setItem(LOADED, update);
    return true;
  } catch {
    return false;
  }
}
