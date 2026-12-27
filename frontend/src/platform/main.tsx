import { createRoot } from "react-dom/client";
// First, because it sets the order of the layers.
import "./parts/theme.css";
// Next, so each component's own styles come after the shared ones.
import "./platform.css";
import { App } from "./App";

// Safari on an iPhone shows a pressed button as pressed only on a page that listens for touches.
window.addEventListener("touchstart", () => {}, { passive: true });

createRoot(window.document.getElementById("root")!).render(<App />);
