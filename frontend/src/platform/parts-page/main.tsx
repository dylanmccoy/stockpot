import { createRoot } from "react-dom/client";
// First, because it sets the order of the layers.
import "../parts/theme.css";
import "../platform.css";
import { Toaster } from "../parts/Toast";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { AllParts } from "./AllParts";
import { Many } from "./Many";
import { Named } from "./Named";
import { SampleList } from "./SampleList";
import { SampleRecipe } from "./SampleRecipe";
import { Words } from "./Words";
import photo from "./pictures/photo.svg";

const PAGES: Record<string, () => React.JSX.Element> = {
  recipes: () => <SampleList />,
  recipe: () => <SampleRecipe />,
  photo: () => <SampleRecipe photo={photo} />,
  words: () => <Words />,
  many: () => <Many />,
  named: () => <Named />,
};

/** Every part, two screens made of them with made-up data, and every word a dish is drawn from. Only in development and tests. */
function PartsPage() {
  useDeviceTheme();
  const page = new URLSearchParams(location.search).get("page") ?? "";
  const Page = PAGES[page] ?? AllParts;
  return (
    <>
      <Page />
      <Toaster />
    </>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<PartsPage />);
