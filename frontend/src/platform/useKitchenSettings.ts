import { useCallback, useEffect, useRef, useState } from "react";
import { request, RequestError, SessionChangedError } from "./api";

export type KitchenSettings = {
  density: "comfortable" | "compact";
  text_size: 100 | 125 | 150 | 200;
  theme: "light" | "dark";
  monochrome: boolean;
};
type Saved = KitchenSettings & { version: number };
type Write = Saved & { operation_id: string };
export type SaveStatus = "idle" | "saving" | "saved" | "failed" | "conflict";

export const DEFAULT_SETTINGS: KitchenSettings = {
  density: "comfortable",
  text_size: 100,
  theme: "light",
  monochrome: false,
};
const PATH = "/preferences/kitchen-view";

const settingsOf = ({
  density,
  text_size,
  theme,
  monochrome,
}: KitchenSettings) => ({
  density,
  text_size,
  theme,
  monochrome,
});
const same = (a: KitchenSettings, b: KitchenSettings) =>
  JSON.stringify(settingsOf(a)) === JSON.stringify(settingsOf(b));

/**
 * The reader's saved kitchen settings. Adjustments apply at once and are written
 * one at a time, each against the version the last reply confirmed.
 */
export function useKitchenSettings(open: boolean, onUnauthorized: () => void) {
  const [settings, setSettings] = useState<KitchenSettings>(DEFAULT_SETTINGS);
  const [load, setLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [status, setStatus] = useState<SaveStatus>("idle");
  const chosen = useRef(settings);
  const saved = useRef<Saved | null>(null);
  const failed = useRef<Write | null>(null);
  const busy = useRef(false);
  // An older reply would undo a choice made after a newer one, so load once at a time.
  const loading = useRef(false);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;

  const choose = (next: KitchenSettings) => {
    chosen.current = next;
    setSettings(next);
  };

  const fail = (error: unknown) => {
    if (error instanceof SessionChangedError) return true;
    if (error instanceof RequestError && error.status === 401) {
      unauthorized.current();
      return true;
    }
    return false;
  };

  const reload = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    setLoad("loading");
    try {
      const next = await request<Saved>(PATH);
      saved.current = next;
      choose(settingsOf(next));
      setStatus("idle");
      setLoad("ready");
    } catch (error) {
      if (!fail(error)) setLoad("failed");
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => {
    if (open && !saved.current) void reload();
  }, [open, reload]);

  async function flush(retry?: Write) {
    if (busy.current || !saved.current) return;
    if (!retry && same(chosen.current, saved.current)) {
      setStatus("saved");
      return;
    }
    const write = retry ?? {
      ...chosen.current,
      version: saved.current.version,
      operation_id: crypto.randomUUID(),
    };
    busy.current = true;
    failed.current = null;
    setStatus("saving");
    try {
      saved.current = await request<Saved>(PATH, "PUT", write);
      busy.current = false;
      await flush();
    } catch (error) {
      if (fail(error)) return;
      if (error instanceof RequestError && error.status === 409) {
        // Keep the reader's choice on screen and save it against the newer version.
        try {
          saved.current = await request<Saved>(PATH);
          setStatus("conflict");
        } catch (e) {
          if (!fail(e)) {
            failed.current = write;
            setStatus("failed");
          }
        }
      } else {
        failed.current = write;
        setStatus("failed");
      }
      busy.current = false;
    }
  }

  // A write without a reply may have been saved. It is sent again under its key
  // first, so the newest choice is compared with what the server really holds.
  const send = () => void flush(failed.current ?? undefined);

  return {
    settings,
    load,
    status,
    reload,
    change(next: Partial<KitchenSettings>) {
      choose({ ...chosen.current, ...next });
      send();
    },
    /** Sends a failed write again, or saves a kept choice. */
    retry: send,
  };
}
