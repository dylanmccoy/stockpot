import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Account, ChangePassword, JoinCodes } from "../AccountPanel";
import { DinnerTime } from "../DinnerTime";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { Checkbox } from "../parts/Checkbox";
import { Problem, Section } from "../parts/Section";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { Updates } from "../updates/Updates";
import { errorText } from "../usePanelRequest";
import { useGo, usePageTitle } from "./address";
import { CASE_TOOLS } from "./Evaluations";
import { useModeSetting } from "./mode";
import { useVisit } from "./visit";

/** The technical tools that belong to no recipe. */
const TOOLS = [
  ["Evaluation runs", "/evaluations"],
  ["Compare two models", "/evaluations/compare"],
  ...CASE_TOOLS.map(({ opener, address }) => [opener, address]),
  ["Import YAML / JSON", "/recipes/import-text"],
];

export function Settings() {
  useDeviceTheme();
  usePageTitle("Settings");
  const { signOut } = useVisit();
  const go = useGo();
  /** A password that was typed, or a join code that shows once. A reload would lose both. */
  const used = useRef(false);
  const use = () => {
    used.current = true;
  };
  function leave() {
    // Whoever signs in next starts at the beginning, not in Settings.
    go("/recipes", { replace: true });
    signOut();
  }
  return (
    <main data-ui>
      <Band title="Settings" />
      <div className="mx-auto grid max-w-text gap-4 px-4 py-5">
        <Account onSignOut={leave} />
        <Updates keepsText={() => used.current} />
        <div className="contents" onInputCapture={use} onClickCapture={use}>
          <DinnerTime />
          <Section title="What the app learned">
            <p>See what it worked out from your choices, and change it.</p>
            <Link to="/preferences" className={buttonLook()}>
              Open what the app learned
            </Link>
          </Section>
          <JoinCodes />
          <ChangePassword />
          <DevMode />
        </div>
      </div>
    </main>
  );
}

function DevMode() {
  const { state, mode, error, again, saving, save } = useModeSetting();
  const [said, setSaid] = useState("");
  const [problem, setProblem] = useState("");
  // It may have changed on another device since the app opened. The app itself makes the first read.
  useEffect(() => {
    if (state !== "loading") void again();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const on = mode === "dev";

  async function change(next: boolean) {
    if (saving) return;
    setSaid("");
    setProblem("");
    try {
      const outcome = await save(next ? "dev" : "chef");
      if (outcome === "saved") setSaid("Saved.");
      if (outcome === "changed")
        setSaid("It was changed on another device meanwhile.");
    } catch (e) {
      setProblem(errorText(e));
    }
  }
  return (
    <Section title="Dev mode">
      <p id="dev-mode-about">
        Shows the technical tools, such as editing a recipe as text. It is only
        for you, on all your devices.
      </p>
      {state === "loading" && <Loading words="Loading your mode…" />}
      {state !== "loading" && state !== "ready" && (
        <Failed title="Your mode could not load." onRetry={() => void again()}>
          <p>{error}</p>
        </Failed>
      )}
      {state === "ready" && (
        <>
          <Checkbox
            checked={on}
            aria-describedby="dev-mode-about"
            aria-disabled={saving}
            onChange={(e) => void change(e.target.checked)}
          >
            Dev mode
          </Checkbox>
          <p role="status">
            {saving
              ? "Saving…"
              : [said, `Dev mode is ${on ? "on" : "off"}.`]
                  .filter(Boolean)
                  .join(" ")}
          </p>
          {problem && !saving && (
            <Problem>
              The change is not confirmed, so nothing changed here. {problem}{" "}
              Press “Dev mode” again.
            </Problem>
          )}
          {error && <Problem>{error}</Problem>}
        </>
      )}
      {on && (
        <ul className="flex flex-wrap gap-3">
          {TOOLS.map(([name, address]) => (
            <li key={address}>
              <Link to={address} className={buttonLook()}>
                {name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
