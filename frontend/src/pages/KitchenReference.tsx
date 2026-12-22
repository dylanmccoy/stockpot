import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import styles from "./KitchenReference.module.css";

type ScreenLock = EventTarget & { release: () => Promise<void> };
type LockNavigator = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<ScreenLock> };
};

export function KitchenReference({
  title,
  children,
}: {
  title: string;
  children: (monochrome: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [density, setDensity] = useState<"comfortable" | "compact">(
    "comfortable",
  );
  const [size, setSize] = useState("normal");
  const [mono, setMono] = useState(false);
  const [awake, setAwake] = useState(false);
  const [lockStatus, setLockStatus] = useState("");
  const [fullscreenStatus, setFullscreenStatus] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const launch = useRef<HTMLButtonElement>(null);
  const exitButton = useRef<HTMLButtonElement>(null);
  const native = useRef(false);
  const active = useRef(false);

  function close() {
    active.current = false;
    if (document.fullscreenElement === panel.current) {
      void document.exitFullscreen?.().catch(() => {});
    }
    native.current = false;
    setOpen(false);
    setAwake(false);
    setLockStatus("");
    setFullscreenStatus("");
    requestAnimationFrame(() => launch.current?.focus());
  }

  function start() {
    active.current = true;
    setTheme(
      document.documentElement.dataset.theme === "dark" ? "dark" : "light",
    );
    flushSync(() => setOpen(true));
    exitButton.current?.focus();
    if (!panel.current?.requestFullscreen) {
      setFullscreenStatus(
        "Fullscreen is unavailable. Kitchen view is still open.",
      );
      return;
    }
    try {
      void panel.current.requestFullscreen().catch(() => {
        if (active.current)
          setFullscreenStatus(
            "Fullscreen was denied. Kitchen view is still open.",
          );
      });
    } catch {
      setFullscreenStatus("Fullscreen was denied. Kitchen view is still open.");
    }
  }

  useEffect(() => {
    if (!open) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const siblings = Array.from(document.body.children).filter(
      (element) => element !== panel.current && !element.hasAttribute("inert"),
    );
    siblings.forEach((element) => element.setAttribute("inert", ""));
    const onFullscreen = () => {
      if (document.fullscreenElement === panel.current) native.current = true;
      else if (native.current) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
      if (event.key !== "Tab" || !panel.current) return;
      const elements = [
        ...panel.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), input:not([disabled]), a[href], summary, [tabindex="0"]',
        ),
      ].filter((element) => element.getClientRects().length > 0);
      event.preventDefault();
      if (!elements.length) return;
      const index = elements.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey
        ? elements[index <= 0 ? elements.length - 1 : index - 1]
        : elements[index < 0 || index === elements.length - 1 ? 0 : index + 1];
      next.focus();
    };
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      siblings.forEach((element) => element.removeAttribute("inert"));
      document.removeEventListener("fullscreenchange", onFullscreen);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !awake) return;
    let disposed = false;
    let pending = false;
    let lock: ScreenLock | undefined;
    const release = () => {
      const previous = lock;
      lock = undefined;
      if (previous) void previous.release().catch(() => {});
    };
    const acquire = async () => {
      if (disposed || pending || lock || document.visibilityState !== "visible")
        return;
      const api = (navigator as LockNavigator).wakeLock;
      if (!api) {
        setLockStatus("Screen wake lock is unavailable on this device.");
        return;
      }
      pending = true;
      try {
        const result = await api.request("screen");
        if (disposed || document.visibilityState !== "visible") {
          await result.release();
        } else {
          lock = result;
          setLockStatus("Screen will stay awake while this view is visible.");
          result.addEventListener(
            "release",
            () => {
              if (lock === result) {
                lock = undefined;
                if (!disposed) setLockStatus("Screen wake lock was released.");
              }
            },
            { once: true },
          );
        }
      } catch {
        if (!disposed) setLockStatus("Screen wake lock was denied.");
      } finally {
        pending = false;
      }
    };
    const visibility = () => {
      if (document.visibilityState === "visible") void acquire();
      else {
        release();
        setLockStatus("Screen wake lock will resume when visible.");
      }
    };
    document.addEventListener("visibilitychange", visibility);
    void acquire();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", visibility);
      release();
    };
  }, [open, awake]);

  return (
    <>
      <button ref={launch} type="button" onClick={start}>
        Kitchen reference
      </button>
      {createPortal(
        <div
          ref={panel}
          hidden={!open}
          className={styles.panel}
          role="dialog"
          aria-modal="true"
          aria-labelledby="kitchen-title"
          data-theme={theme}
          data-density={density}
          data-size={size}
          data-mono={mono ? "true" : undefined}
        >
          {open && (
            <>
              <header className={styles.header}>
                <h1 id="kitchen-title">{title}</h1>
                <button ref={exitButton} type="button" onClick={close}>
                  Exit kitchen reference
                </button>
                <div className={styles.controls}>
                  <label>
                    Density{" "}
                    <select
                      value={density}
                      onChange={(e) =>
                        setDensity(e.target.value as typeof density)
                      }
                    >
                      <option value="comfortable">Comfortable</option>
                      <option value="compact">Compact</option>
                    </select>
                  </label>
                  <label>
                    Text size{" "}
                    <select
                      value={size}
                      onChange={(e) => setSize(e.target.value)}
                    >
                      <option value="normal">Normal</option>
                      <option value="large">Large</option>
                      <option value="extra">Extra large</option>
                    </select>
                  </label>
                  <label>
                    Appearance{" "}
                    <select
                      value={theme}
                      onChange={(e) => setTheme(e.target.value as typeof theme)}
                    >
                      <option value="light">Light</option>
                      <option value="dark">Dark</option>
                    </select>
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={mono}
                      onChange={(e) => setMono(e.target.checked)}
                    />{" "}
                    Monochrome
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={awake}
                      onChange={(e) => {
                        setAwake(e.target.checked);
                        setLockStatus("");
                      }}
                    />{" "}
                    Keep screen awake
                  </label>
                </div>
                {fullscreenStatus && <p role="status">{fullscreenStatus}</p>}
                {awake && lockStatus && <p role="status">{lockStatus}</p>}
              </header>
              <div className={styles.content}>{children(mono)}</div>
            </>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}
