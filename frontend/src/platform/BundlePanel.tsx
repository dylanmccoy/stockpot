import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { RequestError } from "./api";
import { REMOVED } from "./redactionText";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
import "./BundlePanel.css";

const FILE_NAME = "stockpot-evaluation-bundle-v1.json";

type Case = {
  case_id: string;
  title: string | null;
  split: string;
  source_family: string;
  license: string | null;
  available: boolean;
  reason: string | null;
};
type Manifest = {
  manifest_id: string;
  dataset_version: string;
  sealed_count: number;
  cases: Case[];
  cases_truncated: boolean;
};
type Source = {
  import_id: string;
  title: string | null;
  state: string;
  captured_at: string;
};
type Choices = {
  manifests: Manifest[];
  imports: Source[];
  imports_truncated: boolean;
  case_limit: number;
  import_limit: number;
};
export type Line = { text: string; group: string | null };
export type Entry = {
  case_id: string;
  split: string;
  source_family: string;
  input: {
    media_type: string;
    origin: string | null;
    text: string;
    sha256: string;
  };
  expected: { title: string; ingredients: Line[]; steps: Line[] };
  verification: {
    review_level: string;
    correction_origin: string | null;
    verified_by: string;
    verified_at: string;
    reason: string;
  };
  provenance: string | null;
  license: string | null;
  versions: { dataset: string; scorer: string; redaction: string };
  digest: string;
};
export type Attachment = { media_type: string; text: string; sha256: string };
type Kind = "case" | "import";
export type Removal = {
  kind: Kind;
  id: string;
  path: string;
  categories: string[];
  count: number;
};
type Preview = {
  bundle: { entries: Entry[]; attachments: Attachment[] } | null;
  attachment_import_ids: string[];
  byte_size: number;
  preview_digest: string | null;
  removals: Removal[];
  exclusions: Array<{ kind: Kind; id: string; message: string }>;
};
/** The IDs of cases, and of the imports whose saved source is attached. */
type Picked = { cases: string[]; imports: string[] };
type Selection = Picked & { manifest: string };

const nothing: Picked = { cases: [], imports: [] };
const stateWords: Record<string, string> = {
  review: "in review",
  approved: "approved",
  rejected: "rejected",
};
const noLicense = "No license recorded";

const toggled = (ids: string[], id: string) =>
  ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];

/** "expected.steps[0].text" reads as "Step 1". */
function place(path: string) {
  const line = path.match(/^expected\.(ingredient|step)s\[(\d+)\]\.(\w+)$/);
  if (line) {
    const name = `${line[1]} ${Number(line[2]) + 1}`;
    return line[3] === "group"
      ? "Group of " + name
      : name[0].toUpperCase() + name.slice(1);
  }
  return (
    {
      "input.text": "Input",
      "input.origin": "Web address",
      "expected.title": "Title",
      "verification.verified_by": "Verified by",
      "verification.reason": "Reason for verifying",
      provenance: "Provenance",
      license: "License",
      text: "Source text",
    }[path] ?? path
  );
}

export function Removals({ items }: { items: Removal[] }) {
  return (
    <>
      <p>
        {items.length ? "Removed:" : "Nothing matched the removal patterns."}
      </p>
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.path}>
              {place(item.path)}:{" "}
              {item.categories.map((name) => REMOVED[name] ?? name).join(", ")}{" "}
              ({item.count})
            </li>
          ))}
        </ul>
      )}
      <p>Names and private notes are not detected.</p>
    </>
  );
}

export function Lines({ title, lines }: { title: string; lines: Line[] }) {
  return (
    <>
      <h6>{title}</h6>
      {lines.length === 0 ? (
        <p>None</p>
      ) : (
        <ol>
          {lines.map((line, index) => (
            <li key={index}>
              {line.text}
              {line.group !== null && <> (group: {line.group})</>}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

export function Facts({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Reviewed({
  name,
  checked,
  onChange,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label>
      <input type="checkbox" checked={checked} onChange={onChange} />I reviewed{" "}
      {name}
    </label>
  );
}

/** Everything the file holds about one case. `children` shows its answers. */
export function EntryView({
  entry,
  name = entry.case_id,
  removals,
  reviewed,
  onReview,
  children,
}: {
  entry: Omit<Entry, "expected">;
  /** What to call the case on screen, if its ID says little. */
  name?: string;
  removals: Removal[];
  reviewed: boolean;
  onReview: () => void;
  children: ReactNode;
}) {
  const { input, verification, versions } = entry;
  return (
    <article aria-label={"Case " + name}>
      <h5>{name}</h5>
      <Removals items={removals} />
      <Facts
        rows={[
          ["Case ID", entry.case_id],
          ["Split", entry.split],
          ["Family", entry.source_family],
          ["License", entry.license ?? noLicense],
          ["Provenance", entry.provenance ?? "Not recorded"],
          ["Review level", verification.review_level],
          ["Verified by", verification.verified_by],
          ["Verified at", verification.verified_at],
          ["Reason for verifying", verification.reason],
          ["Correction", verification.correction_origin ?? "None"],
          ["Dataset version", versions.dataset],
          ["Scorer", versions.scorer],
          ["Redaction rules", versions.redaction],
          ["Web address", input.origin ?? "Not recorded"],
          ["Input type", input.media_type],
          ["Input hash", input.sha256],
          ["Entry digest", entry.digest],
        ]}
      />
      <h6>Input</h6>
      <pre
        className="exact-text"
        tabIndex={0}
        role="region"
        aria-label={"Input of " + name}
      >
        {input.text}
      </pre>
      {children}
      <Reviewed name={name} checked={reviewed} onChange={onReview} />
    </article>
  );
}

function SourceView({
  source,
  name,
  removals,
  reviewed,
  onReview,
}: {
  source: Attachment;
  name: string;
  removals: Removal[];
  reviewed: boolean;
  onReview: () => void;
}) {
  return (
    <article aria-label={"Source " + name}>
      <h5>Source {name}</h5>
      <p>This name is shown here only. The file holds the text below.</p>
      <Removals items={removals} />
      <Facts
        rows={[
          ["Type", source.media_type],
          ["Text hash", source.sha256],
        ]}
      />
      <pre
        className="exact-text"
        tabIndex={0}
        role="region"
        aria-label={"Text of the source " + name}
      >
        {source.text}
      </pre>
      <Reviewed
        name={"the source " + name}
        checked={reviewed}
        onChange={onReview}
      />
    </article>
  );
}

/** Two sources can share a title and a time, so a repeated name also gets part of its ID. */
function sourceNames(sources: Source[]) {
  const plain = (source: Source) =>
    `${source.title ?? "Untitled"}, saved ${new Date(source.captured_at).toLocaleString()}`;
  const count = new Map<string, number>();
  for (const source of sources)
    count.set(plain(source), (count.get(plain(source)) ?? 0) + 1);
  return new Map(
    sources.map((source) => [
      source.import_id,
      count.get(plain(source)) === 1
        ? plain(source)
        : `${plain(source)} (${source.import_id.slice(0, 8)})`,
    ]),
  );
}

export function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function BundleForm({ onClose }: { onClose: () => void }) {
  const { read, download, error, setError } = usePanelRequest();
  const [choices, setChoices] = useState<Choices | null>(null);
  const [picked, setPicked] = useState<Selection>({ manifest: "", ...nothing });
  const [dropped, setDropped] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reviewed, setReviewed] = useState(nothing);
  const [working, setWorking] = useState<"preview" | "export" | null>(null);
  const [status, setStatus] = useState("");
  // Counts what the person did. A reply to anything but the latest is ignored.
  const latest = useRef(0);
  const latestList = useRef(0);
  // What the last render showed, for a list that arrives later.
  const shown = useRef({ choices, picked });
  shown.current = { choices, picked };
  const heading = useRef<HTMLHeadingElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);

  /** Forget the preview, its review marks and any reply still on its way. */
  function forget() {
    latest.current++;
    setWorking(null);
    setPreview(null);
    setReviewed(nothing);
    setStatus("");
    setError("");
  }

  /** Reads the choices. Whatever no longer exists leaves the selection. A refusal on screen stays. */
  const load = useCallback(
    async (afterRefusal = false) => {
      const ticket = ++latestList.current;
      try {
        // The list is cut short, so the chosen sources are asked for by ID.
        const wanted = shown.current.picked.imports
          .slice(0, 100)
          .map((id) => "import_id=" + encodeURIComponent(id));
        const next = await read<Choices>(
          "/evaluation-bundles/choices" +
            (wanted.length ? "?" + wanted.join("&") : ""),
        );
        if (!next || ticket !== latestList.current) return;
        const { choices: before, picked: now } = shown.current;
        const manifest =
          next.manifests.find((m) => m.manifest_id === now.manifest) ??
          next.manifests[0];
        const cases = now.cases.filter(
          (id) =>
            manifest?.manifest_id === now.manifest &&
            manifest.cases.some((c) => c.case_id === id),
        );
        const imports = now.imports.filter((id) =>
          next.imports.some((s) => s.import_id === id),
        );
        const names = sourceNames(before?.imports ?? []);
        const gone = [
          ...now.cases.filter((id) => !cases.includes(id)),
          ...now.imports
            .filter((id) => !imports.includes(id))
            .map((id) => names.get(id) ?? id),
        ];
        setChoices(next);
        setPicked({ manifest: manifest?.manifest_id ?? "", cases, imports });
        if (gone.length > 0)
          setDropped(
            `No longer available, so not selected: ${gone.join("; ")}.`,
          );
      } catch (e) {
        if (ticket === latestList.current && !afterRefusal)
          setError("The cases could not be loaded. " + errorText(e));
      }
    },
    [read, setError],
  );

  useEffect(() => {
    heading.current?.focus();
    void load();
  }, [load]);

  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  const manifest = choices?.manifests.find(
    (m) => m.manifest_id === picked.manifest,
  );
  const names = sourceNames(choices?.imports ?? []);
  const nameOf = (kind: Kind, id: string) =>
    kind === "case" ? id : "Source " + (names.get(id) ?? id);
  const selection = {
    manifest_id: picked.manifest,
    case_ids: picked.cases,
    import_ids: picked.imports,
  };

  function pick(next: Selection) {
    forget();
    setDropped("");
    setPicked(next);
  }

  /** Marks one item, or takes the mark back, which also stops a download on its way. */
  function review(kind: keyof Picked, id: string) {
    if (working === "export") {
      latest.current++;
      setWorking(null);
    }
    setStatus("");
    setReviewed((now) => ({ ...now, [kind]: toggled(now[kind], id) }));
  }

  async function act<T>(
    kind: "preview" | "export",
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
      if (isFinal(e) || (e instanceof RequestError && e.status === 503)) {
        forget();
        previewButton.current?.focus();
        void load(true);
      }
      let reason = errorText(e);
      for (const id of picked.imports)
        reason = reason.split(id).join(names.get(id) ?? id);
      setError(context + " " + reason);
    }
  }

  const showPreview = () => {
    forget();
    return act(
      "preview",
      () => read<Preview>("/evaluation-bundles/preview", selection),
      setPreview,
      "The bundle could not be previewed.",
    );
  };

  const exportFile = (digest: string) =>
    act(
      "export",
      () =>
        download("/evaluation-bundles/export", {
          ...selection,
          preview_digest: digest,
          reviewed_case_ids: reviewed.cases,
          reviewed_import_ids: reviewed.imports,
        }),
      (file) => {
        save(file, FILE_NAME);
        setStatus(`${FILE_NAME} went to your browser’s downloads.`);
      },
      "The bundle could not be downloaded.",
    );

  const previewBlocked = !choices
    ? ""
    : picked.cases.length === 0
      ? "Choose at least one case to preview."
      : picked.cases.length > choices.case_limit
        ? `Choose at most ${choices.case_limit} cases.`
        : picked.imports.length > choices.import_limit
          ? `Choose at most ${choices.import_limit} sources.`
          : working === "preview"
            ? "Preparing the preview…"
            : "";
  const { entries = [], attachments = [] } = preview?.bundle ?? {};
  const unread =
    entries.length +
    attachments.length -
    reviewed.cases.length -
    reviewed.imports.length;
  const downloadBlocked =
    unread > 0
      ? `${unread} of ${entries.length + attachments.length} still to review.`
      : working === "export"
        ? "Preparing the file…"
        : "";
  const removalsOf = (kind: Kind, id: string) =>
    preview?.removals.filter((r) => r.kind === kind && r.id === id) ?? [];

  return (
    <section aria-label="Evaluation bundle" className="export-review">
      <h3 ref={heading} tabIndex={-1}>
        Export cases
      </h3>
      <button type="button" onClick={onClose}>
        Close export
      </button>
      <p>
        Choose verified cases, read exactly what the file will hold, then
        download it.
      </p>
      {error && <p role="alert">{error}</p>}
      {dropped && <p role="status">{dropped}</p>}
      {!choices ? (
        error ? (
          <button
            type="button"
            onClick={() => {
              setError("");
              void load();
            }}
          >
            Retry loading cases
          </button>
        ) : (
          <p>Loading cases…</p>
        )
      ) : (
        <>
          <label>
            Dataset to export from
            <select
              value={picked.manifest}
              onChange={(e) =>
                pick({ ...picked, manifest: e.target.value, cases: [] })
              }
            >
              {choices.manifests.map((m) => (
                <option key={m.manifest_id}>{m.manifest_id}</option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>Cases</legend>
            {manifest?.cases.map((item, index) => (
              <div key={item.case_id} className="bundle-choice">
                <label>
                  <input
                    type="checkbox"
                    checked={picked.cases.includes(item.case_id)}
                    disabled={
                      !item.available && !picked.cases.includes(item.case_id)
                    }
                    aria-describedby={"bundle-case-" + index}
                    onChange={() =>
                      pick({
                        ...picked,
                        cases: toggled(picked.cases, item.case_id),
                      })
                    }
                  />
                  {item.case_id}
                  {item.title && ` · ${item.title}`}
                </label>
                <p id={"bundle-case-" + index}>
                  {!item.available && (
                    <strong>Not available. {item.reason} </strong>
                  )}
                  {item.split} · {item.source_family} ·{" "}
                  {item.license ?? noLicense}
                </p>
              </div>
            ))}
            {manifest?.cases_truncated && (
              <p>Showing the first {manifest.cases.length} cases.</p>
            )}
            {!!manifest?.sealed_count && (
              <p>
                Not listed: {manifest.sealed_count} held back for final testing.
              </p>
            )}
          </fieldset>
          <fieldset>
            <legend>Saved sources to attach (optional)</legend>
            <p>
              A source is the page or text an import was made from. It can hold
              private wording, so each one needs its own review.
            </p>
            {choices.imports.length === 0 && <p>No saved sources.</p>}
            {choices.imports.map((item) => (
              <div key={item.import_id} className="bundle-choice">
                <label>
                  <input
                    type="checkbox"
                    checked={picked.imports.includes(item.import_id)}
                    onChange={() =>
                      pick({
                        ...picked,
                        imports: toggled(picked.imports, item.import_id),
                      })
                    }
                  />
                  Attach {names.get(item.import_id)}
                </label>
                <p>Import {stateWords[item.state] ?? item.state}</p>
              </div>
            ))}
            {choices.imports_truncated && (
              <p>Only the latest sources are listed.</p>
            )}
          </fieldset>
          {/* Not `disabled`, which would drop the focus when a request starts or is refused. */}
          <button
            type="button"
            ref={previewButton}
            aria-disabled={previewBlocked !== ""}
            aria-describedby="bundle-preview-blocked"
            onClick={() => {
              if (!previewBlocked) void showPreview();
            }}
          >
            Preview bundle
          </button>
          <p id="bundle-preview-blocked" role="status">
            {previewBlocked}
          </p>
        </>
      )}
      {preview && (
        <section aria-label="Bundle preview">
          <h4 ref={previewHeading} tabIndex={-1}>
            Bundle preview
          </h4>
          {preview.exclusions.length > 0 && (
            <>
              <h5>Left out</h5>
              <ul>
                {preview.exclusions.map((item) => (
                  <li key={item.kind + item.id}>
                    {nameOf(item.kind, item.id)}: {item.message}
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.bundle === null ? (
            <p>No case is left, so there is nothing to download.</p>
          ) : (
            <>
              <p>
                {entries.length} {entries.length === 1 ? "case" : "cases"} and{" "}
                {attachments.length}{" "}
                {attachments.length === 1 ? "source" : "sources"},{" "}
                {preview.byte_size.toLocaleString()} bytes. Everything the file
                will hold is shown below.
              </p>
              {entries.map((entry) => (
                <EntryView
                  key={entry.case_id}
                  entry={entry}
                  removals={removalsOf("case", entry.case_id)}
                  reviewed={reviewed.cases.includes(entry.case_id)}
                  onReview={() => review("cases", entry.case_id)}
                >
                  <h6>Expected title</h6>
                  <p>{entry.expected.title}</p>
                  <Lines
                    title="Expected ingredients"
                    lines={entry.expected.ingredients}
                  />
                  <Lines title="Expected steps" lines={entry.expected.steps} />
                </EntryView>
              ))}
              {attachments.map((source, index) => {
                const id = preview.attachment_import_ids[index];
                return (
                  <SourceView
                    key={id}
                    source={source}
                    name={names.get(id) ?? id}
                    removals={removalsOf("import", id)}
                    reviewed={reviewed.imports.includes(id)}
                    onReview={() => review("imports", id)}
                  />
                );
              })}
              <p>
                The file is saved to this device. Stockpot sends it nowhere.
              </p>
              <button
                type="button"
                aria-disabled={downloadBlocked !== ""}
                aria-describedby="bundle-download-blocked"
                onClick={() => {
                  if (!downloadBlocked)
                    void exportFile(preview.preview_digest!);
                }}
              >
                Download bundle
              </button>
              <p id="bundle-download-blocked" role="status">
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
            Cancel preview
          </button>
        </section>
      )}
    </section>
  );
}

/** Closed, this is one button. Closing drops the selection and any download on its way. */
export function BundlePanel() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open && wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return open ? (
    <BundleForm onClose={() => setOpen(false)} />
  ) : (
    <button type="button" ref={opener} onClick={() => setOpen(true)}>
      Export cases
    </button>
  );
}
