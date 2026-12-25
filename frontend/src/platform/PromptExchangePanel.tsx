import { useEffect, useRef, useState, type ChangeEvent, type Ref } from "react";
import type { Recipe } from "./api";
import type { Conversion } from "./ConversionReview";
import { Issues, Points } from "./Points";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { Input, Select, TextArea } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Question } from "./Question";
import { Exact } from "./QueuedRun";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { REMOVED } from "./redactionText";
import { tabToken } from "./signIn";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";

const LOOKING = "Looking for an exported prompt…";

/** The server's own size limit reports no path, so a larger paste is refused here. */
const MAX_BYTES = 256_000;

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
    <Card
      role="region"
      aria-label="Links to repair"
      tone="notice"
      className="grid w-full gap-2 p-4"
    >
      <h3 className="font-bold">Warning: links to repair</h3>
      <Points>
        {uses.map((use) => (
          <li key={use.id}>{use.label} needs relinking.</li>
        ))}
      </Points>
    </Card>
  );
}

/** Carry a prompt to an outside tool by hand and bring its answer back. Nothing is sent for you. */
export function PromptExchangePanel({
  recipe,
  titleRef,
  onOpened,
}: {
  recipe: Recipe;
  titleRef?: Ref<HTMLHeadingElement>;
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
  const token = tabToken();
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
  /** What it is doing, in the words of the button that started it. */
  const [doing, setDoing] = useState("");
  /** The list of exported prompts could not be read. */
  const [unread, setUnread] = useState(false);
  /** The prompt that a question about discarding is about. */
  const [asking, setAsking] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const errorLine = useRef<HTMLParagraphElement>(null);
  // Discarding can remove the button that had focus, so focus moves to what it came to.
  const discarding = useRef(false);
  useEffect(() => {
    if (busy || !discarding.current) return;
    discarding.current = false;
    (statusLine.current ?? errorLine.current)?.focus();
  }, [busy]);

  const run = (words: string, action: () => Promise<void>) =>
    runOnce(async () => {
      setStatus("");
      setDoing(words);
      try {
        await action();
      } catch (e) {
        // The recipe moved on: reload so the exchange is shown as stale with its response kept.
        if (whyRefused(e)?.code === "recipe_changed") {
          setError(errorText(e));
          await load().catch(() => undefined);
        }
        throw e;
      } finally {
        setDoing("");
      }
    });

  /** Shows the newest unfinished exchange, if there is one, and returns it. */
  async function load() {
    setUnread(true);
    const saved = await read<{ prompt_exchanges: ExchangeSummary[] }>(
      `/recipes/${recipe.id}/prompt-exchanges`,
    );
    if (!saved) return null;
    const listed = saved.prompt_exchanges.find(unfinished);
    const found = listed
      ? await read<Exchange>("/prompt-exchanges/" + listed.id)
      : null;
    if (listed && !found) return null;
    setUnread(false);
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
    return found;
  }

  const look = () =>
    void run(LOOKING, async () => {
      await load();
    });
  useEffect(() => {
    look();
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

  async function discard() {
    let done;
    try {
      done = await write(
        `/prompt-exchanges/${exchange!.id}/cancel`,
        "POST",
        {},
      );
    } catch (e) {
      // A draft holds it, or it was approved elsewhere. Show how it is now and keep the text.
      if (["blocked", "already_closed"].includes(whyRefused(e)?.code ?? ""))
        await load().catch(() => undefined);
      throw e;
    }
    if (!done) return;
    if (released !== null) forgetPreview();
    setExchange(null);
    setChecked(null);
    setResponse({ text: "", format: "yaml" });
    setStatus("Exported prompt discarded.");
    // A later export hid this one.
    if (await load())
      setStatus(
        "Exported prompt discarded. An earlier unfinished one is shown below.",
      );
  }

  function agreed() {
    discarding.current = true;
    void run("Discarding…", discard);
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

  const button = (words: string) => ({
    disabled: busy,
    busy: doing === words && words,
  });

  return (
    <Section
      title="Use an outside tool by hand"
      label="Prompt exchange"
      headingRef={titleRef}
    >
      <div className="grid max-w-text gap-3">
        <p>
          Destination: manual. You copy the prompt into a tool you choose and
          paste its answer back. Stockpot sends nothing.
        </p>
        <p>
          Expected answer: an Interchange v1 recipe in YAML or JSON with an
          engineering graph.
        </p>
        <p>
          This recipe cannot be permanently removed while an exported prompt is
          unfinished. To finish one, use “Discard this exported prompt”, or open
          a draft from its answer, then approve, reject or cancel that draft.
        </p>
      </div>
      {error && <Problem ref={errorLine}>{error}</Problem>}
      {unread && !busy && (
        <Button onClick={look}>Look for an exported prompt again</Button>
      )}
      {(status || doing === LOOKING) && (
        <p role="status" ref={statusLine} tabIndex={-1}>
          {status || LOOKING}
        </p>
      )}
      <TextArea
        label="Instructions for the tool (optional)"
        className="w-full max-w-text"
        maxLength={2000}
        disabled={busy}
        value={instructions}
        onChange={(e) => {
          setInstructions(e.target.value);
          forgetPreview();
        }}
      />
      <Button
        look={preview || exchange ? "plain" : "main"}
        {...button("Making the preview…")}
        onClick={() => void run("Making the preview…", show)}
      >
        Preview prompt
      </Button>
      {preview && (
        <div
          role="group"
          aria-label="Prompt preview"
          className="grid w-full justify-items-start gap-3 border-t border-line pt-4"
        >
          <h3 className="text-lg font-bold">Removed before export</h3>
          {preview.redactions.length ? (
            <Points>
              {preview.redactions.map((item) => (
                <li key={item.path}>
                  {place(item.path)}:{" "}
                  {item.categories
                    .map((name) => REMOVED[name] ?? name)
                    .join(", ")}{" "}
                  ({item.count})
                </li>
              ))}
            </Points>
          ) : (
            <p>
              Nothing matched the removal patterns. Names and private notes are
              not detected.
            </p>
          )}
          <h3 className="text-lg font-bold">Exact prompt</h3>
          <Exact label="Exact prompt">{preview.redacted_prompt}</Exact>
          {released === null ? (
            <>
              <Checkbox
                disabled={busy}
                checked={readThrough}
                onChange={(e) => setReadThrough(e.target.checked)}
              >
                I read the free text and it holds nothing private
              </Checkbox>
              {!readThrough && (
                <p>
                  Copy and download become available after you confirm and
                  export.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  look="main"
                  {...button("Exporting…")}
                  disabled={busy || !readThrough}
                  onClick={() => void run("Exporting…", release)}
                >
                  Export prompt
                </Button>
                <Button disabled={busy} onClick={forgetPreview}>
                  Cancel export
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button look="main" disabled={busy} onClick={copy}>
                  Copy prompt
                </Button>
                <Button disabled={busy} onClick={download}>
                  Download prompt
                </Button>
              </div>
              {manualCopy && (
                <TextArea
                  label="Prompt to copy"
                  className="w-full"
                  readOnly
                  rows={8}
                  value={released}
                  onFocus={(e) => e.target.select()}
                />
              )}
            </>
          )}
        </div>
      )}
      {exchange && (
        <div
          role="group"
          aria-label="Response"
          className="grid w-full justify-items-start gap-3 border-t border-line pt-4"
        >
          <h3 className="text-lg font-bold">Response</h3>
          <Select
            label="Format"
            disabled={busy}
            value={response.format}
            onChange={(e) => {
              setResponse({ ...response, format: e.target.value as Format });
              setChecked(null);
            }}
          >
            <option value="yaml">YAML</option>
            <option value="json">JSON</option>
          </Select>
          <TextArea
            label="Pasted response"
            look="code"
            className="w-full"
            rows={10}
            disabled={busy}
            value={response.text}
            onChange={(e) => {
              setResponse({ ...response, text: e.target.value });
              setChecked(null);
            }}
          />
          <Input
            label="Or upload a response file"
            className="w-full max-w-text"
            type="file"
            accept=".yaml,.yml,.json,.txt"
            disabled={busy}
            onChange={(e) => void upload(e)}
          />
          {!!checked?.errors.length && (
            <Card role="alert" tone="bad" className="grid w-full gap-2 p-4">
              <p className="font-bold text-bad">
                Error: the response was not accepted. Your text is kept.
              </p>
              <Issues items={checked.errors} />
            </Card>
          )}
          {checked?.valid && (
            <Card role="status" tone="good" className="w-full p-4">
              The response is valid. Open a draft from it to check the amounts.
            </Card>
          )}
          {!!checked?.restored?.length && (
            <p>
              Original wording put back in:{" "}
              {checked.restored.map(place).join(", ")}.
            </p>
          )}
          <RelinkWarnings uses={checked?.summary?.unlinked_components} />
          {whyNot && <p>{whyNot}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              look={whyNot ? "main" : "plain"}
              {...button("Checking…")}
              disabled={busy || !response.text.trim() || exchange.stale}
              onClick={() => void run("Checking…", check)}
            >
              Check response
            </Button>
            <Button
              look="main"
              {...button("Opening the draft…")}
              disabled={busy || !!whyNot}
              onClick={() => void run("Opening the draft…", openReview)}
            >
              Open draft
            </Button>
            <Button
              look="danger"
              {...button("Discarding…")}
              onClick={() =>
                response.text.trim() ? setAsking(exchange.id) : agreed()
              }
            >
              Discard this exported prompt
            </Button>
          </div>
        </div>
      )}
      <Question
        // About this prompt only. Another one that comes meanwhile needs its own question.
        asked={
          asking !== null && asking === exchange?.id
            ? {
                title: "Discard this exported prompt?",
                words:
                  "The response in the box goes with it. You cannot get it back here.",
                yes: "Discard",
                act: agreed,
              }
            : null
        }
        onClose={() => setAsking(null)}
        // Its answer can be here before the question has faded.
        goTo={() => statusLine.current ?? errorLine.current}
      />
    </Section>
  );
}
