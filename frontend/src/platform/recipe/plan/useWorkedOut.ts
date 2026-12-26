import { useCallback, useEffect, useRef, useState } from "react";
import type { Reply } from "../../api";
import { sameValue } from "../../draftMerge";
import { errorText, usePanelRequest } from "../../usePanelRequest";
import { sameScale } from "../servings";
import {
  chosen,
  readPlan,
  requestOf,
  sameFoods,
  type Plan,
  type Work,
} from "./choices";
import type { Choices } from "./useChoices";

/** After the last key. A press waits as long, which nobody notices. */
const TYPING_MS = 250;

/**
 * What the choices on screen come to for these servings, saved or not. The server works it out after
 * each change, and saves nothing. Until it has answered, `plan` is the one before, and `waiting` says
 * so. `held` is why it cannot be asked now, such as an amount that is half typed.
 */
export function useWorkedOut({
  recipeId,
  choices,
  scale,
  open,
  held,
}: {
  recipeId: string;
  choices: Choices;
  scale: string;
  /** Nobody looks at it otherwise. */
  open: boolean;
  held: boolean;
}) {
  const { read } = usePanelRequest();
  const { saved, work, revision, latest, old, settle } = choices;
  const path =
    "/recipes/" + encodeURIComponent(recipeId) + "/cooking-plan/preview";
  const [answer, setAnswer] = useState<{
    to: string;
    plan: Plan | null;
    error: string;
  } | null>(null);
  const [tries, setTries] = useState(0);
  const asSaved =
    !saved ||
    !work ||
    !!latest ||
    old ||
    (sameScale(scale, saved.scale) &&
      sameFoods(work, chosen(saved)) &&
      sameValue(work.checked, saved.checked));
  const body = asSaved ? null : requestOf(work, revision!, scale);
  const asked = body && JSON.stringify(body);
  const latestSettle = useRef(settle);
  latestSettle.current = settle;
  useEffect(() => {
    if (!asked || !open || held) return;
    let current = true;
    const wait = setTimeout(() => {
      const show = (plan: Plan | null, error = "") =>
        current &&
        setAnswer((before) => ({
          to: asked,
          plan: plan ?? before?.plan ?? null,
          error,
        }));
      read<Reply<"CookingPlan">>(path, JSON.parse(asked) as object).then(
        (reply) => reply && show(readPlan(reply)),
        (e: unknown) => {
          show(null, errorText(e));
          if (current) void latestSettle.current(e);
        },
      );
    }, TYPING_MS);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [read, path, asked, open, held, tries]);

  /** The food that stock would pick for a line, if nobody had chosen one. */
  const picked = useCallback(
    async (work: Work, requirement: string) => {
      const reply = await read<Reply<"CookingPlan">>(
        path,
        requestOf(work, revision!, scale),
      ).catch(() => null);
      return reply?.summary.lines.find(
        (line) => !line.batch_id && line.requirement_id === requirement,
      )?.food;
    },
    [read, path, revision, scale],
  );
  const mine = answer && answer.to === asked ? answer : null;
  return {
    /** Null until the first read. */
    plan: asSaved ? saved : (answer?.plan ?? saved),
    waiting: !asSaved && !mine && !held,
    error: mine?.error ?? "",
    retry: () => {
      setAnswer((before) => before && { ...before, to: "", error: "" });
      setTries((n) => n + 1);
    },
    picked,
  };
}
