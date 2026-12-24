import { createContext, useContext } from "react";

/** How the screens look for this person. It is no permission: the server answers the same in both. */
export type Mode = "chef" | "dev";

type Known = {
  /** Show the technical tools. False too while the mode is not known. */
  dev: boolean;
  /** The mode is still on its way, for `OPENING_LIMIT_MS` at most. Hold back what it would move. */
  waiting: boolean;
};

/** `ModeProvider` in `pages/mode.tsx` gives it. A panel without one is in chef mode. */
export const ModeContext = createContext<Known>({ dev: false, waiting: false });

/** Whether to show the technical tools. Any panel can ask. */
export const useMode = () => useContext(ModeContext);
