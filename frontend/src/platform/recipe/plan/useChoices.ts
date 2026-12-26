import { useCallback, useEffect, useRef, useState } from "react";
import type { Recipe, Reply } from "../../api";
import { useKept } from "../../recipes/useKept";
import { isFinal, usePanelRequest, whyRefused } from "../../usePanelRequest";
import { sameScale } from "../servings";
import { useRecoverableDraft } from "../../useRecoverableDraft";
import {
  asWritten,
  carryOver,
  chosen,
  isOld,
  readPlan,
  rebase,
  requestOf,
  revisionOf,
  sameChoices,
  sameFoods,
  type Plan,
  type Work,
} from "./choices";

/** Choices for an earlier recipe that move to the recipe as it is now. */
type Moving = { from: Plan; work: Work };

const OTHERS =
  "Another device has saved choices meanwhile, so nothing was removed. They are shown here now.";

/**
 * What this person chose for a recipe: the saved cooking plan, and what they changed since in this
 * tab. The page and Cook follow `saved` only.
 *
 * - `saved` is null until the plan has been read. `failed` says that this did not work.
 * - `work` holds the choices with every unsaved change. It is null until the plan has been read.
 * - `latest` is the plan of another device, saved after these changes were made. Nothing can be
 *   saved until `keepMine` or `takeTheirs`.
 */
export function useChoices(recipe: Recipe, onReload: () => void) {
  const { read, write } = usePanelRequest();
  const url = "/recipes/" + encodeURIComponent(recipe.id) + "/cooking-plan";
  const [state, setState] = useState<{ of: string; plan: Plan | null } | null>(
    null,
  );
  /** What no longer fitted the recipe as it is now. */
  const [lost, setLost] = useState<string[]>([]);
  const moving = useKept<Moving | null>("choices to move:" + recipe.id, null);
  const latestReload = useRef(onReload);
  latestReload.current = onReload;
  const revision = recipe.id + ":" + recipe.revision_id;
  /** The revision on the page, also for a load or save that began before it came. */
  const onPage = useRef(revision);
  onPage.current = revision;
  const turn = useRef(0);
  /** Shows a plan that was read while the page was `of`. */
  const take = (plan: Plan, of: string) => {
    setState({ of, plan });
    // Choices for a newer recipe than this page shows would otherwise be on no page.
    if (
      plan.version &&
      !isOld(plan) &&
      recipe.id + ":" + plan.revision_id !== of
    )
      latestReload.current();
    return plan;
  };
  const draft = useRecoverableDraft<Plan, Work>({
    scope: () => "plan:" + recipe.id,
    revision: revisionOf,
    value: chosen,
    prepare: (work) => work,
    reread: async () => {
      const mine = ++turn.current;
      const of = onPage.current;
      const reply = await read<Reply<"CookingPlan">>(url);
      if (!reply || mine !== turn.current) return null;
      return take(readPlan(reply), of);
    },
    shows: (saved, sent) => sameChoices(sent, chosen(saved)),
    // A save adds nothing to name. Choices left alone since take the server's form.
    adopt: (work, sent, saved) => rebase(work, saved, [sent]).work,
    merge: (work, latest, _, bases) =>
      rebase(work, chosen(latest), bases, latest).work,
    kept: ({ selections, checked, choices }) => ({
      ...{ selections, checked, choices },
    }),
    send: async ({ id, revision, value }) => {
      const body = { operation_id: id, ...requestOf(value, revision) };
      const reply = await write<Reply<"SavedCookingPlan">>(url, "PUT", body);
      if (!reply || reply.summary) return reply && readPlan(reply);
      // It is saved, and only what it lacks is not known. If that fails again, the section says so.
      const again = await read<Reply<"CookingPlan">>(url).catch(() => null);
      return readPlan(again?.version === reply.version ? again : reply);
    },
  });
  const latestDraft = useRef(draft);
  latestDraft.current = draft;

  /** The save that is on its way. It never fails here. */
  const saving = useRef<Promise<unknown> | null>(null);
  const send = () => {
    const sent = draft.save();
    const over = sent.then(
      () => undefined,
      () => undefined,
    );
    // One that follows at once has its own.
    const mine: Promise<unknown> = over.then(() => {
      if (saving.current === mine) saving.current = null;
    });
    saving.current = mine;
    return sent;
  };

  /** Shows what a read found. The changes in this tab stay, and move onto it. */
  const arrived = (plan: Plan, of: string) => {
    const now = latestDraft.current;
    const move = moving.latest();
    if (move && revisionOf(move.from) !== revisionOf(plan)) {
      // Another device can have saved choices since. Then somebody has to choose between the two.
      const onto = plan.version ? asWritten(plan) : plan;
      const { work, lost } = carryOver(move.work, move.from, onto);
      now.discard();
      void now.open(onto, work)?.catch(() => undefined);
      if (onto !== plan) now.review(plan);
      setLost(lost);
      moving.change(() => null);
    } else {
      // The old choices are still saved, so they need no move.
      if (move) moving.change(() => null);
      if (now.record && !now.stored) {
        if (now.revision !== revisionOf(plan)) now.review(plan);
      } else if (!now.record || now.revision !== revisionOf(plan))
        // What this tab kept is moved, or dropped if the plan says the same by now.
        void now
          .open(plan)
          // Only this tab's own save came between, so there is nothing to choose.
          ?.then((own) => own && latestDraft.current.keep())
          .catch(() => undefined);
    }
    return take(plan, of);
  };

  /**
   * Reads the saved plan. A save comes first, also one that goes out during the read. It can read the
   * plan too, only the last read counts, and its result would look like one of another device.
   */
  const load = useCallback(async (): Promise<Plan | null> => {
    for (;;) {
      while (saving.current) await saving.current;
      const mine = ++turn.current;
      const of = onPage.current;
      const reply = await read<Reply<"CookingPlan">>(url).catch(
        (e: unknown) => {
          if (mine === turn.current)
            setState((now) =>
              now?.of === of && now.plan ? now : { of, plan: null },
            );
          throw e;
        },
      );
      if (reply && saving.current) continue;
      if (!reply || mine !== turn.current) return null;
      return arrived(readPlan(reply), of);
    }
  }, [read, url, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

  const known = state?.of === revision ? state : null;
  const saved = known?.plan ?? null;
  const { value: work, latest, record } = draft;
  /** Reads again after a refusal that says the page is out of date. */
  async function settle(e: unknown) {
    const why = whyRefused(e);
    if (why?.code === "recipe_changed") latestReload.current();
    if (why?.stale) await load().catch(() => undefined);
  }
  async function save(scale: string): Promise<boolean> {
    // A save without an answer is sent again as it was, with the servings of then.
    const again = latestDraft.current.unconfirmed;
    if (!again) draft.change((now) => ({ ...now, scale }));
    try {
      let outcome = await send();
      if (outcome?.edited) draft.keep();
      if (
        again &&
        outcome &&
        (outcome.edited || !sameScale(outcome.saved.scale, scale))
      ) {
        // A save without an answer came first. What was changed before this press goes on top.
        draft.change((now) => ({ ...now, scale }));
        outcome = await send();
        if (outcome?.edited) draft.keep();
      }
      if (!outcome) return false;
      setLost([]);
      if (onPage.current === revision) {
        turn.current++;
        setState({ of: revision, plan: outcome.saved });
      } else await load().catch(() => undefined);
      // What was changed since the press is not saved.
      return !outcome.edited;
    } catch (e) {
      await settle(e);
      throw e;
    }
  }
  /** What is saved now, to remove it. A save without an answer may have arrived. */
  async function toRemove(): Promise<Plan> {
    if (!latestDraft.current.unconfirmed || latest) return saved!;
    try {
      const outcome = await send();
      if (outcome) return outcome.saved;
      // Choices of another device were never on this page, so nobody meant to remove them.
      const now = await load();
      if (now?.version) throw new Error(OTHERS);
      return now ?? saved!;
    } catch (e) {
      if (!isFinal(e)) throw e;
      return saved!;
    }
  }
  /** Removes the saved plan. The choices in `work` stay, for the recipe as it is now. */
  async function remove(work: Work | null) {
    const from = work ? saved! : await toRemove();
    if (!from.version) {
      // The same goes for these.
      const now = await load();
      if (now?.version) throw new Error(OTHERS);
    }
    if (work) moving.change(() => ({ from, work }));
    try {
      if (from.version) await write(url, "DELETE", { version: from.version });
    } catch (e) {
      if (!isFinal(e)) throw e;
      const now = await load().catch(() => null);
      // An earlier try had removed it, so what was asked for is done.
      if (now && revisionOf(now) !== revisionOf(from) && (work || !now.version))
        return;
      throw e;
    }
    if (!work) draft.start(from);
    await load();
  }
  const base = record && (latest ?? saved ?? record);
  return {
    saved,
    /** The first read of the plan has no answer yet. */
    loading: !known,
    /** It could not be read. Cook still uses what is saved. */
    failed: !!known && !saved,
    work,
    latest,
    /** Foods or amounts were changed since the last save, so Cook does not use them yet. */
    unsaved: !!work && !!base && !sameFoods(work, chosen(base)),
    /** The same, or a tick. */
    changed: !!work && !!base && !sameChoices(work, chosen(base)),
    /** A save got no answer, so nobody knows whether it arrived. */
    unanswered: draft.unconfirmed,
    /** This tab could not keep the newest changes for a reload. */
    stored: draft.stored,
    /** What the changes were made on, for a request about them. */
    revision: draft.revision,
    bases: draft.bases,
    settle,
    lost,
    change: (patch: Partial<Work>) =>
      draft.change((now) => ({ ...now, ...patch })),
    save,
    load,
    keepMine: () => void draft.keep(),
    takeTheirs: () => {
      if (latest) draft.start(latest);
    },
    /** Goes back to the recipe as written. */
    clear: () => remove(null),
    /** Moves the choices for an earlier recipe to the one as it is now. They are not saved yet. */
    moveToNow: () => remove(work ?? chosen(saved!)),
    old: !!saved && isOld(saved),
  };
}
export type Choices = ReturnType<typeof useChoices>;
