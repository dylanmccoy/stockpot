import { useRef, useState } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  conversionDraftsApi as api,
  getConversionProvenance,
} from "../api/conversionDrafts";
import { Button } from "../components";
import { ApiError } from "../lib/apiError";
import type { ConversionDraft } from "../types";
import styles from "./ConversionDrafts.module.css";
import { ManualConversionPrompt } from "./ManualConversionPrompt";
import { LocalConversion } from "./LocalConversion";
import { ImageImport } from "./ImageImport";
import { HostedConversion } from "./HostedConversion";
import { recipePromptSource } from "../lib/conversionPrompt";

function parseObject(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(
      "Enter valid JSON. Check quotes, commas and brackets, then try again.",
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Enter a JSON object.");
  }
  return value as Record<string, unknown>;
}

function errorText(error: unknown) {
  if (error instanceof ApiError && Array.isArray(error.detail)) {
    return error.detail.map((issue) => issue.msg).join("; ");
  }
  return error instanceof Error
    ? error.message
    : "The request could not be completed.";
}

export function ConversionStart() {
  const [params] = useSearchParams();
  const recipeId = Number(params.get("recipe"));
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [source, setSource] = useState("");
  const [url, setUrl] = useState("");
  const [attribution, setAttribution] = useState("");
  const navigate = useNavigate();
  const [showCancelled, setShowCancelled] = useState(false);
  const cancelled = useQuery({
    queryKey: ["conversion-drafts", "cancelled"],
    queryFn: api.cancelled,
    enabled: showCancelled,
  });
  const drafts = useQuery({
    queryKey: ["conversion-drafts"],
    queryFn: api.list,
  });
  const start = useMutation({
    mutationFn: api.start,
    onSuccess: (draft) => navigate("/conversions/" + draft.id),
  });
  const website = useMutation({
    mutationFn: api.websitePreview,
    onSuccess: (draft) => navigate("/conversions/" + draft.id),
    onError: (_error, submitted) => setUrl((current) => current || submitted),
  });
  return (
    <section className={styles.page}>
      <h1>Convert a recipe</h1>
      <p>Review a draft before changing any saved recipe.</p>
      {recipeId <= 0 && (
        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            website.mutate(websiteUrl);
          }}
        >
          <h2>Import from a website</h2>
          <label>
            Public recipe URL
            <input
              type="url"
              aria-invalid={website.isError}
              aria-describedby={
                website.isError ? "website-import-error" : undefined
              }
              required
              value={websiteUrl}
              onChange={(event) => {
                setWebsiteUrl(event.target.value);
                website.reset();
              }}
            />
          </label>
          <Button type="submit" loading={website.isPending}>
            Preview website recipe
          </Button>
          {website.error && (
            <p id="website-import-error" role="alert">
              {errorText(website.error)} Paste the source below to continue
              manually.
            </p>
          )}
        </form>
      )}
      {recipeId <= 0 && <ImageImport />}
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          start.mutate(
            recipeId > 0
              ? { recipe_id: recipeId }
              : {
                  source_text: source,
                  source_url: url || undefined,
                  attribution: attribution || undefined,
                },
          );
        }}
      >
        {recipeId > 0 ? (
          <p>Convert saved recipe #{recipeId}.</p>
        ) : (
          <>
            <label>
              Source text
              <textarea
                required
                value={source}
                onChange={(e) => setSource(e.target.value)}
              />
            </label>
            <label>
              Source URL
              <input value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            <label>
              Attribution
              <input
                value={attribution}
                onChange={(e) => setAttribution(e.target.value)}
              />
            </label>
          </>
        )}
        <Button type="submit" loading={start.isPending}>
          Create review draft
        </Button>
        {start.error && <p role="alert">{errorText(start.error)}</p>}
      </form>
      <h2>Pending reviews</h2>
      {drafts.isPending && <p role="status">Loading drafts…</p>}
      {drafts.error && <p role="alert">{errorText(drafts.error)}</p>}
      {drafts.data?.length === 0 && <p>No pending reviews.</p>}
      <ul>
        {drafts.data?.map((draft) => (
          <li key={draft.id}>
            <Link to={"/conversions/" + draft.id}>
              {String(draft.proposal.title || "Untitled draft")}
            </Link>
          </li>
        ))}
      </ul>
      <Button
        variant="secondary"
        onClick={() => setShowCancelled(!showCancelled)}
      >
        {showCancelled ? "Hide cancelled drafts" : "Show cancelled drafts"}
      </Button>
      {showCancelled && (
        <>
          {cancelled.isPending && (
            <p role="status">Loading cancelled drafts…</p>
          )}
          {cancelled.error && <p role="alert">{errorText(cancelled.error)}</p>}
          {cancelled.data?.length === 0 && <p>No cancelled drafts.</p>}
          <ul>
            {cancelled.data?.map((draft) => (
              <li key={draft.id}>
                <Link to={"/conversions/" + draft.id}>
                  {String(draft.proposal.title || "Untitled draft")}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function DraftReview({ initial }: { initial: ConversionDraft }) {
  const [draft, setDraft] = useState(initial);
  const [sourceText, setSourceText] = useState(initial.source_text);
  const [proposal, setProposal] = useState(
    JSON.stringify(initial.proposal, null, 2),
  );
  const [reviewed, setReviewed] = useState(initial.reviewed_flags);
  const [importText, setImportText] = useState("");
  const [fileError, setFileError] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const fileGeneration = useRef(0);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  function apply(next: ConversionDraft) {
    setDraft(next);
    setSourceText(next.source_text);
    queryClient.setQueryData(["conversion-draft", next.id], next);
    setProposal(JSON.stringify(next.proposal, null, 2));
    setReviewed(next.reviewed_flags);
    void queryClient.invalidateQueries({ queryKey: ["conversion-drafts"] });
  }

  async function save() {
    return api.edit(
      draft.id,
      draft.revision,
      parseObject(proposal),
      reviewed,
      draft.conversion_metadata.source_image ? sourceText : undefined,
    );
  }

  async function saveAndApply() {
    const saved = await save();
    apply(saved);
    return saved;
  }

  const aiConvert = useMutation({
    mutationFn: async ({
      kind,
      provider,
      token,
    }: {
      kind: "local" | "hosted";
      provider: string;
      token: string;
    }) => {
      const saved = await saveAndApply();
      return kind === "local"
        ? api.localConvert(saved.id, saved.revision, provider, token)
        : api.hostedConvert(saved.id, saved.revision, provider, token);
    },
    onSuccess: apply,
  });

  const queueAction = useMutation({
    mutationFn: async ({
      provider,
      token,
    }: {
      provider: string;
      token: string;
    }) => {
      const saved = await saveAndApply();
      await api.queueLocal(saved.id, saved.revision, provider, token);
    },
  });
  const retrieveAction = useMutation({
    mutationFn: () => api.applyLocalQueue(draft.id, draft.revision),
    onSuccess: apply,
  });
  const canRetrieve =
    proposal === JSON.stringify(draft.proposal, null, 2) &&
    sourceText === draft.source_text &&
    JSON.stringify(reviewed) === JSON.stringify(draft.reviewed_flags);

  const action = useMutation({
    mutationFn: async (
      kind:
        "save" | "import" | "approve" | "cancel" | "reload" | "map" | "resume",
    ) => {
      if (kind === "reload") return api.get(draft.id);
      if (kind === "resume") return api.resume(draft.id, draft.revision);
      // Persist manual edits before importing or approving.
      const response = kind === "import" ? parseObject(importText) : null;
      const saved = await saveAndApply();
      if (kind === "cancel") return api.cancel(saved.id, saved.revision);
      if (kind === "map") return api.mapImage(saved.id, saved.revision);
      if (kind === "import" && response)
        return api.importResponse(saved.id, saved.revision, response);
      if (kind === "approve") return api.approve(saved.id, saved.revision);
      return saved;
    },
    onSuccess: (next, kind) => {
      apply(next);
      if (kind === "import") setImportText("");
      if (next.status === "approved" && next.recipe_id !== null) {
        void queryClient.invalidateQueries({ queryKey: ["recipes"] });
        void queryClient.invalidateQueries({
          queryKey: ["recipe", next.recipe_id],
        });
        navigate("/recipes/" + next.recipe_id);
      }
    },
  });

  if (draft.status !== "review")
    return (
      <section className={styles.page}>
        <h1>Conversion {draft.status}</h1>
        {draft.status === "cancelled" && (
          <Button
            loading={action.isPending}
            onClick={() => action.mutate("resume")}
          >
            Resume draft
          </Button>
        )}
        {action.error && <p role="alert">{errorText(action.error)}</p>}
        {draft.recipe_id !== null && (
          <Link to={"/recipes/" + draft.recipe_id}>Open saved recipe</Link>
        )}
        <Link to="/conversions/new">Back to conversions</Link>
      </section>
    );

  const busy =
    action.isPending ||
    aiConvert.isPending ||
    queueAction.isPending ||
    retrieveAction.isPending;

  async function handleResponseFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    input.value = "";
    const generation = ++fileGeneration.current;
    if (action.variables === "import") action.reset();
    setFileError("");
    setFileLoading(true);
    try {
      if (file.size > 200000) throw new Error("Response file is too large.");
      const content = await file.text();
      if (generation !== fileGeneration.current) return;
      parseObject(content);
      setImportText(content);
    } catch (error) {
      if (generation === fileGeneration.current) setFileError(errorText(error));
    } finally {
      if (generation === fileGeneration.current) setFileLoading(false);
    }
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = parseObject(proposal);
  } catch {
    /* JSON can be incomplete while editing. */
  }
  const update = (key: string, value: unknown) => {
    if (!parsed) return;
    setProposal(JSON.stringify({ ...parsed, [key]: value }, null, 2));
    setReviewed([]);
  };
  return (
    <section className={styles.page}>
      <h1>Review conversion</h1>
      <p>
        Compare the source and proposal. Save corrections or approve when ready.
      </p>
      <fieldset className={styles.editor} disabled={busy}>
        <legend className="sr-only">Conversion editor</legend>
        <div className={styles.columns}>
          <DraftSourceSection
            draft={draft}
            sourceText={sourceText}
            reviewed={reviewed}
            mapError={
              action.isError && action.variables === "map" ? action.error : null
            }
            onSourceChange={(value) => {
              setSourceText(value);
              setReviewed([]);
            }}
            onMap={() => action.mutate("map")}
            onToggleFlag={(index, checked) =>
              setReviewed(
                checked
                  ? [...reviewed, index]
                  : reviewed.filter((n) => n !== index),
              )
            }
          />
          <section className={styles.form}>
            <h2>Proposed recipe</h2>
            <label>
              Title
              <input
                value={typeof parsed?.title === "string" ? parsed.title : ""}
                disabled={!parsed}
                onChange={(e) => update("title", e.target.value)}
              />
            </label>
            <label>
              Notes
              <textarea
                value={typeof parsed?.notes === "string" ? parsed.notes : ""}
                disabled={!parsed}
                onChange={(e) => update("notes", e.target.value)}
              />
            </label>
            <label>
              Structured recipe JSON
              <textarea
                className={styles.code}
                value={proposal}
                onChange={(e) => {
                  setProposal(e.target.value);
                  setReviewed([]);
                }}
              />
            </label>
            <p>
              Use ingredients and steps to edit the structure. Preserve existing
              IDs when changing linked entries.
            </p>
            {draft.validation_errors.length > 0 && (
              <ul aria-label="Validation errors">
                {draft.validation_errors.map((issue, index) => (
                  <li key={index}>
                    {issue.path}: {issue.message}
                  </li>
                ))}
              </ul>
            )}
            <LocalConversion
              draftId={draft.id}
              draftRevision={draft.revision}
              canApply={canRetrieve}
              onQueue={async (provider, token) => {
                await queueAction.mutateAsync({ provider, token });
              }}
              onApply={async () => {
                if (!canRetrieve)
                  throw new Error("Reload the saved draft before retrieving.");
                await retrieveAction.mutateAsync();
              }}
              onGenerate={async (provider, token) => {
                await aiConvert.mutateAsync({ kind: "local", provider, token });
              }}
            />
            <HostedConversion
              draftId={draft.id}
              onGenerate={async (provider, token) => {
                await aiConvert.mutateAsync({
                  kind: "hosted",
                  provider,
                  token,
                });
              }}
            />
            <ManualConversionPrompt
              savedRecipe={!!draft.source_snapshot}
              source={
                draft.source_snapshot
                  ? recipePromptSource(draft.source_snapshot)
                  : draft.conversion_metadata.source_image
                    ? sourceText
                    : draft.source_text
              }
            />
            <label>
              Import response file
              <input
                type="file"
                accept=".json,.txt,application/json,text/plain"
                aria-invalid={!!fileError}
                aria-describedby={
                  fileError ? "conversion-file-error" : undefined
                }
                onChange={(event) =>
                  void handleResponseFile(event.currentTarget)
                }
              />
            </label>
            {fileError && (
              <p id="conversion-file-error" role="alert">
                {fileError}
              </p>
            )}
            {fileLoading && <p role="status">Reading response file…</p>}
            <label>
              Import structured response JSON
              <textarea
                className={styles.code}
                value={importText}
                aria-invalid={action.isError && action.variables === "import"}
                aria-describedby={
                  action.isError && action.variables === "import"
                    ? "conversion-import-error"
                    : undefined
                }
                onChange={(e) => {
                  ++fileGeneration.current;
                  setFileLoading(false);
                  setFileError("");
                  setImportText(e.target.value);
                  action.reset();
                }}
              />
            </label>
            {action.isError && action.variables === "import" && (
              <p id="conversion-import-error" role="alert">
                {errorText(action.error)}
              </p>
            )}
            <Button
              variant="secondary"
              disabled={
                !importText.trim() ||
                fileLoading ||
                !!fileError ||
                action.isPending
              }
              onClick={() => action.mutate("import")}
            >
              Import or retry
            </Button>
          </section>
        </div>
      </fieldset>
      <div className={styles.actions}>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => action.mutate("reload")}
        >
          Reload saved draft
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => action.mutate("save")}
        >
          Save draft
        </Button>
        <Button
          disabled={busy || reviewed.length !== draft.flags.length}
          onClick={() => action.mutate("approve")}
        >
          Approve recipe
        </Button>
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => action.mutate("cancel")}
        >
          Cancel conversion
        </Button>
      </div>
      {action.error && action.variables !== "import" && (
        <p role="alert">{errorText(action.error)}</p>
      )}
      {action.isSuccess && <p role="status">Draft updated.</p>}
    </section>
  );
}

function DraftSourceSection({
  draft,
  sourceText,
  reviewed,
  mapError,
  onSourceChange,
  onMap,
  onToggleFlag,
}: {
  draft: ConversionDraft;
  sourceText: string;
  reviewed: number[];
  mapError: unknown;
  onSourceChange: (value: string) => void;
  onMap: () => void;
  onToggleFlag: (index: number, checked: boolean) => void;
}) {
  return (
    <section className={styles.form}>
      <h2>Source</h2>
      {draft.conversion_metadata.source_image && (
        <img
          src={`data:${draft.conversion_metadata.source_image.media_type};base64,${draft.conversion_metadata.source_image.data}`}
          alt={draft.conversion_metadata.source_image.filename}
          className={styles.sourceImage}
        />
      )}
      {draft.conversion_metadata.source_image ? (
        <label>
          Source transcription
          <textarea
            value={sourceText}
            onChange={(event) => onSourceChange(event.target.value)}
          />
        </label>
      ) : (
        <pre className={styles.source}>{draft.source_text}</pre>
      )}
      {draft.conversion_metadata.source_image && (
        <>
          <Button variant="secondary" onClick={onMap}>
            Map transcription
          </Button>
          <p>
            Use Ingredients and Instructions headings to map the corrected
            transcription.
          </p>
          {mapError !== null && <p role="alert">{errorText(mapError)}</p>}
        </>
      )}
      {draft.source_url && <p>Source URL · {draft.source_url}</p>}
      {draft.attribution && <p>Attribution · {draft.attribution}</p>}
      <p>Conversion method · {draft.conversion_metadata.method}</p>
      {draft.flags.length > 0 && (
        <fieldset>
          <legend>Review ambiguities</legend>
          {draft.flags.map((flag, index) => (
            <label className={styles.flag} key={index}>
              <input
                type="checkbox"
                checked={reviewed.includes(index)}
                onChange={(e) => onToggleFlag(index, e.target.checked)}
              />
              <span>
                {flag.line > 0 && <>Line {flag.line} · </>}
                {flag.kind} · {flag.text}
                <br />
                {flag.question}
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}

export function ConversionReview() {
  const id = Number(useParams().id);
  const query = useQuery({
    queryKey: ["conversion-draft", id],
    queryFn: () => api.get(id),
    enabled: id > 0,
    gcTime: 0,
  });
  if (!(id > 0)) return <p role="alert">Invalid draft.</p>;
  if (query.isPending) return <p role="status">Loading draft…</p>;
  if (query.error || !query.data)
    return <p role="alert">{errorText(query.error)}</p>;
  return <DraftReview key={id} initial={query.data} />;
}

export function ConversionProvenance() {
  const id = Number(useParams().id);
  const query = useQuery({
    queryKey: ["conversion-provenance", id],
    queryFn: () => getConversionProvenance(id),
    enabled: id > 0,
  });
  if (!(id > 0)) return <p role="alert">Invalid recipe.</p>;
  if (query.isPending) return <p role="status">Loading provenance…</p>;
  if (query.error) return <p role="alert">{errorText(query.error)}</p>;
  return (
    <section className={styles.page}>
      <h1>Conversion provenance</h1>
      {query.data ? (
        <>
          {query.data.conversion_metadata.source_image && (
            <img
              className={styles.sourceImage}
              alt={query.data.conversion_metadata.source_image.filename}
              src={`data:${query.data.conversion_metadata.source_image.media_type};base64,${query.data.conversion_metadata.source_image.data}`}
            />
          )}
          <pre className={styles.source}>{query.data.source_text}</pre>
          {query.data.source_url && <p>Source URL · {query.data.source_url}</p>}
          {query.data.attribution && (
            <p>Attribution · {query.data.attribution}</p>
          )}
          <p>Method · {query.data.conversion_metadata.method}</p>
        </>
      ) : (
        <p>This recipe has no approved conversion.</p>
      )}
      <Link to={"/recipes/" + id}>Back to recipe</Link>
    </section>
  );
}
