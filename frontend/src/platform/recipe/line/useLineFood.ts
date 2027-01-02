import { useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  RequestError,
  type Body,
  type Line,
  type Recipe,
  type Reply,
} from "../../api";
import {
  errorText,
  isFinal,
  LateSaveContext,
  usePanelRequest,
  whyRefused,
} from "../../usePanelRequest";

export type LineFoods = Reply<"LineFoods">;
export type LineChoice = LineFoods["choices"][number];
export type Place = Pick<LineChoice, "requirement" | "choice">;
export type Picked = Place & {
  food_id: string;
  name: string;
  /** It was found by searching, so it is not in the list. */
  searched?: boolean;
};
/** What has to be looked at before a food is saved. */
export type Doubts = Pick<LineFoods, "conflict" | "unsure"> &
  Pick<LineChoice, "unread_amount">;
/** Why the chosen food is not saved. The food stays chosen. */
export type Trouble =
  | { kind: "ask"; doubts: Doubts }
  /** The recipe is newer than the save. `own` is what the cook saved in it without an answer. */
  | { kind: "changed"; own: string | null }
  | { kind: "lost" }
  | { kind: "refused"; message: string; editor: boolean };

export const samePlace = (a: Place, b: Place) =>
  a.requirement === b.requirement && a.choice === b.choice;

/** What a line has at a place. Null when nobody chose a food there. */
const foodAt = ({ interpretation }: Line, { requirement, choice }: Place) =>
  interpretation?.requirements[requirement]?.choices[choice]?.food_id ?? null;

/** Whether two revisions hold the same line, whatever the order of its fields. */
const sameLine = (a: unknown, b: unknown): boolean => {
  if (!a || !b || typeof a !== "object" || typeof b !== "object")
    return (a ?? null) === (b ?? null);
  const [one, other] = [a, b] as Array<Record<string, unknown>>;
  return Object.keys({ ...one, ...other }).every((key) =>
    sameLine(one[key], other[key]),
  );
};

const CHANGED =
  "Someone changed this ingredient in the meantime, so nothing was saved. This is how it is now.";

/**
 * The foods of one line and what a cook does with them. It outlives a new revision of the recipe,
 * so it can say what happened to a save. Mount it again for each line and each time the sheet opens.
 */
export function useLineFood({
  recipe,
  line,
  stock = 0,
  onChange,
}: {
  recipe: Recipe;
  line: Line;
  /** Another number once the household has another stock. */
  stock?: number;
  onChange: (recipe: Recipe) => void;
}) {
  const { read, write, run, busy } = usePanelRequest();
  const [found, setFound] = useState<LineFoods | null>(null);
  const [failed, setFailed] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [saved, setSaved] = useState<{
    picked: Picked;
    before: string;
    after: string;
  } | null>(null);
  const [undoError, setUndoError] = useState("");
  /** The food whose Undo got no answer. */
  const undone = useRef<Picked | null>(null);
  /** What happened to the last press, when nothing else on screen says so. */
  const [notice, setNotice] = useState("");
  /** The save that got no answer. It is sent again as it was, so that it cannot be saved twice. */
  const lost = useRef<{ picked: Picked; body: Body<"SaveFood"> } | null>(null);
  const now = useRef({ recipe, line, onChange });
  now.current = { recipe, line, onChange };
  const address = "/recipes/" + encodeURIComponent(recipe.id);
  const lineId = line.id!;

  const reloadPage = useRef(() => {});
  reloadPage.current = useContext(LateSaveContext);
  /** Puts the newest recipe on the page. If this was closed meanwhile, the page does so itself. */
  const newest = useCallback(async () => {
    const latest = await read<Recipe>(address);
    if (latest) now.current.onChange(latest);
    else reloadPage.current();
    return latest;
  }, [read, address]);
  /** What a repeated save or Undo left. It can be older than the recipe, so it is only the way out. */
  const showNewest = (reply: Recipe) =>
    newest().catch(() => now.current.onChange(reply));

  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    setFailed("");
    try {
      let answer: LineFoods | null = null;
      try {
        answer = await read<LineFoods>(
          `${address}/line-food?ingredient_id=${encodeURIComponent(lineId)}`,
        );
      } catch (e) {
        // The line can be gone from a recipe that is newer than the page.
        if (!(e instanceof RequestError && e.status === 404)) throw e;
        const { recipe: shown } = now.current;
        if ((await newest())?.revision_id === shown.revision_id) throw e;
        return;
      }
      if (!answer || mine !== turn.current) return;
      if (answer.revision_id === now.current.recipe.revision_id)
        setFound(answer);
      // Someone saved the recipe since the page read it. Its new revision asks again.
      else await newest();
    } catch (e) {
      if (mine === turn.current) setFailed(errorText(e));
    }
  }, [read, address, lineId, newest]);
  useEffect(() => {
    void load();
  }, [load, recipe.revision_id, stock]);

  /** What to do when the recipe was saved since the page read it. */
  async function compare(chosen: Picked) {
    const before = now.current.line;
    const latest = await newest();
    if (!latest) return;
    // A press that got no answer can be what changed it.
    const [mine, back] = [lost.current?.picked, undone.current];
    lost.current = undone.current = null;
    setSaved(null);
    setUndoError("");
    const line = latest.document.ingredients.find((l) => l.id === lineId);
    const has = (food: Picked) => !!line && foodAt(line, food) === food.food_id;
    const own =
      mine && has(mine)
        ? `${mine.name} was saved after all.`
        : back && line && !has(back)
          ? `${back.name} was undone after all.`
          : null;
    const same =
      !latest.archived &&
      line?.text === before.text &&
      foodAt(line, chosen) === foodAt(before, chosen) &&
      // Their own save can have changed another place in it.
      (!!own || sameLine(line, before));
    if (same) return setTrouble({ kind: "changed", own });
    setPicked(null);
    setTrouble(null);
    setNotice(
      own && has(chosen)
        ? own
        : latest.archived
          ? "Someone archived this recipe in the meantime, so nothing was saved."
          : own
            ? `${own} ${chosen.name} is not saved.`
            : CHANGED,
    );
  }

  const save = (chosen: Picked, looked: Doubts | null = null) =>
    run(async () => {
      setNotice("");
      setPicked(chosen);
      const again =
        lost.current?.picked.food_id === chosen.food_id &&
        samePlace(lost.current.picked, chosen);
      const body = again
        ? lost.current!.body
        : {
            base_revision: now.current.recipe.revision_id,
            ingredient_id: lineId,
            ...{ requirement: chosen.requirement, choice: chosen.choice },
            food_id: chosen.food_id,
            // Only what was on screen is answered.
            reviewed_line: !!looked && (looked.unsure || !!looked.conflict),
            reviewed_amount: !!looked?.unread_amount,
          };
      try {
        const reply = await write<Reply<"RevisedRecipe">>(
          address + "/line-food",
          "POST",
          body,
        );
        if (!reply) return;
        lost.current = null;
        setPicked(null);
        setTrouble(null);
        setUndoError("");
        undone.current = null;
        setSaved({
          picked: chosen,
          before: body.base_revision,
          after: reply.revision_id,
        });
        const shown = reply as unknown as Recipe;
        // The first try may have been saved long ago, so the recipe can be newer than its reply.
        if (again) await showNewest(shown);
        else now.current.onChange(shown);
      } catch (e) {
        if (e instanceof RequestError && e.status === 401) throw e;
        if (!isFinal(e)) {
          lost.current = { picked: chosen, body };
          setTrouble({ kind: "lost" });
          return;
        }
        const why = whyRefused(e)!;
        if (why.code === "recipe_changed" || why.code === "recipe_archived")
          return compare(chosen).catch(() =>
            setTrouble({
              kind: "refused",
              message: `The recipe is newer than this page, so ${chosen.name} is not saved. The newest version could not be loaded.`,
              editor: false,
            }),
          );
        // It was not saved, so the next press is a new save with its own answers.
        if (again) lost.current = null;
        const { conflict = null, unsure = false, unread_amount = null } = why;
        setTrouble(
          why.code === "review_required"
            ? { kind: "ask", doubts: { conflict, unsure, unread_amount } }
            : {
                kind: "refused",
                message: why.message,
                editor: why.code === "diagram_does_not_fit",
              },
        );
      }
    });

  /** Saves a food at once, or asks first about what the server said of the line. */
  function pick(chosen: Picked) {
    if (busy) return;
    const choice = found?.choices.find((each) => samePlace(each, chosen));
    const doubts = {
      conflict: found?.conflict ?? null,
      unsure: !!found?.unsure,
      unread_amount: choice?.unread_amount ?? null,
    };
    if (!doubts.conflict && !doubts.unsure && !doubts.unread_amount)
      return void save(chosen);
    setNotice("");
    setPicked(chosen);
    setTrouble({ kind: "ask", doubts });
  }

  const undo = () =>
    run(async () => {
      if (!saved) return;
      setUndoError("");
      try {
        const reply = await write<Reply<"RevisedRecipe">>(
          address + "/restore",
          "POST",
          {
            base_revision: saved.after,
            revision_id: saved.before,
          },
        );
        if (!reply) return;
        const shown = reply as unknown as Recipe;
        setSaved(null);
        const again = undone.current;
        // Someone can have changed the line since the first try.
        setNotice(again ? "Undone." : "Undone. The line is as it was before.");
        undone.current = null;
        if (again) await showNewest(shown);
        else now.current.onChange(shown);
      } catch (e) {
        if (e instanceof RequestError && e.status === 401) throw e;
        if (!isFinal(e)) {
          undone.current = saved.picked;
          return setUndoError(
            "No answer came, so it may be undone already. Try Undo again to be sure.",
          );
        }
        if (whyRefused(e)?.code !== "recipe_changed")
          return setUndoError(errorText(e));
        setSaved(null);
        const shown = await newest().then(
          () => true,
          () => false,
        );
        setNotice(
          "The recipe has changed since, so Undo changed nothing. " +
            (shown
              ? "This is how it is now."
              : "The newest version could not be loaded."),
        );
      }
    });

  return {
    /** What the server says of this revision. Null until it is in. */
    found: found?.revision_id === recipe.revision_id ? found : null,
    /** Why it could not be read. */
    failed,
    load,
    newest,
    busy,
    picked,
    trouble,
    saved,
    undoError,
    notice,
    pick,
    /** Saves the chosen food, with a yes to what was asked. */
    confirm: () =>
      picked &&
      void save(picked, trouble?.kind === "ask" ? trouble.doubts : null),
    cancel: () => {
      setPicked(null);
      setTrouble(null);
      // It may be saved, so the page shows what the recipe is now.
      if (lost.current) void newest().catch(() => null);
    },
    undo: () => void undo(),
    /** Another save in this sheet. There is no way back past it here. */
    say: (words: string) => {
      setSaved(null);
      setUndoError("");
      setNotice(words);
    },
  };
}
export type LineFoodState = ReturnType<typeof useLineFood>;
