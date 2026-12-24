import { Link } from "react-router-dom";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { usePageTitle } from "./address";

/** For an address without a page and for a record that is gone or of another household. */
export function NotFound() {
  useDeviceTheme();
  usePageTitle("Not found");
  return (
    <main data-ui>
      <Band title="Page not found" />
      <div className="mx-auto grid max-w-text justify-items-start gap-4 px-4 py-5">
        <p>
          The link may be wrong, or what it opened was removed or belongs to
          someone else.
        </p>
        <Link to="/recipes" className={buttonLook({ look: "main" })}>
          Open Recipes
        </Link>
      </div>
    </main>
  );
}
