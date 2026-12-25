/** A pasted link that the server has not taken yet. Only this tab knows its whole address. */
export type Paste = {
  /** The key of the request. The same one goes with every try, so one import results. */
  id: string;
  url: string;
  state: "sending" | "unanswered" | "refused" | "gone";
  /** Why the server refused it. */
  reason?: string;
};

export const without = (id: string) => (pastes: Paste[]) =>
  pastes.filter((paste) => paste.id !== id);
