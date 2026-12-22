import { useCallback, useEffect, useRef, useState } from "react";

export type WakeStatus = "off" | "asking" | "held" | "denied" | "lost";

type Sentinel = {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: "release", listener: () => void) => void;
};
type WakeLockApi = { request: (type: "screen") => Promise<Sentinel> };

const wakeLockApi = () =>
  (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
const hidden = () => document.visibilityState !== "visible";
const session = () => sessionStorage.getItem("platform-token");
const drop = (lock: Sentinel) => void lock.release().catch(() => {});

/**
 * Keeps the screen awake while the reader asks for it. Nothing is stored, so a
 * reload forgets the request. A grant nobody still wants is released at once.
 */
export function useWakeLock() {
  const [status, setStatus] = useState<WakeStatus>("off");
  const [requested, setRequested] = useState(false);
  const wanted = useRef(false);
  const lock = useRef<Sentinel | null>(null);
  // The request in flight. Withdrawing forgets it, so its answer is stale.
  const pending = useRef<{ wasHidden: boolean } | null>(null);
  const token = useRef<string | null>(null);

  const acquire = useCallback(() => {
    const api = wakeLockApi();
    if (!api || !wanted.current || lock.current || pending.current || hidden())
      return;
    const attempt = { wasHidden: false };
    pending.current = attempt;
    setStatus("asking");
    const stale = () =>
      pending.current !== attempt || token.current !== session();
    const refused = () => {
      if (stale()) return;
      pending.current = null;
      // A hidden page is always refused. Ask again once it is visible.
      if (attempt.wasHidden || hidden()) return acquire();
      wanted.current = false;
      setRequested(false);
      setStatus("denied");
    };
    let answer: Promise<Sentinel>;
    try {
      answer = api.request("screen");
    } catch {
      refused();
      return;
    }
    answer.then((granted) => {
      if (stale()) return drop(granted);
      if (hidden() || granted.released) {
        drop(granted);
        // Hidden, the request stands. Released on a visible page, it was refused.
        if (hidden()) pending.current = null;
        else refused();
        return;
      }
      pending.current = null;
      lock.current = granted;
      setStatus("held");
      granted.addEventListener("release", () => {
        if (lock.current !== granted) return;
        lock.current = null;
        // Hiding the page releases the lock. The request stands for the return.
        if (hidden()) return setStatus("asking");
        wanted.current = false;
        setRequested(false);
        setStatus("lost");
      });
    }, refused);
  }, []);

  const withdraw = useCallback(() => {
    wanted.current = false;
    pending.current = null;
    const held = lock.current;
    lock.current = null;
    if (held) drop(held);
    setRequested(false);
    setStatus("off");
  }, []);

  const request = useCallback(() => {
    wanted.current = true;
    token.current = session();
    setRequested(true);
    acquire();
  }, [acquire]);

  useEffect(() => {
    const onVisibility = () => {
      if (hidden()) {
        if (pending.current) pending.current.wasHidden = true;
      } else if (token.current === session()) acquire();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      withdraw();
    };
  }, [acquire, withdraw]);

  return { supported: !!wakeLockApi(), requested, status, request, withdraw };
}
