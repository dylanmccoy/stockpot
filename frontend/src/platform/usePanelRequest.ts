import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  NoReplyError,
  request,
  requestFile,
  requestImage,
  requestUpload,
  RequestError,
} from "./api";
import { OpeningContext, pressOver } from "./steadyPage";
import type {
  Checked,
  Guidance,
  RecordedParts,
  TaskProgress,
  Timer,
  TimerStatus,
} from "./cookSessionApi";
import { tabToken } from "./signIn";

/** Ends the session in this tab. `App` provides it. */
export const SignOutContext = createContext<() => void>(() => undefined);
/** Told of a save that was confirmed after its panel closed. What is on screen may be older. */
export const LateSaveContext = createContext<() => void>(() => undefined);
/** Told of each save by its path, for what stays around the pages, such as the number in the menu. */
export const WroteContext = createContext<(path: string) => void>(
  () => undefined,
);

/** What the browsers say of a request without a reply, each in words of its own. */
const NO_REPLY =
  /^(?:failed to fetch|load failed|network ?error|the network connection was lost|the internet connection appears to be offline)/i;
/** Why something failed, for the screen. */
export const errorText = (e: unknown) =>
  e instanceof NoReplyError ||
  (e instanceof TypeError && NO_REPLY.test(e.message))
    ? navigator.onLine
      ? "The server gave no answer."
      : "There is no connection."
    : e instanceof Error
      ? e.message
      : "Request failed";

/** The server settled the request, so sending it again is a new one. */
export const isFinal = (e: unknown) =>
  e instanceof RequestError &&
  e.status >= 400 &&
  e.status < 500 &&
  ![401, 408, 429].includes(e.status);

/** The edit started from something no longer current. `stale.py` on the server lists them. */
export const STALE_CODES = [
  "challenge_changed",
  "cook_session_changed",
  "cooking_plan_changed",
  "doubts_changed",
  "engineering_conversion_changed",
  "evidence_changed",
  "grocery_list_changed",
  "household_settings_changed",
  "import_changed",
  "import_link_changed",
  "import_task_changed",
  "interface_preferences_changed",
  "kitchen_settings_changed",
  "layout_changed",
  "learning_evidence_changed",
  "linked_recipe_changed",
  "meal_changed",
  "package_size_changed",
  "picture_changed",
  "planned_meal_changed",
  "preview_changed",
  "proposal_changed",
  "recipe_changed",
  "recognition_changed",
  "response_changed",
  "shopping_item_changed",
  "stock_changed",
  "tag_changed",
  "training_consent_changed",
  "transcript_changed",
  "update_changed",
  "view_preferences_changed",
] as const;

/** Every other cause. `refusals.py` on the server lists them. */
export const OTHER_CODES = [
  "already_bought",
  "already_closed",
  "already_exists",
  "answer_needed",
  "busy",
  "diagram_does_not_fit",
  "holds_credential",
  "imported_before",
  "invalid_credentials",
  "invalid_join_code",
  "key_reused",
  "no_recipe",
  "other_unit",
  "purchase_protected",
  "recipe_archived",
  "review_required",
  "somebody_cooks",
  "tag_gone",
  "tag_name_taken",
  "too_many_tags",
  "undo_refused",
  "update_not_set_up",
  "update_running",
  "wrong_password",
  "wrong_state",
  "sign_in_required",
  "not_allowed",
  "not_found",
  "method_not_allowed",
  "blocked",
  "removed",
  "too_large",
  "unsupported_type",
  "invalid_request",
  "unavailable",
  "server_error",
  "request_failed",
] as const;

export type Refusal = {
  /** Why, in a fixed form. Check this and never `message`, which can be reworded. */
  code: (typeof STALE_CODES)[number] | (typeof OTHER_CODES)[number];
  message: string;
  /** Something changed since the edit started. Only then offer to compare or reload. */
  stale: boolean;
  /** An update is not confirmed yet. `sessionFetch` sends the request again by itself. */
  starting?: boolean;
  /** What the server has now. */
  version?: number;
  current_revision?: string;
  /** The version that last changed a check, and what else a cook session has now. */
  checks_version?: number;
  paused_at?: string | null;
  timers?: Timer[];
  schedule_version?: number | null;
  guidance?: Guidance;
  task_progress?: TaskProgress[];
  /** What a timer has come to, when that rules out the action. */
  status?: TimerStatus;
  /** How a closed food proposal, cook session or join code ended. */
  state?:
    | "approved"
    | "cancelled"
    | "superseded"
    | "abandoned"
    | "completed"
    | "used"
    | "expired";
  applied_revision?: string | null;
  /** The dish of a meal that cannot be worked out. */
  dish_id?: string;
  /** The linked uses that need review, each by its path. */
  paths?: string[][];
  /** Every checked line a cook session has now, and which of its parts are recorded. */
  checks?: Checked[];
  cook_records?: RecordedParts[];
  /** The copy that goes on, of a cook that somebody took back already. */
  cook_session_id?: string;
  /** The food that cannot take what was kept, or the name that is taken already. */
  food_id?: string;
  name?: string;
  /** The tag that has this name already. */
  other?: { id: string; name: string; version: number };
  /** The food proposal that is already open. */
  proposal_id?: string;
  /** Earlier imports of the same source. */
  matches?: Array<{
    id: string;
    title?: string;
    state: "review" | "approved" | "rejected";
  }>;
  matches_truncated?: boolean;
  /** What to look at in a line before its food is saved. */
  conflict?: { visible: string; structured: string[] } | null;
  unsure?: boolean;
  unread_amount?: string | null;
  /** What a suggested diagram still lacks, as `blockers` of the draft say it. */
  blockers?: string[];
  /** Who an update of the app would interrupt, and what stands for exactly these cooks. */
  cooks?: Array<{ started_by: string; dish_titles: string[] }>;
  others_cook?: boolean;
  cooks_digest?: string;
  /** Recipe text that could not be read. */
  errors?: Array<{ path: string; message: string; hint: string }>;
  /** Fields that failed validation, and whether there are more than these. */
  fields?: unknown[];
  fields_truncated?: boolean;
};

/** Why the server refused a request, or null when it gave no answer. */
export function whyRefused(e: unknown): Refusal | null {
  if (!(e instanceof RequestError)) return null;
  const detail = e.detail as Partial<Refusal> | undefined;
  const code = detail?.code ?? "request_failed";
  const stale = (STALE_CODES as readonly string[]).includes(code);
  return { ...detail, code, message: e.message, stale };
}

/**
 * Requests for one open panel.
 *
 * - `read`, `picture`, `download`, `upload` and `write` return null when the panel closed or the sign-in changed
 *   before the reply. A 401 for the panel on screen signs out. A reply waits for a tap to finish.
 * - `write` sends an idempotency key. An identical retry repeats the key until the
 *   server settles it. A body with its own `operation_id` keeps that one. `onSaved`
 *   runs once the save is acknowledged, even if the panel has closed since. Use it
 *   to drop the draft this tab kept or to tell the parent, not to change what is on screen.
 *   `upload` has it too, but not once somebody else signed in.
 * - `run` does one action at a time and ignores others meanwhile. It shows what the
 *   action throws, and signs out on a 401 from an upload that cannot use `write`.
 *   Call the hook again for an action that may overlap.
 *
 * What to do about a refusal is the panel's business: catch it inside the action, read the
 * cause with `whyRefused` and rethrow.
 */
export function usePanelRequest() {
  const signOut = useContext(SignOutContext);
  const latestSignOut = useRef(signOut);
  latestSignOut.current = signOut;
  const late = useRef(() => {});
  late.current = useContext(LateSaveContext);
  const wrote = useContext(WroteContext);
  /** Who opened this panel. It never sends anything as someone else. */
  const owner = useRef(tabToken()).current;
  const begin = useContext(OpeningContext);
  const mounted = useRef(false);
  const running = useRef(false);
  const keys = useRef(new Map<string, string>());
  const ended = useRef<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Before paint, so a late 401 cannot sign out whatever replaced this panel.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** One 401 signs out once, though `run` sees it again after `read` or `write`. */
  const signOutOn401 = useCallback((e: unknown) => {
    if (!(e instanceof RequestError) || e.status !== 401) return;
    if (ended.current === e) return;
    ended.current = e;
    latestSignOut.current();
  }, []);

  const guarded = useCallback(
    async <T>(send: () => Promise<T>): Promise<T | null> => {
      // A panel can still be reading a file when the person changes.
      if (owner !== tabToken()) return null;
      const current = () => mounted.current && owner === tabToken();
      try {
        const result = await send();
        if (pressOver()) await pressOver();
        return current() ? result : null;
      } catch (e) {
        if (pressOver()) await pressOver();
        if (!current()) return null;
        signOutOn401(e);
        throw e;
      }
    },
    [owner, signOutOn401],
  );

  /** A body asks the server for a preview. Nothing is saved either way. `usePoll` gives a signal. */
  const read = useCallback(
    async <T>(path: string, body?: object, signal?: AbortSignal) => {
      const answered = begin();
      try {
        return await guarded(() =>
          body
            ? request<T>(path, "POST", body)
            : signal
              ? request<T>(path, "GET", undefined, undefined, signal)
              : request<T>(path),
        );
      } finally {
        answered();
      }
    },
    [guarded, begin],
  );

  /** The bytes of a stored picture. */
  const picture = useCallback(
    (path: string) => guarded(() => requestImage(path)),
    [guarded],
  );

  /** A file the server builds from the body. It adds no key, so a body that saves something brings one. */
  const download = useCallback(
    (path: string, body: object) => guarded(() => requestFile(path, body)),
    [guarded],
  );

  /** The bytes of a file. If that saves anything, the caller keeps the key in its header. */
  const upload = useCallback(
    <T>(
      path: string,
      bytes: ArrayBuffer,
      headers?: Record<string, string>,
      onSaved?: (result: T) => void,
      method?: "POST" | "PUT",
    ) =>
      guarded(async () => {
        const result = await requestUpload<T>(path, bytes, headers, method);
        if (owner === tabToken()) onSaved?.(result);
        return result;
      }),
    [guarded, owner],
  );

  const write = useCallback(
    async <T>(
      path: string,
      method: string,
      body: object,
      onSaved?: (result: T) => void,
    ) => {
      let saved = false;
      const reply = await guarded(async () => {
        const signature = JSON.stringify([path, method, body]);
        const key = keys.current.get(signature) ?? crypto.randomUUID();
        keys.current.set(signature, key);
        try {
          const result = await request<T>(path, method, {
            operation_id: key,
            ...body,
          });
          keys.current.delete(signature);
          onSaved?.(result);
          saved = true;
          wrote(path);
          return result;
        } catch (e) {
          if (isFinal(e)) keys.current.delete(signature);
          throw e;
        }
      });
      if (saved && !mounted.current && owner === tabToken()) late.current();
      return reply;
    },
    [guarded, owner, wrote],
  );

  const run = useCallback(
    async (action: () => Promise<void>) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      setError("");
      try {
        await action();
      } catch (e) {
        if (mounted.current && owner === tabToken()) {
          setError(errorText(e));
          signOutOn401(e);
        }
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [owner, signOutOn401],
  );

  return { read, picture, download, upload, write, run, busy, error, setError };
}
