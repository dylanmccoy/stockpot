import { createRoot } from "react-dom/client";
// First, because it sets the order of the layers.
import "./parts/theme.css";
// Next, so each component's own styles come after the shared ones.
import "./platform.css";
import { App } from "./App";
import { ignoreSecondTaps } from "./secondTap";

// Safari on an iPhone shows a pressed button as pressed only on a page that listens for touches.
window.addEventListener("touchstart", () => {}, { passive: true });

ignoreSecondTaps();

// WebKit forgets on an arrow key in radio buttons that the focus should show. See theme.css.
for (const type of ["keydown", "pointerdown"])
  window.addEventListener(
    type,
    () =>
      document.documentElement.toggleAttribute("data-keys", type === "keydown"),
    true,
  );

createRoot(window.document.getElementById("root")!).render(<App />);
