import { useEffect, useState, type ChangeEvent } from "react";
import type { Recipe } from "./api";
import type { Conversion } from "./ConversionReview";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import "./PromptExchangePanel.css";

/** The server's own size limit reports no path, so a larger paste is refused here. */
const MAX_BYTES = 256_000;
const REMOVED: Record<string, string> = {
  email: "email address",
  phone: "phone number",
  secret_assignment: "password or key",
  bearer_token: "access token",
  credential_url: "password in a link",
  secret_query: "key in a link",
  private_key: "private key",
};

type Format = "yaml" | "json";
type Preview = {
  base_revision: string;
  redacted_prompt: string;
  preview_digest: string;
  prompt_version: string;
  redactions: Array<{ path: string; categories: string[]; count: number }>;
};
type Exchange = {
  id: string;
  purpose: "engineering" | null;
  base_revision: string;
  stale: boolean;
  state: string;
  draft_response: string | null;
  draft_format: Format | null;
  response_digest: string | null;
  engineering_conversion_id: string | null;
  prompt_sha256: string;
  created_at: string;
};
type Checked = {
  valid: boolean;
  errors: Array<{ path: string; message: string; hint?: string }>;
  restored?: string[];
  summary?: { unlinked_components?: Array<{ id: string; label: string }> };
  exchange: Exchange;
};

/** "steps[0].text" reads as "Step 1". */
function place(path: string) {
  const line = path.match(/^(steps|ingredients)\[(\d+)\]/);
  if (line)
    return (
      (line[1] === "steps" ? "Step " : "Ingredient ") + (Number(line[2]) + 1)
    );
  if (path === "instructions") return "Your instructions";
  return path === "title" ? "Title" : path;
}

/** An exchange as its recipe lists it. */
type ExchangeSummary = Pick<
  Exchange,
  "id" | "purpose" | "state" | "engineering_conversion_id"
>;

const unfinished = (item: ExchangeSummary) =>
  item.purpose === "engineering" &&
  !item.engineering_conversion_id &&
  (item.state === "exported" || item.state === "validated");

export function RelinkWarnings({
  uses,
}: {
  uses?: Array<{ id: string; label: string }>;
}) {
  if (!uses?.length) return null;
  return (
    <section aria-label="Links to repair">
      <h4>Warning: links to repair</h4>
      <ul>
        {uses.map((use) => (
          <li key={use.id}>{use.label} needs relinking.</li>
        ))}
      </ul>
    </section>
  );
}

/** Carry a prompt to an outside tool by hand and bring its answer back. Nothing is sent for you. */
export function PromptExchangePanel({
  recipe,
  onOpened,
}: {
  recipe: Recipe;
  onOpened: (review: Conversion) => void;
}) {
  const {
    read,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  const token = sessionStorage.getItem("platform-token");
  const scope = "exchange:" + recipe.id;
  const cached = <T,>(name: string) => {
    const found = readPrivateDraft<T>(scope, name, token);
    return found?.revision === name ? found.value : null;
  };
  const [instructions, setInstructions] = useState(
    () => cached<string>("instructions") ?? "",
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [readThrough, setReadThrough] = useState(false);
  const [released, setReleased] = useState<string | null>(null);
  const [manualCopy, setManualCopy] = useState(false);
  const [exchange, setExchange] = useState<Exchange | null>(null);
  const [response, setResponse] = useState(
    () =>
      cached<{ text: string; format: Format }>("response") ?? {
        text: "",
        format: "yaml" as Format,
      },
  );
  const [checked, setChecked] = useState<Checked | null>(null);
  const [status, setStatus] = useState("");

  const run = (action: () => Promise<void>) =>
    runOnce(async () => {
      setStatus("");
      try {
        await action();
      } catch (e) {
        // The recipe moved on: reload so the exchange is shown as stale with its response kept.
        if (whyRefused(e)?.code === "recipe_changed") {
          setError(errorText(e));
          await load().catch(() => undefined);
        }
        throw e;
      }
    });

  async function load() {
    const saved = await read<{ prompt_exchanges: ExchangeSummary[] }>(
      `/recipes/${recipe.id}/prompt-exchanges`,
    );
    if (!saved) return;
    const listed = saved.prompt_exchanges.find(unfinished);
    const found = listed
      ? await read<Exchange>("/prompt-exchanges/" + listed.id)
      : null;
    if (listed && !found) return;
    setExchange(found);
    if (found?.draft_response) {
      // Text typed here and not yet checked wins over the saved answer.
      setResponse((current) =>
        current.text
          ? current
          : {
              text: found.draft_response!,
              format: found.draft_format ?? "yaml",
            },
      );
    }
  }

  useEffect(() => {
    void run(load);
    // Load once per recipe. The helpers only close over refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.id]);

  useEffect(() => {
    if (instructions)
      writePrivateDraft(scope, "instructions", token, instructions);
    else removePrivateDraft(scope, "instructions");
  }, [instructions, scope, token]);

  useEffect(() => {
    if (response.text) writePrivateDraft(scope, "response", token, response);
    else removePrivateDraft(scope, "response");
  }, [response, scope, token]);

  function forgetPreview() {
    setPreview(null);
    setReadThrough(false);
    setReleased(null);
    setManualCopy(false);
  }

  async function show() {
    forgetPreview();
    const next = await read<Preview>(
      `/recipes/${recipe.id}/prompt-exchanges/preview`,
      { purpose: "engineering", instructions },
    );
    if (next) setPreview(next);
  }

  async function release() {
    const next = await write<Exchange & { redacted_prompt: string }>(
      `/recipes/${recipe.id}/prompt-exchanges`,
      "POST",
      {
        purpose: "engineering",
        instructions,
        base_revision: preview!.base_revision,
        preview_digest: preview!.preview_digest,
      },
    );
    if (!next) return;
    setReleased(next.redacted_prompt);
    setExchange(next);
    setChecked(null);
    setStatus("Prompt exported. Copy or download it.");
  }

  /** Called straight from the click, which keeps the browser's clipboard permission. */
  function copy() {
    setStatus("");
    setError("");
    const refused = () => {
      setManualCopy(true);
      setError(
        "The browser refused the clipboard. Copy the text below by hand.",
      );
    };
    try {
      void navigator.clipboard
        .writeText(released!)
        .then(() => setStatus("Prompt copied."), refused);
    } catch {
      refused();
    }
  }

  function download() {
    const url = URL.createObjectURL(
      new Blob([released!], { type: "text/plain" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "stockpot-prompt.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");
    if (file.size > MAX_BYTES)
      return setError("That file is larger than 256,000 bytes.");
    const text = await file.text();
    setResponse({
      text,
      format: /\.json$/i.test(file.name) ? "json" : "yaml",
    });
    setChecked(null);
  }

  async function check() {
    if (new TextEncoder().encode(response.text).length > MAX_BYTES) {
      setError(
        "The response is larger than 256,000 bytes. Shorten it before checking.",
      );
      return;
    }
    // This route takes no key. Checking the same answer twice saves the same result.
    const result = await write<Checked>(
      `/prompt-exchanges/${exchange!.id}/validate`,
      "POST",
      {
        operation_id: undefined,
        format: response.format,
        response: response.text,
        prompt_sha256: exchange!.prompt_sha256,
      },
    );
    if (!result) return;
    setChecked(result);
    setExchange(result.exchange);
  }

  async function openReview() {
    const review = await write<Conversion>(
      `/recipes/${recipe.id}/engineering-conversions`,
      "POST",
      {
        base_revision: exchange!.base_revision,
        exchange_id: exchange!.id,
        response_digest: exchange!.response_digest,
        passages: [],
      },
    );
    if (!review) return;
    removePrivateDraft(scope, "response");
    removePrivateDraft(scope, "instructions");
    onOpened(review);
  }

  const answered =
    !!exchange &&
    exchange.draft_response === response.text &&
    exchange.draft_format === response.format;
  const whyNot = !exchange
    ? ""
    : exchange.stale
      ? "The recipe changed after this prompt was exported. Your response is kept. Export a new prompt to use it."
      : exchange.state !== "validated" || !answered
        ? "Check this response before opening a draft from it."
        : "";

  return (
    <section aria-label="Prompt exchange" className="prompt-exchange">
      <h3>Use an outside tool by hand</h3>
      <p>
        Destination: manual. You copy the prompt into a tool you choose and
        paste its answer back. Stockpot sends nothing.
      </p>
      <p>
        Expected answer: an Interchange v1 recipe in YAML or JSON with an
        engineering graph.
      </p>
      <p>
        An exported prompt keeps this recipe from being permanently removed.
      </p>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      <fieldset disabled={busy} className="session">
        <label>
          Instructions for the tool (optional)
          <textarea
            maxLength={2000}
            value={instructions}
            onChange={(e) => {
              setInstructions(e.target.value);
              forgetPreview();
            }}
          />
        </label>
        <button type="button" onClick={() => void run(show)}>
          Preview prompt
        </button>
        {preview && (
          <div role="group" aria-label="Prompt preview">
            <h4>Removed before export</h4>
            {preview.redactions.length ? (
              <ul>
                {preview.redactions.map((item) => (
                  <li key={item.path}>
                    {place(item.path)}:{" "}
                    {item.categories
                      .map((name) => REMOVED[name] ?? name)
                      .join(", ")}{" "}
                    ({item.count})
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                Nothing matched the removal patterns. Names and private notes
                are not detected.
              </p>
            )}
            <h4>Exact prompt</h4>
            <pre className="prompt-text" tabIndex={0} aria-label="Exact prompt">
              {preview.redacted_prompt}
            </pre>
            {released === null ? (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={readThrough}
                    onChange={(e) => setReadThrough(e.target.checked)}
                  />
                  I read the free text and it holds nothing private
                </label>
                <button
                  type="button"
                  disabled={!readThrough}
                  onClick={() => void run(release)}
                >
                  Export prompt
                </button>
                <button type="button" onClick={forgetPreview}>
                  Cancel export
                </button>
                {!readThrough && (
                  <p>
                    Copy and download become available after you confirm and
                    export.
                  </p>
                )}
              </>
            ) : (
              <>
                <button type="button" onClick={copy}>
                  Copy prompt
                </button>
                <button type="button" onClick={download}>
                  Download prompt
                </button>
                {manualCopy && (
                  <label>
                    Prompt to copy
                    <textarea
                      readOnly
                      rows={8}
                      value={released}
                      onFocus={(e) => e.target.select()}
                    />
                  </label>
                )}
              </>
            )}
          </div>
        )}
        {exchange && (
          <div role="group" aria-label="Response">
            <h4>Response</h4>
            <label>
              Format
              <select
                value={response.format}
                onChange={(e) => {
                  setResponse({
                    ...response,
                    format: e.target.value as Format,
                  });
                  setChecked(null);
                }}
              >
                <option value="yaml">YAML</option>
                <option value="json">JSON</option>
              </select>
            </label>
            <label>
              Pasted response
              <textarea
                rows={10}
                className="interchange-editor"
                value={response.text}
                onChange={(e) => {
                  setResponse({ ...response, text: e.target.value });
                  setChecked(null);
                }}
              />
            </label>
            <label>
              Or upload a response file
              <input
                type="file"
                accept=".yaml,.yml,.json,.txt"
                onChange={(e) => void upload(e)}
              />
            </label>
            <button
              type="button"
              disabled={!response.text.trim() || exchange.stale}
              onClick={() => void run(check)}
            >
              Check response
            </button>
            <button
              type="button"
              disabled={!!whyNot}
              onClick={() => void run(openReview)}
            >
              Open draft
            </button>
            {whyNot && <p>{whyNot}</p>}
            {!!checked?.errors.length && (
              <div role="alert" className="interchange-errors">
                <p>Error: the response was not accepted. Your text is kept.</p>
                <ul>
                  {checked.errors.map((item, i) => (
                    <li key={i}>
                      <code>{item.path}</code>: {item.message}
                      {item.hint && (
                        <span className="interchange-hint">{item.hint}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {checked?.valid && (
              <p role="status">
                The response is valid. Open a draft from it to check the
                amounts.
              </p>
            )}
            {!!checked?.restored?.length && (
              <p>
                Original wording put back in:{" "}
                {checked.restored.map(place).join(", ")}.
              </p>
            )}
            <RelinkWarnings uses={checked?.summary?.unlinked_components} />
          </div>
        )}
      </fieldset>
    </section>
  );
}
