import { useCallback, useEffect, useRef, useState } from "react";
import { request, RequestError } from "./api";

const capabilities = [
  ["food.choice", "Food choices"],
  ["food.identity", "Food identities"],
  ["food.substitution", "Substitution suggestions"],
  ["cook.optional", "Optional ingredients"],
  ["display.personal_units", "Personal units"],
  ["purchase.size", "Purchase sizes"],
  ["stock.tracking", "Stock tracking"],
  ["measurement.accounting", "Accounting units"],
  ["measurement.estimate", "Measurement estimates"],
] as const;

type Preference = {
  subject: string;
  value: string | null;
  candidate: string | null;
  origin: string;
  reason: string;
  confidence: number;
  requires_confirmation?: boolean;
  estimated?: boolean;
  counts: { deliberate: number; passive: number };
};
type Preferences = {
  capability: string;
  scope: string;
  enabled: boolean;
  active_version: number;
  versions: Array<{ version: number }>;
  preferences: Preference[];
};
type Replay = {
  id: string;
  version: number;
  score: {
    scored: number;
    correct: number;
    baseline_correct: number;
    baseline_scored: number;
    abstained: number;
  };
  comparison: { active_version: number; score: { correct: number } };
};

export function PreferencesPanel({
  onClose,
  onUnauthorized,
}: {
  onClose: () => void;
  onUnauthorized: () => void;
}) {
  const [capability, setCapability] = useState<string>("food.choice");
  const [data, setData] = useState<Preferences | null>(null);
  const [version, setVersion] = useState(1);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [confirmation, setConfirmation] = useState<{
    action: "reset" | "delete";
    subject: string;
  } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [download, setDownload] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const pending = useRef(new Map<string, string>());
  const running = useRef(false);
  const owner = useRef(sessionStorage.getItem("platform-token"));
  const mounted = useRef(false);
  const unauthorized = useRef(onUnauthorized);

  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const isCurrent = useCallback(
    () =>
      mounted.current &&
      owner.current === sessionStorage.getItem("platform-token"),
    [],
  );

  const ownedRequest = useCallback(
    async <T,>(path: string, method?: string, body?: unknown) => {
      if (!isCurrent()) throw new Error("Session changed");
      const result = await request<T>(path, method, body);
      if (!isCurrent()) throw new Error("Session changed");
      return result;
    },
    [isCurrent],
  );

  const loadPreferences = useCallback(
    (selected: string) =>
      ownedRequest<Preferences>(
        "/learning/preferences?capability=" + encodeURIComponent(selected),
      ),
    [ownedRequest],
  );

  useEffect(() => {
    let active = true;
    setData(null);
    setReplay(null);
    setConfirmation(null);
    setEditing(null);
    setDownload("");
    setError("");
    void loadPreferences(capability)
      .then((result) => {
        if (active && isCurrent()) {
          setData(result);
          setVersion(result.active_version);
        }
      })
      .catch((e) => {
        if (active && isCurrent()) {
          if (e instanceof RequestError && e.status === 401)
            unauthorized.current();
          else setError(String(e));
        }
      });
    return () => {
      active = false;
    };
  }, [capability, isCurrent, loadPreferences, loadAttempt]);

  async function perform(action: () => Promise<void>) {
    if (running.current || !isCurrent()) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      if (isCurrent()) {
        if (e instanceof RequestError && e.status === 401)
          unauthorized.current();
        else setError(String(e));
      }
    } finally {
      running.current = false;
      if (isCurrent()) setBusy(false);
    }
  }

  async function post<T>(path: string, body: object): Promise<T> {
    const signature = JSON.stringify([path, body]);
    const operation = pending.current.get(signature) ?? crypto.randomUUID();
    pending.current.set(signature, operation);
    const result = await ownedRequest<T>("/learning/" + path, "POST", {
      ...body,
      operation_id: operation,
    });
    pending.current.delete(signature);
    return result;
  }

  async function refresh() {
    const result = await loadPreferences(capability);
    setData(result);
    setVersion(result.active_version);
    setReplay(null);
    setDownload("");
  }

  return (
    <section aria-label="Learning preferences">
      <h2>Learning preferences</h2>
      <button type="button" onClick={onClose}>
        Back to library
      </button>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Updating learning…</p>}
      <label>
        Capability{" "}
        <select
          value={capability}
          disabled={busy}
          onChange={(e) => setCapability(e.target.value)}
        >
          {capabilities.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {!data ? (
        error ? (
          <button
            type="button"
            onClick={() => setLoadAttempt((attempt) => attempt + 1)}
          >
            Retry preferences
          </button>
        ) : (
          <p>Loading preferences…</p>
        )
      ) : (
        <fieldset disabled={busy}>
          <legend>
            {data.scope === "personal" ? "Personal" : "Household"} learning
          </legend>
          <label>
            <input
              type="checkbox"
              checked={data.enabled}
              onChange={(e) => {
                const enabled = e.target.checked;
                const previous = data;
                setData({ ...data, enabled });
                void perform(async () => {
                  try {
                    await post("control", { capability, enabled });
                  } catch (e) {
                    if (isCurrent()) setData(previous);
                    throw e;
                  }
                  await refresh();
                });
              }}
            />{" "}
            Enable learning
          </label>
          <p>Active rule version {data.active_version}</p>
          <label>
            Rule version{" "}
            <select
              value={version}
              onChange={(e) => {
                setVersion(Number(e.target.value));
                setReplay(null);
              }}
            >
              {data.versions.map((v) => (
                <option key={v.version} value={v.version}>
                  {v.version}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={!data.enabled}
            onClick={() =>
              void perform(async () => {
                setReplay(
                  await post<Replay>("replay", { capability, version }),
                );
              })
            }
          >
            Replay rule
          </button>
          {replay && (
            <section aria-label="Replay comparison">
              <p>
                Candidate {replay.version} · {replay.score.correct} correct of{" "}
                {replay.score.scored} scored, {replay.score.abstained}{" "}
                abstained. Active {replay.comparison.active_version} ·{" "}
                {replay.comparison.score.correct} correct. Curated baseline{" "}
                {replay.score.baseline_correct} correct of{" "}
                {replay.score.baseline_scored} scored.
              </p>
              <button
                type="button"
                onClick={() =>
                  void perform(async () => {
                    await post("activate", { run_id: replay.id });
                    await refresh();
                  })
                }
              >
                Activate version {replay.version}
              </button>
            </section>
          )}
          <h3>Preferences</h3>
          {data.preferences.length === 0 && <p>No preferences recorded.</p>}
          <ul>
            {data.preferences.map((pref) => (
              <li key={pref.subject}>
                <strong>{pref.subject}</strong>
                <p>
                  {pref.origin === "curated" && pref.candidate
                    ? "Candidate: " + pref.candidate
                    : (pref.value ?? "No preference")}{" "}
                  · <span>{pref.reason}</span>
                  {pref.requires_confirmation && " · Confirmation required"}
                  {pref.estimated && " · Estimate"}
                </p>
                <p>
                  {pref.counts.deliberate} deliberate, {pref.counts.passive}{" "}
                  passive · {Math.round(pref.confidence * 100)}% confidence
                </p>
                {[
                  "food.choice",
                  "cook.optional",
                  "display.personal_units",
                  "purchase.size",
                  "stock.tracking",
                  "measurement.accounting",
                ].includes(capability) &&
                  !pref.origin.startsWith("explicit_") && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(pref.subject);
                          setValue(pref.value ?? "");
                        }}
                      >
                        Change {pref.subject}
                      </button>
                      {editing === pref.subject && (
                        <div>
                          <label>
                            Preference value{" "}
                            <input
                              value={value}
                              onChange={(e) => setValue(e.target.value)}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              void perform(async () => {
                                await post("override", {
                                  capability,
                                  subject: pref.subject,
                                  value,
                                });
                                setEditing(null);
                                await refresh();
                              })
                            }
                          >
                            Save preference
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void perform(async () => {
                                await post("override", {
                                  capability,
                                  subject: pref.subject,
                                  value: null,
                                });
                                setEditing(null);
                                await refresh();
                              })
                            }
                          >
                            Forget manual choice
                          </button>
                        </div>
                      )}
                    </>
                  )}
                <button
                  type="button"
                  onClick={() =>
                    setConfirmation({ action: "reset", subject: pref.subject })
                  }
                >
                  Reset {pref.subject}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmation({ action: "delete", subject: pref.subject })
                  }
                >
                  Delete {pref.subject}
                </button>
              </li>
            ))}
          </ul>
          {confirmation && (
            <section aria-label="Confirm learning action">
              <p>
                {confirmation.action === "reset"
                  ? "Exclude earlier evidence for "
                  : "Delete learning evidence for "}
                {confirmation.subject}?
              </p>
              <button
                type="button"
                onClick={() =>
                  void perform(async () => {
                    await post(confirmation.action, {
                      capability,
                      subject: confirmation.subject,
                    });
                    setConfirmation(null);
                    await refresh();
                  })
                }
              >
                Confirm {confirmation.action}
              </button>
              <button type="button" onClick={() => setConfirmation(null)}>
                Cancel
              </button>
            </section>
          )}
          <button
            type="button"
            onClick={() =>
              void perform(async () => {
                const result = await ownedRequest<unknown>(
                  "/learning/export?capability=" +
                    encodeURIComponent(capability),
                );
                setDownload(
                  "data:application/json;charset=utf-8," +
                    encodeURIComponent(JSON.stringify(result, null, 2)),
                );
              })
            }
          >
            Export learning
          </button>
          {download && (
            <a href={download} download="stockpot-learning.json">
              Download JSON
            </a>
          )}
        </fieldset>
      )}
    </section>
  );
}
