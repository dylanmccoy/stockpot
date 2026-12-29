import { useEffect, useRef, useState, type RefObject } from "react";
import type { Reply } from "./api";
import {
  Action,
  Facts,
  Item,
  Lines,
  noLicense,
  Subhead,
  Titled,
} from "./BundlePanel";
import {
  counted,
  namespaceName,
  useNamespaces,
  type Namespace,
} from "./namespaces";
import { Button } from "./parts/Button";
import { Input } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Loading } from "./parts/States";
import { Exact } from "./QueuedRun";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";
import { focusInView } from "./steadyPage";

const IMPORT = "/evaluation-bundles/import";
const BYTE_LIMIT = 10 * 1024 * 1024;

type Checked = Reply<"CheckedBundle">;
type Opened = Reply<"OpenedDataset">;
type Fault = { field: string; message: string };
type Chosen = { name: string; bytes: ArrayBuffer };
/** An import whose answer never came, with the key that finds it again. */
export type Unsettled = { bytes: ArrayBuffer; key: string };

function sameBytes(a: ArrayBuffer, b: ArrayBuffer) {
  if (a.byteLength !== b.byteLength) return false;
  const [left, right] = [new Uint8Array(a), new Uint8Array(b)];
  return left.every((byte, index) => byte === right[index]);
}

const Faults = ({
  items,
  truncated,
}: {
  items: Fault[];
  truncated: boolean;
}) => (
  <Section title="Problems in the file">
    <ul className="grid gap-2">
      {items.map((item, index) => (
        <li key={index}>
          <strong className="font-bold">{item.field || "Whole file"}</strong>:{" "}
          {item.message}
        </li>
      ))}
    </ul>
    {truncated && <p>Only the first {items.length} problems are listed.</p>}
  </Section>
);

const CheckedFile = ({
  name,
  checked,
  heading,
}: {
  name: string;
  checked: Checked;
  heading: RefObject<HTMLHeadingElement | null>;
}) => (
  <Section
    label="Cases in the file"
    title={"Cases in " + name}
    headingRef={heading}
  >
    <p>
      {counted(checked.case_count, "case")} and{" "}
      {counted(checked.attachment_count, "source")} from{" "}
      {checked.dataset_version}, {counted(checked.byte_size, "byte")}. By split:{" "}
      {Object.entries(checked.split_counts)
        .map(([split, count]) => `${count} ${split}`)
        .join(", ")}
      .
    </p>
    <ul className="grid w-full gap-3">
      {checked.cases.map((item) => (
        <li
          key={item.case_id}
          aria-label={"Case " + item.case_id}
          className="border-t border-line pt-3"
        >
          <strong className="font-bold">{item.case_id}</strong> · {item.title}
          <p>
            {item.split} · {item.source_family} · {item.license ?? noLicense}
          </p>
          <p>
            The file says {item.verified_by} verified it at {item.verified_at}.
          </p>
        </li>
      ))}
    </ul>
    <p className="max-w-text">
      The digests in the file match its contents. They do not show who made it.
      Its license and verification are claims in the file that Stockpot has not
      checked.
    </p>
  </Section>
);

function OpenedNamespace({
  opened,
  heading,
  onClose,
}: {
  opened: Opened;
  heading: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
}) {
  const name = namespaceName(opened);
  return (
    <Section label="Opened imported cases" title={name} headingRef={heading}>
      <Button onClick={onClose}>Close {name}</Button>
      <p className="max-w-text">
        Everything below is what the file says. Stockpot has not checked its
        license or verification.
      </p>
      {opened.entries.map(({ case_id, input, expected, ...entry }) => (
        <Item key={case_id} label={"Imported case " + case_id} title={case_id}>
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
          <Subhead>Input</Subhead>
          <Exact label={"Imported input of " + case_id}>{input.text}</Exact>
          <Titled name="Expected title" title={expected.title} />
          <Lines title="Expected ingredients" lines={expected.ingredients} />
          <Lines title="Expected steps" lines={expected.steps} />
        </Item>
      ))}
      {opened.attachments.map((source, index) => (
        <Item
          key={index}
          label={"Imported source " + (index + 1)}
          title={"Source " + (index + 1)}
        >
          <Facts
            rows={[
              ["Type", source.media_type],
              ["Text hash", source.sha256],
            ]}
          />
          <Exact label={"Text of imported source " + (index + 1)}>
            {source.text}
          </Exact>
        </Item>
      ))}
    </Section>
  );
}

/** The household's imports. One opens at a time, and only the last one asked for is shown. */
function ImportedList({
  imported,
}: {
  imported: ReturnType<typeof useNamespaces>;
}) {
  const { read, error, setError } = usePanelRequest();
  const [opened, setOpened] = useState<Opened | null>(null);
  // The import that was asked for last, until it shows. A failure stands beside it.
  const [asked, setAsked] = useState("");
  const latest = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (opened) heading.current?.focus();
  }, [opened]);

  async function open(item: Namespace) {
    const ticket = ++latest.current;
    setError("");
    setAsked(item.namespace_id);
    try {
      const next = await read<Opened>(
        "/evaluation-namespaces/" + encodeURIComponent(item.namespace_id),
      );
      if (!next || ticket !== latest.current) return;
      setOpened(next);
      setAsked("");
    } catch (e) {
      if (ticket === latest.current)
        setError(`${namespaceName(item)} could not be opened. ${errorText(e)}`);
    }
  }

  return (
    <>
      <Section title="Imported cases" headingRef={list}>
        <p className="max-w-text">
          They can be replayed offline in “Evaluation runs” and are used for
          nothing else. They cannot be changed or deleted.
        </p>
        {imported.error && <Problem>{imported.error}</Problem>}
        <Button onClick={() => void imported.reload()}>
          Refresh imported cases
        </Button>
        {imported.loading && <Loading words="Loading imported cases…" />}
        {!imported.loading &&
          !imported.error &&
          imported.items.length === 0 && <p>Nothing imported yet.</p>}
        {imported.items.length > 0 && (
          <ul className="grid w-full gap-3">
            {imported.items.map((item) => (
              <li
                key={item.namespace_id}
                className="grid justify-items-start gap-1 border-t border-line pt-3"
              >
                <Button onClick={() => void open(item)}>
                  Open {namespaceName(item)}
                </Button>
                <p>
                  {new Date(item.created_at).toLocaleString()}
                  {asked === item.namespace_id && !error && (
                    <span role="status"> · Opening…</span>
                  )}
                </p>
                {asked === item.namespace_id && error && (
                  <Problem>{error}</Problem>
                )}
              </li>
            ))}
          </ul>
        )}
        {imported.truncated && (
          <p>
            Only the latest {imported.items.length} imports are listed and can
            be replayed in “Evaluation runs”.
          </p>
        )}
      </Section>
      {opened && (
        <OpenedNamespace
          opened={opened}
          heading={heading}
          onClose={() => {
            latest.current++;
            // One that could not be opened still says so.
            if (!error) setAsked("");
            setOpened(null);
            focusInView(list.current);
          }}
        />
      )}
    </>
  );
}

/** Choose a file, see what is in it, import it. Below are the imports there are. */
export function BundleImport({
  unsettled,
}: {
  /** It outlives this page, so an import without an answer is never saved twice. */
  unsettled: RefObject<Unsettled[]>;
}) {
  const imported = useNamespaces();
  const { upload, error, setError } = usePanelRequest();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [problems, setProblems] = useState<{
    items: Fault[];
    truncated: boolean;
  } | null>(null);
  const [working, setWorking] = useState<"check" | "import" | null>(null);
  const [status, setStatus] = useState("");
  // Counts what the person did. A reply to anything but the latest is ignored.
  const latest = useRef(0);
  const checkedHeading = useRef<HTMLHeadingElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const picker = useRef<HTMLInputElement>(null);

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
      items: why.fields as Fault[],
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
      const saved = await upload<Reply<"PublishedDataset">>(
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
      focusInView(statusLine.current);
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

  const problem = error && <Problem>{error}</Problem>;

  return (
    <div className="grid gap-4 wrap-anywhere">
      <Section title="A bundle file">
        <p className="max-w-text">
          Choose a bundle file. It is checked first, and nothing is saved until
          you import it. Either every case is imported or none.
        </p>
        <Input
          label="Bundle file (JSON, up to 10 MiB)"
          className="w-full max-w-text"
          ref={picker}
          type="file"
          accept=".json,application/json"
          onChange={(e) => void choose(e.target.files?.[0])}
        />
        {!checked && problem}
        <p ref={statusLine} role="status" tabIndex={-1}>
          {status}
        </p>
        {chosen && !checked && !problems && working === null && (
          <Button onClick={() => void check(chosen, ++latest.current)}>
            Check {chosen.name} again
          </Button>
        )}
      </Section>
      {problems && <Faults {...problems} />}
      {chosen && checked && (
        <CheckedFile
          name={chosen.name}
          checked={checked}
          heading={checkedHeading}
        />
      )}
      <div className="grid justify-items-start gap-3">
        {checked && problem}
        <Action
          look="main"
          about="bundle-import-blocked"
          blocked={blocked}
          onClick={() => {
            if (chosen) void send(chosen);
          }}
        >
          {checked
            ? `Import ${counted(checked.case_count, "case")}`
            : "Import bundle"}
        </Action>
        {chosen && (
          <Button
            onClick={() => {
              forget();
              if (picker.current) {
                picker.current.value = "";
                picker.current.focus();
              }
            }}
          >
            Cancel import
          </Button>
        )}
      </div>
      <ImportedList imported={imported} />
    </div>
  );
}
