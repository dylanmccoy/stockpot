import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Reply } from "../api";
import { sameValue } from "../draftMerge";
import { useOnline, useVisible } from "../pages/useOnline";
import { useVisit } from "../pages/visit";
import { drawInPlace, pressOver } from "../steadyPage";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "../usePanelRequest";
import { NoAnswerError, usePoll } from "../usePoll";
import { without, type Paste } from "./pastes";
import { useKept } from "./useKept";
import { linkWords, sentence, type ImportLink } from "./words";

export type OpenImport = Reply<"ListedImport">;
type Found = {
  links: ImportLink[] | null;
  linksProblem: string;
  open: OpenImport[] | null;
  openProblem: string;
};

/** The new list, with each entry that says the same as before being the same object. */
export function keepEqual<T extends object>(
  before: T[] | null,
  after: T[],
  id: (item: T) => string,
) {
  if (!before) return after;
  const known = new Map(before.map((item) => [id(item), item]));
  const kept = after.map((item) => {
    const old = known.get(id(item));
    return old && sameValue(old, item) ? old : item;
  });
  return kept.length === before.length &&
    kept.every((item, i) => item === before[i])
    ? before
    : kept;
}

const linkId = (link: ImportLink) => link.link_id;
const NO_PASTES: Paste[] = [];
const unfinished = (link: ImportLink) =>
  !link.done || (link.stage === "ready_to_check" && link.doubt_count === null);

/**
 * The pasted links of the household and its other imports that wait for a check.
 *
 * - `paste` keeps each link in this tab until the server has answered, and sends them in order.
 * - The links are read again while one is under way. A reply from before a change of our own is
 *   older than what is on screen, so it is dropped.
 */
export function useImports({
  at,
  room,
  onRecipes,
}: {
  /** The visit of the page. Each one looks again. */
  at: string;
  /** Stands above the cards. See `drawInPlace`. */
  room: RefObject<HTMLElement | null>;
  /** A saved link is gone, and its recipe perhaps too. */
  onRecipes: () => void;
}) {
  const { read, write } = usePanelRequest();
  const { looks, update: updateVisit } = useVisit();
  const online = useOnline();
  const visible = useVisible();
  const {
    shown: pastes,
    latest,
    keep,
    change,
    refresh,
  } = useKept("pasted-links", NO_PASTES);
  const [found, setFound] = useState<Found>({
    links: null,
    linksProblem: "",
    open: null,
    openProblem: "",
  });
  /** What happened to a link, for a screen reader. */
  const [said, setSaid] = useState("");
  /** The last read got no answer. */
  const [lost, setLost] = useState(false);
  const shown = useRef(found);
  const changes = useRef(0);
  const turn = useRef(0);
  const recipesChanged = useRef(onRecipes);
  recipesChanged.current = onRecipes;

  const show = useCallback(
    (change: Partial<Found>) => {
      const before = shown.current;
      const after = { ...before, ...change };
      if (change.links)
        after.links = keepEqual(before.links, change.links, linkId);
      if (change.open)
        after.open = keepEqual(before.open, change.open, (item) => item.id);
      // Only the links are read again, so they also say which import waits no more.
      const closed = new Set(
        after.links?.flatMap((link) =>
          link.stage === "saved" ? [link.import_id] : [],
        ),
      );
      if (after.open?.some(({ id }) => closed.has(id)))
        after.open = after.open.filter(({ id }) => !closed.has(id));
      if (sameValue(before, after)) return;
      shown.current = after;
      drawInPlace(() => setFound(after), room.current);
      if (!before.links || !after.links || before.links === after.links) return;
      const old = new Map(before.links.map((link) => [linkId(link), link]));
      const moved = after.links.filter(
        (link) => old.get(linkId(link))?.stage !== link.stage,
      );
      if (moved.length)
        setSaid(
          moved
            .flatMap((link) => linkWords(link).filter(Boolean).map(sentence))
            .join(" "),
        );
      const now = new Set(after.links.map(linkId));
      if (
        before.links.some(
          (link) => link.stage === "saved" && !now.has(linkId(link)),
        )
      )
        recipesChanged.current();
    },
    [room],
  );

  const look = useCallback(
    async (signal?: AbortSignal) => {
      const mine = ++turn.current;
      let unheard = false;
      async function ask<T>(path: string) {
        try {
          const reply = await read<T>(path, undefined, signal);
          return reply && { reply, problem: "" };
        } catch (e) {
          // “Connection interrupted” says so and asks again. A box above the cards would push them down.
          if (!(e instanceof TypeError || e instanceof NoAnswerError))
            return { reply: null, problem: errorText(e) };
          unheard = true;
          updateVisit({ cutOff: true });
          return { reply: null, problem: "" };
        }
      }
      for (;;) {
        const since = changes.current;
        // First the imports: one that is made in between then has its link in the second reply.
        const open = await ask<Reply<"ImportList">>("/imports");
        const links = open && (await ask<Reply<"LinkList">>("/imports/links"));
        if (!links || mine !== turn.current) return;
        if (since !== changes.current) continue;
        setLost(unheard);
        show({
          ...(links.reply && { links: links.reply.links }),
          linksProblem: links.problem,
          // Beside older links it could show an import twice.
          ...(open.reply &&
            (links.reply || !shown.current.links) && {
              open: open.reply.imports,
            }),
          openProblem: open.problem,
        });
        if (open.reply && links.reply) updateVisit({ cutOff: false });
        return;
      }
    },
    [read, show, updateVisit],
  );

  /** Puts in what the server said about one link, or takes the link out. */
  const put = useCallback(
    (id: string, link: ImportLink | null) => {
      changes.current++;
      const links = shown.current.links ?? [];
      const known = links.some((each) => each.link_id === id);
      show({
        links: !link
          ? links.filter((each) => each.link_id !== id)
          : known
            ? links.map((each) => (each.link_id === id ? link : each))
            : [link, ...links],
      });
    },
    [show],
  );

  const showPastes = useCallback(
    () => drawInPlace(refresh, room.current),
    [refresh, room],
  );
  const drop = useCallback((id: string) => change(without(id)), [change]);
  const sending = useRef(false);
  /** The connection came back while a request from before that was still on its way. */
  const missed = useRef(false);
  const send = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    missed.current = false;
    try {
      for (;;) {
        const next = latest().find((paste) => paste.state === "sending");
        if (!next) return;
        try {
          const link = await write<ImportLink>(
            "/imports/links",
            "POST",
            { operation_id: next.id, url: next.url },
            () => keep(without(next.id)),
          );
          if (link) {
            put(link.link_id, link);
            showPastes();
          }
          // The page was left and nobody knows the answer. The next visit sends it again.
          else if (latest().some((paste) => paste.id === next.id)) return;
        } catch (e) {
          if (!isFinal(e)) {
            if (missed.current) {
              missed.current = false;
              continue;
            }
            // The others wait too, because they would start in another order.
            keep((all) =>
              all.map((paste) =>
                paste.state === "sending"
                  ? { ...paste, state: "unanswered" }
                  : paste,
              ),
            );
            return;
          }
          const state =
            whyRefused(e)?.code === "not_found" ? "gone" : "refused";
          const reason = errorText(e);
          keep((all) =>
            all.map((paste) =>
              paste.id === next.id ? { ...paste, state, reason } : paste,
            ),
          );
          showPastes();
        }
      }
    } finally {
      sending.current = false;
      showPastes();
    }
  }, [write, latest, keep, put, showPastes]);

  const paste = useCallback(
    (urls: string[]) => {
      change((all) => [
        ...all,
        ...urls.map((url) => ({
          id: crypto.randomUUID(),
          url,
          state: "sending" as const,
        })),
      ]);
      void send();
    },
    [change, send],
  );
  /** Sends again what got no answer, or only the one link. */
  const resend = useCallback(
    async (id?: string) => {
      if (
        !latest().some(({ state }) => ["sending", "unanswered"].includes(state))
      )
        return;
      missed.current = true;
      if (pressOver()) await pressOver();
      keep((all) =>
        all.map((each) =>
          each.state === "unanswered" && (!id || each.id === id)
            ? { ...each, state: "sending" }
            : each,
        ),
      );
      // Not from within an effect, where nothing can be drawn at once.
      await Promise.resolve();
      showPastes();
      void send();
    },
    [latest, keep, showPastes, send],
  );

  // On arrival, on "Retry connection", and once the page is seen or connected again.
  const arrived = useRef("");
  useEffect(() => {
    const visit = at + " " + looks;
    if (arrived.current === visit && !(online && visible)) return;
    arrived.current = visit;
    void resend();
    void look();
  }, [at, looks, online, visible, look, resend]);

  // Another read of the page takes the notice away again, and nothing else asks for these.
  usePoll({
    watch: online && visible && lost ? "lost" : null,
    ask: look,
    show: () => undefined,
    fail: () => updateVisit({ cutOff: true }),
  });
  const { links } = found;
  usePoll({
    watch: online && visible && links?.some(unfinished) ? "links" : null,
    ask: async (signal) => {
      const since = changes.current;
      const reply = await read<Reply<"LinkList">>(
        "/imports/links",
        undefined,
        signal,
      );
      return reply && since === changes.current ? reply.links : null;
    },
    show: (next) => {
      const now = new Set(next.map((link) => link.import_id));
      // Its link is a day old, so only the list of imports still has it.
      const left = shown.current.links?.some(
        (link) => link.stage === "ready_to_check" && !now.has(link.import_id),
      );
      if (left) void look();
      else show({ links: next, linksProblem: "" });
    },
  });

  const older = useMemo(() => {
    const linked = new Set(links?.map((link) => link.import_id));
    return (found.open ?? []).filter(
      ({ id, state, refresh_of }) =>
        state === "review" && !refresh_of && !linked.has(id),
    );
  }, [found.open, links]);

  return {
    ...found,
    older,
    pastes,
    said,
    look,
    put,
    paste,
    resend,
    drop,
    keep,
    showPastes,
  };
}
