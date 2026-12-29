import { useEffect, useRef, type ReactNode } from "react";
import type { Recipe } from "../../api";
import { dishTone } from "../../dish/colors";
import { useOnline } from "../../pages/useOnline";
import { Button } from "../../parts/Button";
import { Card } from "../../parts/Card";
import { Dialog, Sheet } from "../../parts/Dialog";
import { Problem } from "../../parts/Section";
import { Failed, Loading } from "../../parts/States";
import { useMedia } from "../../useMedia";
import { CropPhoto } from "./CropPhoto";
import { DishPicture, usePhoto, type Picture } from "./DishPicture";
import { nowWords, sameDrawing, startOf, type Now } from "./drawingWords";
import { PickDrawing } from "./PickDrawing";
import { usePictureChange, type PictureChange } from "./usePictureChange";

type Props = {
  recipe: Recipe;
  open: boolean;
  onClose: () => void;
  onSaved: (picture: Picture, inSheet: boolean) => void;
  onChanged: () => void;
  onReload: () => void;
  returnTo: () => HTMLElement | null;
  unarchive: {
    busy: boolean;
    error: string;
    unarchive: (recipe: Recipe) => Promise<void>;
  };
};

/** Another picture for the recipe: a photo that the cook crops, a drawing, or none of its own. */
export function ChangePicture({ returnTo, unarchive, ...props }: Props) {
  const change = usePictureChange(props);
  const { recipe, open } = props;
  const { asking, busy, unanswered } = change;
  const maybe = busy || unanswered;
  const way = asking === "back" ? "Go back" : "Close";
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => !next && change.leave()}
      title="Change picture"
      returnTo={returnTo}
    >
      <Body {...{ recipe, open, change, unarchive }} />
      <Dialog
        open={asking === "close" || asking === "back"}
        onOpenChange={(next) => !next && change.stay()}
        title={maybe ? `${way} now?` : `${way} without saving?`}
        description={
          !maybe
            ? change.choice?.kind === "drawing"
              ? "Your drawing is not saved."
              : "Your photo and its crop are not saved."
            : busy
              ? "The change is on its way and may still be saved. The page then shows it."
              : "The server gave no answer, so the change may be saved already. The page shows what is saved."
        }
        actions={
          <>
            <Button onClick={change.stay}>Keep it open</Button>
            <Button look="danger" onClick={change.giveUp}>
              {way + (maybe ? " anyway" : " without saving")}
            </Button>
          </>
        }
      />
      <Dialog
        open={asking === "remove"}
        onOpenChange={(next) => !next && change.stay()}
        title="Remove this photo?"
        description="The photo is gone for good. The recipe then shows a drawing that the app makes."
        actions={
          <>
            <Button onClick={change.stay}>Keep it</Button>
            <Button look="danger" onClick={() => change.remove(true)}>
              Remove
            </Button>
          </>
        }
      />
    </Sheet>
  );
}

function Body({
  recipe,
  open,
  change,
  unarchive,
}: Pick<Props, "recipe" | "open" | "unarchive"> & { change: PictureChange }) {
  const { now, choice, sending, problem, changed, archived, gone, unread } =
    change;
  const online = useOnline();
  const box = useRef<HTMLDivElement>(null);
  // What was pressed can be gone by now, such as “Choose a photo”. The focus stays in the sheet.
  useEffect(() => {
    if (open && document.activeElement === document.body) box.current?.focus();
  });
  // What stands in the way is said on top, where a long sheet may not be by then.
  const notice = [changed, archived, gone, !online, unread].join();
  useEffect(() => {
    if (box.current?.parentElement) box.current.parentElement.scrollTop = 0;
  }, [notice]);
  const blocked = archived || gone || !online || !now;
  const own =
    choice &&
    (choice.kind === "photo" ? "Your photo" : "Your drawing") +
      " is still here.";
  return (
    <div
      ref={box}
      tabIndex={-1}
      // Whatever gets the focus comes out from behind the presses at the end.
      className="grid gap-4 [&_:is(button,select,[role=application])]:scroll-mb-56"
    >
      {gone && (
        <Problem>
          This recipe was removed, so its picture can no longer be changed.
        </Problem>
      )}
      {archived && !gone && (
        <Card
          tone="notice"
          className="flex flex-wrap items-center gap-3 px-4 py-3"
        >
          <div className="flex-1">
            <p role="status">
              {choice && "This recipe was archived meanwhile. "}
              Unarchive the recipe first to change its picture. {own}
            </p>
            {unarchive.error && <Problem>{unarchive.error}</Problem>}
          </div>
          <Button
            busy={unarchive.busy && "Unarchiving…"}
            onClick={() => void unarchive.unarchive(recipe)}
          >
            Unarchive
          </Button>
        </Card>
      )}
      {!online && !gone && (
        <Card tone="notice" className="px-4 py-3">
          <p role="status">
            You are offline. The picture can be changed once there is a
            connection. {own}
          </p>
        </Card>
      )}
      {!now && !gone && (
        <>
          {unread ? (
            <Failed
              title="The picture of this recipe could not load."
              onRetry={change.retry}
            >
              <p>
                {unread} {own}
              </p>
            </Failed>
          ) : (
            <Loading words="Loading the picture…" />
          )}
        </>
      )}
      {changed && now && (
        <Card tone="notice" className="grid gap-3 p-4">
          <p role="status" className="font-bold">
            {changed === "removal"
              ? "The picture changed meanwhile, so nothing was removed." +
                (now.picture.kind ? "" : " There is none to remove any more.")
              : "The picture changed meanwhile, so yours is not saved."}
          </p>
          {changed !== "removal" && (
            <>
              <p>The recipe has this one now:</p>
              <ThePicture
                recipeId={recipe.id}
                now={now}
                onRetry={change.retry}
              />
              <p>
                {`“${choice?.kind === "photo" ? "Save photo" : "Save drawing"}” puts yours in its place.`}
              </p>
            </>
          )}
        </Card>
      )}
      {choice?.kind === "photo" ? (
        <OwnPhoto {...{ change, blocked }} choice={choice} />
      ) : choice ? (
        <OwnDrawing {...{ change, blocked }} words={choice.words} />
      ) : (
        now && <Start recipeId={recipe.id} {...{ now, change, blocked }} />
      )}
      {sending && !choice && (
        <p role="status">
          {sending === "removal"
            ? "Removing the picture…"
            : `Your ${sending} from before is still being saved…`}
        </p>
      )}
      {problem && !choice && <Problem>{problem}</Problem>}
    </div>
  );
}

/** The picture as it is now, and which one that is. A drawing never stands for a photo here. */
function ThePicture({
  recipeId,
  now: { picture, drawing },
  onRetry,
}: {
  recipeId: string;
  now: Now;
  onRetry: () => void;
}) {
  return picture.kind === "photo" ? (
    <ThePhoto {...{ recipeId, picture, onRetry }} />
  ) : (
    <figure className="grid gap-2">
      <Card tone={dishTone(drawing)}>
        <DishPicture wide {...{ recipeId, picture, drawing }} />
      </Card>
      <figcaption className="text-sm">{nowWords(picture)}</figcaption>
    </figure>
  );
}

function ThePhoto({
  recipeId,
  picture,
  onRetry,
}: {
  recipeId: string;
  picture: Picture;
  onRetry: () => void;
}) {
  const { url, failed, retry } = usePhoto(recipeId, picture);
  if (failed)
    return (
      <Failed
        title="The photo of this recipe could not load."
        onRetry={() => {
          retry();
          onRetry();
        }}
      />
    );
  return (
    <figure className="grid gap-2">
      <Card className="grid aspect-16/9 place-items-center">
        {url ? (
          <img src={url} alt="" className="size-full object-contain" />
        ) : (
          <p role="status" className="text-quiet">
            Loading the photo…
          </p>
        )}
      </Card>
      <figcaption className="text-sm">{nowWords(picture)}</figcaption>
    </figure>
  );
}

type Part = { change: PictureChange; blocked: boolean };

/** Opens the device's own chooser, or its camera. */
function FileButton({
  camera = false,
  look,
  off,
  change,
  children,
}: {
  camera?: boolean;
  look?: "main";
  off: boolean;
  change: PictureChange;
  children: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button look={look} disabled={off} onClick={() => input.current?.click()}>
        {children}
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        aria-label={children}
        accept="image/*"
        capture={camera ? "environment" : undefined}
        onChange={({ target }) => {
          void change.chooseFile(target.files?.[0]);
          // The same file can then be chosen again.
          target.value = "";
        }}
      />
    </>
  );
}

/** What became of the last chosen file. */
const FileWords = ({ change }: { change: PictureChange }) => (
  <>
    {change.openingFile && <p role="status">Opening the photo…</p>}
    {change.refusedFile && <Problem>{change.refusedFile}</Problem>}
  </>
);

function Start({
  recipeId,
  now,
  change,
  blocked,
}: Part & { recipeId: string; now: Now }) {
  const touch = useMedia("(any-pointer: coarse)");
  const off = blocked || change.busy;
  const { kind } = now.picture;
  return (
    <>
      <ThePicture recipeId={recipeId} now={now} onRetry={change.retry} />
      <div className="grid gap-2">
        {touch && (
          <FileButton camera look="main" {...{ off, change }}>
            Take a photo
          </FileButton>
        )}
        <FileButton look={touch ? undefined : "main"} {...{ off, change }}>
          Choose a photo
        </FileButton>
        <Button disabled={off} onClick={() => change.pick(startOf(now))}>
          Pick a drawing
        </Button>
        {kind && (
          <Button
            look="danger"
            disabled={off}
            busy={change.sending === "removal" && "Removing…"}
            onClick={() => change.remove()}
          >
            {kind === "photo" ? "Remove photo" : "Remove drawing"}
          </Button>
        )}
      </div>
      <FileWords change={change} />
    </>
  );
}

/** The presses at the end stay in view, because what is above them is long on a phone. */
const Presses = ({ children }: { children: ReactNode }) => (
  <div className="sticky bottom-(--to-end) z-10 -mx-5 mb-(--to-end) grid gap-3 border-t border-line bg-raised p-5 pb-[calc(var(--to-end)*-1)] [--to-end:calc(--spacing(-5)-var(--spacing-edge-bottom))]">
    {children}
  </div>
);

/** The saved photo goes with the next save. */
const Replaces = ({ change }: { change: PictureChange }) =>
  change.now?.picture.kind === "photo" && (
    <p>The photo that is saved now is then gone for good.</p>
  );

function OwnPhoto({
  change,
  blocked,
  choice,
}: Part & {
  choice: Extract<PictureChange["choice"], { kind: "photo" }>;
}) {
  const { busy, problem } = change;
  return (
    <>
      <CropPhoto
        key={choice.photo.url}
        value={choice}
        still={busy}
        onChange={change.crop}
      />
      <div className="text-sm">
        <p>
          Only the part in the frame is kept. To crop it again later, you need
          the photo again.
        </p>
        <Replaces change={change} />
      </div>
      <div>
        <FileButton off={busy || change.gone} change={change}>
          Other photo
        </FileButton>
      </div>
      <FileWords change={change} />
      <Presses>
        {problem && <Problem>{problem}</Problem>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={busy} onClick={() => change.goBack()}>
            Back
          </Button>
          <Button
            look="main"
            disabled={blocked || change.openingFile}
            busy={busy && "Saving…"}
            onClick={() => void change.save()}
          >
            Save photo
          </Button>
        </div>
      </Presses>
    </>
  );
}

function OwnDrawing({
  change,
  blocked,
  words,
}: Part & { words: Parameters<PictureChange["pick"]>[0] }) {
  const { now, busy, problem, restored } = change;
  /** Nobody needs to save it once more. */
  const saved =
    now?.picture.kind === "drawing" && sameDrawing(words, now.drawing);
  return (
    <>
      {restored && (
        <p role="status">This is your drawing from before. It is not saved.</p>
      )}
      <PickDrawing
        words={words}
        still={busy || !now || change.archived || change.gone}
        onPick={change.pick}
      />
      <Presses>
        {problem && <Problem>{problem}</Problem>}
        {saved ? (
          <p className="text-sm">
            This drawing is saved already. Change something first.
          </p>
        ) : (
          <div className="text-sm">
            <Replaces change={change} />
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button disabled={busy} onClick={() => change.goBack()}>
            Back
          </Button>
          <Button
            look="main"
            disabled={blocked || saved}
            busy={busy && "Saving…"}
            onClick={() => void change.save()}
          >
            Save drawing
          </Button>
        </div>
      </Presses>
    </>
  );
}
