import { useEffect, useRef, useState } from "react";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";
import "./AccountPanel.css";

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
const when = (raw: string) => new Date(raw).toLocaleString();

/** Who is signed in, their password and the join codes of the household. */
export function AccountPanel({ onClose }: { onClose: () => void }) {
  return (
    <section aria-label="Account" className="account-panel">
      <h2>Account</h2>
      <button type="button" onClick={onClose}>
        Back to library
      </button>
      <SignedInAs />
      <JoinCodes />
      <ChangePassword />
    </section>
  );
}

function SignedInAs() {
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
  if (!error) return <p>{username && `Signed in as ${username}.`}</p>;
  return (
    <>
      <p role="alert">{error}</p>
      <button type="button" disabled={busy} onClick={() => void load()}>
        Load account again
      </button>
    </>
  );
}

function JoinCodes() {
  const { read, write, run, busy, error } = usePanelRequest();
  const [open, setOpen] = useState<OpenCode[] | null>(null);
  const [made, setMade] = useState<NewCode | null>(null);
  /** The list was read since `made`, and no longer has it. */
  const [gone, setGone] = useState(false);
  const [message, setMessage] = useState("");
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
      heading.current?.focus();
      await reload();
    });

  return (
    <section aria-labelledby="join-codes">
      <h3 id="join-codes" ref={heading} tabIndex={-1}>
        Join codes
      </h3>
      <p>
        A join code adds one person to this household. They see its recipes,
        stock and meals. It works once, for 24 hours.
      </p>
      <button type="button" disabled={busy} onClick={() => void make()}>
        Make a join code
      </button>
      {error && (
        <>
          <p role="alert">{error}</p>
          {!open && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(load)}
            >
              Load join codes again
            </button>
          )}
        </>
      )}
      <div role="status">
        {message && <p>{message}</p>}
        {made && gone && <p>The code you made here is no longer open.</p>}
        {made && !gone && (
          <>
            <p>
              New join code: <strong>{inGroups(made.code)}</strong>
            </p>
            <p>
              Expires {when(made.expires_at)}. Write it down or send it now. It
              is not shown again after you leave this page.
            </p>
          </>
        )}
      </div>
      {open && !open.length && <p>No join code is open.</p>}
      {!!open?.length && (
        <ul aria-label="Open join codes">
          {open.map((code) => (
            <li key={code.id}>
              Made by {code.created_by}, {when(code.created_at)}. Expires{" "}
              {when(code.expires_at)}.
              <button
                type="button"
                disabled={busy}
                aria-label={`Cancel code made by ${code.created_by}, ${when(code.created_at)}`}
                onClick={() => void cancel(code)}
              >
                Cancel code
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ChangePassword() {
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
    <form
      aria-labelledby="change-password"
      onSubmit={(e) => {
        e.preventDefault();
        void change();
      }}
    >
      <h3 id="change-password">Change password</h3>
      <label>
        Current password
        <input
          required
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </label>
      <label>
        New password (8 to 128 characters)
        <input
          required
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={128}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </label>
      <button disabled={busy}>Change password</button>
      {error && <p role="alert">{error}</p>}
      <p role="status">
        {saved && "Password changed. Your other devices have to sign in again."}
      </p>
    </form>
  );
}
