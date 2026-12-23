import {
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import { Facts, Lines, type Attachment, type Entry } from "./BundlePanel";
import {
  counted,
  namespaceName,
  type Namespace,
  type useNamespaces,
} from "./namespaces";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";
import "./BundleImport.css";

const IMPORT = "/evaluation-bundles/import";
const BYTE_LIMIT = 10 * 1024 * 1024;

type Checked = {
  dataset_version: string;
  byte_size: number;
  case_count: number;
  attachment_count: number;
  split_counts: Record<string, number>;
  cases: Array<{
    case_id: string;
    title: string;
    split: string;
    source_family: string;
    license: string | null;
    verified_by: string;
    verified_at: string;
  }>;
};
type Problem = { field: string; message: string };
type Chosen = { name: string; bytes: ArrayBuffer };
type Opened = Namespace & { entries: Entry[]; attachments: Attachment[] };
/** An import whose answer never came, with the key that finds it again. */
type Unsettled = { bytes: ArrayBuffer; key: string };
type Imported = ReturnType<typeof useNamespaces>;

const noLicense = "No license recorded";

function sameBytes(a: ArrayBuffer, b: ArrayBuffer) {
  if (a.byteLength !== b.byteLength) return false;
  const [left, right] = [new Uint8Array(a), new Uint8Array(b)];
  return left.every((byte, index) => byte === right[index]);
}

function Problems({
  items,
  truncated,
}: {
  items: Problem[];
  truncated: boolean;
}) {
  return (
    <section aria-label="Problems in the file">
      <h4>Problems in the file</h4>
      <ul>
        {items.map((item, index) => (
          <li key={index}>
            <code>{item.field || "Whole file"}</code>: {item.message}
          </li>
        ))}
      </ul>
      {truncated && <p>Only the first {items.length} problems are listed.</p>}
    </section>
  );
}

function CheckedFile({
  name,
  checked,
  heading,
}: {
  name: string;
  checked: Checked;
  heading: RefObject<HTMLHeadingElement>;
}) {
  return (
    <section aria-label="Cases in the file">
      <h4 ref={heading} tabIndex={-1}>
        Cases in {name}
      </h4>
      <p>
        {counted(checked.case_count, "case")} and{" "}
        {counted(checked.attachment_count, "source")} from{" "}
        {checked.dataset_version}, {counted(checked.byte_size, "byte")}. By
        split:{" "}
        {Object.entries(checked.split_counts)
          .map(([split, count]) => `${count} ${split}`)
          .join(", ")}
        .
      </p>
      <ul>
        {checked.cases.map((item) => (
          <li key={item.case_id} aria-label={"Case " + item.case_id}>
            <strong>{item.case_id}</strong> · {item.title}
            <p>
              {item.split} · {item.source_family} · {item.license ?? noLicense}
            </p>
            <p>
              The file says {item.verified_by} verified it at {item.verified_at}
              .
            </p>
          </li>
        ))}
      </ul>
      <p>
        The digests in the file match its contents. They do not show who made
        it. Its license and verification are claims in the file that Stockpot
        has not checked.
      </p>
    </section>
  );
}

function PlainText({ label, text }: { label: string; text: string }) {
  return (
    <pre className="exact-text" tabIndex={0} role="region" aria-label={label}>
      {text}
    </pre>
  );
}

function OpenedNamespace({
  opened,
  heading,
  onClose,
}: {
  opened: Opened;
  heading: RefObject<HTMLHeadingElement>;
  onClose: () => void;
}) {
  const name = namespaceName(opened);
  return (
    <section aria-label="Opened imported cases">
      <h4 ref={heading} tabIndex={-1}>
        {name}
      </h4>
      <button type="button" onClick={onClose}>
        Close {name}
      </button>
      <p>
        Everything below is what the file says. Stockpot has not checked its
        license or verification.
      </p>
      {opened.entries.map(({ case_id, input, expected, ...entry }) => (
        <article key={case_id} aria-label={"Imported case " + case_id}>
          <h5>{case_id}</h5>
          <Facts
            rows={[
              ["Split", entry.split],
              ["Family", entry.source_family],
              ["License, by the file", entry.license ?? noLicense],
              ["Provenance, by the file", entry.provenance ?? "Not recorded"],
              ["Review level, by the file", entry.verification.review_level],
              ["Verified by, by the file", entry.verification.verified_by],
              ["Verified at, by the file", entry.verification.verified_at],
              ["Reason, by the file", entry.verification.reason],
              ["Correction", entry.verification.correction_origin ?? "None"],
              ["Dataset version", entry.versions.dataset],
              ["Scorer", entry.versions.scorer],
              ["Redaction rules", entry.versions.redaction],
              ["Web address", input.origin ?? "Not recorded"],
              ["Input type", input.media_type],
              ["Input hash", input.sha256],
              ["Entry digest", entry.digest],
            ]}
          />
          <h6>Input</h6>
          <PlainText label={"Imported input of " + case_id} text={input.text} />
          <h6>Expected title</h6>
          <p>{expected.title}</p>
          <Lines title="Expected ingredients" lines={expected.ingredients} />
          <Lines title="Expected steps" lines={expected.steps} />
        </article>
      ))}
      {opened.attachments.map((source, index) => (
        <article key={index} aria-label={"Imported source " + (index + 1)}>
          <h5>Source {index + 1}</h5>
          <Facts
            rows={[
              ["Type", source.media_type],
              ["Text hash", source.sha256],
            ]}
          />
          <PlainText
            label={"Text of imported source " + (index + 1)}
            text={source.text}
          />
        </article>
      ))}
    </section>
  );
}

/** The household's imports. One opens at a time, and only the last one asked for is shown. */
function ImportedList({ imported }: { imported: Imported }) {
  const { read, error, setError } = usePanelRequest();
  const [opened, setOpened] = useState<Opened | null>(null);
  const latest = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (opened) heading.current?.focus();
  }, [opened]);

  async function open(item: Namespace) {
    const ticket = ++latest.current;
    setError("");
    try {
      const next = await read<Opened>(
        "/evaluation-namespaces/" + encodeURIComponent(item.namespace_id),
      );
      if (next && ticket === latest.current) setOpened(next);
    } catch (e) {
      if (ticket === latest.current)
        setError(`${namespaceName(item)} could not be opened. ${errorText(e)}`);
    }
  }

  return (
    <>
      <h4 ref={list} tabIndex={-1}>
        Imported cases
      </h4>
      <p>
        They can be replayed offline here and are used for nothing else. They
        cannot be changed or deleted.
      </p>
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={() => void imported.reload()}>
        Refresh imported cases
      </button>
      {imported.loading && <p>Loading imported cases…</p>}
      {!imported.loading && !imported.error && imported.items.length === 0 && (
        <p>Nothing imported yet.</p>
      )}
      <ul>
        {imported.items.map((item) => (
          <li key={item.namespace_id}>
            <button type="button" onClick={() => void open(item)}>
              Open {namespaceName(item)}
            </button>{" "}
            {new Date(item.created_at).toLocaleString()}
          </li>
        ))}
      </ul>
      {imported.truncated && (
        <p>
          Only the latest {imported.items.length} imports are listed and can be
          replayed here.
        </p>
      )}
      {opened && (
        <OpenedNamespace
          opened={opened}
          heading={heading}
          onClose={() => {
            latest.current++;
            setOpened(null);
            list.current?.focus();
          }}
        />
      )}
    </>
  );
}

function ImportForm({
  imported,
  unsettled,
  onClose,
}: {
  imported: Imported;
  unsettled: MutableRefObject<Unsettled[]>;
  onClose: () => void;
}) {
  const { upload, error, setError } = usePanelRequest();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [problems, setProblems] = useState<{
    items: Problem[];
    truncated: boolean;
  } | null>(null);
  const [working, setWorking] = useState<"check" | "import" | null>(null);
  const [status, setStatus] = useState("");
  // Counts what the person did. A reply to anything but the latest is ignored.
  const latest = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const checkedHeading = useRef<HTMLHeadingElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    if (checked) checkedHeading.current?.focus();
  }, [checked]);

  /** Forget the file and any reply still on its way. An import sent without an answer may be saved. */
  function forget() {
    latest.current++;
    setStatus(
      chosen && unsettled.current.some((one) => one.bytes === chosen.bytes)
        ? `The import of ${chosen.name} had already been sent, so it may be saved. Refresh the imported cases to see.`
        : "",
    );
    setChosen(null);
    setChecked(null);
    setProblems(null);
    setWorking(null);
    setError("");
  }

  /** Shows what a refusal names in the file. True if it named anything. */
  function showProblems(e: unknown) {
    const why = whyRefused(e);
    if (why?.code !== "invalid_request" || !why.fields?.length) return false;
    setChecked(null);
    setProblems({
      items: why.fields as Problem[],
      truncated: why.fields_truncated ?? false,
    });
    return true;
  }

  async function check(file: Chosen, ticket: number) {
    setWorking("check");
    setError("");
    try {
      const result = await upload<Checked>(IMPORT + "/preview", file.bytes);
      if (!result || ticket !== latest.current) return;
      setChecked(result);
    } catch (e) {
      if (ticket !== latest.current) return;
      if (!showProblems(e))
        setError(`${file.name} could not be checked. ${errorText(e)}`);
    }
    setWorking(null);
  }

  async function choose(file: File | undefined) {
    forget();
    const ticket = latest.current;
    if (!file) return;
    if (file.size > BYTE_LIMIT) {
      setError(`${file.name} is larger than 10 MiB, so it cannot be imported.`);
      return;
    }
    let bytes: ArrayBuffer;
    try {
      // Read once. The import sends these bytes, whatever happens to the file.
      bytes = await file.arrayBuffer();
    } catch {
      if (ticket === latest.current)
        setError(`${file.name} could not be read. Choose it again.`);
      return;
    }
    if (ticket !== latest.current) return;
    const next = { name: file.name, bytes };
    setChosen(next);
    await check(next, ticket);
  }

  async function send(file: Chosen) {
    const ticket = ++latest.current;
    const same = (one: Unsettled) => sameBytes(one.bytes, file.bytes);
    const key = unsettled.current.find(same)?.key ?? crypto.randomUUID();
    const others = () => unsettled.current.filter((one) => one.key !== key);
    unsettled.current = [...others(), { bytes: file.bytes, key }];
    const settle = () => {
      unsettled.current = others();
    };
    setWorking("import");
    setStatus("");
    setError("");
    try {
      const saved = await upload<Omit<Namespace, "created_at" | "byte_size">>(
        IMPORT,
        file.bytes,
        { "X-Operation-Key": key },
      );
      if (!saved) return;
      settle();
      if (ticket !== latest.current) return;
      setChosen(null);
      setChecked(null);
      if (picker.current) picker.current.value = "";
      setStatus(
        `Imported ${namespaceName(saved)}. Choose it as the manifest of an offline run to replay it.`,
      );
      statusLine.current?.focus();
      void imported.reload();
    } catch (e) {
      if (isFinal(e)) settle();
      if (ticket !== latest.current) return;
      if (!showProblems(e))
        setError(
          `${file.name} could not be imported. ${errorText(e)}` +
            (isFinal(e)
              ? ""
              : " Import again before you leave this screen. If the first import was saved, it is then not saved twice."),
        );
    }
    setWorking(null);
  }

  const blocked =
    working === "check"
      ? "Checking the file…"
      : working === "import"
        ? "Importing…"
        : problems
          ? "This file has problems, so it cannot be imported."
          : !checked
            ? "Choose a bundle file to import."
            : "";

  return (
    <section
      aria-label="Import evaluation bundle"
      className="export-review bundle-import"
    >
      <h3 ref={heading} tabIndex={-1}>
        Import cases
      </h3>
      <button type="button" onClick={onClose}>
        Close import
      </button>
      <p>
        Choose a bundle file. It is checked first, and nothing is saved until
        you import it. Either every case is imported or none.
      </p>
      <label>
        Bundle file (JSON, up to 10 MiB)
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          onChange={(e) => void choose(e.target.files?.[0])}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <p ref={statusLine} role="status" tabIndex={-1}>
        {status}
      </p>
      {chosen && !checked && !problems && working === null && (
        <button
          type="button"
          onClick={() => void check(chosen, ++latest.current)}
        >
          Check {chosen.name} again
        </button>
      )}
      {problems && <Problems {...problems} />}
      {chosen && checked && (
        <CheckedFile
          name={chosen.name}
          checked={checked}
          heading={checkedHeading}
        />
      )}
      {/* Not `disabled`, which would drop the focus when the import starts. */}
      <button
        type="button"
        aria-disabled={blocked !== ""}
        aria-describedby="bundle-import-blocked"
        onClick={() => {
          if (!blocked && chosen) void send(chosen);
        }}
      >
        {checked
          ? `Import ${counted(checked.case_count, "case")}`
          : "Import bundle"}
      </button>
      <p id="bundle-import-blocked" role="status">
        {blocked}
      </p>
      {chosen && (
        <button
          type="button"
          onClick={() => {
            forget();
            if (picker.current) {
              picker.current.value = "";
              picker.current.focus();
            }
          }}
        >
          Cancel import
        </button>
      )}
      <ImportedList imported={imported} />
    </section>
  );
}

/** Closed, this is one button. Closing drops the chosen file, but not the keys of imports without an answer. */
export function BundleImport({ imported }: { imported: Imported }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const unsettled = useRef<Unsettled[]>([]);
  useEffect(() => {
    if (!open && wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <>
      {/* Also while this is closed, because the offline form offers the same list. */}
      {imported.error && <p role="alert">{imported.error}</p>}
      {open ? (
        <ImportForm
          imported={imported}
          unsettled={unsettled}
          onClose={() => setOpen(false)}
        />
      ) : (
        <button
          type="button"
          ref={opener}
          onClick={() => {
            setOpen(true);
            // An import that was still on its way when this closed is listed now.
            void imported.reload();
          }}
        >
          Import cases
        </button>
      )}
    </>
  );
}
