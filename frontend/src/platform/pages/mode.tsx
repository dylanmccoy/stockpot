import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { ModeContext, useMode, type Mode } from "../mode";
import { Band } from "../parts/Band";
import { buttonLook } from "../parts/Button";
import { Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { usePastLimit, useSteadyPage } from "../steadyPage";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { usePageTitle } from "./address";
import { useLoad } from "./useLoad";

const PATH = "/preferences/interface";
type Saved = { version: number; mode: Mode };

type Setting = {
  state: "loading" | "missing" | "failed" | "ready";
  /** The last mode that the server confirmed. */
  mode: Mode | null;
  /** Why the last read failed. */
  error: string;
  /** Reads it again. */
  again: () => Promise<void>;
  saving: boolean;
  /** Resolves to whether it was saved, or was changed elsewhere meanwhile. Rejects without an answer. */
  save: (mode: Mode) => Promise<"saved" | "changed" | null>;
};
const SettingContext = createContext<Setting | null>(null);

/** The mode as Settings shows and changes it. Anything else asks `useMode()`. */
export function useModeSetting() {
  const setting = useContext(SettingContext);
  if (!setting) throw new Error("Settings needs a ModeProvider");
  return setting;
}

/** Reads the mode once for the person who is signed in. */
export function ModeProvider({ children }: { children: ReactNode }) {
  const { state, data, error, again, set } = useLoad((read) =>
    read<Saved>(PATH),
  );
  const { read, write } = usePanelRequest();
  const [saving, setSaving] = useState(false);
  // Only the first read holds anything back.
  const [answered, setAnswered] = useState(false);
  if (state !== "loading" && !answered) setAnswered(true);
  const late = usePastLimit(!answered);
  const version = data?.version;
  const unanswered = useRef(false);

  const save = useCallback(
    async (mode: Mode) => {
      if (version === undefined) return null;
      setSaving(true);
      try {
        const saved = await write<Saved>(PATH, "PUT", { version, mode });
        if (!saved) return null;
        // The answer to a repeated save can be older than what the server has now.
        const now = unanswered.current ? await read<Saved>(PATH) : saved;
        if (!now) return null;
        unanswered.current = false;
        set(now);
        return now.mode === mode ? "saved" : "changed";
      } catch (e) {
        unanswered.current = !isFinal(e);
        if (!whyRefused(e)?.stale) throw e;
        const latest = await read<Saved>(PATH);
        if (!latest) return null;
        set(latest);
        return "changed";
      } finally {
        setSaving(false);
      }
    },
    [read, write, set, version],
  );

  const mode = data?.mode ?? null;
  const waiting = !answered && !late;
  const known = useMemo(
    () => ({ dev: mode === "dev", waiting }),
    [mode, waiting],
  );
  const setting = useMemo(
    () => ({ state, mode, error, again, saving, save }),
    [state, mode, error, again, saving, save],
  );
  return (
    <SettingContext.Provider value={setting}>
      <ModeContext.Provider value={known}>{children}</ModeContext.Provider>
    </SettingContext.Provider>
  );
}

/**
 * For a page with technical tools among its other controls. While `waiting`, show that it loads.
 * A mode later than that moves neither the control being pressed nor the one last used.
 */
export function useModeOnPage() {
  const known = useMode();
  const { state } = useModeSetting();
  const [late, setLate] = useState(false);
  if (state !== "ready" && !known.waiting && !late) setLate(true);
  useSteadyPage(late ? "a mode that came late" : null);
  return known;
}

/**
 * Around a page that only dev mode has. In chef mode it says how to turn dev mode on, and the page
 * inside is not made, so it asks the server nothing.
 */
export function DevPage({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const { state, mode } = useModeSetting();
  return state === "ready" && mode === "dev" ? (
    children
  ) : (
    <NoTool title={title} />
  );
}

function NoTool({ title }: { title: string }) {
  useDeviceTheme();
  usePageTitle(title);
  const { state, error, again } = useModeSetting();
  return (
    <main data-ui>
      <Band title={title} />
      <div className="mx-auto grid max-w-text justify-items-start gap-4 px-4 py-5">
        {state === "loading" ? (
          <Loading words="Loading this page…" />
        ) : state === "ready" ? (
          <>
            <p>
              This page is one of the technical tools, which show only in dev
              mode. Turn on “Dev mode” in Settings, then come back here.
            </p>
            <Link to="/settings" className={buttonLook({ look: "main" })}>
              Open Settings
            </Link>
          </>
        ) : (
          <Failed
            title="Your mode could not load."
            onRetry={() => void again()}
          >
            <p>
              This page shows only in dev mode, and the app could not find out
              whether it is on. {error}
            </p>
          </Failed>
        )}
      </div>
    </main>
  );
}
