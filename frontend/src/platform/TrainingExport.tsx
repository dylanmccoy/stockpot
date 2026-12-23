import { useCallback, useEffect, useRef, useState } from "react";
import {
  Facts,
  Lines,
  Removals,
  type Line,
  type Removal as BundleRemoval,
} from "./BundlePanel";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
import "./TrainingExport.css";

const FILE_NAME = "stockpot-training-examples-v1.jsonl";

type Reason = { code: string; message: string };
type Consent = {
  state: "allowed" | "revoked";
  version: number;
  decided_by: string;
  decided_at: string;
  reason: string | null;
};
type Case = {
  case_id: string;
  title: string | null;
  split: string;
  source_family: string;
  license: string | null;
  consent: Consent | null;
  reasons: Reason[];
};
type Manifest = {
  manifest_id: string;
  dataset_version: string;
  sealed_count: number;
  cases: Case[];
  cases_truncated: boolean;
};
type Choices = { manifests: Manifest[]; case_limit: number };
type Example = {
  schema: string;
  case_id: string;
  dataset_version: string;
  redaction: string;
  input: {
    media_type: string;
    origin: string | null;
    text: string;
    sha256: string;
  };
  target: { title: string; ingredients: Line[]; steps: Line[] } | null;
  abstention: { reason: string } | null;
  provenance: string | null;
  license: string;
};
type Removal = Omit<BundleRemoval, "kind" | "id"> & { case_id: string };
type Preview = {
  lines: Example[];
  byte_size: number;
  preview_digest: string | null;
  removals: Removal[];
  exclusions: Array<{ case_id: string; reasons: Reason[] }>;
};
type Selection = { manifest: string; cases: string[] };
/** The case that someone is about to allow, with the reason typed so far. */
type Draft = { manifest: string; id: string; reason: string };

const toggled = (ids: string[], id: string) =>
  ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];

const inWords = (reasons: Reason[]) => reasons.map((r) => r.message).join(" ");

/** Someone's decision lifts these. Every other reason stands whatever anyone allows. */
const lifted = (reason: Reason) => reason.code.startsWith("training_");

function decided(consent: Consent | null) {
  if (!consent) return "No training decision yet.";
  const { state, version, decided_by, decided_at, reason } = consent;
  return (
    `Training use ${state} by ${decided_by} on ` +
    `${new Date(decided_at).toLocaleString()} (decision ${version}).` +
    (reason === null ? "" : ` Reason: ${reason}`)
  );
}

function save(file: Blob) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = FILE_NAME;
  link.click();
  URL.revokeObjectURL(url);
}

function ExampleView({
  example,
  removals,
  reviewed,
  onReview,
}: {
  example: Example;
  removals: Removal[];
  reviewed: boolean;
  onReview: () => void;
}) {
  const { case_id, input, target, abstention } = example;
  return (
    <article aria-label={"Example " + case_id}>
      <h5>{case_id}</h5>
      <Removals
        items={removals.map(({ path, categories, count }) => ({
          kind: "case",
          id: case_id,
          path: path.replace(/^target\./, "expected."),
          categories,
          count,
        }))}
      />
      <Facts
        rows={[
          ["License", example.license],
          ["Provenance", example.provenance ?? "Not recorded"],
          ["Dataset version", example.dataset_version],
          ["Redaction rules", example.redaction],
          ["Line format", example.schema],
          ["Web address", input.origin ?? "Not recorded"],
          ["Input type", input.media_type],
          ["Input hash", input.sha256],
        ]}
      />
      <h6>Input</h6>
      <pre
        className="exact-text"
        tabIndex={0}
        role="region"
        aria-label={"Example input of " + case_id}
      >
        {input.text}
      </pre>
      {target ? (
        <>
          <h6>Target title</h6>
          <p>{target.title || "None"}</p>
          <Lines title="Target ingredients" lines={target.ingredients} />
          <Lines title="Target steps" lines={target.steps} />
        </>
      ) : (
        <>
          <h6>Abstention</h6>
          <p>
            {abstention?.reason === "no_recipe"
              ? "The right answer is that this page holds no recipe."
              : abstention?.reason}
          </p>
        </>
      )}
      <label>
        <input type="checkbox" checked={reviewed} onChange={onReview} />I
        reviewed the example {case_id}
      </label>
    </article>
  );
}

/** Asks why the case may be used. The text belongs to the panel, so a refusal keeps it. */
function AllowForm({
  caseId,
  reason,
  busy,
  onReason,
  onSave,
  onCancel,
}: {
  caseId: string;
  reason: string;
  busy: boolean;
  onReason: (reason: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const blocked = busy
    ? "Saving…"
    : reason.trim() === ""
      ? "Write a reason first."
      : "";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) onSave();
      }}
    >
      <label>
        Why {caseId} may be used for training
        <textarea
          ref={field}
          value={reason}
          maxLength={500}
          rows={2}
          onChange={(e) => onReason(e.target.value)}
        />
      </label>
      <p>
        Your household sees this reason. The file does not hold it. A later
        change to the case needs a new decision.
      </p>
      <button
        type="submit"
        aria-disabled={blocked !== ""}
        aria-describedby="training-allow-blocked"
      >
        Save consent for {caseId}
      </button>{" "}
      <button type="button" onClick={onCancel}>
        Cancel allowing {caseId}
      </button>
      <p id="training-allow-blocked" role="status">
        {blocked}
      </p>
    </form>
  );
}

function TrainingForm({ onClose }: { onClose: () => void }) {
  const { read, download, error, setError } = usePanelRequest();
  // A decision may overlap a preview, so it has its own lock.
  const { write, run, busy } = usePanelRequest();
  const [choices, setChoices] = useState<Choices | null>(null);
  const [picked, setPicked] = useState<Selection>({ manifest: "", cases: [] });
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewed, setReviewed] = useState<string[]>([]);
  const [working, setWorking] = useState<"preview" | "download" | null>(null);
  const [status, setStatus] = useState("");
  // Counts what the person did. A reply to anything but the latest is ignored.
  const latest = useRef(0);
  const latestList = useRef(0);
  // The last download without an answer. Sent again unchanged, it keeps its key and adds no second record.
  const unanswered = useRef<{ body: string; key: string } | null>(null);
  const shown = useRef(picked);
  shown.current = picked;
  // A preview is on screen or on its way.
  const pending = useRef(false);
  pending.current = preview !== null || working !== null;
  const heading = useRef<HTMLHeadingElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const decisions = useRef(new Map<string, HTMLParagraphElement>());
  const follow = useRef("");

  /** Drops the preview, its review marks and any reply still on its way. An error on screen stays. */
  const dropPreview = useCallback(() => {
    latest.current++;
    setWorking(null);
    setPreview(null);
    setReviewed([]);
    setStatus("");
  }, []);

  function forget() {
    dropPreview();
    setError("");
  }

  /** Reads the choices. Whatever no longer exists leaves the selection, and its preview with it. */
  const load = useCallback(
    async (context = "The cases could not be loaded.") => {
      const ticket = ++latestList.current;
      try {
        const next = await read<Choices>("/training-exports/choices");
        if (!next || ticket !== latestList.current) return;
        const now = shown.current;
        const manifest =
          next.manifests.find((m) => m.manifest_id === now.manifest) ??
          next.manifests[0];
        const cases = now.cases.filter(
          (id) =>
            manifest?.manifest_id === now.manifest &&
            manifest.cases.some((c) => c.case_id === id),
        );
        const gone = now.cases.filter((id) => !cases.includes(id));
        setChoices(next);
        setPicked({ manifest: manifest?.manifest_id ?? "", cases });
        if (gone.length > 0) {
          dropPreview();
          setNotice(
            `No longer available, so not selected: ${gone.join("; ")}.`,
          );
        }
      } catch (e) {
        // A refusal on screen says more than a list that then fails too.
        if (ticket === latestList.current && context)
          setError(context + " " + errorText(e));
      }
    },
    [read, setError, dropPreview],
  );

  useEffect(() => {
    heading.current?.focus();
    void load();
  }, [load]);

  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  // The button that was used has gone, so the focus moves to what it changed.
  useEffect(() => {
    if (!follow.current || draft?.id === follow.current) return;
    decisions.current.get(follow.current)?.focus();
    follow.current = "";
  }, [choices, draft]);

  const manifest = choices?.manifests.find(
    (m) => m.manifest_id === picked.manifest,
  );

  function pick(next: Selection) {
    forget();
    setNotice("");
    setPicked(next);
  }

  /** Marks one example, or takes the mark back, which also stops a download on its way. */
  function review(id: string) {
    if (working === "download") {
      latest.current++;
      setWorking(null);
    }
    setStatus("");
    setReviewed((now) => toggled(now, id));
  }

  /** Saves one decision. A preview goes only if the case is part of it. */
  const decide = (item: Case, reason?: string) =>
    run(async () => {
      const manifest_id = picked.manifest;
      setError("");
      setNotice("");
      try {
        const saved = await write<{ consent: Consent }>(
          "/training-consents/" + (reason === undefined ? "revoke" : "allow"),
          "POST",
          {
            manifest_id,
            case_id: item.case_id,
            version: item.consent?.version ?? 0,
            ...(reason === undefined ? {} : { reason }),
          },
        );
        if (!saved) return;
        const now = shown.current;
        if (now.manifest === manifest_id) {
          follow.current = item.case_id;
          if (now.cases.includes(item.case_id)) {
            if (pending.current)
              setNotice(
                `The preview was closed, because the decision about ${item.case_id} changes it.`,
              );
            dropPreview();
          }
        }
        setDraft((now) =>
          now?.id === item.case_id && now.manifest === manifest_id ? null : now,
        );
        // Shown at once, so that a list which then fails to load leaves nothing outdated.
        const reasons = item.reasons.filter((r) => !lifted(r));
        if (reason === undefined)
          reasons.push({
            code: "training_revoked",
            message: "Training use was revoked.",
          });
        setChoices(
          (now) =>
            now && {
              ...now,
              manifests: now.manifests.map((m) =>
                m.manifest_id !== manifest_id
                  ? m
                  : {
                      ...m,
                      cases: m.cases.map((c) =>
                        c.case_id === item.case_id
                          ? { ...c, consent: saved.consent, reasons }
                          : c,
                      ),
                    },
              ),
            },
        );
        await load("The decision was saved. The cases could not be reloaded.");
      } catch (e) {
        setError(
          `The decision about ${item.case_id} was not confirmed. ` +
            errorText(e),
        );
        // The typed reason stays. Without an answer the same decision can be sent again.
        if (isFinal(e)) void load("");
      }
    });

  async function act<T>(
    kind: "preview" | "download",
    send: () => Promise<T | null>,
    show: (result: T) => void,
    context: string,
  ) {
    const ticket = ++latest.current;
    setWorking(kind);
    setStatus("");
    setError("");
    try {
      const result = await send();
      if (result === null || ticket !== latest.current) return;
      setWorking(null);
      show(result);
    } catch (e) {
      if (ticket !== latest.current) return;
      setWorking(null);
      // Without an answer nothing is known to have changed, so the review stays for another try.
      if (isFinal(e)) {
        if (kind === "download") unanswered.current = null;
        forget();
        previewButton.current?.focus();
        void load("");
      }
      setError(context + " " + errorText(e));
    }
  }

  const selection = { manifest_id: picked.manifest, case_ids: picked.cases };

  const showPreview = () => {
    forget();
    return act(
      "preview",
      () => read<Preview>("/training-exports/preview", selection),
      setPreview,
      "The examples could not be previewed.",
    );
  };

  const saveFile = (digest: string) => {
    const body = {
      ...selection,
      preview_digest: digest,
      reviewed_case_ids: lines
        .map((line) => line.case_id)
        .filter((id) => reviewed.includes(id)),
    };
    const signature = JSON.stringify(body);
    if (unanswered.current?.body !== signature)
      unanswered.current = { body: signature, key: crypto.randomUUID() };
    const operation_id = unanswered.current.key;
    return act(
      "download",
      () => download("/training-exports/download", { operation_id, ...body }),
      (file) => {
        unanswered.current = null;
        save(file);
        setStatus(`${FILE_NAME} went to your browser’s downloads.`);
      },
      "The examples could not be downloaded.",
    );
  };

  const previewBlocked = !choices
    ? ""
    : picked.cases.length === 0
      ? "Choose at least one case to preview."
      : picked.cases.length > choices.case_limit
        ? `Choose at most ${choices.case_limit} cases.`
        : working === "preview"
          ? "Preparing the preview…"
          : "";
  const lines = preview?.lines ?? [];
  const unread = lines.length - reviewed.length;
  const downloadBlocked =
    unread > 0
      ? `${unread} of ${lines.length} still to review.`
      : working === "download"
        ? "Preparing the file…"
        : "";

  return (
    <section aria-label="Training examples" className="export-review">
      <h3 ref={heading} tabIndex={-1}>
        Training examples
      </h3>
      <button type="button" onClick={onClose}>
        Close training examples
      </button>
      <p>
        Every case stays out until someone in this household allows it for
        training. Then choose cases, read exactly what the file will hold and
        download it.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!choices && !error && <p>Loading cases…</p>}
      {(choices || error) && (
        <button
          type="button"
          onClick={() => {
            setError("");
            void load();
          }}
        >
          Refresh training cases
        </button>
      )}
      {choices && (
        <>
          <label>
            Dataset for training examples
            <select
              value={picked.manifest}
              onChange={(e) => {
                setDraft(null);
                pick({ manifest: e.target.value, cases: [] });
              }}
            >
              {choices.manifests.map((m) => (
                <option key={m.manifest_id}>{m.manifest_id}</option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>Training cases</legend>
            {manifest?.cases.map((item, index) => {
              const id = item.case_id;
              const fixed = item.reasons.filter((r) => !lifted(r));
              return (
                <div key={id} className="training-case">
                  <label>
                    <input
                      type="checkbox"
                      checked={picked.cases.includes(id)}
                      disabled={
                        item.reasons.length > 0 && !picked.cases.includes(id)
                      }
                      aria-describedby={"training-case-" + index}
                      onChange={() =>
                        pick({ ...picked, cases: toggled(picked.cases, id) })
                      }
                    />
                    Use {id}
                    {item.title && ` · ${item.title}`}
                  </label>
                  <p id={"training-case-" + index}>
                    {item.reasons.length > 0 && (
                      <strong>Left out. {inWords(item.reasons)} </strong>
                    )}
                    {item.split} · {item.source_family} ·{" "}
                    {item.license ?? "No license recorded"}
                  </p>
                  <p
                    tabIndex={-1}
                    ref={(node) => {
                      if (node) decisions.current.set(id, node);
                      else decisions.current.delete(id);
                    }}
                  >
                    {decided(item.consent)}
                    {fixed.length > 0 &&
                      ` It cannot be allowed. ${inWords(fixed)}`}
                  </p>
                  {draft?.id === id && draft.manifest === picked.manifest ? (
                    <AllowForm
                      caseId={id}
                      reason={draft.reason}
                      busy={busy}
                      onReason={(reason) => setDraft({ ...draft, reason })}
                      onSave={() => void decide(item, draft.reason)}
                      onCancel={() => {
                        follow.current = id;
                        setDraft(null);
                      }}
                    />
                  ) : (
                    fixed.length === 0 &&
                    item.reasons.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            manifest: picked.manifest,
                            id,
                            reason: "",
                          })
                        }
                      >
                        Allow {id} for training
                      </button>
                    )
                  )}
                  {item.consent?.state === "allowed" && (
                    <button
                      type="button"
                      aria-disabled={busy}
                      onClick={() => void decide(item)}
                    >
                      Revoke training use of {id}
                    </button>
                  )}
                </div>
              );
            })}
            {manifest?.cases_truncated && (
              <p>Showing the first {manifest.cases.length} cases.</p>
            )}
            {!!manifest?.sealed_count && (
              <p>
                Not listed: {manifest.sealed_count} held back for final testing.
              </p>
            )}
          </fieldset>
          {/* Not `disabled`, which would drop the focus when a request starts or is refused. */}
          <button
            type="button"
            ref={previewButton}
            aria-disabled={previewBlocked !== ""}
            aria-describedby="training-preview-blocked"
            onClick={() => {
              if (!previewBlocked) void showPreview();
            }}
          >
            Preview training examples
          </button>
          <p id="training-preview-blocked" role="status">
            {previewBlocked}
          </p>
        </>
      )}
      {preview && (
        <section aria-label="Training preview">
          <h4 ref={previewHeading} tabIndex={-1}>
            Training preview
          </h4>
          {preview.exclusions.length > 0 && (
            <>
              <h5>Left out</h5>
              <ul>
                {preview.exclusions.map((item) => (
                  <li key={item.case_id}>
                    {item.case_id}: {inWords(item.reasons)}
                  </li>
                ))}
              </ul>
            </>
          )}
          {lines.length === 0 ? (
            <p>No case is left, so there is nothing to download.</p>
          ) : (
            <>
              <p>
                {lines.length} {lines.length === 1 ? "example" : "examples"},{" "}
                {preview.byte_size.toLocaleString()} bytes. Everything the file
                will hold is shown below.
              </p>
              {lines.map((line) => (
                <ExampleView
                  key={line.case_id}
                  example={line}
                  removals={preview.removals.filter(
                    (r) => r.case_id === line.case_id,
                  )}
                  reviewed={reviewed.includes(line.case_id)}
                  onReview={() => review(line.case_id)}
                />
              ))}
              <p>
                The file is saved to this device. Stockpot sends it nowhere and
                trains nothing with it. Stockpot records who made the file, from
                which cases and when, without their text.
              </p>
              <button
                type="button"
                aria-disabled={downloadBlocked !== ""}
                aria-describedby="training-download-blocked"
                onClick={() => {
                  if (!downloadBlocked) void saveFile(preview.preview_digest!);
                }}
              >
                Download training examples
              </button>
              <p id="training-download-blocked" role="status">
                {downloadBlocked || status}
              </p>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              forget();
              previewButton.current?.focus();
            }}
          >
            Cancel training preview
          </button>
        </section>
      )}
    </section>
  );
}

/** Closed, this is one button. Closing drops the selection and any download on its way. */
export function TrainingExport() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open && wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return open ? (
    <TrainingForm onClose={() => setOpen(false)} />
  ) : (
    <button type="button" ref={opener} onClick={() => setOpen(true)}>
      Export training examples
    </button>
  );
}
