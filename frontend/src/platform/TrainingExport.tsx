import { useCallback, useEffect, useRef, useState } from "react";
import type { Reply } from "./api";
import {
  Action,
  BELOW,
  Choice,
  Facts,
  Item,
  LeftOut,
  Lines,
  noLicense,
  Subhead,
  Removals,
  save,
  Titled,
  toggled,
} from "./BundlePanel";
import { Button } from "./parts/Button";
import { Checkbox } from "./parts/Checkbox";
import { Select, TextArea } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Loading } from "./parts/States";
import { Exact } from "./QueuedRun";
import { errorText, isFinal, usePanelRequest } from "./usePanelRequest";
import { focusInView } from "./steadyPage";

const FILE_NAME = "stockpot-training-examples-v1.jsonl";

type Choices = Reply<"TrainingChoices">;
type Case = Reply<"TrainingCase">;
type Reason = Reply<"TrainingReason">;
type Consent = Reply<"TrainingConsent">;
type Preview = Reply<"TrainingPreview">;
/** What a message is about: the file, or a case. Two datasets can hold a case with the same ID. */
const FILE = "file";
const caseOf = (manifest: string, id: string) => JSON.stringify([manifest, id]);
type Selection = { manifest: string; cases: string[] };
/** The case that someone is about to allow, with the reason typed so far. */
type Draft = { manifest: string; id: string; reason: string };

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

function ExampleView({
  example,
  removals,
  reviewed,
  onReview,
}: {
  example: Reply<"TrainingExample">;
  removals: Preview["removals"];
  reviewed: boolean;
  onReview: () => void;
}) {
  const { case_id, input, target, abstention } = example;
  return (
    <Item label={"Example " + case_id} title={case_id}>
      <Removals
        items={removals.map((item) => ({
          ...item,
          path: item.path.replace(/^target\./, "expected."),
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
      <Subhead>Input</Subhead>
      <Exact label={"Example input of " + case_id}>{input.text}</Exact>
      {target ? (
        <>
          <Titled name="Target title" title={target.title || "None"} />
          <Lines title="Target ingredients" lines={target.ingredients} />
          <Lines title="Target steps" lines={target.steps} />
        </>
      ) : (
        <Titled
          name="Abstention"
          title={
            abstention?.reason === "no_recipe"
              ? "The right answer is that this page holds no recipe."
              : (abstention?.reason ?? "")
          }
        />
      )}
      <Checkbox checked={reviewed} onChange={onReview}>
        I reviewed the example {case_id}
      </Checkbox>
    </Item>
  );
}

/** Asks why the case may be used. The text belongs to the panel, so a refusal keeps it. */
function AllowForm({
  caseId,
  reason,
  waiting,
  onReason,
  onSave,
  onCancel,
}: {
  caseId: string;
  reason: string;
  /** Why a decision has to wait, or an empty text. */
  waiting: string;
  onReason: (reason: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const blocked =
    waiting || (reason.trim() === "" ? "Write a reason first." : "");
  return (
    <form
      className="grid w-full max-w-text justify-items-start gap-3 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) onSave();
      }}
    >
      <TextArea
        label={`Why ${caseId} may be used for training`}
        className="w-full"
        ref={field}
        value={reason}
        maxLength={500}
        rows={2}
        onChange={(e) => onReason(e.target.value)}
      />
      <p>
        Your household sees this reason. The file does not hold it. A later
        change to the case needs a new decision.
      </p>
      <Action
        type="submit"
        look="main"
        about="training-allow-blocked"
        blocked={blocked}
      >
        Save consent for {caseId}
      </Action>
      <Button onClick={onCancel}>Cancel allowing {caseId}</Button>
    </form>
  );
}

/** Allow cases for training, choose some, read the file, download it. Only decisions are kept. */
export function TrainingExport() {
  const { read, download, error, setError } = usePanelRequest();
  // A decision may overlap a preview, so it has its own lock.
  const { write, run, busy } = usePanelRequest();
  const [choices, setChoices] = useState<Choices | null>(null);
  const [picked, setPicked] = useState<Selection>({ manifest: "", cases: [] });
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  // The case of the decision on its way.
  const [deciding, setDeciding] = useState("");
  // What the message is about: a case, the file or, without a word, the list.
  const [about, setAbout] = useState("");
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
        if (ticket === latestList.current && context) {
          setAbout("");
          setError(context + " " + errorText(e));
        }
      }
    },
    [read, setError, dropPreview],
  );

  useEffect(() => {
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
      setDeciding(caseOf(manifest_id, item.case_id));
      setError("");
      setNotice("");
      try {
        const saved = await write<Reply<"SavedConsent">>(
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
        setAbout(caseOf(manifest_id, item.case_id));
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
        focusInView(previewButton.current);
        void load("");
      }
      setAbout(FILE);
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
        save(file, FILE_NAME);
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

  const problem = error && <Problem>{error}</Problem>;
  const beside =
    about === FILE ||
    manifest?.cases.some(
      (item) => caseOf(picked.manifest, item.case_id) === about,
    );

  return (
    <div className="grid gap-4 wrap-anywhere">
      <p className="max-w-text">
        Every case stays out until someone in this household allows it for
        training. Then choose cases, read exactly what the file will hold and
        download it.
      </p>
      {!beside && problem}
      {!choices && !error && <Loading words="Loading cases…" />}
      {(choices || error) && (
        <Button
          className="justify-self-start"
          onClick={() => {
            setError("");
            void load();
          }}
        >
          Refresh training cases
        </Button>
      )}
      {choices && (
        <Section title="What to use">
          <Select
            label="Dataset for training examples"
            className="w-full max-w-text"
            value={picked.manifest}
            onChange={(e) => {
              setDraft(null);
              pick({ manifest: e.target.value, cases: [] });
            }}
          >
            {choices.manifests.map((m) => (
              <option key={m.manifest_id}>{m.manifest_id}</option>
            ))}
          </Select>
          <fieldset className="grid w-full gap-2">
            <legend className="mb-2 text-lg font-bold">Training cases</legend>
            {manifest?.cases.map((item, index) => {
              const id = item.case_id;
              const saving = deciding === caseOf(picked.manifest, id);
              const waiting = !busy
                ? ""
                : saving
                  ? "Saving…"
                  : "Another decision is being saved.";
              const fixed = item.reasons.filter((r) => !lifted(r));
              return (
                <Choice key={id}>
                  <Checkbox
                    checked={picked.cases.includes(id)}
                    disabled={
                      item.reasons.length > 0 && !picked.cases.includes(id)
                    }
                    aria-describedby={"training-case-" + index}
                    onChange={() =>
                      pick({ ...picked, cases: toggled(picked.cases, id) })
                    }
                  >
                    Use {id}
                    {item.title && ` · ${item.title}`}
                  </Checkbox>
                  <div className={"grid justify-items-start gap-2 " + BELOW}>
                    <p id={"training-case-" + index}>
                      {item.reasons.length > 0 && (
                        <strong className="font-bold">
                          Left out. {inWords(item.reasons)}{" "}
                        </strong>
                      )}
                      {item.split} · {item.source_family} ·{" "}
                      {item.license ?? noLicense}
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
                        waiting={waiting}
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
                        <Button
                          onClick={() =>
                            setDraft({
                              manifest: picked.manifest,
                              id,
                              reason: "",
                            })
                          }
                        >
                          Allow {id} for training
                        </Button>
                      )
                    )}
                    {item.consent?.state === "allowed" && (
                      <Action
                        about={"training-revoke-" + index}
                        quiet={!saving}
                        blocked={waiting}
                        onClick={() => void decide(item)}
                      >
                        Revoke training use of {id}
                      </Action>
                    )}
                    {about === caseOf(picked.manifest, id) && problem}
                  </div>
                </Choice>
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
          {about === FILE && !preview && problem}
          {notice && <p role="status">{notice}</p>}
          <Action
            ref={previewButton}
            look="main"
            about="training-preview-blocked"
            blocked={previewBlocked}
            onClick={() => void showPreview()}
          >
            Preview training examples
          </Action>
        </Section>
      )}
      {preview && (
        <Section title="Training preview" headingRef={previewHeading}>
          <LeftOut
            items={preview.exclusions.map((item) => ({
              id: item.case_id,
              words: `${item.case_id}: ${inWords(item.reasons)}`,
            }))}
          />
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
              <p className="max-w-text">
                The file is saved to this device. Stockpot sends it nowhere and
                trains nothing with it. Stockpot records who made the file, from
                which cases and when, without their text.
              </p>
              {about === FILE && problem}
              <Action
                look="main"
                about="training-download-blocked"
                blocked={downloadBlocked}
                said={status}
                onClick={() => void saveFile(preview.preview_digest!)}
              >
                Download training examples
              </Action>
            </>
          )}
          <Button
            onClick={() => {
              forget();
              focusInView(previewButton.current);
            }}
          >
            Cancel training preview
          </Button>
        </Section>
      )}
    </div>
  );
}
