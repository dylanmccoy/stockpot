import { useEffect, useState } from "react";
import { usePanelRequest } from "../usePanelRequest";

/** Whether the cook turned dev mode on. Until that is known, and if it cannot be read, no. */
export function useDevMode() {
  const { read } = usePanelRequest();
  const [dev, setDev] = useState(false);
  useEffect(() => {
    read<{ mode: string }>("/preferences/interface").then(
      (saved) => saved && setDev(saved.mode === "dev"),
      () => undefined,
    );
  }, [read]);
  return dev;
}
