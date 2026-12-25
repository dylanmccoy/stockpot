import { useEffect } from "react";
import { useWakeLock } from "../useWakeLock";
import { useCooking } from "./useCooking";

/**
 * Asks the screen to stay awake while `on`. Once the device refused or let it sleep, nothing asks
 * again by itself until the app reloads (E07B-D4).
 */
export function useKeepAwake(on: boolean) {
  const { keepAwake, setKeepAwake } = useCooking();
  const wake = useWakeLock();
  const { supported, status, request, withdraw } = wake;
  useEffect(() => {
    if (!on) return;
    if (keepAwake && supported) request();
    return withdraw;
    // Only the start asks. Afterwards the button decides.
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (status === "denied" || status === "lost") setKeepAwake(false);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    ...wake,
    /** For the button that turns it on or off. */
    toggle: () => {
      setKeepAwake(!wake.requested);
      if (wake.requested) withdraw();
      else request();
    },
  };
}
