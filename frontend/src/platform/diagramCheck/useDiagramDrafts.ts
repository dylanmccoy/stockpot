import { useCallback, useEffect, useRef, useState } from "react";
import type { Recipe } from "../api";
import { useOnline, useVisible } from "../pages/useOnline";
import {
  errorText,
  isFinal,
  usePanelRequest,
  whyRefused,
} from "../usePanelRequest";
import { usePoll } from "../usePoll";
import { pathOf, type Listed, type Review, type ReviewList } from "./review";

const NO_ANSWER = "No answer came. Press again to find out.";
const CHANGED =
  "The recipe changed. This is the latest one. Press again if you still want a diagram of it.";

const holdsDiagram = (each: Listed) =>
  each.answer_ready || !!each.origin_engineering_conversion_id;
const hasActions = ({ document }: Review) =>
  !!document.engineering?.actions.length;

/**
 * The diagrams that someone or the model works on for a recipe: the one that is ready to check, and
 * making one. It asks again by itself while the model works.
 */
export function useDiagramDrafts(recipe: Recipe, onReload: () => void) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const listPath = "/recipes/" + recipe.id + "/engineering-conversions";
  const [list, setList] = useState<ReviewList | null>(null);
  const [failed, setFailed] = useState("");
  const turn = useRef(0);
  /** Reads the list. What is on screen stays until then, and the newest request wins. */
  const again = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const next = await read<ReviewList>(listPath);
      if (!next || mine !== turn.current) return;
      setList(next);
      setFailed("");
    } catch (e) {
      if (mine === turn.current) setFailed(errorText(e));
    }
  }, [read, listPath]);
  const online = useOnline();
  // Once more after the recipe changed or the connection came back.
  useEffect(() => {
    if (online) void again();
  }, [again, online, recipe.revision_id]);
  const found = list?.engineering_conversions ?? [];
  const open = found.filter((each) => each.state === "review");
  const [draft, setDraft] = useState<Review | null>(null);
  const listed = open.find(holdsDiagram) ?? null;
  /** The newest draft that holds no diagram yet. */
  const waiting = listed ? null : (open[0] ?? null);
  /** Goes up when the model is asked once more for the same draft. */
  const [asked, setAsked] = useState(0);
  const paused = [!online, !useVisible()].includes(true);
  const id = waiting?.id ?? null;
  useEffect(() => {
    setDraft((now) => (now?.id === id ? now : null));
  }, [id]);
  usePoll({
    watch: id && !paused ? `${id}:${asked}` : null,
    now: true,
    ask: () => read<Review>(pathOf(id!)),
    show: (next) => {
      setDraft(next);
      if (next.state !== "review" || next.answer_ready) {
        void again();
        return false;
      }
      return !!next.generation && !next.generation.done;
    },
    // It was closed and removed meanwhile.
    fail: (e) => {
      if (isFinal(e)) void again();
    },
  });
  const known = draft?.id === id ? draft : null;
  const current = known?.state === "review" ? known : null;
  /** The answer can be here before the list says so. */
  const ready = listed ?? (current && holdsDiagram(current) ? current : null);
  /** Opened by a press here, until the model was asked for it. */
  const opened = useRef<Review | null>(null);

  const act = (action: () => Promise<void>) =>
    run(async () => {
      try {
        await action();
      } catch (e) {
        const why = whyRefused(e);
        if (!why) throw new Error(NO_ANSWER);
        if (why.code === "recipe_changed") {
          opened.current = null;
          onReload();
          throw new Error(CHANGED);
        }
        // Someone else asked, took over or closed it. The page then says how it is now.
        if (why.stale || ["already_closed", "blocked"].includes(why.code)) {
          opened.current = null;
          await again();
          setAsked((n) => n + 1);
          return;
        }
        throw new Error(errorText(e));
      }
    });
  const close = ({ id, version }: Pick<Review, "id" | "version">) =>
    write<Review>(pathOf(id) + "/cancel", "POST", { version });
  async function ask({ id, version }: Pick<Review, "id" | "version">) {
    const next = await write<Review>(pathOf(id) + "/generate", "POST", {
      version,
    });
    if (!next) return;
    opened.current = null;
    setDraft(next);
    await again();
    setAsked((n) => n + 1);
  }

  return {
    ready,
    /** The open draft without a diagram, once it is read. */
    draft: current,
    /** There is one, but nothing is known of it yet. */
    reading: !!waiting && !current,
    local: list?.local ?? null,
    /** Why nothing is known at all. */
    failed: list && !(known && !current) ? "" : failed,
    look: () => void again(),
    busy,
    error,
    setError,
    make: () =>
      act(async () => {
        const last = current ?? opened.current;
        const empty = last && !hasActions(last) ? last : null;
        if (empty && empty.base_revision === recipe.revision_id)
          return ask(empty);
        if (empty && !(await close(empty))) return;
        const made = await write<Review>(listPath, "POST", {
          base_revision: recipe.revision_id,
          document: {
            ...recipe.document,
            engineering: { complete: false, totals: [], actions: [] },
          },
        });
        if (!made) return;
        opened.current = made;
        await ask(made);
      }),
    askAgain: () =>
      act(async () => {
        if (current) await ask(current);
      }),
    stop: () =>
      act(async () => {
        if (current && (await close(current))) await again();
      }),
  };
}
export type DiagramDrafts = ReturnType<typeof useDiagramDrafts>;
