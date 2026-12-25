import { tabToken } from "./signIn";

// Private drafts live only in this tab and are bound to the current sign-in.
const prefix = "stockpot.private-draft.";

function key(scope: string, revision: string) {
  return (
    prefix + encodeURIComponent(scope) + "/" + encodeURIComponent(revision)
  );
}

export function readPrivateDraft<T>(
  scope: string,
  revision: string,
  owner: string | null,
): { revision: string; value: T } | null {
  if (!owner || owner !== tabToken()) return null;
  try {
    const exact = key(scope, revision);
    const start = prefix + encodeURIComponent(scope) + "/";
    let found: { revision: string; value: T; time: number } | null = null;
    for (let i = 0; i < sessionStorage.length; i++) {
      const item = sessionStorage.key(i);
      if (!item?.startsWith(start)) continue;
      const entry = JSON.parse(sessionStorage.getItem(item) ?? "null") as {
        owner: string;
        value: T;
        time: number;
      } | null;
      if (!entry || entry.owner !== owner) continue;
      const candidate = {
        revision: decodeURIComponent(item.slice(start.length)),
        value: entry.value,
        time: entry.time,
      };
      if (item === exact) return candidate;
      if (!found || candidate.time > found.time) found = candidate;
    }
    return found;
  } catch {
    return null;
  }
}

/** Returns whether this tab now holds the draft. */
export function writePrivateDraft<T>(
  scope: string,
  revision: string,
  owner: string | null,
  value: T,
) {
  if (!owner || owner !== tabToken()) return false;
  try {
    sessionStorage.setItem(
      key(scope, revision),
      JSON.stringify({ owner, value, time: Date.now() }),
    );
    return true;
  } catch {
    return false; /* Storage may be unavailable or full. */
  }
}

export function removePrivateDraft(scope: string, revision: string) {
  try {
    sessionStorage.removeItem(key(scope, revision));
  } catch {
    /* Storage may be unavailable. */
  }
}

export function clearPrivateDrafts() {
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_, i) =>
      sessionStorage.key(i),
    );
    for (const item of keys)
      if (item?.startsWith(prefix)) sessionStorage.removeItem(item);
  } catch {
    /* Storage may be unavailable. */
  }
}

/** Every revision of a draft that this tab holds, once the record itself is gone. */
export function removePrivateDrafts(scope: string) {
  const start = prefix + encodeURIComponent(scope) + "/";
  try {
    for (const item of Object.keys(sessionStorage))
      if (item.startsWith(start)) sessionStorage.removeItem(item);
  } catch {
    /* Storage may be unavailable. */
  }
}
