import { useRef, useState } from "react";
import { originHeader, refusal, sessionFetch, type Reply } from "../api";
import { useGo, useLinkTo, usePageTitle } from "../pages/address";
import { useLoad } from "../pages/useLoad";
import { Band } from "../parts/Band";
import { Button } from "../parts/Button";
import { CardLink } from "../parts/Card";
import { Input, Select } from "../parts/Field";
import { Problem, Section } from "../parts/Section";
import { Empty, Failed, Loading } from "../parts/States";
import { useDeviceTheme } from "../parts/useDeviceTheme";
import { rememberSignIn } from "../signIn";
import { usePanelRequest, whyRefused } from "../usePanelRequest";
import type { Import } from "./draft";
import { nameOf } from "./words";

const LARGEST = 20 * 1024 * 1024;
const STATES = {
  review: "To check",
  approved: "Saved",
  rejected: "Rejected",
};
type Match = {
  id: string;
  title?: string | null;
  state: keyof typeof STATES;
};
type Asked = { matches: Match[]; truncated: boolean };

/** Sends one source under one key until the server settled it. */
function useSource() {
  const go = useGo();
  const keys = useRef(new Map<string, string>());
  const { run, busy, error } = usePanelRequest();
  /** Opens what was made. Resolves to why it was refused. */
  async function send(
    signature: string,
    path: string,
    init: (key: string) => Pick<RequestInit, "body"> & {
      headers: Record<string, string>;
    },
  ) {
    const key = keys.current.get(signature) ?? crypto.randomUUID();
    keys.current.set(signature, key);
    const { response, data } = await sessionFetch(path, {
      method: "POST",
      ...init(key),
    });
    if (!response.ok) return refusal(response, data);
    keys.current.delete(signature);
    go("/imports/" + (data as Import).id);
    return null;
  }
  return { send, run, busy, error };
}

function FromAddress() {
  const { send, run, busy, error } = useSource();
  const [url, setUrl] = useState("");
  const [asked, setAsked] = useState<Asked | null>(null);
  const fetchPage = (decision?: "recheck" | "copy") =>
    run(async () => {
      const refused = await send(
        JSON.stringify([url.trim(), decision ?? null]),
        "/imports/url",
        (operation_id) => ({
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: url.trim(), operation_id, decision }),
        }),
      );
      const why = whyRefused(refused);
      const again = why?.code === "imported_before";
      setAsked(
        again
          ? { matches: why.matches ?? [], truncated: !!why.matches_truncated }
          : null,
      );
      if (!refused || again) return;
      // These say nothing that helps with an address.
      if (why?.fields || why?.code === "request_failed")
        throw new Error("URL import failed. Paste the page instead.");
      throw refused;
    });
  return (
    <Section title="From an address">
      <form
        className="grid w-full gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void fetchPage();
        }}
      >
        <Input
          type="url"
          required
          label="Public recipe URL"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setAsked(null);
          }}
        />
        <Button
          type="submit"
          className="justify-self-start"
          busy={busy && "Fetching…"}
        >
          Fetch URL for review
        </Button>
      </form>
      {error && <Problem>{error}</Problem>}
      {asked && (
        <section
          aria-label="Previously imported source"
          className="grid justify-items-start gap-2 rounded-xl bg-notice p-3"
        >
          <p role="status" className="font-bold">
            This source was imported before.
          </p>
          <p>
            Open an earlier import, look at the page again, or make a copy on
            purpose. Saved recipes stay as they are.
          </p>
          <ul className="grid">
            {asked.matches.map((match) => (
              <ImportRow key={match.id} item={match} />
            ))}
          </ul>
          {asked.truncated && (
            <p>Only the first {asked.matches.length} are shown.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void fetchPage("recheck")}>
              Recheck source
            </Button>
            <Button disabled={busy} onClick={() => void fetchPage("copy")}>
              Import intentional copy
            </Button>
          </div>
        </section>
      )}
    </Section>
  );
}

function FromText() {
  const { send, run, busy, error } = useSource();
  const [text, setText] = useState("");
  const [format, setFormat] = useState("text/plain");
  const [file, setFile] = useState<File | null>(null);
  const [origin, setOrigin] = useState("");
  const chooser = useRef<HTMLInputElement>(null);
  const capture = () =>
    run(async () => {
      const body = file ?? new Blob([text]);
      if (!body.size || body.size > LARGEST)
        throw new Error("Choose or enter a source of up to 20 MB.");
      const mine = rememberSignIn();
      const bytes = await body.arrayBuffer();
      const digest = [
        ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      ].join(" ");
      // The source belongs to the person who chose it.
      if (!mine()) return;
      const media = file ? "text/html" : format;
      const method = file ? "upload" : "paste";
      const refused = await send(
        JSON.stringify([digest, media, method, origin]),
        "/imports",
        (key) => ({
          headers: {
            "Content-Type": media,
            "X-Operation-Key": key,
            "X-Source-Method": method,
            ...originHeader(origin),
          },
          body: bytes,
        }),
      );
      if (refused) throw refused;
    });
  return (
    <Section title="From a text or a file">
      <form
        className="grid w-full gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void capture();
        }}
      >
        <Select
          label="Source format"
          value={format}
          disabled={!!file}
          onChange={(e) => setFormat(e.target.value)}
        >
          <option value="text/plain">Plain text</option>
          <option value="text/html">HTML</option>
        </Select>
        <label className="grid gap-1 font-semibold">
          Paste source
          <textarea
            rows={6}
            className="w-full rounded-lg border border-edge bg-card px-4 py-2 font-normal text-ink"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setFile(null);
              if (chooser.current) chooser.current.value = "";
            }}
          />
        </label>
        <Input
          ref={chooser}
          type="file"
          label="Upload HTML"
          accept=".html,.htm,text/html"
          onChange={(e) => {
            const chosen = e.target.files?.[0] ?? null;
            setFile(chosen);
            if (chosen) setText("");
          }}
        />
        <Input
          type="url"
          label="Origin URL (optional)"
          value={origin}
          onChange={(e) => setOrigin(e.target.value)}
        />
        <Button
          type="submit"
          className="justify-self-start"
          busy={busy && "Capturing…"}
        >
          Capture for review
        </Button>
      </form>
      {error && <Problem>{error}</Problem>}
    </Section>
  );
}

function ImportRow({ item: { id, title, state } }: { item: Match }) {
  const link = useLinkTo("/imports/" + id);
  return (
    <li className="relative flex min-h-11 flex-wrap items-center gap-x-3 rounded-lg px-2 hover:bg-hover">
      <CardLink {...link}>{nameOf(title ?? "")}</CardLink>
      <span className="text-sm text-quiet">{STATES[state]}</span>
    </li>
  );
}

/** Takes a source without saving a recipe of it, and lists every import. Dev mode only. */
export function ImportSources() {
  usePageTitle("Imports");
  useDeviceTheme();
  const { state, data, error, again } = useLoad((read) =>
    read<Reply<"ImportList">>("/imports"),
  );
  return (
    <main data-ui>
      <Band title="Imports">
        <p>
          Every source stops here to be checked, also one that Recipes would
          save at once.
        </p>
      </Band>
      <div className="mx-auto grid max-w-page items-start gap-5 px-4 py-5 md:grid-flow-dense md:grid-cols-2 md:px-6">
        <FromText />
        <FromAddress />
        <Section title="All imports">
          {state === "ready" ? (
            data.imports.length ? (
              <ul className="grid w-full">
                {data.imports.map((item) => (
                  <ImportRow key={item.id} item={item} />
                ))}
              </ul>
            ) : (
              <Empty title="No imports yet" />
            )
          ) : state === "failed" ? (
            <Failed
              title="The imports could not load."
              onRetry={() => void again()}
            >
              <p>{error}</p>
            </Failed>
          ) : (
            <Loading words="Loading the imports…" />
          )}
        </Section>
      </div>
    </main>
  );
}
