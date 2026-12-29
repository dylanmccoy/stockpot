import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { RequestError, type Reply } from "./api";
import { Button } from "./parts/Button";
import { Checkbox } from "./parts/Checkbox";
import { Select } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Failed, Loading } from "./parts/States";
import { Exact } from "./QueuedRun";
import { REMOVED } from "./redactionText";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
import { focusInView } from "./steadyPage";

const FILE_NAME = "stockpot-evaluation-bundle-v1.json";

type Choices = Reply<"BundleChoices">;
type Source = Reply<"BundleSource">;
type Preview = Reply<"BundlePreview">;
type Removal = Reply<"TextRemoval">;
type Kind = Removal["kind"];
export type Line = Reply<"ReviewedLine">;
/** The IDs of cases, and of the imports whose saved source is attached. */
type Picked = { cases: string[]; imports: string[] };
type Selection = Picked & { manifest: string };

const nothing: Picked = { cases: [], imports: [] };
const stateWords: Record<string, string> = {
  review: "in review",
  approved: "approved",
  rejected: "rejected",
};
export const noLicense = "No license recorded";

export const toggled = (ids: string[], id: string) =>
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

/**
 * A button that says why it is off, and what it did. While it is off it keeps the focus, which a
 * request that starts or is refused would otherwise drop.
 */
export function Action({
  blocked,
  said = "",
  quiet,
  about,
  children,
  ...button
}: {
  /** Why it is off, or an empty text. */
  blocked: string;
  said?: string;
  /** The reason changes with each key, so a screen reader reads it only at the button. */
  quiet?: boolean;
  /** The ID of its words. Two on one page need two. */
  about: string;
  children: ReactNode;
  look?: "main" | "plain";
  type?: "submit";
  ref?: Ref<HTMLButtonElement>;
  onClick?: () => void;
}) {
  return (
    <div className="grid max-w-full justify-items-start gap-1">
      <Button
        {...button}
        disabled={blocked !== ""}
        focusableWhenDisabled
        aria-describedby={about}
      >
        {children}
      </Button>
      <p id={about} role={quiet ? undefined : "status"}>
        {blocked || said}
      </p>
    </div>
  );
}

/** A choice from a list, with what to know about it. `children` stands below. */
export const Choice = ({ children }: { children: ReactNode }) => (
  <div className="grid w-full justify-items-start gap-1 border-t border-line pt-2">
    {children}
  </div>
);
/** Text below a checkbox starts where its words start. */
export const BELOW = "pl-10";

export const LeftOut = ({
  items,
}: {
  items: Array<{ id: string; words: string }>;
}) =>
  items.length > 0 && (
    <>
      <h3 className="text-lg font-bold">Left out</h3>
      <ul className="grid gap-1">
        {items.map(({ id, words }) => (
          <li key={id}>{words}</li>
        ))}
      </ul>
    </>
  );

export function Removals({
  items,
}: {
  items: Array<Pick<Removal, "path" | "categories" | "count">>;
}) {
  return (
    <div>
      <p>
        {items.length ? "Removed:" : "Nothing matched the removal patterns."}
      </p>
      {items.length > 0 && (
        <ul className="list-disc pl-6">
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
    </div>
  );
}

/** The heading of one part of a case. */
export const Subhead = ({ children }: { children: ReactNode }) => (
  <h4 className="font-bold">{children}</h4>
);

// Every space and line break counts below, because a file holds exactly this text.

export function Lines({ title, lines }: { title: string; lines: Line[] }) {
  return (
    <div className="grid gap-1">
      <Subhead>{title}</Subhead>
      {lines.length === 0 ? (
        <p>None</p>
      ) : (
        <ol className="list-decimal pl-8">
          {lines.map((line, index) => (
            <li key={index} className="whitespace-pre-wrap">
              {line.text}
              {line.group !== null && <> (group: {line.group})</>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function Titled({ name, title }: { name: string; title: string }) {
  return (
    <div className="grid gap-1">
      <Subhead>{name}</Subhead>
      <p className="whitespace-pre-wrap">{title}</p>
    </div>
  );
}

export function Facts({
  rows,
  label,
}: {
  rows: Array<[string, string]>;
  /** What they are about, if nothing above them says so. */
  label?: string;
}) {
  return (
    <dl aria-label={label} className="grid gap-x-6 gap-y-2 md:grid-cols-2">
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt className="font-semibold">{name}</dt>
          <dd className="whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One case, example or source of a file, with all that the file holds about it. */
export function Item({
  label,
  title,
  children,
}: {
  label: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <article
      aria-label={label}
      className="grid w-full gap-3 border-t border-line pt-4"
    >
      <h3 className="text-lg leading-snug font-bold">{title}</h3>
      {children}
    </article>
  );
}

const Reviewed = ({
  name,
  checked,
  onChange,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
}) => (
  <Checkbox checked={checked} onChange={onChange}>
    I reviewed {name}
  </Checkbox>
);

/** Everything the file holds about one case. `children` shows its answers. */
export function EntryView({
  entry,
  name = entry.case_id,
  removals,
  reviewed,
  onReview,
  children,
}: {
  entry: Omit<Reply<"BundleEntry">, "expected">;
  /** What to call the case on screen, if its ID says little. */
  name?: string;
  removals: Removal[];
  reviewed: boolean;
  onReview: () => void;
  children: ReactNode;
}) {
  const { input, verification, versions } = entry;
  return (
    <Item label={"Case " + name} title={name}>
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
      <Subhead>Input</Subhead>
      <Exact label={"Input of " + name}>{input.text}</Exact>
      {children}
      <Reviewed name={name} checked={reviewed} onChange={onReview} />
    </Item>
  );
}

function SourceView({
  source,
  name,
  removals,
  reviewed,
  onReview,
}: {
  source: Reply<"BundleAttachment">;
  name: string;
  removals: Removal[];
  reviewed: boolean;
  onReview: () => void;
}) {
  return (
    <Item label={"Source " + name} title={"Source " + name}>
      <p>This name is shown here only. The file holds the text below.</p>
      <Removals items={removals} />
      <Facts
        rows={[
          ["Type", source.media_type],
          ["Text hash", source.sha256],
        ]}
      />
      <Exact label={"Text of the source " + name}>{source.text}</Exact>
      <Reviewed
        name={"the source " + name}
        checked={reviewed}
        onChange={onReview}
      />
    </Item>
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

/** Choose cases and saved sources, read the file, download it. Nothing is kept once this is left. */
export function BundlePanel() {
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
        focusInView(previewButton.current);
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

  // A refusal takes the preview away, so it shows at the button that makes another.
  const problem = error && <Problem>{error}</Problem>;

  return (
    <div className="grid gap-4 wrap-anywhere">
      <p className="max-w-text">
        Choose verified cases, read exactly what the file will hold, then
        download it.
      </p>
      {!choices ? (
        error ? (
          <Failed title={error}>
            <Button
              onClick={() => {
                setError("");
                void load();
              }}
            >
              Retry loading cases
            </Button>
          </Failed>
        ) : (
          <Loading words="Loading cases…" />
        )
      ) : (
        <Section title="What to export">
          <Select
            label="Dataset to export from"
            className="w-full max-w-text"
            value={picked.manifest}
            onChange={(e) =>
              pick({ ...picked, manifest: e.target.value, cases: [] })
            }
          >
            {choices.manifests.map((m) => (
              <option key={m.manifest_id}>{m.manifest_id}</option>
            ))}
          </Select>
          <fieldset className="grid w-full gap-2">
            <legend className="mb-2 text-lg font-bold">Cases</legend>
            {manifest?.cases.map((item, index) => (
              <Choice key={item.case_id}>
                <Checkbox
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
                >
                  {item.case_id}
                  {item.title && ` · ${item.title}`}
                </Checkbox>
                <p id={"bundle-case-" + index} className={BELOW}>
                  {!item.available && (
                    <strong className="font-bold">
                      Not available. {item.reason}{" "}
                    </strong>
                  )}
                  {item.split} · {item.source_family} ·{" "}
                  {item.license ?? noLicense}
                </p>
              </Choice>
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
          <fieldset className="grid w-full gap-2">
            <legend className="mb-2 text-lg font-bold">
              Saved sources to attach (optional)
            </legend>
            <p className="max-w-text">
              A source is the page or text an import was made from. It can hold
              private wording, so each one needs its own review.
            </p>
            {choices.imports.length === 0 && <p>No saved sources.</p>}
            {choices.imports.map((item) => (
              <Choice key={item.import_id}>
                <Checkbox
                  checked={picked.imports.includes(item.import_id)}
                  onChange={() =>
                    pick({
                      ...picked,
                      imports: toggled(picked.imports, item.import_id),
                    })
                  }
                >
                  Attach {names.get(item.import_id)}
                </Checkbox>
                <p className={BELOW}>
                  Import {stateWords[item.state] ?? item.state}
                </p>
              </Choice>
            ))}
            {choices.imports_truncated && (
              <p>Only the latest sources are listed.</p>
            )}
          </fieldset>
          {!preview && problem}
          {dropped && <p role="status">{dropped}</p>}
          <Action
            ref={previewButton}
            look="main"
            about="bundle-preview-blocked"
            blocked={previewBlocked}
            onClick={() => void showPreview()}
          >
            Preview bundle
          </Action>
        </Section>
      )}
      {preview && (
        <Section title="Bundle preview" headingRef={previewHeading}>
          <LeftOut
            items={preview.exclusions.map((item) => ({
              id: item.kind + item.id,
              words: `${nameOf(item.kind, item.id)}: ${item.message}`,
            }))}
          />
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
                  <Titled name="Expected title" title={entry.expected.title} />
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
              {problem}
              <Action
                look="main"
                about="bundle-download-blocked"
                blocked={downloadBlocked}
                said={status}
                onClick={() => void exportFile(preview.preview_digest!)}
              >
                Download bundle
              </Action>
            </>
          )}
          <Button
            onClick={() => {
              forget();
              focusInView(previewButton.current);
            }}
          >
            Cancel preview
          </Button>
        </Section>
      )}
    </div>
  );
}
