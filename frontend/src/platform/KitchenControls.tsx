import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "./parts/Button";
import { Chip } from "./parts/Chip";
import { More } from "./parts/More";
import { Problem } from "./parts/Section";
import { tabToken } from "./signIn";
import { usePastLimit } from "./steadyPage";
import { useKitchenSettings, type KitchenSettings } from "./useKitchenSettings";
import { useMedia } from "./useMedia";
import { useWakeLock } from "./useWakeLock";
import "./KitchenControls.css";

const fullscreenSupported = () =>
  !!document.documentElement.requestFullscreen &&
  document.fullscreenEnabled !== false;
const exitFullscreen = () => {
  if (document.fullscreenElement)
    void document.exitFullscreen().catch(() => {});
};

const SIZES = [100, 125, 150, 200] as const;
const WAKE_TEXT = {
  off: "",
  asking: "Asking to keep the screen awake…",
  held: "The screen is staying awake.",
  denied: "The screen could not be kept awake. It may sleep while you read.",
  lost: "The device let the screen sleep again. Press the button to ask once more.",
};
const SAVE_TEXT = {
  idle: "",
  saving: "Saving settings…",
  saved: "Settings saved.",
  failed: "Not saved. Your choice stays on screen.",
  conflict: "Not saved. Settings changed elsewhere. Your choice is kept.",
};

/**
 * Sets the text size of the page. In Chromium 151 a diagram, which is laid out by its own width,
 * goes blank if the size changes together with a control that hides, so the page settles first.
 */
function sizeText(size: string) {
  void document.documentElement.offsetHeight;
  document.documentElement.style.fontSize = size;
}

/**
 * The kitchen view toolbar. Fullscreen and the wake request last only while the
 * view is open. Display settings follow the signed-in reader.
 * parts/theme.css has the colors of each theme.
 */
export function KitchenControls({
  open,
  offer = true,
  onOpenChange,
  onOffered,
}: {
  open: boolean;
  /** Whether it shows its own button to open. Leave it out where a menu does that. */
  offer?: boolean;
  onOpenChange: (open: boolean) => void;
  /** The settings are in, or too late, so whatever opens it can show. */
  onOffered?: () => void;
}) {
  const display = useKitchenSettings();
  const wake = useWakeLock();
  const [fullscreen, setFullscreen] = useState(false);
  const [refused, setRefused] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const about = useRef<HTMLDivElement>(null);
  // Bumped when the view closes, so a late fullscreen grant is left again.
  const view = useRef(0);
  const { settings } = display;
  const dark = useMedia("(prefers-color-scheme: dark)");
  // The page is only ever marked light or dark.
  const theme =
    settings.theme === "device" ? (dark ? "dark" : "light") : settings.theme;
  // The saved text size moves everything, so kitchen view is offered once it is known.
  const loading = display.load === "loading";
  const late = usePastLimit(loading);
  // Once it has been offered it stays, also while the settings load again.
  const [offered, setOffered] = useState(false);
  if (!offered && (!loading || late)) setOffered(true);
  useEffect(() => {
    if (offered) onOffered?.();
  }, [offered]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.dataset.kitchen = "on";
    root.dataset.kitchenDensity = settings.density;
    root.dataset.kitchenText = String(settings.text_size);
    root.dataset.kitchenTheme = theme;
    root.dataset.kitchenMonochrome = String(settings.monochrome);
    return () => {
      delete root.dataset.kitchen;
      delete root.dataset.kitchenDensity;
      delete root.dataset.kitchenText;
      delete root.dataset.kitchenTheme;
      delete root.dataset.kitchenMonochrome;
    };
  }, [open, settings, theme]);
  // Alone, since the page must not shrink for a moment when only a color changes.
  const size = open ? settings.text_size + "%" : "";
  useLayoutEffect(() => {
    if (!size) return;
    sizeText(size);
    return () => sizeText("");
  }, [size]);

  useEffect(() => {
    const generation = view;
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      generation.current++;
      document.removeEventListener("fullscreenchange", onChange);
      exitFullscreen();
    };
  }, []);

  useEffect(() => {
    if (!fullscreen) return;
    // Runs ahead of the recipe's Escape handling, which would clear the trace.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      exitFullscreen();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [fullscreen]);

  async function enterFullscreen() {
    const mine = view.current;
    const token = tabToken();
    setRefused(false);
    try {
      await document.documentElement.requestFullscreen();
      if (mine !== view.current || token !== tabToken()) exitFullscreen();
    } catch {
      if (mine === view.current) setRefused(true);
    }
  }

  function toggleView() {
    if (open) {
      view.current++;
      wake.withdraw();
      exitFullscreen();
      setRefused(false);
    }
    onOpenChange(!open);
    toggle.current?.focus();
  }

  const ready = display.load === "ready";
  const option = <K extends keyof KitchenSettings>(
    key: K,
    value: KitchenSettings[K],
    label: string,
  ) => (
    <Chip
      key={label}
      chosen={settings[key] === value}
      disabled={!ready}
      onClick={() => display.change({ [key]: value })}
    >
      {label}
    </Chip>
  );
  /** Runs a button that goes away with what it does, so the focus moves to the words beside it. */
  const andStay = (action: () => void) => () => {
    about.current?.focus();
    action();
  };

  if (!open && !offer) return null;
  return (
    <>
      <div
        data-ui
        data-kitchen-bar
        // The timers then take less room on a phone.
        data-top-bar={open || undefined}
        className={
          "flex flex-wrap items-center gap-2 px-4 py-2 md:px-6 " +
          (open ? "sticky top-0 z-10 border-b border-line bg-page" : "")
        }
      >
        <Button
          ref={toggle}
          className={open || offered ? "" : "invisible"}
          onClick={toggleView}
        >
          {open ? "Exit kitchen view" : "Kitchen view"}
        </Button>
        {open && (
          <Button
            disabled={!fullscreenSupported()}
            onClick={() =>
              fullscreen ? exitFullscreen() : void enterFullscreen()
            }
          >
            {fullscreen ? "Exit fullscreen" : "Fullscreen"}
          </Button>
        )}
        {!open && !offered && <span role="status">Loading kitchen view…</span>}
      </div>
      {open && (
        <div
          data-ui
          className="mx-auto grid max-w-page justify-items-start gap-2 px-4 py-3 md:px-6"
        >
          {!fullscreenSupported() && (
            <p>
              This browser cannot show fullscreen. Kitchen view works in the
              page.
            </p>
          )}
          {refused && (
            <p role="status">
              Fullscreen was refused. Kitchen view stays open in the page.
            </p>
          )}
          <Chip
            chosen={wake.requested}
            disabled={!wake.supported}
            onClick={wake.requested ? wake.withdraw : wake.request}
          >
            Keep screen awake
          </Chip>
          {!wake.supported && <p>This browser cannot keep the screen awake.</p>}
          <p role="status">{WAKE_TEXT[wake.status]}</p>
          <More title="Kitchen settings">
            <Setting name="Density">
              {option("density", "comfortable", "Comfortable")}
              {option("density", "compact", "Compact")}
            </Setting>
            <Setting name="Text size">
              {SIZES.map((size) => option("text_size", size, size + "%"))}
            </Setting>
            <Setting name="Theme">
              {option("theme", "device", "Same as device")}
              {option("theme", "light", "Light")}
              {option("theme", "dark", "Dark")}
              <Chip
                chosen={settings.monochrome}
                disabled={!ready}
                onClick={() =>
                  display.change({ monochrome: !settings.monochrome })
                }
              >
                Monochrome
              </Chip>
            </Setting>
          </More>
          <div
            ref={about}
            tabIndex={-1}
            className="grid justify-items-start gap-2"
          >
            {display.load === "loading" && (
              <p role="status">Loading your settings…</p>
            )}
            {display.load === "failed" && (
              <>
                <Problem>
                  Saved settings could not load, so changes cannot be saved.
                </Problem>
                <Button onClick={andStay(() => void display.reload())}>
                  Reload settings
                </Button>
              </>
            )}
            <p role="status">{SAVE_TEXT[display.status]}</p>
            {(display.status === "failed" || display.status === "conflict") && (
              <Button onClick={andStay(display.retry)}>
                {display.status === "failed" ? "Retry save" : "Save again"}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function Setting({ name, children }: { name: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="grid gap-1">
      <p id={id} className="text-sm text-quiet">
        {name}
      </p>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}
