import { useLayoutEffect } from "react";

// More than one screen can ask at a time, such as while one makes way for the next.
let asking = 0;

/**
 * Lets the page follow the device's light or dark setting while this screen is open. Every screen
 * calls it once.
 */
export function useDeviceTheme() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    asking++;
    root.dataset.theme = "device";
    return () => {
      if (!--asking) delete root.dataset.theme;
    };
  }, []);
}
