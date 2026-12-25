import { useParams } from "react-router-dom";
import { pathOf, readSaved } from "../images/image";
import { ImageList } from "../images/ImageList";
import { OneImage } from "../images/OneImage";
import { Band } from "../parts/Band";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { usePanelRequest } from "../usePanelRequest";
import { usePageTitle } from "./address";
import { useModeOnPage } from "./mode";
import { NotFound } from "./NotFound";
import { useLoad } from "./useLoad";

/** The image at an address, or without one a place to add an image and the list of them. */
export function Pictures() {
  const { id } = useParams();
  usePageTitle(id ? "Check an image" : "Recipe from an image");
  useDeviceTheme();
  // Another image starts anew, so a late reply never shows on it.
  return id ? <Picture key={id} id={id} /> : <ImageList />;
}

function Picture({ id }: { id: string }) {
  const { waiting } = useModeOnPage();
  const { picture } = usePanelRequest();
  const { state, data, error, again } = useLoad(async (read) => {
    const [first, image] = await Promise.all([
      readSaved(read, id),
      picture(pathOf(id) + "/image"),
    ]);
    return first && image && { first, image };
  });
  if (state === "missing") return <NotFound />;
  if (state === "ready" && !waiting) return <OneImage {...data} />;
  return (
    <main data-ui>
      <Band title="Check an image" />
      <div className="mx-auto max-w-page px-4 py-5 md:px-6">
        {state === "failed" ? (
          <Failed
            title="This image could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        ) : (
          <Loading words="Loading the image…" />
        )}
      </div>
    </main>
  );
}
