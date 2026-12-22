import { useCallback, useEffect, useRef, useState } from "react";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { IngredientReview } from "./IngredientReview";
import { LocalCheckPanel } from "./LocalCheckPanel";
import {
  canonicalizeDraftGroups,
  groupTitle,
  reconcileDraftWithLatest,
  request,
  RequestError,
  sessionFetch,
  updateLineGroup,
  type Document,
} from "./api";

type PendingCorrection = { id: string; revision: string; document: Document };
type CachedImport = { document: Document; pending: PendingCorrection | null };

type ImportItem = {
  id: string;
  title?: string;
  state: "review" | "approved" | "rejected";
};
type ImportDraft = ImportItem & {
  revision: string;
  recipe_id: string | null;
  recipe_removed?: boolean;
  document: Document;
  original_document: Document;
  source: {
    digest: string;
    origin: string | null;
    method: string;
    captured_at: string;
  };
  evidence: {
    spans: Array<{ locator: number; kind: string; text: string }>;
    warnings: string[];
    selected?: number;
    recheck_of?: string;
    candidates?: Array<{
      title: string;
      conflicts?: Array<{
        field: string;
        visible: string[];
        structured: string[];
      }>;
    }>;
  };
};

export function ImportWorkspace({
  onClose,
  initialId,
}: {
  onClose: () => void;
  initialId?: string | null;
}) {
  const [items, setItems] = useState<ImportItem[] | null>(null);
  const [draft, setDraft] = useState<ImportDraft | null>(null);
  const [document, setDocument] = useState<Document | null>(null);
  const [source, setSource] = useState("");
  const [format, setFormat] = useState<"text/plain" | "text/html">(
    "text/plain",
  );
  const [file, setFile] = useState<File | null>(null);
  const [origin, setOrigin] = useState("");
  const [url, setUrl] = useState("");
  const [matches, setMatches] = useState<ImportItem[]>([]);
  const [error, setError] = useState("");
  const [reviewedConflicts, setReviewedConflicts] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const keys = useRef(new Map<string, string>());
  const pending = useRef<PendingCorrection | null>(null);
  const [previous, setPrevious] = useState<ImportDraft | null>(null);
  const [latest, setLatest] = useState<ImportDraft | null>(null);
  const [token] = useState(() => sessionStorage.getItem("platform-token"));
  function requireCurrentSession() {
    if (token !== sessionStorage.getItem("platform-token"))
      throw new Error("Sign-in changed.");
  }
  const adopt = useCallback(
    async (value: ImportDraft) => {
      const scope = "import:" + value.id;
      const cached =
        value.state === "review"
          ? readPrivateDraft<CachedImport>(scope, value.revision, token)
          : null;
      pending.current = cached?.value.pending ?? null;
      if (cached && cached.revision !== value.revision && pending.current) {
        const sent = pending.current;
        try {
          const receipt = await request<ImportDraft>(
            "/imports/" + value.id,
            "PUT",
            {
              operation_id: sent.id,
              revision: sent.revision,
              document: sent.document,
            },
          );
          if (token !== sessionStorage.getItem("platform-token")) return;
          if (
            receipt.revision === value.revision &&
            JSON.stringify(canonicalizeDraftGroups(cached.value.document)) ===
              JSON.stringify(sent.document)
          ) {
            removePrivateDraft(scope, cached.revision);
            pending.current = null;
            setDraft(value);
            setDocument(value.document);
            setLatest(null);
            return;
          }
        } catch {
          /* The latest review still needs an explicit comparison. */
        }
        pending.current = null;
      }
      if (token !== sessionStorage.getItem("platform-token")) return;
      setDraft(cached ? { ...value, revision: cached.revision } : value);
      setDocument(cached?.value.document ?? value.document);
      setLatest(cached && cached.revision !== value.revision ? value : null);
    },
    [token],
  );
  useEffect(() => {
    if (
      !token ||
      token !== sessionStorage.getItem("platform-token") ||
      !draft ||
      !document ||
      draft.state !== "review"
    )
      return;
    const scope = "import:" + draft.id;
    if (
      JSON.stringify(document) === JSON.stringify(draft.document) &&
      !latest &&
      !pending.current
    )
      removePrivateDraft(scope, draft.revision);
    else
      writePrivateDraft(scope, draft.revision, token, {
        document,
        pending: pending.current,
      });
  }, [draft, document, latest, token]);

  function key(signature: string) {
    let value = keys.current.get(signature);
    if (!value) {
      value = crypto.randomUUID();
      keys.current.set(signature, value);
    }
    return value;
  }
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function list() {
    pending.current = null;
    setReviewedConflicts(false);
    setItems(await request<ImportItem[]>("/imports"));
    setDraft(null);
    setDocument(null);
    setLatest(null);
  }
  async function open(id: string) {
    const value = await request<ImportDraft>("/imports/" + id);
    await adopt(value);
    setReviewedConflicts(false);
    setMatches([]);
  }
  useEffect(() => {
    let active = true;
    if (initialId) {
      request<ImportDraft>("/imports/" + initialId)
        .then((value) => {
          if (active) {
            void adopt(value);
          }
        })
        .catch(() => {
          if (active) setError("Could not load import evidence");
        });
    }
    return () => {
      active = false;
    };
  }, [initialId, adopt]);
  useEffect(() => {
    let active = true;
    const id = draft?.evidence.recheck_of;
    setPrevious(null);
    if (id)
      request<ImportDraft>("/imports/" + id)
        .then((value) => {
          if (active) setPrevious(value);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [draft?.evidence.recheck_of]);
  async function capture() {
    const body = file ?? new Blob([source], { type: format });
    if (!body.size || body.size > 20 * 1024 * 1024)
      throw new Error("Choose or enter a source of up to 20 MB.");
    const bytes = await body.arrayBuffer();
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    )
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("");
    const media = file ? "text/html" : format;
    const method = file ? "upload" : "paste";
    const signature = JSON.stringify([
      "capture",
      digest,
      media,
      method,
      origin,
    ]);
    const { response, data: result } = await sessionFetch("/imports", {
      method: "POST",
      headers: {
        "Content-Type": media,
        "X-Import-Key": key(signature),
        "X-Source-Method": method,
        ...(origin ? { "X-Source-Origin": origin } : {}),
      },
      body: bytes,
    });
    if (!response.ok)
      throw new Error(
        typeof result.detail === "string" ? result.detail : "Capture failed",
      );
    keys.current.delete(signature);
    pending.current = null;
    setDraft(result);
    setReviewedConflicts(false);
    setDocument(result.document);
    setSource("");
    setFile(null);
    setOrigin("");
  }
  async function captureUrl(decision?: "recheck" | "copy") {
    const signature = JSON.stringify(["url", url.trim(), decision ?? null]);
    const { response, data: result } = await sessionFetch("/imports/url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: url.trim(),
        operation_id: key(signature),
        decision,
      }),
    });
    if (response.status === 409 && Array.isArray(result.detail?.matches)) {
      setMatches(result.detail.matches);
      return;
    }
    if (!response.ok) {
      setMatches([]);
      throw new Error(
        typeof result.detail === "string"
          ? result.detail
          : (result.detail?.message ??
              "URL import failed. Paste the page instead."),
      );
    }
    keys.current.delete(signature);
    setMatches([]);
    pending.current = null;
    setDraft(result);
    setDocument(result.document);
    setReviewedConflicts(false);
    setUrl("");
  }
  async function persist() {
    if (window.document.querySelector("[data-ingredient-review-open]")) {
      throw new Error(
        "Apply or cancel the open ingredient review before saving.",
      );
    }
    if (!draft || !document) throw new Error("No draft");
    if (latest)
      throw new Error("Review the latest revision before saving your edits.");
    const normalizedDocument = canonicalizeDraftGroups(document);
    if (
      !pending.current &&
      JSON.stringify(normalizedDocument) === JSON.stringify(draft.document)
    )
      return draft;
    if (!pending.current || pending.current.revision !== draft.revision) {
      const signature = JSON.stringify([
        "edit",
        draft.id,
        draft.revision,
        normalizedDocument,
      ]);
      pending.current = {
        id: key(signature),
        revision: draft.revision,
        document: normalizedDocument,
      };
    }
    const sent = pending.current;
    writePrivateDraft("import:" + draft.id, draft.revision, token, {
      document,
      pending: sent,
    });
    try {
      const result = await request<ImportDraft>("/imports/" + draft.id, "PUT", {
        operation_id: sent.id,
        revision: sent.revision,
        document: sent.document,
      });
      requireCurrentSession();
      removePrivateDraft("import:" + draft.id, draft.revision);
      pending.current = null;
      setDraft(result);
      if (
        JSON.stringify(normalizedDocument) !== JSON.stringify(sent.document)
      ) {
        setLatest(result);
        throw new Error(
          "The previous correction was saved. Review the latest revision before saving further edits.",
        );
      }
      setDocument(result.document);
      return result;
    } catch (e) {
      requireCurrentSession();
      if (
        e instanceof RequestError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 408 &&
        e.status !== 429
      ) {
        pending.current = null;
        writePrivateDraft("import:" + draft.id, draft.revision, token, {
          document,
          pending: null,
        });
        if (e.status === 409)
          setLatest(await request<ImportDraft>("/imports/" + draft.id));
      }
      throw e;
    }
  }
  async function decide(kind: "approve" | "reject") {
    const current = kind === "approve" ? await persist() : draft;
    if (!current) return;
    let result: ImportDraft;
    try {
      result = await request<ImportDraft>(
        "/imports/" + current.id + "/" + kind,
        "POST",
        {
          operation_id: key(
            JSON.stringify([kind, current.id, current.revision]),
          ),
          revision: current.revision,
          ...(kind === "approve"
            ? { reviewed_conflicts: reviewedConflicts }
            : {}),
        },
      );
    } catch (e) {
      requireCurrentSession();
      if (e instanceof RequestError && e.status === 409)
        setLatest(await request<ImportDraft>("/imports/" + current.id));
      throw e;
    }
    requireCurrentSession();
    removePrivateDraft("import:" + current.id, current.revision);
    setDraft(result);
    setDocument(result.document);
  }
  function changeLine(
    field: "ingredients" | "steps",
    index: number,
    value: string,
  ) {
    if (document)
      setDocument({
        ...document,
        [field]: document[field].map((line, i) =>
          i === index ? { ...line, text: value } : line,
        ),
      });
  }
  return (
    <fieldset disabled={busy}>
      <legend>Import recipe</legend>
      {error && <p role="alert">{error}</p>}
      <p role="status">
        {matches.length ? "Previously imported source found." : ""}
      </p>
      <button type="button" onClick={onClose}>
        Back to library
      </button>
      {!draft ? (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => captureUrl());
            }}
          >
            <label>
              Public recipe URL
              <input
                type="url"
                required
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setMatches([]);
                }}
              />
            </label>
            <button>Fetch URL for review</button>
          </form>
          {!!matches.length && (
            <section aria-label="Previously imported source">
              <h3>This source was imported before</h3>
              <p>
                Open an existing import, fetch a fresh review, or intentionally
                create a copy. Existing recipes stay unchanged.
              </p>
              {matches.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void run(() => open(item.id))}
                >
                  Open existing import {item.title ?? item.id.slice(0, 8)} ·{" "}
                  {item.state}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void run(() => captureUrl("recheck"))}
              >
                Recheck source
              </button>
              <button
                type="button"
                onClick={() => void run(() => captureUrl("copy"))}
              >
                Import intentional copy
              </button>
            </section>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(capture);
            }}
          >
            <label>
              Source format
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as typeof format)}
              >
                <option value="text/plain">Plain text</option>
                <option value="text/html">HTML</option>
              </select>
            </label>
            <label>
              Paste source
              <textarea
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  setFile(null);
                }}
              />
            </label>
            <label>
              Upload HTML
              <input
                type="file"
                accept=".html,.htm,text/html"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  if (e.target.files?.[0]) setSource("");
                }}
              />
            </label>
            <label>
              Origin URL (optional)
              <input
                type="url"
                value={origin}
                onChange={(e) => setOrigin(e.target.value)}
              />
            </label>
            <button>Capture for review</button>
          </form>
          <button type="button" onClick={() => void run(list)}>
            Load saved imports
          </button>
          <ul>
            {items?.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => void run(() => open(item.id))}
                >
                  Import {item.id.slice(0, 8)} · {item.state}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <h2>Review {draft.document.title}</h2>
          <p>Status · {draft.state}</p>
          {previous && (
            <section aria-label="Previous source review">
              <h3>Previous review · {previous.document.title}</h3>
              <ul>
                {previous.document.ingredients.map((line, i) => (
                  <li key={i}>{line.text}</li>
                ))}
              </ul>
              <ol>
                {previous.document.steps.map((line, i) => (
                  <li key={i}>{line.text}</li>
                ))}
              </ol>
              <p>
                This fresh review leaves the previous recipe unchanged. Saving
                creates a separate recipe.
              </p>
            </section>
          )}
          <p className="source-digest">Source digest · {draft.source.digest}</p>
          {draft.source.origin && <p>Origin · {draft.source.origin}</p>}
          {(draft.evidence.candidates?.length ?? 0) > 1 && (
            <section aria-label="Recipe candidates">
              <h3>Recipes in this source</h3>
              {draft.evidence.candidates?.map((candidate, index) => (
                <button
                  key={index}
                  type="button"
                  disabled={index === draft.evidence.selected}
                  onClick={() =>
                    void run(async () => {
                      const current = await persist();
                      const selected = await request<ImportDraft>(
                        "/imports/" + current.id + "/candidate",
                        "POST",
                        {
                          operation_id: crypto.randomUUID(),
                          revision: current.revision,
                          index,
                        },
                      ).catch(async (e: unknown) => {
                        if (e instanceof RequestError && e.status === 409)
                          setLatest(
                            await request<ImportDraft>(
                              "/imports/" + current.id,
                            ),
                          );
                        throw e;
                      });
                      pending.current = null;
                      setDraft(selected);
                      setDocument(selected.document);
                      setReviewedConflicts(false);
                      setLatest(null);
                    })
                  }
                >
                  {candidate.title}
                </button>
              ))}
            </section>
          )}
          {!!draft.evidence.candidates?.[draft.evidence.selected ?? 0]
            ?.conflicts?.length && (
            <section aria-label="Conflicting source evidence">
              <h3>Conflicting source evidence</h3>
              {draft.evidence.candidates[
                draft.evidence.selected ?? 0
              ].conflicts?.map((conflict) => (
                <div key={conflict.field}>
                  <h4>{conflict.field}</h4>
                  <p>Visible source</p>
                  <ol>
                    {conflict.visible.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ol>
                  <p>Structured source</p>
                  <ol>
                    {conflict.structured.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ol>
                </div>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={reviewedConflicts}
                  onChange={(e) => setReviewedConflicts(e.target.checked)}
                />
                I reviewed the conflicting source evidence
              </label>
            </section>
          )}
          <details>
            <summary>Original source text</summary>
            <ol>
              {draft.evidence.spans.map((span) => (
                <li key={span.locator}>{span.text}</li>
              ))}
            </ol>
          </details>
          <details>
            <summary>Initial extraction</summary>
            <p>{draft.original_document.title}</p>
            <ul>
              {draft.original_document.ingredients.map((l) => {
                const label = groupTitle(
                  draft.original_document,
                  "ingredients",
                  l,
                );
                return (
                  <li key={l.id}>
                    {label && <strong>{label} · </strong>}
                    {l.text}
                  </li>
                );
              })}
            </ul>
            <ol>
              {draft.original_document.steps.map((l) => {
                const label = groupTitle(draft.original_document, "steps", l);
                return (
                  <li key={l.id}>
                    {label && <strong>{label} · </strong>}
                    {l.text}
                  </li>
                );
              })}
            </ol>
          </details>
          <LocalCheckPanel
            key={draft.id}
            importId={draft.id}
            revision={draft.revision}
            importState={draft.state}
          />
          {draft.state !== "review" && (
            <section aria-label="Reviewed interpretation">
              <h3>Reviewed interpretation</h3>
              {draft.recipe_removed && (
                <p role="status">
                  The saved recipe was permanently removed. Source evidence
                  remains available.
                </p>
              )}
              {!draft.document.steps.length && (
                <p role="status">Incomplete recipe · Steps are missing.</p>
              )}
              <p>{draft.document.title}</p>
              <ul>
                {draft.document.ingredients.map((l) => {
                  const label = groupTitle(draft.document, "ingredients", l);
                  return (
                    <li key={l.id}>
                      {label && <strong>{label} · </strong>}
                      {l.text}
                      {(l.interpretation?.needs_review ||
                        (l.interpretation?.source_text &&
                          l.interpretation.source_text !== l.text)) && (
                        <span className="unresolved-tag">
                          {" "}
                          (interpretation needs review)
                        </span>
                      )}
                      {!!l.interpretation?.unresolved.length && (
                        <span className="unresolved-tag">
                          {" "}
                          (partial interpretation)
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
              <ol>
                {draft.document.steps.map((l) => {
                  const label = groupTitle(draft.document, "steps", l);
                  return (
                    <li key={l.id}>
                      {label && <strong>{label} · </strong>}
                      {l.text}
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
          {draft.state === "review" && document && (
            <>
              {!document.steps.length && (
                <p role="status">
                  Steps are missing. Add steps or explicitly save an incomplete
                  recipe.
                </p>
              )}
              {!document.ingredients.length && (
                <p role="status">Ingredients are missing.</p>
              )}
              <label>
                Reviewed title
                <input
                  value={document.title}
                  maxLength={300}
                  onChange={(e) =>
                    setDocument({ ...document, title: e.target.value })
                  }
                />
              </label>
              {(["ingredients", "steps"] as const).map((field) => (
                <fieldset key={field}>
                  <legend>
                    {field === "ingredients"
                      ? "Reviewed ingredients"
                      : "Reviewed steps"}
                  </legend>
                  {document[field].map((line, index) => (
                    <div key={line.id ?? "new-" + index}>
                      <label>
                        {groupTitle(document, field, line) && (
                          <span>{groupTitle(document, field, line)} · </span>
                        )}
                        {field === "ingredients" ? "Ingredient" : "Step"}{" "}
                        {index + 1}
                        <textarea
                          value={line.text}
                          onChange={(e) =>
                            changeLine(field, index, e.target.value)
                          }
                        />
                      </label>
                      <label>
                        Group (optional)
                        <input
                          value={groupTitle(document, field, line)}
                          maxLength={300}
                          onChange={(e) =>
                            setDocument(
                              updateLineGroup(
                                document,
                                field,
                                index,
                                e.target.value,
                              ),
                            )
                          }
                        />
                      </label>
                      {field === "ingredients" && (
                        <IngredientReview
                          line={line}
                          onApply={(interpretation) =>
                            setDocument({
                              ...document,
                              ingredients: document.ingredients.map(
                                (item, i) =>
                                  i === index
                                    ? { ...item, interpretation }
                                    : item,
                              ),
                            })
                          }
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (
                            window.document.querySelector(
                              "[data-ingredient-review-open]",
                            )
                          ) {
                            setError(
                              "Apply or cancel the open ingredient review before removing lines.",
                            );
                            return;
                          }
                          setDocument({
                            ...document,
                            [field]: document[field].filter(
                              (_, i) => i !== index,
                            ),
                          });
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setDocument({
                        ...document,
                        [field]: [...document[field], { id: null, text: "" }],
                      })
                    }
                  >
                    Add line
                  </button>
                </fieldset>
              ))}
              {latest && (
                <section>
                  <h3>Newer review available</h3>
                  <p>{latest.document.title}</p>
                  <h4>Ingredients</h4>
                  <ul>
                    {latest.document.ingredients.map((l) => {
                      const label = groupTitle(
                        latest.document,
                        "ingredients",
                        l,
                      );
                      return (
                        <li key={l.id}>
                          {label && <strong>{label} · </strong>}
                          {l.text}
                        </li>
                      );
                    })}
                  </ul>
                  <h4>Steps</h4>
                  <ol>
                    {latest.document.steps.map((l) => {
                      const label = groupTitle(latest.document, "steps", l);
                      return (
                        <li key={l.id}>
                          {label && <strong>{label} · </strong>}
                          {l.text}
                        </li>
                      );
                    })}
                  </ol>
                  <button
                    type="button"
                    onClick={() => {
                      removePrivateDraft("import:" + draft.id, draft.revision);
                      pending.current = null;
                      setDraft(latest);
                      setDocument(latest.document);
                      setLatest(null);
                      setError("");
                    }}
                  >
                    Use latest review
                  </button>
                  {latest.state !== "review" && (
                    <p>
                      This import is closed. Copy any local edits before opening
                      the latest review.
                    </p>
                  )}
                  {latest.state === "review" &&
                    JSON.stringify(document) !==
                      JSON.stringify(draft.document) && (
                      <button
                        type="button"
                        onClick={() => {
                          removePrivateDraft(
                            "import:" + draft.id,
                            draft.revision,
                          );
                          pending.current = null;
                          setDraft(latest);
                          setDocument(
                            reconcileDraftWithLatest(document, latest.document),
                          );
                          setLatest(null);
                          setError("");
                        }}
                      >
                        Keep my edits against latest review
                      </button>
                    )}
                </section>
              )}
              <button
                type="button"
                onClick={() =>
                  void run(async () => {
                    await persist();
                  })
                }
              >
                Save review corrections
              </button>
              <button
                type="button"
                onClick={() => void run(() => decide("approve"))}
              >
                {!document.steps.length || !document.ingredients.length
                  ? "Save incomplete recipe"
                  : "Approve and save recipe"}
              </button>
              <button
                type="button"
                onClick={() => void run(() => decide("reject"))}
              >
                Reject import
              </button>
            </>
          )}
          <button type="button" onClick={() => void run(list)}>
            Saved imports
          </button>
        </>
      )}
    </fieldset>
  );
}
