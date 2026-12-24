import { useLayoutEffect } from "react";

/**
 * Lets the page follow the device's light or dark setting while this screen is open. Call it in a
 * screen once nothing on it uses an old sheet, because those cannot be read on a dark page.
 */
export function useDeviceTheme() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = "device";
    return () => {
      delete root.dataset.theme;
    };
  }, []);
}
