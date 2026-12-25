import { useParams } from "react-router-dom";
import { Band } from "../parts/Band";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import type { Import } from "../review/draft";
import { ImportReview } from "../review/ImportReview";
import { ImportSources } from "../review/ImportSources";
import { usePageTitle } from "./address";
import { DevPage, useModeOnPage } from "./mode";
import { NotFound } from "./NotFound";
import { useLoad } from "./useLoad";

/** The import at an address. Without one, a technical tool that takes sources and lists them all. */
export function Imports() {
  const { id } = useParams();
  return id ? (
    // Another import starts anew, so a late reply never shows on it.
    <OneImport key={id} id={id} />
  ) : (
    <DevPage title="Imports">
      <ImportSources />
    </DevPage>
  );
}

function OneImport({ id }: { id: string }) {
  usePageTitle("Check an import");
  useDeviceTheme();
  const { waiting } = useModeOnPage();
  const { state, data, error, again } = useLoad((read) =>
    read<Import>("/imports/" + encodeURIComponent(id)),
  );
  if (state === "missing") return <NotFound />;
  if (state === "ready" && !waiting) return <ImportReview item={data} />;
  return (
    <main data-ui>
      <Band title="Check an import" />
      <div className="mx-auto max-w-page px-4 py-5 md:px-6">
        {state === "failed" ? (
          <Failed
            title="This import could not load."
            onRetry={() => void again()}
          >
            <p>{error}</p>
          </Failed>
        ) : (
          <Loading words="Loading the import…" />
        )}
      </div>
    </main>
  );
}
