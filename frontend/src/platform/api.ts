import type { components } from "./apiSchema";
import type { Amount, Interpretation } from "./IngredientReview";
import { followSoon, outOfDate, rememberSignIn, tabToken } from "./signIn";

type Schemas = components["schemas"];
/** What a route takes, by the name of its model on the server. Without the key, which `write` adds. */
export type Body<Name extends keyof Schemas> = Omit<
  Schemas[Name],
  "operation_id"
>;
/** What a route replies, by the name of its model on the server. */
export type Reply<Name extends keyof Schemas> = Schemas[Name];

export type Group = { id: string | null; title: string };
export type Line = {
  id: string | null;
  text: string;
  group?: string | null;
  unresolved?: boolean;
  optional?: boolean;
  interpretation?: Interpretation | null;
};
export type EngineeringInput = {
  source: "ingredient" | "output";
  source_id: string;
  quantity?: string;
  remainder?: boolean;
  scale_mode?: "proportional" | "fixed" | "custom";
  custom_factor?: string;
  reference?: string;
  fraction?: string;
};
export type EngineeringAction = {
  id: string;
  step_id: string;
  label: string;
  prerequisites: string[];
  inputs: EngineeringInput[];
  outputs: Array<{
    id: string;
    label: string;
    quantity?: string;
    unit?: string;
    reference?: string;
  }>;
  equipment?: string;
  temperature?: string;
  active_minutes?: string;
  passive_minutes?: string;
  cue?: string;
  optional?: boolean;
};
export type Engineering = {
  complete: boolean;
  totals: Array<{ ingredient_id: string; quantity: string; unit: string }>;
  actions: EngineeringAction[];
};
export type Measure = { amount: string; unit: string };
export type RecipeOutput = {
  id: string;
  label: string;
  food_id?: string;
  yield?: Measure;
};
/** A use without `recipe_id` came from an import and needs relinking. */
export type ComponentUse = Measure & {
  id: string;
  label: string;
  recipe_id?: string;
  revision_id?: string;
  output_id?: string;
  action_id?: string;
};
export type Document = {
  engineering?: Engineering | null;
  outputs?: RecipeOutput[];
  components?: ComponentUse[];
  version: 1;
  title: string;
  /** How many people it serves, 1 to 1,000. Null when nobody gave it. */
  servings?: number | null;
  /** From start to finish, 1 to 10,080 minutes. Null when nobody gave it. */
  total_minutes?: number | null;
  convention?: "us_customary" | "metric" | "uk" | null;
  ingredient_groups?: Group[];
  ingredients: Line[];
  instruction_groups?: Group[];
  steps: Line[];
};

export type NumberChange = {
  kind: string;
  field?: string;
  before?: unknown;
  after?: unknown;
};

type ShownRecipe = Reply<"ShownRecipe">;
/** A recipe as every route replies it, with the types that the schema leaves open. */
export type Recipe = Omit<
  ShownRecipe,
  "document" | "last_note" | "last_rating" | "scale" | "step_details" | "tags"
> & {
  document: Document;
  /** Only `GET /recipes/{id}` returns these too. The reply to a save lacks them. */
  step_details?: StepDetails[];
} & Partial<Pick<ShownRecipe, "last_note" | "last_rating" | "scale" | "tags">>;

/** A place in a step's text. Cut it with `sliceCodePoints`. */
type Place = { start: number; end: number };
/** What a step says and takes. Amounts are already scaled, and a timer counts `min_seconds`. */
export type StepDetails = {
  step_id: string;
  times: Array<Place & { min_seconds: number; max_seconds: number }>;
  written_amounts: Array<
    Place &
      (
        | { as_written: false; ingredient_id: string; amount: Amount }
        /** Never scales: it belongs to no known ingredient, or it may be for one piece. */
        | { as_written: true; ingredient_id: null; amount: null }
      )
  >;
  /** `amount` is null when nobody can tell how much this step takes. */
  ingredients: Array<{ ingredient_id: string; amount: Amount | null }>;
};

/** A recipe as `GET /recipes` lists it. */
export type RecipeSummary = {
  id: string;
  revision_id: string;
  number: number;
  title: string;
  outputs: RecipeOutput[];
  archived: boolean;
  source_revision_id: string | null;
  family_id: string;
  family_title: string;
};

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

/**
 * No answer of the app came back. It broke off, or it is no JSON, and then something in between
 * sent it, such as the proxy while the app is away. The app itself tells even a fault in JSON.
 * It is a `TypeError`, as a request without any reply is, so every screen treats both alike.
 */
export class NoReplyError extends TypeError {
  constructor() {
    super("The server gave no answer.");
  }
}

/** By name, because a reply that a test makes can throw the errors of another realm. */
async function answered<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (e) {
    const { name } = e as Error;
    throw name === "SyntaxError" || name === "TypeError"
      ? new NoReplyError()
      : e;
  }
}

/** The sign-in changed while a call was in flight, so its outcome belongs to nobody on screen. */
export class SessionChangedError extends Error {
  constructor() {
    super("Your sign-in changed. Try again.");
  }
}

/** How often, and how long, a write is sent again to an app that is still starting after an update. */
const AGAIN_MS = 1000;
const STARTS_MS = 3 * 60_000;

/** The app takes no write yet, because an update of it can still be undone. It saved nothing. */
const isStarting = (response: Response, data: unknown) =>
  response.status === 503 &&
  (data as { detail?: { starting?: unknown } } | null)?.detail?.starting ===
    true;

/**
 * Call the API as the current session. If another tab changed it, this sends nothing. If
 * that happens, or the session changes, before the response is read, this throws `SessionChangedError` in place of any result or failure, so
 * a late 401 cannot sign out the next person. A reply that is not from the app throws `NoReplyError`.
 * While the app is still starting after an update, the same request goes out again until it is taken.
 */
export async function sessionFetch(
  path: string,
  init: Omit<RequestInit, "headers"> & {
    headers?: Record<string, string>;
  } = {},
  read = (response: Response) => response.json(),
) {
  const token = tabToken();
  const isCurrent = rememberSignIn();
  const requireSameSession = () => {
    if (outOfDate()) followSoon();
    else if (isCurrent()) return;
    throw new SessionChangedError();
  };
  requireSameSession();
  const since = Date.now();
  try {
    for (;;) {
      const response = await fetch("/api" + path, {
        ...init,
        headers: {
          ...init.headers,
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
      });
      const data = await answered(read(response));
      requireSameSession();
      if (!isStarting(response, data) || Date.now() - since > STARTS_MS)
        return { response, data };
      await new Promise((again) => setTimeout(again, AGAIN_MS));
      requireSameSession();
    }
  } catch (e) {
    requireSameSession();
    throw e;
  }
}

/** Ends a sign-in that this tab has already dropped. Says whether the server confirmed it. */
export async function revokeSignIn(token: string) {
  try {
    const { ok } = await fetch("/api/logout", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      keepalive: true, // Also when the page closes at once.
    });
    return ok;
  } catch {
    return false;
  }
}

export async function request<T>(
  path: string,
  method = "GET",
  body?: unknown,
  code?: string,
  signal?: AbortSignal,
): Promise<T> {
  const { response, data } = await sessionFetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(code ? { "X-Registration-Code": code } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw refusal(response, data);
  return data as T;
}

/** Whether someone can start a household of their own. Without an answer, no. */
export const registrationIsOpen = () =>
  request<{ registration_open: boolean }>("/health").then(
    (health) => health.registration_open,
    () => false,
  );

/** A stored image. `<img src>` cannot send the session token. */
export async function requestImage(path: string): Promise<Blob> {
  const { response, data } = await sessionFetch(path, {}, (response) =>
    response.ok ? response.blob() : response.json(),
  );
  if (!response.ok) throw refusal(response, data);
  return data as Blob;
}

/** The file a route answers with, byte for byte. `request` can only read JSON. */
export async function requestFile(path: string, body: object): Promise<Blob> {
  const { response, data } = await sessionFetch(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    (response) => (response.ok ? response.blob() : response.json()),
  );
  if (!response.ok) throw refusal(response, data);
  return data as Blob;
}

/** Sends a file's own bytes and reads the JSON reply. */
export async function requestUpload<T>(
  path: string,
  body: ArrayBuffer,
  headers: Record<string, string> = {},
  method = "POST",
): Promise<T> {
  const { response, data } = await sessionFetch(path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
  if (!response.ok) throw refusal(response, data);
  return data as T;
}

export function refusal(response: Response, data: { detail?: unknown }) {
  const detail = data.detail as { message?: unknown } | undefined;
  const message = detail?.message;
  return new RequestError(
    typeof message === "string" ? message : "Request failed",
    response.status,
    detail,
  );
}

/** A header holds Latin characters only, so an address such as https://example.com/寿司 is sent encoded. */
export function originHeader(origin: string): Record<string, string> {
  if (!origin.trim()) return {};
  try {
    return { "X-Source-Origin": new URL(origin.trim()).href };
  } catch {
    throw new Error(
      "Enter the full web address, such as https://example.com/recipe.",
    );
  }
}

/** The latest background job of a record, in the shape every reply shares. */
export type Job = {
  job_id: string;
  state:
    | "queued"
    | "sending"
    | "submitted"
    | "uncertain"
    | "needs_attention"
    | "complete"
    | "failed"
    | "cancelled"
    | "superseded";
  /** False while it moves on by itself, so the screen should ask again. */
  done: boolean;
  cancelling: boolean;
  problem: string | null;
  reason: string | null;
};
