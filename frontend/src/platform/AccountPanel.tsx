import { useEffect, useRef, useState } from "react";
import { Button } from "./parts/Button";
import { Input } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Loading } from "./parts/States";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import { focusInView } from "./steadyPage";

type OpenCode = {
  id: string;
  created_by: string;
  created_at: string;
  expires_at: string;
};
type NewCode = { id: string; code: string; expires_at: string };

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Made here, so that a repeated request brings back the same code. Kept only on screen. */
const makeCode = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (byte) => ALPHABET[byte % ALPHABET.length],
  ).join("");
const inGroups = (code: string) => code.match(/.{4}/g)!.join("-");
const time = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const when = (raw: string) => time.format(new Date(raw));

/** Who is signed in. Signing out waits for nothing, and nothing that loads moves it. */
export function Account({ onSignOut }: { onSignOut: () => void }) {
  const { read, run, busy, error } = usePanelRequest();
  const [username, setUsername] = useState("");
  const load = () =>
    run(async () => {
      const account = await read<{ username: string }>("/account");
      if (account) setUsername(account.username);
    });
  useEffect(() => {
    void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Section title="Account">
      <Button onClick={onSignOut}>Sign out</Button>
      {error ? (
        <>
          <Problem>{error}</Problem>
          <Button busy={busy && "Loading…"} onClick={() => void load()}>
            Load account again
          </Button>
        </>
      ) : (
        <p role="status">
          {username ? `Signed in as ${username}.` : "Loading your account…"}
        </p>
      )}
    </Section>
  );
}

/** How someone else joins the household. */
export function JoinCodes() {
  const { read, write, run, busy, error } = usePanelRequest();
  const [open, setOpen] = useState<OpenCode[] | null>(null);
  const [made, setMade] = useState<NewCode | null>(null);
  /** The list was read since `made`, and no longer has it. */
  const [gone, setGone] = useState(false);
  const [message, setMessage] = useState("");
  /** What was pressed last: a code's ID, or what the button does. */
  const [doing, setDoing] = useState("");
  // Sent and not answered. The next press asks for the same one again.
  const unanswered = useRef("");
  // The ID of `made`, for the read that follows at once.
  const shown = useRef("");
  const heading = useRef<HTMLHeadingElement>(null);

  async function load() {
    const found = await read<{ join_codes: OpenCode[] }>("/join-codes");
    if (!found) return;
    setOpen(found.join_codes);
    const latest = shown.current;
    setGone(!!latest && !found.join_codes.some(({ id }) => id === latest));
  }
  /** Reads the list again after a change that is saved already, whatever comes of this. */
  async function reload() {
    try {
      await load();
    } catch (e) {
      setOpen(null);
      throw new Error("The open codes could not be loaded. " + errorText(e));
    }
  }
  useEffect(() => {
    void run(load);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const make = () =>
    run(async () => {
      setDoing("make");
      setMessage("");
      unanswered.current ||= makeCode();
      try {
        const reply = await write<NewCode>("/join-codes", "POST", {
          code: unanswered.current,
        });
        if (!reply) return;
        shown.current = reply.id;
        setGone(false);
        setMade(reply);
      } catch (e) {
        if (whyRefused(e)?.code === "already_exists") unanswered.current = "";
        throw e;
      }
      unanswered.current = "";
      await reload();
    });

  const cancel = ({ id }: OpenCode) =>
    run(async () => {
      setDoing(id);
      setMessage("");
      let ended = "Join code cancelled.";
      try {
        if (!(await write(`/join-codes/${id}/cancel`, "POST", {}))) return;
      } catch (e) {
        const refused = whyRefused(e);
        if (refused?.code !== "already_closed") throw e;
        ended = refused.message;
      }
      if (shown.current === id) {
        shown.current = "";
        setMade(null);
      }
      setMessage(ended);
      // The button that had the focus goes with its row.
      focusInView(heading.current);
      await reload();
    });

  return (
    <Section title="Join codes" headingRef={heading}>
      <p>
        A join code adds one person to this household. They see its recipes,
        stock and meals. It works once, for 24 hours.
      </p>
      <Button
        disabled={busy}
        busy={busy && doing === "make" && "Making a code…"}
        onClick={() => void make()}
      >
        Make a join code
      </Button>
      {error && (
        <>
          <Problem>{error}</Problem>
          {!open && (
            <Button
              busy={busy && "Loading…"}
              onClick={() =>
                void run(() => {
                  setDoing("load");
                  return load();
                })
              }
            >
              Load join codes again
            </Button>
          )}
        </>
      )}
      <div role="status" className="grid gap-2 empty:hidden">
        {message && <p>{message}</p>}
        {made && gone && <p>The code you made here is no longer open.</p>}
        {made && !gone && (
          <>
            <p>
              New join code:{" "}
              <strong className="text-xl font-bold">
                {inGroups(made.code)}
              </strong>
            </p>
            <p>
              Expires {when(made.expires_at)}. Write it down or send it now. It
              is not shown again after you leave this page.
            </p>
          </>
        )}
      </div>
      {!open && !error && <Loading words="Loading the open codes…" />}
      {open && !open.length && (
        <p className="text-quiet">No join code is open.</p>
      )}
      {!!open?.length && (
        <ul aria-label="Open join codes" className="grid w-full gap-3">
          {open.map((code) => (
            <li
              key={code.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line pt-3"
            >
              <span>
                Made by {code.created_by}, {when(code.created_at)}. Expires{" "}
                {when(code.expires_at)}.
              </span>
              <Button
                disabled={busy}
                busy={busy && doing === code.id && "Cancelling…"}
                aria-label={`Cancel code made by ${code.created_by}, ${when(code.created_at)}`}
                onClick={() => void cancel(code)}
              >
                Cancel code
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function ChangePassword() {
  const { write, run, busy, error } = usePanelRequest();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [saved, setSaved] = useState(false);
  const change = () =>
    run(async () => {
      setSaved(false);
      const body = { current_password: current, new_password: next };
      if (!(await write("/account/password", "POST", body))) return;
      setCurrent("");
      setNext("");
      setSaved(true);
    });
  return (
    <Section title="Change password">
      <form
        aria-label="Change password"
        className="grid w-full justify-items-start gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void change();
        }}
      >
        <Input
          label="Current password"
          className="w-full"
          required
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
        <Input
          label="New password (8 to 128 characters)"
          className="w-full"
          required
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={128}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <Button type="submit" busy={busy && "Changing…"}>
          Change password
        </Button>
        {error && <Problem>{error}</Problem>}
        <p role="status" className="empty:hidden">
          {saved &&
            "Password changed. Your other devices have to sign in again."}
        </p>
      </form>
    </Section>
  );
}
