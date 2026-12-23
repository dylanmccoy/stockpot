import { useCallback, useEffect, useRef, useState } from "react";
import {
  originHeader,
  refusal,
  requestImage,
  RequestError,
  sessionFetch,
} from "./api";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { ImageRefusal, readImageFile, type ImageFile } from "./imageFile";
import { isFinal, usePanelRequest, whyRefused } from "./usePanelRequest";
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
type Cached = { text: string };

const MAX_TEXT = 100_000;

/** Shows a blob without a URL that outlives it. */
function Picture({
  image,
  alt,
  onError,
}: {
  image: Blob;
  alt: string;
  onError?: () => void;
}) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(image);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  return url ? <img src={url} alt={alt} onError={onError} /> : null;
}

function ImageView({
  image,
  alt,
  onError,
}: {
  image: Blob;
  alt: string;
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
        <Picture image={image} alt={alt} onError={onError} />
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
    <section aria-label="Image source">
      {source ? (
        <Attribution source={source} />
      ) : (
        <p>This recipe came from an image.</p>
      )}
      <button type="button" onClick={onOpen}>
        View source image
      </button>
    </section>
  );
}

export function ImageReview({
  initialId,
  onClose,
  onManual,
  onRecipe,
}: {
  initialId?: string | null;
  onClose: () => void;
  onManual: () => void;
  onRecipe: (id: string, convert: boolean) => void;
}) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [attribution, setAttribution] = useState("");
  const [origin, setOrigin] = useState("");
  const [refused, setRefused] = useState(false);
  const [source, setSource] = useState<ImageSource | null>(null);
  const [image, setImage] = useState<Blob | null>(null);
  const [saved, setSaved] = useState<Transcript | null>(null);
  const [text, setText] = useState("");
  // Saved text from another device, waiting for the user to choose.
  const [elsewhere, setElsewhere] = useState<Transcript | null>(null);
  const [gone, setGone] = useState(false);
  const [status, setStatus] = useState("");
  const {
    read,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  const [token] = useState(() => sessionStorage.getItem("platform-token"));
  const reading = useRef(0);
  const uploadKey = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const editing = source?.state === "review" && !gone;
  const dirty = !!saved && text !== saved.text;
  const length = [...text].length;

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

  const open = useCallback(
    async (id: string) => {
      const path = "/image-sources/" + id;
      const [next, transcript, picture] = await Promise.all([
        read<ImageSource>(path),
        read<Transcript>(path + "/transcript"),
        requestImage(path + "/image"),
      ]);
      if (!next || !transcript) return;
      const scope = "image:" + id;
      const cached = readPrivateDraft<Cached>(
        scope,
        String(transcript.version),
        token,
      );
      const mine =
        cached && cached.value.text !== transcript.text ? cached : null;
      if (cached && !mine) removePrivateDraft(scope, cached.revision);
      // Unsaved text keeps the version it started from until the user chooses, so a reload asks again.
      const behind =
        !!mine &&
        (mine.revision !== String(transcript.version) ||
          next.state !== "review");
      setSource(next);
      setImage(picture);
      setGone(false);
      setChosen(null);
      setText(mine?.value.text ?? transcript.text);
      setSaved(
        behind ? { ...transcript, version: Number(mine.revision) } : transcript,
      );
      setElsewhere(behind ? transcript : null);
    },
    [read, token],
  );

  useEffect(() => {
    void run(initialId ? () => open(initialId) : list);
  }, [initialId, list, open, run]);

  useEffect(() => {
    if (!source || !saved || source.state !== "review") return;
    const scope = "image:" + source.id;
    if (dirty || elsewhere)
      writePrivateDraft<Cached>(scope, String(saved.version), token, { text });
    else removePrivateDraft(scope, String(saved.version));
  }, [source, saved, text, dirty, elsewhere, token]);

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
      await open(sent.data.id);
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
  }

  /** What a refused write means for the text on screen, which is never replaced here. */
  async function settle(e: unknown): Promise<never> {
    if (e instanceof RequestError && e.status === 404) {
      setGone(true);
      throw new Error(
        "This image was removed on another device. Your text is still here, so copy what you need.",
      );
    }
    const why = whyRefused(e);
    // It is also blocked once approved, which another device may have done.
    if (source && (why?.stale || why?.code === "blocked")) {
      const path = "/image-sources/" + source.id;
      const [latest, transcript] = await Promise.all([
        read<ImageSource>(path),
        read<Transcript>(path + "/transcript"),
      ]);
      if (latest) setSource(latest);
      if (transcript?.text === text) setSaved(transcript);
      else setElsewhere(transcript);
    }
    throw e;
  }

  async function save() {
    const next = await write<{ version: number }>(
      "/image-sources/" + source!.id + "/transcript",
      "PATCH",
      { version: saved!.version, text },
    ).catch(settle);
    if (!next) return;
    removePrivateDraft("image:" + source!.id, String(saved!.version));
    setSaved({ version: next.version, text, reading: null });
    await preview("Text saved.");
  }

  async function preview(done: string) {
    const latest = await read<Transcript>(
      "/image-sources/" + source!.id + "/transcript",
    ).catch(() => {
      throw new Error(
        (done + " The recipe preview could not be loaded.").trim(),
      );
    });
    if (!latest) return;
    setSaved(latest);
    setText(latest.text);
    setStatus(done);
  }

  async function approve() {
    const done = await write<
      Pick<ImageSource, "state" | "version" | "recipe_id">
    >("/image-sources/" + source!.id + "/approve", "POST", {
      version: saved!.version,
    }).catch(settle);
    if (!done) return;
    setSource({ ...source!, ...done, approved_version: done.version });
    setStatus("Approved and saved as a recipe.");
  }

  async function remove() {
    const rejecting = source!.state === "review";
    if (
      !window.confirm(
        rejecting
          ? "Reject this image? Its picture and text are deleted."
          : "Remove this image and its text?",
      )
    )
      return;
    const done = await write("/image-sources/" + source!.id, "DELETE", {
      version: saved!.version,
    }).catch(settle);
    if (!done) return;
    removePrivateDraft("image:" + source!.id, String(saved!.version));
    leave();
    setStatus(
      rejecting
        ? "Image rejected. Nothing was saved to the library."
        : "Image removed.",
    );
    await list();
  }

  function leave() {
    setSource(null);
    setImage(null);
    setSaved(null);
    setText("");
    setElsewhere(null);
    setGone(false);
  }

  function resolve(keepMine: boolean) {
    if (!elsewhere || !source || !saved) return;
    removePrivateDraft("image:" + source.id, String(saved.version));
    setSaved(elsewhere);
    if (!keepMine) setText(elsewhere.text);
    setElsewhere(null);
    setError("");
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
      {!source ? (
        <fieldset disabled={busy} className="session">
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
                <button
                  type="button"
                  onClick={() => void run(() => open(item.id))}
                >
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
        <fieldset disabled={busy} className="session">
          <button
            type="button"
            onClick={() => {
              leave();
              void run(list);
            }}
          >
            All images
          </button>
          <Attribution source={source} />
          {elsewhere && (
            <div role="group" aria-label="Text changed elsewhere">
              <p>
                Another device{" "}
                {source.state === "review" ? "saved" : "approved"} this text as
                version {elsewhere.version}. Your own text is still in the box
                below.
              </p>
              <pre>{elsewhere.text || "(empty)"}</pre>
              {source.state === "review" && (
                <button type="button" onClick={() => resolve(true)}>
                  Keep my text
                </button>
              )}
              <button type="button" onClick={() => resolve(false)}>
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
                  onChange={(e) => setText(e.target.value)}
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
              <button
                type="button"
                onClick={() => onRecipe(source.recipe_id!, true)}
              >
                Convert to engineering
              </button>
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
