/**
 * One reader's diagram layout for the open recipe: the stored override, the
 * unsaved arrangement, and the writes that move one into the other.
 */
import { useEffect, useRef, useState } from "react";
import { request, RequestError, type Recipe } from "./api";
import {
  automaticRows,
  fitLayout,
  rowName,
  setStageWidth,
  stageWidths,
  type Dropped,
  type Move,
  type SavedLayout,
} from "./placements";

export type StoredLayout = SavedLayout & {
  recipe_id: string;
  version: number;
  source_revision: string | null;
  labels: Record<string, string>;
};
type Write = {
  operation_id: string;
  body: Record<string, unknown>;
  layout: SavedLayout;
};

export const layoutPath = (recipeId: string) =>
  "/preferences/diagram-layout?recipe_id=" + encodeURIComponent(recipeId);
const token = () => sessionStorage.getItem("platform-token");
const NONE: SavedLayout = { rows: [], widths: {} };

const sameLayout = (a: SavedLayout, b: SavedLayout, automatic: string[]) =>
  // No saved order and the automatic order written out look the same.
  JSON.stringify(a.rows.length ? a.rows : automatic) ===
    JSON.stringify(b.rows.length ? b.rows : automatic) &&
  Object.keys(a.widths).length === Object.keys(b.widths).length &&
  Object.entries(a.widths).every(([id, width]) => b.widths[id] === width);

export function useDiagramLayout(recipe: Recipe, onUnauthorized: () => void) {
  const document = recipe.document;
  const complete = !!document.engineering?.complete;
  const [loaded, setStored] = useState<StoredLayout | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [arrangement, setArrangement] = useState<SavedLayout | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [refusal, setRefusal] = useState("");
  const [conflict, setConflict] = useState<"layout" | "recipe" | null>(null);
  const [pending, setPending] = useState<Write | null>(null);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const revision = useRef(recipe.revision_id);
  revision.current = recipe.revision_id;
  // Counts the reader's changes, so a save knows whether more arrived behind it.
  const edits = useRef(0);
  // Bumped for another recipe; replies for an earlier one are dropped.
  const generation = useRef(0);
  const guard = () => {
    const mine = generation.current;
    const session = token();
    return () => mine === generation.current && session === token();
  };

  function load() {
    const live = guard();
    setLoadFailed(false);
    /** Resolves true once the newest stored layout is on screen. */
    return request<StoredLayout>(layoutPath(recipe.id)).then(
      (next) => {
        if (live()) setStored(next);
        return live();
      },
      (e: unknown) => {
        if (!live()) return false;
        if (e instanceof RequestError && e.status === 401)
          unauthorized.current();
        else setLoadFailed(true);
        return false;
      },
    );
  }

  useEffect(() => {
    generation.current++;
    setStored(null);
    setLoadFailed(false);
    setArrangement(null);
    setBusy(false);
    setMessage("");
    setRefusal("");
    setConflict(null);
    setPending(null);
  }, [recipe.id]);

  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );

  useEffect(() => {
    if (complete) void load();
    // load reads only the recipe id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.id, complete]);

  useEffect(() => {
    setRefusal("");
    setConflict((old) => (old === "recipe" ? null : old));
  }, [recipe.revision_id]);

  const stored = loaded?.recipe_id === recipe.id ? loaded : null;
  const fit = (layout: SavedLayout) =>
    complete
      ? fitLayout(document, layout)
      : { ...NONE, dropped: [] as Dropped[] };
  const savedFit = fit(stored ?? NONE);
  const fitted = stored && arrangement ? fit(arrangement) : savedFit;
  const unsaved =
    !!stored &&
    !!arrangement &&
    !sameLayout(fitted, savedFit, automaticRows(document));
  const dropped = [
    ...savedFit.dropped,
    ...fitted.dropped.filter(
      (d) => !savedFit.dropped.some((known) => known.id === d.id),
    ),
  ].map((d) => ({
    ...d,
    name: stored?.labels[d.id] ?? rowName(document, d.id),
  }));

  /** A change or discard makes any unsent retry out of date. */
  function change(next: SavedLayout | null) {
    edits.current++;
    setArrangement(next);
    setRefusal("");
    setMessage("");
    setPending(null);
  }

  function move(result: Move) {
    if ("refusal" in result) {
      setRefusal(result.refusal);
      setMessage("");
    } else change({ rows: result.rows, widths: fitted.widths });
  }

  async function send(write: Write) {
    const live = guard();
    const sentEdits = edits.current;
    const sentRevision = write.body.revision_id;
    setBusy(true);
    setMessage("");
    setRefusal("");
    setConflict(null);
    setPending(null);
    try {
      const next = await request<StoredLayout>(
        "/preferences/diagram-layout",
        "PUT",
        { ...write.body, operation_id: write.operation_id },
      );
      if (!live()) return;
      setStored(next);
      // A change made while saving stays unsaved.
      if (edits.current === sentEdits) setArrangement(null);
      setMessage("Layout saved.");
    } catch (e) {
      if (!live()) return;
      if (e instanceof RequestError && e.status === 401) unauthorized.current();
      else if (e instanceof RequestError && e.status === 409) {
        // Whatever the reader had arranged outranks what was sent, even a reset.
        setArrangement((now) => now ?? write.layout);
        const detail = e.detail as { message?: string } | undefined;
        if (detail?.message === "Recipe changed") {
          if (sentRevision === revision.current) setConflict("recipe");
          else
            setMessage(
              "Save failed. The recipe changed. Save again to apply your layout.",
            );
        } else {
          setConflict("layout");
          await load();
        }
      } else if (e instanceof RequestError && e.status < 500) {
        setMessage("Save failed. " + e.message);
      } else if (edits.current !== sentEdits) {
        setMessage("Save failed. Save again to apply your layout.");
      } else {
        setPending(write);
        setMessage("Save failed. Retry sends the same change.");
      }
    } finally {
      if (live()) setBusy(false);
    }
  }

  function write(layout: SavedLayout) {
    if (!stored) return;
    void send({
      operation_id: crypto.randomUUID(),
      body: {
        recipe_id: recipe.id,
        version: stored.version,
        revision_id: recipe.revision_id,
        rows: layout.rows,
        widths: layout.widths,
      },
      layout,
    });
  }

  return {
    status: stored ? "ready" : loadFailed ? "failed" : "loading",
    /** The row order on screen; empty for the automatic order. */
    rows: fitted.rows,
    widths: fitted.widths,
    stageWidths: complete ? stageWidths(document, fitted.widths) : [],
    dropped,
    unsaved,
    /** Whether the stored layout holds anything to reset. */
    custom:
      !!stored &&
      (stored.rows.length > 0 || Object.keys(stored.widths).length > 0),
    busy,
    message,
    refusal,
    conflict,
    canRetry: !!pending,
    move,
    refuse: setRefusal,
    setWidth(stage: number, value: number | null) {
      change({
        rows: fitted.rows,
        widths: setStageWidth(document, fitted.widths, stage, value),
      });
    },
    save: () => write({ rows: fitted.rows, widths: fitted.widths }),
    reset: () => write(NONE),
    retry: () => {
      if (pending) void send(pending);
    },
    discard() {
      change(null);
      setConflict(null);
    },
    /** After a conflict, drop the arrangement only once the newer layout is here. */
    async loadSaved() {
      const live = guard();
      if (await load()) {
        change(null);
        setConflict(null);
      } else if (live())
        setMessage(
          "Your saved layout could not load. Your arrangement is kept. Try again.",
        );
    },
    reload: () => void load(),
  };
}

export type DiagramLayoutState = ReturnType<typeof useDiagramLayout>;
