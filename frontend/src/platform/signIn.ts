/**
 * Who is signed in. Every tab of a browser shares one sign-in, which outlives the browser.
 *
 * A tab also keeps its own copy, because its screens, drafts and requests belong to the person it
 * shows. Another tab can sign out or sign in as someone else at any moment, also while this one is
 * frozen or closed. Until this tab has followed, it is out of date and must send and show nothing.
 * Only `App` changes a sign-in.
 */
const TAB = "platform-token";
/** Set once this tab's copy was shared, so that a missing shared one means signed out. */
const WAS_SHARED = "platform-token-shared";
const SHARED = "stockpot.sign-in";
const TRIAL = "stockpot.trial";

/**
 * This tab's copy while there is no room to store it. A reload loses it, so `SignedOut` says so
 * beforehand if no other copy outlives that.
 */
let unstored: Record<string, string> | null = null;
function readInTab(name: string) {
  try {
    return unstored ? (unstored[name] ?? null) : sessionStorage.getItem(name);
  } catch {
    return null;
  }
}
/** Whether the browser keeps nothing for this site. Then a sign-in ends with a reload. */
export function keepsNothing() {
  const refuses = (storage: () => Storage) => {
    try {
      // It can be readable and still take nothing.
      storage().setItem(TRIAL, "1");
      storage().removeItem(TRIAL);
      return false;
    } catch {
      return true;
    }
  };
  return refuses(() => sessionStorage) && refuses(() => localStorage);
}

/** The session token this tab uses, or null when it shows nobody. */
export const tabToken = () => readInTab(TAB);

/** Goes up with every change, because this tab can show nobody twice with someone in between. */
let changes = 0;

/** Remembers the current sign-in. The function returned says whether it still is the current one. */
export function rememberSignIn() {
  const before = [tabToken(), changes];
  return () => before[0] === tabToken() && before[1] === changes;
}

/** Undefined when the browser keeps no storage for this site. Then each tab is on its own. */
function sharedToken() {
  try {
    return localStorage.getItem(SHARED);
  } catch {
    return undefined;
  }
}

function keepInTab(token: string | null, shared: boolean) {
  changes++;
  const copy: Record<string, string> = token
    ? { ...(shared && { [WAS_SHARED]: "1" }), [TAB]: token }
    : {};
  unstored = null;
  try {
    // First, so that nothing of the last person stays when there is no room for the next.
    for (const name of [TAB, WAS_SHARED]) sessionStorage.removeItem(name);
    // The token comes last, because after a reload one alone would miss that another tab signed out.
    for (const name in copy) sessionStorage.setItem(name, copy[name]);
  } catch {
    unstored = copy;
  }
}

/** Whether another tab has signed out or signed in since this one last followed. */
export function outOfDate() {
  const shared = sharedToken();
  if (shared === undefined || shared === tabToken()) return false;
  return !!shared || !!readInTab(WAS_SHARED);
}

/** Takes over what the other tabs have. Clear what this tab holds of the previous person first. */
export function followSignIn() {
  const shared = sharedToken();
  if (shared !== undefined) keepInTab(shared, true);
  return tabToken();
}

/** Signs in this tab and with it every other one. */
export function startSignIn(token: string) {
  let shared = true;
  try {
    localStorage.setItem(SHARED, token);
  } catch {
    shared = false;
  }
  keepInTab(token, shared);
}

/** Signs out this tab and every other one that shows the same sign-in, but never a newer one. */
export function endSignIn() {
  try {
    if (localStorage.getItem(SHARED) === tabToken())
      localStorage.removeItem(SHARED);
  } catch {
    /* Nothing is shared. */
  }
  keepInTab(null, false);
}

let follow: (() => void) | null = null;
const look = () => {
  if (outOfDate()) follow?.();
};

/** For a request found out of date. The tab follows as soon as the caller has stopped. */
export const followSoon = () => queueMicrotask(look);

/**
 * Calls `then` whenever this tab is found out of date. A frozen or restored tab may have missed
 * the storage event, so it also looks each time it comes back, before it can take any input.
 */
export function watchSignIn(then: () => void) {
  follow = then;
  const events = ["storage", "pageshow", "focus"] as const;
  events.forEach((name) => window.addEventListener(name, look));
  document.addEventListener("visibilitychange", look);
  return () => {
    if (follow === then) follow = null;
    events.forEach((name) => window.removeEventListener(name, look));
    document.removeEventListener("visibilitychange", look);
  };
}
