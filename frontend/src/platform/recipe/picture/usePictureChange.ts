import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { RequestError, type Body, type Recipe, type Reply } from "../../api";
import type { DishWords } from "../../dish/words";
import { say } from "../../parts/Toast";
import { useKept } from "../../recipes/useKept";
import { sentence } from "../../recipes/words";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "../../usePanelRequest";
import { pictureOf, type Picture } from "./DishPicture";
import { sameDrawing, startOf, type Now } from "./drawingWords";
import {
  asOpened,
  cut,
  forget,
  openPhoto,
  PhotoRefusal,
  type Cropped,
} from "./photoFile";
import { useBackCloses } from "./useBackCloses";

/** What the cook wants instead, and nobody has saved yet. */
export type Choice =
  ({ kind: "photo" } & Cropped) | { kind: "drawing"; words: DishWords };
type What = "photo" | "drawing" | "removal";

const WORDS = {
  photo: {
    done: "Photo saved",
    not: "The photo was not saved.",
    maybe: "The server gave no answer, so the photo may be saved already.",
    again: "Press “Save photo” again to find out.",
  },
  drawing: {
    done: "Drawing saved",
    not: "The drawing was not saved.",
    maybe: "The server gave no answer, so the drawing may be saved already.",
    again: "Press “Save drawing” again to find out.",
  },
  removal: {
    done: "",
    not: "Nothing was removed.",
    maybe: "The server gave no answer, so the picture may be removed already.",
    again: "Press the button again to find out.",
  },
} as const;

type Props = {
  recipe: Recipe;
  open: boolean;
  onClose: () => void;
  /** The server has it. `inSheet` if the cook still had the sheet open. */
  onSaved: (picture: Picture, inSheet: boolean) => void;
  /** The recipe has another picture than the page shows, or may have one. */
  onChanged: () => void;
  /** Reads the recipe again, because it is archived now. */
  onReload: () => void;
};

/**
 * Everything that “Change picture” knows and sends. It lives as long as the recipe page and not only
 * as long as the sheet, so that a save still ends in a message after the sheet was closed.
 */
export function usePictureChange(props: Props) {
  const { recipe, open, onClose } = props;
  const { id } = recipe;
  // A reply is for the page as it is by then, not as it was at the press.
  const page = useRef(props);
  page.current = props;
  const { read, upload, write, run, busy } = usePanelRequest();
  const [now, setNow] = useState<Now | null>(null);
  /** Why `now` is not known. */
  const [unread, setUnread] = useState("");
  const [choice, setChoice] = useState<Choice | null>(null);
  const kept = useKept<{ version: number; words: DishWords } | null>(
    "recipe-picture:" + id,
    null,
  );
  /** The drawing is from before a reload. */
  const [restored, setRestored] = useState(false);
  const [changed, setChanged] = useState<What | null>(null);
  const [archivedAt, setArchivedAt] = useState<Recipe | null>(null);
  const [gone, setGone] = useState(false);
  const [problem, setProblem] = useState("");
  const [refusedFile, setRefusedFile] = useState("");
  const [openingFile, setOpeningFile] = useState(false);
  /** What is on its way, also from before the sheet was opened again. */
  const [sending, setSending] = useState<What | null>(null);
  const [unanswered, setUnanswered] = useState<What | null>(null);
  const [asking, setAsking] = useState<"close" | "back" | "remove" | null>(
    null,
  );

  /** Counts the times it was opened. A reply for an earlier one says its outcome in a message. */
  const visit = useRef(0);
  const files = useRef(0);
  const photo = useRef<Cropped["photo"] | null>(null);
  /** The crop as it was sent, so that a repeat after a lost reply has the same key and bytes. */
  const sent = useRef<{
    of: Cropped;
    bytes: ArrayBuffer;
    version: number | null;
    key: string;
  } | null>(null);

  const reads = useRef(0);
  const load = useCallback(async (): Promise<Now | null> => {
    const mine = ++reads.current;
    setUnread("");
    try {
      const summary = await read<Reply<"ScaledSummary">>(
        "/recipe-summaries/" + encodeURIComponent(id),
      );
      if (!summary || mine !== reads.current) return null;
      const found = { picture: summary.picture, drawing: summary.drawing };
      setNow(found);
      return found;
    } catch (e) {
      if (mine !== reads.current) return null;
      setNow(null);
      if (e instanceof RequestError && e.status === 404) setGone(true);
      else setUnread(errorText(e));
      return null;
    }
  }, [read, id]);

  const keepPhoto = (next: Cropped["photo"] | null) => {
    if (photo.current && photo.current !== next) forget(photo.current);
    photo.current = next;
  };
  const { latest: keptNow, change: keep } = kept;
  /** The version that the drawing of the cook began from. */
  const began = useRef(0);
  /** Reads what is saved, and brings back a drawing from before a reload. */
  const begin = useCallback(async () => {
    const found = await load();
    const before = keptNow();
    if (!found || !before) return;
    if (
      found.picture.kind === "drawing" &&
      sameDrawing(before.words, found.drawing)
    )
      return keep(() => null);
    began.current = before.version;
    setChoice({ kind: "drawing", words: before.words });
    setRestored(true);
    // Someone changed the picture since. Nothing replaces that without a press.
    if (before.version !== found.picture.version) setChanged("drawing");
  }, [load, keptNow, keep]);
  /** Starts clean. What was closed stays as it was until then, while it fades. */
  const start = useCallback(async () => {
    visit.current++;
    files.current++;
    keepPhoto(null);
    sent.current = null;
    setNow(null);
    setChoice(null);
    setRestored(false);
    setChanged(null);
    setArchivedAt(null);
    setGone(false);
    setProblem("");
    setRefusedFile("");
    setOpeningFile(false);
    setUnanswered(null);
    setAsking(null);
    await begin();
  }, [begin]);
  useLayoutEffect(() => {
    if (open) void start();
  }, [open, start]);
  useEffect(() => () => keepPhoto(null), []);

  const edited =
    choice?.kind === "photo" ||
    (!!choice && !sameDrawing(choice.words, now && startOf(now)));

  /** Gives up what was not saved. */
  function discard() {
    // One that is not on screen, because nothing could be read, is still wanted.
    if (choice) keep(() => null);
    files.current++;
    if (unanswered) page.current.onChanged();
  }
  function close() {
    discard();
    setAsking(null);
    onClose();
  }
  function leave() {
    if (asking) setAsking(null);
    else if (edited || busy || unanswered) setAsking("close");
    else close();
  }
  function goBack(sure = false) {
    if (!sure && (edited || unanswered)) return setAsking("back");
    discard();
    void start();
  }
  useBackCloses(open, leave);

  const holdsPhoto = open && choice?.kind === "photo";
  useEffect(() => {
    if (!holdsPhoto) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [holdsPhoto]);

  /** Opens a chosen file. The one before stays until this one is on screen. */
  async function chooseFile(file: File | undefined) {
    if (!file) return;
    const mine = ++files.current;
    setRefusedFile("");
    setOpeningFile(true);
    try {
      const opened = await openPhoto(file);
      if (mine !== files.current) return forget(opened);
      keepPhoto(opened);
      setProblem("");
      setChoice({ kind: "photo", ...asOpened(opened) });
    } catch (e) {
      if (mine === files.current)
        setRefusedFile(
          e instanceof PhotoRefusal
            ? e.message
            : "This photo could not be opened. Choose it again.",
        );
    } finally {
      if (mine === files.current) setOpeningFile(false);
    }
  }

  function pick(words: DishWords) {
    if (!now) return;
    // After a change by somebody else it keeps the older one, so that a reload says so again.
    if (!choice) began.current = now.picture.version;
    // A photo that still opens would take its place.
    files.current++;
    setOpeningFile(false);
    setRefusedFile("");
    setChoice({ kind: "drawing", words });
    setProblem("");
    const same = sameDrawing(words, startOf(now));
    keep(() => (same ? null : { version: began.current, words }));
  }

  /** Does one save. What came of it shows in the sheet, or in a message once that was closed. */
  const send = (what: What, request: () => Promise<Picture | null>) =>
    run(async () => {
      const mine = visit.current;
      const inSheet = () => page.current.open && mine === visit.current;
      const { done, not, maybe, again } = WORDS[what];
      setSending(what);
      // It told how the last press ended.
      setChanged(null);
      const photoWent = now?.picture.kind === "photo";
      setProblem("");
      try {
        const reply = await request();
        if (!reply) return;
        sent.current = null;
        keep(() => null);
        page.current.onSaved(reply, inSheet());
        say(done || (photoWent ? "Photo removed" : "Drawing removed"));
        if (inSheet()) {
          setUnanswered(null);
          setAsking(null);
          page.current.onClose();
        } else if (page.current.open) void start();
      } catch (e) {
        if (e instanceof RequestError && e.status === 401) throw e;
        // Nothing was sent, and it fails before anybody can close the sheet.
        if (e instanceof PhotoRefusal) return setProblem(e.message);
        const why = whyRefused(e);
        const settled = isFinal(e);
        if (settled && sent.current) sent.current.version = null;
        if (!settled && (why?.code !== "busy" || unanswered)) {
          if (inSheet()) {
            setUnanswered(what);
            setProblem(maybe + " " + again);
          } else {
            say(maybe);
            page.current.onChanged();
            if (page.current.open) void load();
          }
          return;
        }
        if (!inSheet()) {
          say(`${not} ${sentence(errorText(e))}`);
          page.current.onChanged();
          if (page.current.open) void load();
          return;
        }
        setUnanswered(null);
        setAsking(null);
        if (why?.stale) {
          setChanged(what);
          page.current.onChanged();
          await load();
        } else if (why?.code === "recipe_archived") {
          setArchivedAt(page.current.recipe);
          page.current.onReload();
        } else if ([404, 410].includes((e as RequestError).status))
          setGone(true);
        else setProblem(`${not} ${sentence(errorText(e))}`);
      }
    });

  async function save() {
    if (!now || !choice || busy) return;
    const { version } = now.picture;
    const path = pictureOf(id);
    if (choice.kind === "drawing") {
      const { dish_type, color, ingredients } = choice.words;
      const body = {
        version,
        dish_type,
        color,
        ingredients,
      } satisfies Record<keyof Body<"Drawing">, unknown>;
      return send("drawing", () => write(path + "/drawing", "PUT", body));
    }
    await send("photo", async () => {
      if (!sent.current || !sameCrop(sent.current.of, choice))
        sent.current = {
          ...{ of: choice, bytes: cut(choice) },
          ...{ version: null, key: "" },
        };
      const crop = sent.current;
      if (crop.version !== version) {
        crop.version = version;
        crop.key = crypto.randomUUID();
      }
      const headers = {
        "Content-Type": "image/jpeg",
        "X-Operation-Key": crop.key,
        "X-Picture-Version": String(version),
      };
      return upload(path + "/photo", crop.bytes, headers, undefined, "PUT");
    });
  }

  function remove(sure = false) {
    if (!now) return;
    const { kind, version } = now.picture;
    // A photo is gone for good. A press that only finds out what became of the last one asks nothing.
    if (kind === "photo" && !sure && unanswered !== "removal")
      return setAsking("remove");
    setAsking(null);
    void send("removal", () =>
      write(pictureOf(id), "DELETE", { version } satisfies Body<"Clear">),
    );
  }

  return {
    now,
    unread,
    /** Reads again what could not be read. */
    retry: () => void (choice ? load() : begin()),
    choice,
    /** Another crop of the same photo. */
    crop: (next: Cropped) => setChoice({ kind: "photo", ...next }),
    chooseFile,
    openingFile,
    refusedFile,
    pick,
    /** Something is not saved. */
    edited,
    restored,
    save,
    remove,
    busy,
    sending: busy ? sending : null,
    unanswered: !!unanswered,
    problem,
    /** The picture is another one than when this started, and what that got in the way of. */
    changed,
    archived: !!recipe.archived || archivedAt === recipe,
    gone,
    asking,
    /** Closes the sheet, or asks first. */
    leave,
    goBack,
    /** The answer to the question. */
    stay: () => setAsking(null),
    giveUp: () => (asking === "back" ? goBack(true) : close()),
  };
}
export type PictureChange = ReturnType<typeof usePictureChange>;

const sameCrop = (one: Cropped, other: Cropped) =>
  one.photo === other.photo &&
  one.turns === other.turns &&
  one.crop.left === other.crop.left &&
  one.crop.top === other.crop.top &&
  one.crop.width === other.crop.width;
