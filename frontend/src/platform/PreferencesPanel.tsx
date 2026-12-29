import { useCallback, useEffect, useRef, useState } from "react";
import { useMode } from "./mode";
import { Button, buttonLook } from "./parts/Button";
import { Checkbox } from "./parts/Checkbox";
import { Close, Dialog } from "./parts/Dialog";
import { Input, Select } from "./parts/Field";
import { Problem, Section } from "./parts/Section";
import { Loading } from "./parts/States";
import { errorText, usePanelRequest } from "./usePanelRequest";
import { focusInView } from "./steadyPage";

/** What the app learns, by the server's name for it. */
export const capabilities = [
  ["food.choice", "Which food you use"],
  ["food.identity", "What a name means"],
  ["food.substitution", "Substitutes"],
  ["cook.optional", "Optional ingredients"],
  ["display.personal_units", "Units you read"],
  ["purchase.size", "Pack sizes"],
  ["stock.tracking", "How stock is counted"],
  ["measurement.accounting", "Units in stock"],
  ["measurement.estimate", "Weight and volume"],
] as const;
type Capability = (typeof capabilities)[number][0];

/** Whose choices these are. */
const ABOUT: Record<string, string> = {
  personal: "These are yours. Nobody else sees them.",
  household: "Your household shares these.",
};

type Preference = {
  capability: string;
  subject: string;
  /** What a cook calls it, or null once it is gone. */
  subject_name: string | null;
  value: string | null;
  /** The name of the value, or of the candidate while that only waits to be offered. */
  value_name: string | null;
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
type Option = [value: string, words: string];

/** A learned food is used only when it is on hand. Until then the server keeps it apart. */
const offers = ({ capability, origin, candidate }: Preference) =>
  capability === "food.choice" && origin === "curated" && !!candidate;
const nameOf = ({ subject_name }: Preference) =>
  subject_name ?? "Something that is no longer there";
const setElsewhere = ({ origin }: Preference) => origin.startsWith("explicit_");
/** Nothing is set for this one itself. */
const inherited = ({ origin }: Preference) => /^manual_|^learned_/.test(origin);

/** What is chosen now, in words. */
function choiceOf(preference: Preference) {
  if (preference.value_name) return preference.value_name;
  return preference.value || offers(preference)
    ? "Something that is no longer there"
    : "Nothing yet";
}
/** Where a choice comes from. */
function sourceOf(preference: Preference) {
  const { origin, value } = preference;
  if (inherited(preference))
    return origin.endsWith("_personal")
      ? "As for all foods"
      : "As for its category";
  if (origin.startsWith("manual") || setElsewhere(preference))
    return "You chose this";
  if (origin.startsWith("learned") || offers(preference))
    return "Learned from what you did";
  if (origin === "suggested")
    return "A suggestion, not used until you confirm it";
  return value === null ? "" : "The usual value";
}

const UNIT_MODES: Option[] = [
  ["original", "As the recipe says"],
  ["metric", "Metric"],
  ["us", "US"],
  ["weight_first", "By weight first"],
];
const UNITS = ["g", "kg", "oz", "lb", "ml", "l", "tsp", "tbsp", "cup"];
/** The values to choose from, for what is not typed. */
const OPTIONS: Partial<Record<Capability, Option[]>> = {
  "cook.optional": [
    ["include", "Use it"],
    ["omit", "Leave it out"],
  ],
  "stock.tracking": [
    ["quantity", "How much there is"],
    ["presence", "Only whether there is some"],
    ["always", "Always there"],
    ["untracked", "Not counted"],
  ],
};
const TYPED: Partial<Record<Capability, string>> = {
  "purchase.size": "Pack size",
  "measurement.accounting": "Unit",
};
const changeable = (capability: Capability) =>
  capability in OPTIONS ||
  capability in TYPED ||
  capability === "food.choice" ||
  capability === "display.personal_units";

export function PreferencesPanel() {
  const { dev } = useMode();
  const [capability, setCapability] = useState<Capability>("food.choice");
  const [data, setData] = useState<Preferences | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

  const loadPreferences = useCallback(
    (selected: string) =>
      read<Preferences>(
        "/learning/preferences?capability=" + encodeURIComponent(selected),
      ),
    [read],
  );

  useEffect(() => {
    let active = true;
    setData(null);
    setEditing(null);
    setSaid("");
    setError("");
    loadPreferences(capability).then(
      (result) => {
        if (active && result) setData(result);
      },
      (e) => {
        if (active) setError(errorText(e));
      },
    );
    return () => {
      active = false;
    };
  }, [capability, loadPreferences, loadAttempt, setError]);

  /** One change that is saved, then the list as it is now. */
  const change = (path: string, body: object, done: string) =>
    run(async () => {
      setSaid("");
      if (!(await write("/learning/" + path, "POST", { capability, ...body })))
        return;
      await show(done);
    });
  /** Says what was done and reads the list again. */
  async function show(done: string) {
    setEditing(null);
    setSaid(done);
    // The control that was pressed can be gone from the new list.
    focusInView(heading.current);
    try {
      const result = await loadPreferences(capability);
      if (result) setData(result);
    } catch (e) {
      // The old list would contradict what was just saved.
      setData(null);
      throw e;
    }
  }

  const kind = capabilities.find(([id]) => id === capability)![1];
  return (
    <div className="grid gap-4">
      <Select
        label="Kind of choice"
        value={capability}
        disabled={busy}
        onChange={(e) => setCapability(e.target.value as Capability)}
      >
        {capabilities.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </Select>
      <Section title={kind} headingRef={heading}>
        {error && <Problem>{error}</Problem>}
        <p role="status" className="empty:hidden">
          {busy ? "Saving…" : said}
        </p>
        {!data &&
          (error ? (
            <Button onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
              Try again
            </Button>
          ) : (
            <Loading words="Loading what the app learned…" />
          ))}
        {data && (
          <>
            <p>{ABOUT[data.scope]}</p>
            <Checkbox
              checked={data.enabled}
              aria-disabled={busy}
              onChange={(e) => {
                const enabled = e.target.checked;
                void run(async () => {
                  setSaid("");
                  const body = { capability, enabled };
                  if (!(await write("/learning/control", "POST", body))) return;
                  setData({ ...data, enabled });
                  setSaid("Saved.");
                  const result = await loadPreferences(capability);
                  if (result) setData(result);
                });
              }}
            >
              Learn from what we do
            </Checkbox>
            {!data.preferences.length && (
              <p className="text-quiet">Nothing learned yet.</p>
            )}
            {!!data.preferences.length && (
              <ul className="grid w-full gap-4">
                {data.preferences.map((preference) => (
                  <li
                    key={preference.subject}
                    className="grid justify-items-start gap-2 border-t border-line pt-4"
                  >
                    <Choice
                      preference={preference}
                      name={
                        // Packs in kg and in g are two choices about one food.
                        data.preferences.filter(
                          (other) => nameOf(other) === nameOf(preference),
                        ).length > 1
                          ? `${nameOf(preference)}, ${choiceOf(preference)}`
                          : nameOf(preference)
                      }
                      capability={capability}
                      busy={busy}
                      editing={editing === preference.subject}
                      onEdit={(on) => {
                        setError("");
                        setSaid("");
                        setEditing(on ? preference.subject : null);
                      }}
                      onChange={change}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </Section>
      {dev && data && (
        <Rules
          key={capability + " " + data.active_version}
          capability={capability}
          data={data}
          locked={busy}
          onActivated={(version) =>
            void run(() => show(`Rule version ${version} is active.`))
          }
        />
      )}
    </div>
  );
}

function Choice({
  preference,
  name,
  capability,
  busy,
  editing,
  onEdit,
  onChange,
}: {
  preference: Preference;
  /** What tells it apart from the others. */
  name: string;
  capability: Capability;
  busy: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onChange: (path: string, body: object, done: string) => Promise<void>;
}) {
  const { dev } = useMode();
  const { subject, reason, counts, confidence } = preference;
  const forgotten = `What the app learned about ${name} is forgotten. What is set elsewhere stays.`;
  const source = sourceOf(preference);
  const elsewhere = setElsewhere(preference);
  // Forgetting changes nothing that is shown here.
  const kept = elsewhere || inherited(preference);
  return (
    <>
      <h3 className="font-bold">{nameOf(preference)}</h3>
      <p>
        {choiceOf(preference)}
        {source && (
          <span className="block text-sm text-quiet">
            {source}
            {elsewhere && ". It stays until you change it where you set it"}.
          </span>
        )}
      </p>
      {dev && (
        <p className="text-sm wrap-anywhere text-quiet">
          {subject} = {preference.value ?? "nothing"}
          {preference.candidate && ", candidate " + preference.candidate} ·{" "}
          {reason} · {counts.deliberate} deliberate, {counts.passive} passive ·{" "}
          {Math.round(confidence * 100)}% confidence
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {changeable(capability) && !elsewhere && (
          <Button
            aria-expanded={editing}
            aria-label={"Change " + name}
            disabled={busy}
            onClick={() => onEdit(!editing)}
          >
            Change
          </Button>
        )}
        <Forget
          title={`Reset ${name}?`}
          description={
            kept
              ? "The app forgets what it learned about this and learns it again from what you do next. What is set elsewhere stays."
              : "The app forgets the choice and learns it again from what you do next."
          }
          button="Reset"
          name={name}
          busy={busy}
          onConfirm={() =>
            void onChange(
              "reset",
              { subject },
              kept ? forgotten : `${name} was reset.`,
            )
          }
        />
        <Forget
          title={`Delete ${name}?`}
          description={
            kept
              ? "The app deletes everything it noted about this. You cannot get that back. What is set elsewhere stays."
              : "The app forgets the choice and deletes everything it noted about it. You cannot get that back."
          }
          button="Delete"
          name={name}
          busy={busy}
          onConfirm={() =>
            void onChange(
              "delete",
              { subject },
              kept ? forgotten : `${name} was deleted.`,
            )
          }
        />
      </div>
      {editing && (
        <Change
          preference={preference}
          name={name}
          capability={capability}
          busy={busy}
          onSave={(value) =>
            void onChange("override", { subject, value }, "Saved.")
          }
        />
      )}
    </>
  );
}

function Forget({
  title,
  description,
  button,
  name,
  busy,
  onConfirm,
}: {
  title: string;
  description: string;
  button: string;
  name: string;
  busy: boolean;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      title={title}
      description={description}
      trigger={
        <Button aria-label={button + " " + name} disabled={busy}>
          {button}
        </Button>
      }
      actions={
        <>
          <Close>
            <Button>Cancel</Button>
          </Close>
          <Close>
            <Button look="danger" onClick={onConfirm}>
              {button}
            </Button>
          </Close>
        </>
      }
    />
  );
}

type Food = {
  id: string;
  name: string;
  form: string;
  relations: Array<{
    kind: string;
    source_id: string;
    target_id: string;
    source_name: string;
  }>;
};

/** The foods that may stand in for one, itself first. */
function useFoods(food: string | null) {
  const { read } = usePanelRequest();
  const [options, setOptions] = useState<Option[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!food) return;
    read<Food>("/catalog/foods/" + encodeURIComponent(food)).then(
      (found) =>
        found &&
        setOptions([
          [found.id, found.name],
          ...found.relations
            .filter(
              ({ kind, target_id }) =>
                kind === "satisfies" && target_id === found.id,
            )
            .map(({ source_id, source_name }): Option => [
              source_id,
              source_name,
            ]),
        ]),
      (e) => setError(errorText(e)),
    );
  }, [read, food]);
  return { options, error };
}

function Change({
  preference,
  name,
  capability,
  busy,
  onSave,
}: {
  preference: Preference;
  name: string;
  capability: Capability;
  busy: boolean;
  onSave: (value: string | null) => void;
}) {
  const { subject, origin } = preference;
  const now =
    (offers(preference) ? null : preference.value) ??
    preference.candidate ??
    "";
  const [value, setValue] = useState(now);
  const [empty, setEmpty] = useState(false);
  const foods = useFoods(capability === "food.choice" ? subject : null);
  const options =
    capability === "food.choice"
      ? foods.options
      : capability === "display.personal_units"
        ? [
            ...UNIT_MODES,
            // One food or category can also have a unit of its own.
            ...(subject.startsWith("display:")
              ? UNITS.map((unit): Option => [unit, unit])
              : []),
          ]
        : OPTIONS[capability];
  const typed = TYPED[capability];
  if (foods.error) return <Problem>{foods.error}</Problem>;
  if (!options && !typed) return <Loading words="Loading the choices…" />;
  const listed = options?.some(([id]) => id === value);
  return (
    <form
      noValidate
      aria-label={"Change " + name}
      className="grid w-full justify-items-start gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const next = value.trim();
        if (!next || (options && !listed)) setEmpty(true);
        else onSave(next);
      }}
    >
      {options ? (
        <Select
          label="Use this"
          className="w-full"
          value={listed ? value : ""}
          error={empty && "Choose one"}
          onChange={(e) => {
            setEmpty(false);
            setValue(e.target.value);
          }}
        >
          {!listed && <option value="">Choose…</option>}
          {options.map(([id, words]) => (
            <option key={id} value={id}>
              {words}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          label={typed!}
          className="w-full"
          inputMode={capability === "purchase.size" ? "decimal" : undefined}
          hint={
            capability === "purchase.size" && preference.value_name
              ? "Now " + preference.value_name
              : undefined
          }
          value={value}
          error={
            empty &&
            (capability === "purchase.size" ? "Enter a number" : "Enter a unit")
          }
          onChange={(e) => {
            setEmpty(false);
            setValue(e.target.value);
          }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" look="main" busy={busy && "Saving…"}>
          Save choice
        </Button>
        {origin === "manual" && (
          <Button disabled={busy} onClick={() => onSave(null)}>
            Forget my choice
          </Button>
        )}
      </div>
    </form>
  );
}

/** How the app works this kind of choice out. */
function Rules({
  capability,
  data,
  locked,
  onActivated,
}: {
  capability: Capability;
  data: Preferences;
  /** Another change is being saved. */
  locked: boolean;
  onActivated: (version: number) => void;
}) {
  const { read, write, run, busy, error } = usePanelRequest();
  const [version, setVersion] = useState(data.active_version);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [download, setDownload] = useState("");
  const [doing, setDoing] = useState<"replay" | "activate" | "export">();
  const start = (what: typeof doing, action: () => Promise<void>) => {
    setDoing(what);
    void run(action);
  };
  // Either was made from what was learned until then.
  useEffect(() => {
    setReplay(null);
    setDownload("");
  }, [data]);
  const post = <T,>(path: string, body: object) =>
    write<T>("/learning/" + path, "POST", body);
  return (
    <Section title="Learning rules">
      <p>Active rule version {data.active_version}</p>
      {error && <Problem>{error}</Problem>}
      <Select
        label="Rule version"
        className="w-full"
        value={version}
        disabled={busy}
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
      </Select>
      <Button
        busy={busy && doing === "replay" && "Replaying…"}
        disabled={busy || !data.enabled}
        onClick={() =>
          start("replay", async () => {
            setReplay(await post<Replay>("replay", { capability, version }));
          })
        }
      >
        Replay rule
      </Button>
      {replay && (
        <div
          role="region"
          aria-label="Replay comparison"
          className="grid justify-items-start gap-3"
        >
          <p>
            Candidate {replay.version} · {replay.score.correct} correct of{" "}
            {replay.score.scored} scored, {replay.score.abstained} abstained.
            Active {replay.comparison.active_version} ·{" "}
            {replay.comparison.score.correct} correct. Curated baseline{" "}
            {replay.score.baseline_correct} correct of{" "}
            {replay.score.baseline_scored} scored.
          </p>
          <Button
            busy={busy && doing === "activate" && "Activating…"}
            disabled={busy || locked}
            onClick={() =>
              start("activate", async () => {
                if (await post("activate", { run_id: replay.id }))
                  onActivated(replay.version);
              })
            }
          >
            Activate version {replay.version}
          </Button>
        </div>
      )}
      <Button
        busy={busy && doing === "export" && "Exporting…"}
        disabled={busy}
        onClick={() =>
          start("export", async () => {
            const result = await read<unknown>(
              "/learning/export?capability=" + encodeURIComponent(capability),
            );
            if (!result) return;
            setDownload(
              "data:application/json;charset=utf-8," +
                encodeURIComponent(JSON.stringify(result, null, 2)),
            );
          })
        }
      >
        Export learning
      </Button>
      {download && (
        <a
          href={download}
          download="stockpot-learning.json"
          className={buttonLook()}
        >
          Download JSON
        </a>
      )}
    </Section>
  );
}
