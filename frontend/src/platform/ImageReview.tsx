import { useCallback, useEffect, useRef, useState } from "react";
import { originHeader, refusal, RequestError, sessionFetch } from "./api";
import { ImageRefusal, readImageFile, type ImageFile } from "./imageFile";
import {
  RecognitionPanel,
  type Recognition,
  type RecognitionSettings,
} from "./RecognitionPanel";
import { Picture, type Region } from "./StoredPicture";
import { useMode } from "./mode";
import { Button } from "./parts/Button";
import { Loading } from "./parts/States";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "./usePanelRequest";
import { useRecoverableDraft } from "./useRecoverableDraft";
import "./ImageReview.css";

type Item = {
  id: string;
  state: "review" | "approved";
  version: number;
  attribution: string | null;
  captured_at: string;
  recipe_id: string | null;
  recipe_removed: boolean;
};
export type ImageSource = Item & {
  transcript_id: string;
  origin: string | null;
  approved_version: number | null;
  width: number;
  height: number;
  recognition: Recognition | null;
  local: RecognitionSettings;
};
export type Transcript = {
  version: number;
  text: string;
  /** The recipe this text would make. Null when it could not be loaded after a save. */
  reading: {
    document: {
      title: string;
      ingredients: Array<{ text: string }>;
      steps: Array<{ text: string }>;
    };
    unassigned: string[];
    warnings: string[];
  } | null;
};
type Chosen = ImageFile & { file: File };
/** An image with the text saved for it. */
type Saved = { source: ImageSource; transcript: Transcript };

const MAX_TEXT = 100_000;

// Approval closes the text without giving it a new version.
const revisionOf = ({ source, transcript }: Saved) =>
  transcript.version + (source.state === "review" ? "" : ":approved");

function ImageView({
  image,
  alt,
  marks,
  onError,
}: {
  image: Blob;
  alt: string;
  marks?: Region[];
  onError?: () => void;
}) {
  const [enlarged, setEnlarged] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-pressed={enlarged}
        onClick={() => setEnlarged(!enlarged)}
      >
        {enlarged ? "Fit image" : "Enlarge image"}
      </button>
      <div
        role="region"
        aria-label={alt}
        tabIndex={0}
        className={"image-view" + (enlarged ? " enlarged" : "")}
      >
        <Picture image={image} alt={alt} marks={marks} onError={onError} />
      </div>
    </div>
  );
}

function Attribution({
  source,
}: {
  source: Pick<ImageSource, "attribution" | "origin">;
}) {
  return (
    <p>
      {source.attribution ? (
        <>Attribution · {source.attribution}</>
      ) : (
        "No attribution recorded."
      )}
      {source.origin && (
        <>
          {" "}
          · <span className="source-digest">{source.origin}</span>
        </>
      )}
    </p>
  );
}

/** Where a saved recipe came from, beside the recipe itself. */
export function ImageOrigin({
  id,
  onOpen,
}: {
  id: string;
  onOpen: () => void;
}) {
  const { read } = usePanelRequest();
  const [source, setSource] = useState<ImageSource | null>(null);
  useEffect(() => {
    let active = true;
    read<ImageSource>("/image-sources/" + id)
      .then((value) => {
        if (active) setSource(value);
      })
      .catch(() => undefined); // The recipe reads the same without it.
    return () => {
      active = false;
    };
  }, [id, read]);
  return (
    <section
      aria-label="Image source"
      className="grid justify-items-start gap-3"
    >
      {source ? (
        <Attribution source={source} />
      ) : (
        <p>This recipe came from an image.</p>
      )}
      <Button onClick={onOpen}>View source image</Button>
    </section>
  );
}

export function ImageReview({
  id,
  onOpen,
  onMissing,
  onClose,
  onManual,
  onRecipe,
}: {
  /** The image in the address, or null for a new one and the list. */
  id: string | null;
  /** Changes the address. `replace` once the open image is gone. */
  onOpen: (id: string | null, replace?: boolean) => void;
  /** There is no such image. */
  onMissing: () => void;
  onClose: () => void;
  onManual: () => void;
  onRecipe: (id: string, convert: boolean) => void;
}) {
  const { dev } = useMode();
  const [items, setItems] = useState<Item[] | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [attribution, setAttribution] = useState("");
  const [origin, setOrigin] = useState("");
  const [refused, setRefused] = useState(false);
  const [image, setImage] = useState<Blob | null>(null);
  const [gone, setGone] = useState(false);
  // What the server last said about reading the page. The draft's copy of the image is older.
  const [page, setPage] = useState<ImageSource | null>(null);
  const [status, setStatus] = useState("");
  const {
    read,
    picture,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  const reading = useRef(0);
  const looked = useRef(0);
  const uploadKey = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const draft = useRecoverableDraft<Saved, string>({
    scope: ({ source }) => "image:" + source.id,
    revision: revisionOf,
    value: ({ transcript }) => transcript.text,
    prepare: (text) => text,
    adopt: (text) => text,
    merge: (text) => text,
    send: async ({ id, revision, value }, { source }) => {
      const next = await write<{ version: number }>(
        "/image-sources/" + source.id + "/transcript",
        "PATCH",
        { operation_id: id, version: Number(revision), text: value },
      );
      return (
        next && {
          source: { ...source, state: "review" },
          transcript: { version: next.version, text: value, reading: null },
        }
      );
    },
  });
  const { open: openDraft, keep: keepDraft, record } = draft;
  const text = draft.value ?? "";
  const saved = record?.transcript;
  // A newer saved text, waiting for the user to choose.
  const elsewhere = draft.latest?.transcript;
  const source = (draft.latest ?? record)?.source ?? null;
  const editing = source?.state === "review" && !gone;
  // After a lost reply the server may hold either text.
  const dirty = draft.changed || draft.unconfirmed;
  const length = [...text].length;
  // For a reply that arrives after more typing.
  const onScreen = useRef({ text, dirty, revision: draft.revision, source });
  onScreen.current = { text, dirty, revision: draft.revision, source };

  const run = useCallback(
    (action: () => Promise<void>) =>
      runOnce(async () => {
        setStatus("");
        await action();
      }),
    [runOnce],
  );

  const list = useCallback(async () => {
    const found = await read<{ image_sources: Item[] }>("/image-sources");
    if (found) setItems(found.image_sources);
  }, [read]);

  /** Asks for the image again. An older reply never replaces a newer one. */
  const look = useCallback(
    async (id: string) => {
      const turn = ++looked.current;
      const next = await read<ImageSource>("/image-sources/" + id);
      if (next && turn === looked.current) setPage(next);
      return next;
    },
    [read],
  );

  /** `wanted` says whether the image is still to be shown once it is in. */
  const open = useCallback(
    async (id: string, wanted: () => boolean) => {
      const path = "/image-sources/" + id;
      const [next, transcript, shown] = await Promise.all([
        look(id),
        read<Transcript>(path + "/transcript"),
        picture(path + "/image"),
      ]);
      if (!next || !transcript || !shown || !wanted()) return;
      setImage(shown);
      setGone(false);
      setChosen(null);
      // The cook's own earlier save leaves nothing to choose.
      if (await openDraft({ source: next, transcript })) keepDraft();
    },
    [read, picture, look, openDraft, keepDraft],
  );

  const at = useRef(id);
  at.current = id;
  /** Whether the address is still the one this was started on. */
  const here = () => at.current === id;
  const [opening, setOpening] = useState(true);
  const [failed, setFailed] = useState(false);
  const locked = busy || opening;
  const arrived = useRef(0);
  function arrive() {
    const turn = ++arrived.current;
    const wanted = () => turn === arrived.current;
    setOpening(true);
    setFailed(false);
    (id === null ? list() : open(id, wanted))
      .catch((e) => {
        if (!wanted()) return;
        if (id !== null && whyRefused(e)?.code === "not_found")
          return onMissing();
        setFailed(true);
        setError(errorText(e));
      })
      .finally(() => {
        if (wanted()) setOpening(false);
      });
  }
  // The address says what is open. Back and Forward change it too.
  useEffect(() => {
    if (id !== null && id === onScreen.current.source?.id) return;
    leave();
    setError("");
    arrive();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  function clearFile() {
    reading.current += 1;
    uploadKey.current = null;
    setChosen(null);
    setRefused(false);
    setError("");
    setStatus("");
  }

  function refuse(message: string) {
    setChosen(null);
    setRefused(true);
    setError(message);
    if (picker.current) picker.current.value = ""; // The same file can be chosen again.
  }

  async function choose(file: File | undefined) {
    clearFile();
    if (!file) return;
    const turn = reading.current;
    const latest = () => turn === reading.current;
    try {
      const details = await readImageFile(file);
      if (latest()) setChosen({ file, ...details });
    } catch (e) {
      if (latest())
        refuse(
          e instanceof ImageRefusal
            ? e.message
            : "This file could not be read.",
        );
    }
  }

  async function upload() {
    if (!chosen) return;
    setRefused(false);
    uploadKey.current ??= crypto.randomUUID();
    const sent = await sessionFetch("/image-sources", {
      method: "POST",
      headers: {
        "Content-Type": chosen.type,
        "X-Operation-Key": uploadKey.current,
        ...(attribution.trim()
          ? { "X-Source-Attribution": encodeURIComponent(attribution.trim()) }
          : {}),
        ...originHeader(origin),
      },
      body: chosen.file,
    });
    if (!sent.response.ok) {
      const failure = refusal(sent.response, sent.data);
      if (isFinal(failure)) uploadKey.current = null;
      if ([413, 415, 422].includes(failure.status)) setRefused(true);
      throw failure;
    }
    try {
      await open(sent.data.id, here);
    } catch (e) {
      if (!(e instanceof RequestError && e.status === 404)) throw e;
      uploadKey.current = null; // This upload was stored, then rejected on another device.
      throw new Error(
        "This upload was already rejected. Upload the image again to start over.",
      );
    }
    uploadKey.current = null;
    setAttribution("");
    setOrigin("");
    if (here()) onOpen(sent.data.id);
  }

  /**
   * What a refused write means for the text on screen. Typed text is never replaced. `adopt`
   * takes a newer saved text at once when nothing was typed, so there is nothing to choose.
   */
  async function settle(e: unknown, adopt = false): Promise<never> {
    if (e instanceof RequestError && e.status === 404) {
      setGone(true);
      throw new Error(
        "This image was removed on another device. Your text is still here, so copy what you need.",
      );
    }
    const why = whyRefused(e);
    // It is also blocked once approved, which another device may have done.
    if (why?.stale || why?.code === "blocked") {
      const next = await fetchSaved();
      const now = onScreen.current;
      if (next && (next.transcript.text === now.text || (adopt && !now.dirty)))
        draft.start(next);
      else if (next && revisionOf(next) !== now.revision) draft.review(next);
    }
    throw e;
  }

  /** The image and text the server has, or null if another image is on screen by then. */
  async function fetchSaved(): Promise<Saved | null> {
    if (!source) return null;
    const [latest, transcript] = await Promise.all([
      look(source.id),
      read<Transcript>("/image-sources/" + source.id + "/transcript"),
    ]);
    if (
      !latest ||
      !transcript ||
      !here() ||
      onScreen.current.source?.id !== latest.id
    )
      return null;
    return { source: latest, transcript };
  }

  /** Shows the text an accepted reading saved, or offers it beside words typed since. */
  async function accepted() {
    const next = await fetchSaved();
    if (!next) return;
    const now = onScreen.current;
    if (!now.dirty) draft.start(next);
    else if (revisionOf(next) !== now.revision) draft.review(next);
    setStatus(
      "The reading is saved as text version " + next.source.version + ".",
    );
  }

  async function save() {
    let outcome = await draft.save().catch(settle);
    if (outcome?.edited) {
      // Only an earlier save of this same text came first, so the rest can follow it.
      draft.keep();
      outcome = await draft.save().catch(settle);
    }
    if (!outcome) return;
    // The text is saved either way, and the next look catches up.
    await look(outcome.saved.source.id).catch(() => null);
    await preview("Text saved.", outcome.saved.source);
  }

  async function preview(done: string, of = source!) {
    const latest = await read<Transcript>(
      "/image-sources/" + of.id + "/transcript",
    ).catch(() => {
      throw new Error(
        (done + " The recipe preview could not be loaded.").trim(),
      );
    });
    if (!latest || !here()) return;
    draft.start({ source: of, transcript: latest });
    setStatus(done);
  }

  async function approve() {
    const done = await write<
      Pick<ImageSource, "state" | "version" | "recipe_id">
    >("/image-sources/" + source!.id + "/approve", "POST", {
      version: saved!.version,
    }).catch(settle);
    if (!done || !here()) return;
    draft.start({
      source: { ...source!, ...done, approved_version: done.version },
      transcript: saved!,
    });
    await look(source!.id).catch(() => null);
    setStatus("Approved and saved as a recipe.");
  }

  async function remove() {
    const rejecting = source!.state === "review";
    if (
      !window.confirm(
        (rejecting
          ? "Reject this image? Its picture and text are deleted."
          : "Remove this image and its text?") +
          // A request can have arrived although its reply never did.
          (shownPage?.recognition || shownPage?.local.images
            ? " If the picture was sent to the local queue, the queue may keep its own copy."
            : ""),
      )
    )
      return;
    const done = await write("/image-sources/" + source!.id, "DELETE", {
      // The version the text on screen came from, so a newer one is never removed unseen.
      version: parseInt(draft.revision!),
    }).catch(settle);
    if (!done || !here()) return;
    draft.discard();
    leave();
    onOpen(null, true);
    setStatus(
      rejecting
        ? "Image rejected. Nothing was saved to the library."
        : "Image removed.",
    );
  }

  function leave() {
    draft.close();
    setImage(null);
    setGone(false);
  }

  const waiting = elsewhere
    ? "Choose which text to keep before approving."
    : dirty
      ? "Save your text before approving."
      : !text.trim()
        ? "Type the recipe before approving."
        : !saved?.reading
          ? "Load the recipe preview before approving."
          : "";
  const recipe = saved?.reading;
  const shownPage = page?.id === source?.id ? page : null;
  return (
    <section aria-label="Recipe from an image" className="image-review">
      <h2>Recipe from an image</h2>
      <button type="button" onClick={onClose}>
        Back to library
      </button>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {refused && (
        <p>
          You can still type the recipe yourself.{" "}
          <button type="button" onClick={onManual}>
            Enter recipe by hand
          </button>
        </p>
      )}
      {!source && id !== null ? (
        failed ? (
          <button
            type="button"
            onClick={() => {
              setError("");
              arrive();
            }}
          >
            Try again
          </button>
        ) : (
          <Loading words="Loading the image…" />
        )
      ) : !source ? (
        <fieldset disabled={locked} className="session">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(upload);
            }}
          >
            <label>
              Photo, screenshot or scanned page
              <input
                ref={picker}
                type="file"
                accept="image/jpeg,image/png"
                onChange={(e) => void choose(e.target.files?.[0])}
              />
            </label>
            <p>
              JPEG or PNG, one page, up to 10 MB and 20 megapixels. Nothing is
              uploaded until you choose Upload image.
            </p>
            {chosen && (
              <>
                <ImageView
                  image={chosen.file}
                  alt="Preview of the chosen image"
                  onError={() =>
                    refuse("This image is damaged or cannot be read.")
                  }
                />
                <label>
                  Attribution (optional)
                  <input
                    value={attribution}
                    maxLength={500}
                    onChange={(e) => {
                      uploadKey.current = null;
                      setAttribution(e.target.value);
                    }}
                  />
                </label>
                <label>
                  Origin URL (optional)
                  <input
                    type="url"
                    value={origin}
                    onChange={(e) => {
                      uploadKey.current = null;
                      setOrigin(e.target.value);
                    }}
                  />
                </label>
                <button>Upload image</button>
                <button
                  type="button"
                  onClick={() => {
                    clearFile();
                    if (picker.current) picker.current.value = "";
                  }}
                >
                  Cancel preview
                </button>
              </>
            )}
          </form>
          <h3>Saved images</h3>
          {items && !items.length && <p>No saved images.</p>}
          <ul>
            {items?.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => onOpen(item.id)}>
                  {item.attribution ?? "No attribution"} ·{" "}
                  {new Date(item.captured_at).toLocaleString()} ·{" "}
                  {item.recipe_removed
                    ? "recipe removed"
                    : item.state === "review"
                      ? "open draft"
                      : "approved"}
                </button>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : (
        <fieldset disabled={locked} className="session">
          <button type="button" onClick={() => onOpen(null)}>
            All images
          </button>
          <Attribution source={source} />
          {elsewhere && (
            <div role="group" aria-label="Text changed elsewhere">
              <p>
                {source.state === "review"
                  ? `This text was saved as version ${elsewhere.version} after you started yours.`
                  : `Another device approved this text as version ${elsewhere.version}.`}{" "}
                Your own text is still in the box below.
              </p>
              <pre>{elsewhere.text || "(empty)"}</pre>
              {source.state === "review" && (
                <button
                  type="button"
                  onClick={() => {
                    draft.keep();
                    setError("");
                  }}
                >
                  Keep my text
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  draft.start(draft.latest!);
                  setError("");
                }}
              >
                Use the saved text
              </button>
            </div>
          )}
          <div className="image-review-pair">
            {image && (
              <ImageView
                key={source.id}
                image={image}
                alt="Stored source image"
                marks={shownPage?.recognition?.reading?.spans.map(
                  (span) => span.region,
                )}
              />
            )}
            <div>
              <label>
                Transcription
                <textarea
                  rows={16}
                  value={text}
                  readOnly={!editing}
                  aria-describedby="transcript-state"
                  onChange={(e) => draft.change(e.target.value)}
                />
              </label>
              <p id="transcript-state">
                {elsewhere
                  ? "Your unsaved text"
                  : source.state === "approved"
                    ? `Approved text · version ${source.approved_version}`
                    : `Saved version ${saved!.version}${dirty ? " · unsaved text" : ""}`}
              </p>
              {editing && (
                <p>
                  Put the title first, then the headings “Ingredients” and
                  “Steps” on their own lines.
                </p>
              )}
              {editing && dirty && (
                <p>
                  Unsaved text stays in this tab until you save it or sign out.
                </p>
              )}
              {editing && length > MAX_TEXT && (
                <p>
                  Shorten this text to {MAX_TEXT.toLocaleString()} characters.
                  It has {length.toLocaleString()}.
                </p>
              )}
              {editing && (
                <button
                  type="button"
                  disabled={!dirty || !!elsewhere || length > MAX_TEXT}
                  onClick={() => void run(save)}
                >
                  Save text
                </button>
              )}
              {shownPage && saved && (
                <RecognitionPanel
                  key={source.id}
                  page={shownPage}
                  image={image}
                  saved={saved}
                  editing={editing}
                  blocked={
                    elsewhere
                      ? "Choose which text to keep first."
                      : dirty
                        ? "Save your text first."
                        : ""
                  }
                  onLook={() => look(source.id)}
                  onRefused={(e) => settle(e, true)}
                  onAccepted={accepted}
                />
              )}
            </div>
          </div>
          {editing && !dirty && !elsewhere && !!text.trim() && (
            <section aria-label="Recipe preview">
              {recipe ? (
                <>
                  <h3>Recipe preview · {recipe.document.title}</h3>
                  <h4>Ingredients</h4>
                  <ul>
                    {recipe.document.ingredients.map((line, i) => (
                      <li key={i}>{line.text}</li>
                    ))}
                  </ul>
                  <h4>Steps</h4>
                  <ol>
                    {recipe.document.steps.map((line, i) => (
                      <li key={i}>{line.text}</li>
                    ))}
                  </ol>
                  {!!recipe.warnings.length && (
                    <ul aria-label="Warnings">
                      {recipe.warnings.map((warning) => (
                        <li key={warning}>Check: {warning}</li>
                      ))}
                    </ul>
                  )}
                  {!!recipe.unassigned.length && (
                    <>
                      <h4>Not used in the recipe</h4>
                      <ul aria-label="Unused lines">
                        {recipe.unassigned.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void run(() => preview(""))}
                >
                  Load recipe preview
                </button>
              )}
            </section>
          )}
          {editing && (
            <>
              {waiting && <p id="approve-reason">{waiting}</p>}
              <button
                type="button"
                disabled={!!waiting}
                aria-describedby={waiting ? "approve-reason" : undefined}
                onClick={() => void run(approve)}
              >
                Approve and save recipe
              </button>
              <button type="button" onClick={() => void run(remove)}>
                Reject image
              </button>
            </>
          )}
          {source.state === "approved" && source.recipe_id && (
            <>
              <button
                type="button"
                onClick={() => onRecipe(source.recipe_id!, false)}
              >
                Open recipe
              </button>
              {dev && (
                <button
                  type="button"
                  onClick={() => onRecipe(source.recipe_id!, true)}
                >
                  Convert to engineering
                </button>
              )}
            </>
          )}
          {source.recipe_removed && !gone && (
            <>
              <p>The recipe from this image was permanently removed.</p>
              <button type="button" onClick={() => void run(remove)}>
                Remove image
              </button>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
