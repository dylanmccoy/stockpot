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
