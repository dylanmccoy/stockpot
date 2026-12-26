import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  originHeader,
  refusal,
  RequestError,
  sessionFetch,
  type Reply,
} from "../api";
import { ImageRefusal, readImageFile, type ImageFile } from "../imageFile";
import { useGo, useLinkTo } from "../pages/address";
import { useLoad } from "../pages/useLoad";
import { Band } from "../parts/Band";
import { Button, buttonLook } from "../parts/Button";
import { Card, CardLink } from "../parts/Card";
import { Input } from "../parts/Field";
import { Problem, Section } from "../parts/Section";
import { Empty, Failed, Loading } from "../parts/States";
import { isFinal, usePanelRequest } from "../usePanelRequest";
import { pathOf, type ImageSource } from "./image";
import { makeSmaller } from "./smaller";
import { WholeImage } from "./WholeImage";

type Listed = Reply<"ListedImage">;
type Chosen = Pick<ImageFile, "type"> & { file: Blob };

/** Takes one image. Nothing leaves this device before the press. */
function Upload() {
  const go = useGo();
  const { read, run, busy, error, setError } = usePanelRequest();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [shrinking, setShrinking] = useState(false);
  const [attribution, setAttribution] = useState("");
  const [origin, setOrigin] = useState("");
  /** This image cannot be used, so typing the recipe is the way on. */
  const [refused, setRefused] = useState(false);
  const turn = useRef(0);
  const key = useRef<string | null>(null);
  const chooser = useRef<HTMLInputElement>(null);

  function clear() {
    turn.current += 1;
    key.current = null;
    setChosen(null);
    setShrinking(false);
    setRefused(false);
    setError("");
  }
  function empty() {
    // The same file can then be chosen again.
    if (chooser.current) chooser.current.value = "";
  }
  function refuse(message: string) {
    setChosen(null);
    setShrinking(false);
    setRefused(true);
    setError(message);
    empty();
  }
  async function choose(file: File | undefined) {
    clear();
    if (!file) return;
    const mine = turn.current;
    const latest = () => mine === turn.current;
    try {
      const { type, tooLarge } = await readImageFile(file);
      if (!latest()) return;
      if (!tooLarge) return setChosen({ file, type });
      setShrinking(true);
      const smaller = await makeSmaller(file);
      if (!latest()) return;
      setShrinking(false);
      setChosen({ file: smaller, type: "image/jpeg" });
    } catch (e) {
      if (latest())
        refuse(
          e instanceof ImageRefusal
            ? e.message
            : "This file could not be read.",
        );
    }
  }

  const upload = () =>
    run(async () => {
      if (!chosen) return;
      setRefused(false);
      key.current ??= crypto.randomUUID();
      const sent = await sessionFetch("/image-sources", {
        method: "POST",
        headers: {
          "Content-Type": chosen.type,
          "X-Operation-Key": key.current,
          ...(attribution.trim()
            ? { "X-Source-Attribution": encodeURIComponent(attribution.trim()) }
            : {}),
          ...originHeader(origin),
        },
        body: chosen.file,
      });
      if (!sent.response.ok) {
        const failure = refusal(sent.response, sent.data);
        if (isFinal(failure)) key.current = null;
        if ([413, 415, 422].includes(failure.status)) setRefused(true);
        throw failure;
      }
      const { id } = sent.data as Reply<"UploadedImage">;
      try {
        if (!(await read<ImageSource>(pathOf(id)))) return;
      } catch (e) {
        if (!(e instanceof RequestError && e.status === 404)) throw e;
        // This upload arrived once before and was then rejected on another device.
        key.current = null;
        throw new Error(
          "This image was uploaded before and deleted since. Upload it again to start over.",
        );
      }
      go("/images/" + id);
    });

  return (
    <Section title="Choose an image">
      <form
        className="grid w-full gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void upload();
        }}
      >
        <Input
          ref={chooser}
          type="file"
          label="Photo, screenshot or scanned page"
          hint="A JPEG or PNG of one page. One over 20 megapixels or 10 MB is made smaller on this device first. Nothing is uploaded before you press “Upload image”."
          accept="image/jpeg,image/png"
          disabled={busy}
          onChange={(e) => void choose(e.target.files?.[0])}
        />
        {shrinking && <Loading words="Making the photo smaller…" />}
        {chosen && (
          <>
            <WholeImage
              image={chosen.file}
              alt="Preview of the chosen image"
              onError={() => refuse("This image is damaged or cannot be read.")}
            />
            <Input
              label="Who it is from (optional)"
              value={attribution}
              maxLength={500}
              readOnly={busy}
              onChange={(e) => {
                key.current = null;
                setAttribution(e.target.value);
              }}
            />
            <Input
              type="url"
              label="Its web address (optional)"
              value={origin}
              readOnly={busy}
              onChange={(e) => {
                key.current = null;
                setOrigin(e.target.value);
              }}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" look="main" busy={busy && "Uploading…"}>
                Upload image
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  clear();
                  empty();
                }}
              >
                Cancel
              </Button>
            </div>
          </>
        )}
        {error && <Problem>{error}</Problem>}
        {refused && (
          <p>
            You can still type the recipe yourself.{" "}
            <Link to="/recipes/new" className={buttonLook({ look: "link" })}>
              Enter recipe by hand
            </Link>
          </p>
        )}
      </form>
    </Section>
  );
}

const stateOf = ({ state, recipe_removed }: Listed) =>
  recipe_removed
    ? "Its recipe was removed"
    : state === "review"
      ? "Not saved as a recipe yet"
      : "Saved as a recipe";

function ListedImage({ image }: { image: Listed }) {
  const link = useLinkTo("/images/" + image.id);
  return (
    <li>
      <Card opens className="grid gap-1 p-4">
        <CardLink {...link}>
          <span className="wrap-anywhere">
            {image.attribution ?? "Image without a name"}
          </span>
        </CardLink>
        <p className="text-sm text-quiet">
          {stateOf(image)} · {new Date(image.captured_at).toLocaleString()}
        </p>
      </Card>
    </li>
  );
}

/** Takes an image, and lists those that the household has. */
export function ImageList() {
  const { state, data, error, again } = useLoad((read) =>
    read<Reply<"ImageList">>("/image-sources"),
  );
  return (
    <main data-ui>
      <Band title="Recipe from an image">
        <p className="max-w-text">
          Take a photo of a page or choose one. You check its text, and then it
          is a recipe.
        </p>
      </Band>
      <div className="mx-auto grid max-w-page items-start gap-6 px-4 py-6 md:grid-cols-2 md:px-6">
        <Upload />
        <section className="grid gap-3">
          <h2 className="text-xl font-bold">Saved images</h2>
          {state === "loading" ? (
            <Loading words="Loading the images…" />
          ) : state !== "ready" ? (
            <Failed
              title="The images could not load."
              onRetry={() => void again()}
            >
              <p>{error}</p>
            </Failed>
          ) : (
            <>
              {error && <Problem>{error}</Problem>}
              {data.image_sources.length ? (
                <ul className="grid gap-2">
                  {data.image_sources.map((image) => (
                    <ListedImage key={image.id} image={image} />
                  ))}
                </ul>
              ) : (
                <Empty title="No images yet" />
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
