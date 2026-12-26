import { useSyncExternalStore } from "react";

const follow = (tell: () => void) => {
  window.addEventListener("online", tell);
  window.addEventListener("offline", tell);
  return () => {
    window.removeEventListener("online", tell);
    window.removeEventListener("offline", tell);
  };
};

/** Whether the device says it has a connection. */
export const useOnline = () =>
  useSyncExternalStore(follow, () => navigator.onLine);

const followView = (tell: () => void) => {
  document.addEventListener("visibilitychange", tell);
  return () => document.removeEventListener("visibilitychange", tell);
};

/** Whether anyone can see the page: it is not in another tab or behind a locked screen. */
export const useVisible = () =>
  useSyncExternalStore(followView, () => document.visibilityState !== "hidden");

/** Whether a page can ask for what is new and somebody sees the answer. */
export function useHere() {
  const online = useOnline();
  const visible = useVisible();
  return online && visible;
}
