import { Link } from "react-router-dom";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { PreferencesPanel } from "../PreferencesPanel";
import { usePageTitle } from "./address";
import { useModeOnPage } from "./mode";

export function WhatItLearned() {
  useDeviceTheme();
  usePageTitle("What the app learned");
  const { waiting } = useModeOnPage();
  return (
    <main data-ui>
      <Band title="What the app learned">
        <Link
          to="/settings"
          className={buttonLook({ className: "justify-self-start" })}
        >
          Back to Settings
        </Link>
      </Band>
      <div className="mx-auto max-w-text px-4 py-5">
        {waiting ? (
          <Loading words="Loading what the app learned…" />
        ) : (
          <PreferencesPanel />
        )}
      </div>
    </main>
  );
}
