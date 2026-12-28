import { useRef, useState } from "react";
import { sameValue } from "./draftMerge";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { tabToken } from "./signIn";
import { isFinal } from "./usePanelRequest";

/** A save the server has not confirmed. Every retry sends exactly this. */
export type PendingSave<Value> = {
  /** The idempotency key. */
  id: string;
  /** The revision the edits were made against. */
  revision: string;
  value: Value;
};

/** What a screen knows about its own kind of draft. The module does the rest. */
export type DraftKind<Saved, Value> = {
  /** Names the record in tab storage. One record has one draft. */
  scope: (saved: Saved) => string;
  revision: (saved: Saved) => string;
  /** The editable part of the record. */
  value: (saved: Saved) => Value;
  /**
   * The draft as it will be sent, for edits made against `revision`. Gives each new part a
   * `temp:` name, once.
   */
  prepare: (value: Value, revision: string) => Value;
  /** The draft with the names the server gave to what `sent` added. */
  adopt: (draft: Value, sent: Value, saved: Value) => Value;
  /**
   * The draft moved onto `latest`. `base` is what the edits started from. With `reread` they can have
   * started from any of `bases`: also from what was saved before a save without an answer, and from
   * what that one sent.
   */
  merge: (draft: Value, latest: Saved, base: Value, bases: Value[]) => Value;
  /**
   * Sends the save. Null when the reply is no longer this screen's to report. A retry may
   * come with a newer `saved`, so take only the record's identity from it. Anything else
   * the request needs belongs in the value.
   */
  send: (save: PendingSave<Value>, saved: Saved) => Promise<Saved | null>;
  /**
   * Whether the record says what `sent` asked for. A repeated save without an answer then counts as
   * made, so nobody has to choose between it and the record.
   */
  shows?: (saved: Saved, sent: Value) => boolean;
  /**
   * Reads the record once more, after a repeated save was answered. That can be its first answer, and
   * another device can have saved since. Then the record goes to `latest`. Null when it is no longer
   * this screen's to report.
   *
   * With this, what a save without an answer changed stays an edit until somebody chose, so the
   * screen can name what is different of it. Without this, that save is the only base.
   */
  reread?: () => Promise<Saved | null>;
  /** What a save keeps of the value. The rest is about the screen. Without it all is kept. */
  kept?: (value: Value) => unknown;
  /**
   * The value is kept or replaced as a whole. So beside a newer version it is something to choose
   * even if it was saved before, and this tab keeps it.
   */
  whole?: boolean;
  /**
   * The screen completes each value before it is sent. So when a repeated save is refused, `save`
   * rethrows that and does not send the later edits by itself.
   */
  completes?: boolean;
};

/** What tab storage holds. */
type Kept<Value> = {
  value: Value;
  base: Value;
  pending: PendingSave<Value> | null;
  /** What was saved before each save that was confirmed late. Only with `reread`. */
  earlier?: Value[];
};
type Draft<Saved, Value> = Kept<Value> & {
  /** One per opened draft, so a late reply cannot change the one opened since. */
  opened: symbol;
  owner: string | null;
  scope: string;
  revision: string;
  record: Saved;
  latest: { record: Saved } | null;
  confirming: boolean;
  stored: boolean;
};

/** Everything that the edits of a draft can have started from. */
const basesOf = <Value>(
  { base, earlier = [], pending }: Kept<Value>,
  all: boolean,
): Value[] =>
  all ? [base, ...earlier, ...(pending ? [pending.value] : [])] : [base];

/** The save in this tab's copy of a draft whose outcome is not known yet. */
export function keptSave(scope: string, revision: string) {
  const kept = readPrivateDraft<Partial<Kept<unknown>>>(
    scope,
    revision,
    tabToken(),
  );
  return (kept?.revision === revision && kept.value.pending) || null;
}

/**
 * The save `id` was confirmed after its screen closed. Its copy goes, unless it was edited since.
 * Only a draft without a record needs this. Any other sees its record move.
 */
export function dropConfirmed(scope: string, revision: string, id: string) {
  const kept = readPrivateDraft<Kept<unknown>>(scope, revision, tabToken());
  const { value, pending } = kept?.value ?? {};
  if (kept?.revision === revision && pending?.id === id)
    if (sameValue(value, pending.value)) removePrivateDraft(scope, revision);
}

/**
 * One draft, from the first edit to the confirmed save.
 *
 * - `open` restores this tab's copy of the draft. Without one it starts from `saved`, or
 *   from `proposed` edits to it. It returns a promise when an unconfirmed save must be
 *   sent again first. Until that settles there is no draft, and `settling` holds what it
 *   will read. It resolves to whether
 *   `latest` is only that save, so nobody else changed anything. It rejects only when the
 *   save is still unconfirmed. A copy that already reads as a newer `saved` does is
 *   dropped, since there is nothing to choose.
 * - `start` drops the open draft and edits `saved` as it stands.
 * - `save` sends the draft. After a lost reply it first repeats that save unchanged. If
 *   that is refused it was never made, so any later edits are sent instead, unless the
 *   screen `completes` them.
 *   `edited` means the draft holds changes made after the confirmed save was sent. They
 *   need a review before they can be saved. Null means there is nothing to report, or that
 *   `latest` waits for a choice first.
 * - `unsent` says that the record shows no trace of the unconfirmed save, so the next one sends
 *   the draft as it reads now.
 * - `review` offers a newer record. Nothing new can be saved until `keep` moves the draft onto it
 *   or `start` takes it. Both give up on a save that is still unconfirmed. While one is, `latest`
 *   stays null and `save` settles that save first.
 * - `spent` says another request has used the draft as it read then. This tab's copy goes,
 *   unless a later edit changed it, on this screen or on one opened since.
 * - `aside` gives what brings the draft back after `start` took another version, with both to choose from.
 * - `touched` tells whether the draft holds an edit that a save would keep.
 * - `discard` drops the draft and this tab's copy. `close` only leaves it.
 *
 * What a refusal means is the screen's business: `save` rethrows it.
 */
export function useRecoverableDraft<Saved, Value>(
  kind: DraftKind<Saved, Value>,
) {
  const [state, show] = useState<Draft<Saved, Value> | null>(null);
  // Ahead of `state` between a change and its render.
  const now = useRef(state);
  const latestKind = useRef(kind);
  latestKind.current = kind;

  const [actions] = useState(() => {
    type Open = Draft<Saved, Value>;
    const of = () => latestKind.current;
    const set = (draft: Open | null) => {
      now.current = draft;
      show(draft);
    };
    const drop = ({ scope, revision }: Open) =>
      removePrivateDraft(scope, revision);

    /** Every change to what is kept goes through here, so this tab's copy follows. */
    function update(change: Partial<Open>) {
      const before = now.current;
      if (!before) return;
      const next = { ...before, ...change };
      if (next.scope !== before.scope || next.revision !== before.revision)
        drop(before);
      const { value, base, pending, latest, earlier = [] } = next;
      const from = latest ? [base, ...earlier] : [base];
      if (
        !pending &&
        !(latest && of().whole) &&
        from.every((each) => sameValue(value, each))
      ) {
        drop(next);
        next.stored = true;
      } else
        next.stored = writePrivateDraft<Kept<Value>>(
          next.scope,
          next.revision,
          next.owner,
          { value, base, pending, ...(earlier.length > 0 && { earlier }) },
        );
      set(next);
    }
    /** The part of a draft that changes when it moves to another saved record. */
    const at = (record: Saved) => ({
      record,
      scope: of().scope(record),
      revision: of().revision(record),
      base: of().value(record),
      pending: null,
      latest: null,
      earlier: [] as Value[],
    });
    const fresh = (record: Saved): Open => ({
      ...at(record),
      value: of().value(record),
      opened: Symbol("draft"),
      owner: tabToken(),
      confirming: false,
      stored: true,
    });

    /** Sends the save. Returns null if the reply came too late to use. */
    async function deliver(draft: Open, pending: PendingSave<Value>) {
      const current = () => now.current?.opened === draft.opened;
      try {
        const saved = await of().send(pending, draft.record);
        return saved !== null && current() ? { saved } : null;
      } catch (e) {
        if (isFinal(e) && current()) update({ pending: null });
        throw e;
      }
    }
    const prepared = ({ value, revision }: Open) =>
      of().prepare(value, revision);
    /** The draft moved onto what a confirmed save of `sent` saved. */
    const adopted = (saved: Saved, sent: Value) =>
      of().adopt(now.current!.value, sent, of().value(saved));
    /**
     * Keeps the later edits of a confirmed save, to compare with `latest`. `late` says that its
     * first answer was lost.
     */
    function carryOn(saved: Saved, sent: Value, latest: Saved, late: boolean) {
      const { base, earlier = [] } = now.current!;
      update({
        ...at(saved),
        earlier: late && of().reread ? [...earlier, base] : earlier,
        value: adopted(saved, sent),
        record: latest,
        latest: { record: latest },
        confirming: false,
      });
    }
    const part = (value: Value) => of().kept?.(value) ?? value;
    /** Whether the draft still differs from a confirmed save of `sent`. */
    const editedSince = (saved: Saved, sent: Value) =>
      !sameValue(part(prepared(now.current!)), part(sent)) &&
      !sameValue(adopted(saved, sent), of().value(saved));

    /** Whether a save would keep the same of the draft as of `value`. */
    const keepsSame = (draft: Open, value: Value) => {
      const all = (each: Value) =>
        of().kept ? part(prepared({ ...draft, value: each })) : each;
      return sameValue(all(draft.value), all(value));
    };
    /** Whether the draft already reads as `record` does, so there is nothing to choose. */
    const says = (record: Saved) =>
      !!now.current && keepsSame(now.current, of().value(record));

    /**
     * What a confirmed save of `sent` comes to beside the newest record. Null when that is someone
     * else's, and left to choose.
     */
    function settle(saved: Saved, sent: Value, latest: Saved, late: boolean) {
      const same = of().revision(saved) === of().revision(latest);
      if ((same && !editedSince(saved, sent)) || says(latest)) {
        start(latest);
        return { saved: latest, edited: false };
      }
      // The same save as it is now, and not as it was when it was first sent.
      const own = same ? latest : saved;
      carryOn(own, sent, latest, late);
      return same ? { saved: own, edited: true } : null;
    }
    /**
     * The reply to a repeated save. Without one, the newest record answers for it if it shows that
     * save.
     */
    async function answered(
      draft: Open,
      pending: PendingSave<Value>,
      newest: () => Saved,
    ) {
      try {
        return await deliver(draft, pending);
      } catch (e) {
        if (isFinal(e)) throw e;
        if (now.current?.opened !== draft.opened) return null;
        const saved = newest();
        if (!of().shows?.(saved, pending.value)) throw e;
        return { saved };
      }
    }
    /**
     * Settles a save whose reply was lost, when the record has moved since. Null when a newer
     * version is left to choose, or when the reply came too late. `reread` is for a record that was
     * not read just now.
     */
    async function confirm(
      draft: Open,
      pending: PendingSave<Value>,
      reread?: () => Promise<Saved | null>,
    ) {
      const current = () => now.current?.opened === draft.opened;
      const newest = () => now.current!.latest?.record ?? draft.record;
      try {
        let reply: Awaited<ReturnType<typeof answered>>;
        try {
          reply = await answered(draft, pending, newest);
        } catch (e) {
          // The latest record is on screen to compare, so a refusal needs no report.
          if (!isFinal(e)) throw e;
          if (!current() || !says(newest())) return null;
          const saved = newest();
          start(saved);
          return { saved, edited: false };
        }
        if (!reply) return null;
        const latest = reread ? await reread() : newest();
        if (!latest || !current()) return null;
        return settle(reply.saved, pending.value, latest, true);
      } finally {
        if (current() && now.current!.confirming)
          set({ ...now.current!, confirming: false });
      }
    }

    function open(saved: Saved, proposed?: Value): Promise<boolean> | null {
      const draft = fresh(saved);
      const kept = readPrivateDraft<Partial<Kept<Value>>>(
        draft.scope,
        draft.revision,
        draft.owner,
      );
      const { value, base, pending = null, earlier } = kept?.value ?? {};
      const known = kept && value !== undefined && base !== undefined;
      const moved = !!kept && kept.revision !== draft.revision;
      // The record caught up with the copy, so there is nothing left to choose.
      const done =
        moved &&
        !pending &&
        known &&
        keepsSame({ ...draft, value }, draft.value);
      if (!known || done) {
        if (done) removePrivateDraft(draft.scope, kept.revision);
        set(draft);
        if (proposed !== undefined) update({ value: proposed });
        return null;
      }
      const restored = {
        ...draft,
        value,
        base,
        pending,
        earlier,
        revision: kept.revision,
        latest: moved ? { record: saved } : null,
        confirming: moved && !!pending,
      };
      set(restored);
      return moved && pending
        ? confirm(restored, pending).then((done) => !!done?.edited)
        : null;
    }
    function start(saved: Saved) {
      if (now.current) drop(now.current);
      set(fresh(saved));
    }
    async function save(): Promise<{ saved: Saved; edited: boolean } | null> {
      const draft = now.current;
      if (!draft || draft.confirming) throw new Error("No draft");
      // Whose the newer version is shows once the server says how that save went.
      if (draft.latest && draft.pending)
        return confirm(draft, draft.pending, of().reread);
      if (draft.latest)
        throw new Error(
          "Compare the latest saved version before saving your edits.",
        );
      const value = prepared(draft);
      const pending = draft.pending ?? {
        id: crypto.randomUUID(),
        revision: draft.revision,
        value,
      };
      update({ value, pending });
      let reply: Awaited<ReturnType<typeof deliver>>;
      try {
        reply = await deliver(draft, pending);
      } catch (e) {
        const mine = now.current;
        if (
          draft.pending &&
          !of().completes &&
          isFinal(e) &&
          mine?.opened === draft.opened &&
          !sameValue(prepared(mine), pending.value)
        )
          return save();
        throw e;
      }
      if (!reply) return null;
      const { saved } = reply;
      const late = !!draft.pending;
      const { reread } = of();
      const latest = late && reread ? await reread() : saved;
      if (!latest || now.current?.opened !== draft.opened) return null;
      return settle(saved, pending.value, latest, late);
    }
    function spent(value: Value) {
      const draft = now.current;
      if (!draft) return;
      const { scope, revision, owner } = draft;
      const kept = readPrivateDraft<Kept<Value>>(scope, revision, owner);
      if (kept?.revision === revision && sameValue(kept.value.value, value))
        removePrivateDraft(scope, revision);
    }
    /**
     * Returns what puts the draft back as it is now, beside the record that took its place. Later
     * edits of that one go.
     */
    function aside() {
      const draft = now.current;
      return () => {
        const mine = now.current;
        if (!draft || mine?.scope !== draft.scope) return;
        drop(mine);
        set({
          ...draft,
          opened: Symbol("draft"),
          confirming: false,
          latest: { record: mine.record },
        });
        // This tab keeps it again.
        update({});
      };
    }
    /** Returns the record the draft now edits. */
    function keep(): Saved | null {
      const draft = now.current;
      if (!draft?.latest) return null;
      const { record } = draft.latest;
      update({
        ...at(record),
        // Its own save, which nobody had to choose about yet.
        ...(of().revision(record) === draft.revision && {
          earlier: draft.earlier,
        }),
        value: of().merge(
          draft.value,
          record,
          draft.base,
          basesOf(draft, !!of().reread),
        ),
      });
      return record;
    }
    return {
      open,
      start,
      save,
      keep,
      spent,
      aside,
      /** Takes a function too, for a change on top of one that is not drawn yet. */
      change: (value: Value | ((now: Value) => Value)) => {
        if (now.current)
          update({
            value:
              typeof value === "function"
                ? (value as (now: Value) => Value)(now.current.value)
                : value,
          });
      },
      review: (record: Saved) => update({ latest: { record } }),
      unsent: () => update({ pending: null }),
      touched() {
        const draft = now.current;
        if (!draft) return false;
        const kept = (value: Value) => part(prepared({ ...draft, value }));
        return !sameValue(kept(draft.value), kept(draft.base));
      },
      discard: () => {
        if (now.current) drop(now.current);
        set(null);
      },
      close: () => set(null),
    };
  });

  const shown = state?.confirming ? null : state;
  return {
    ...actions,
    /**
     * The record the draft was opened on or last saved as. After a reload it can be newer
     * than the edits, so name `revision` in a decision about them.
     */
    record: shown?.record ?? null,
    /** What the edits were made against. */
    revision: shown?.revision ?? null,
    value: shown?.value ?? null,
    /** The editable part of what the edits were made against. */
    base: shown?.base ?? null,
    /** The same, with what a save without an answer adds. See `merge`. */
    bases: shown && basesOf(shown, !!kind.reread),
    /**
     * A newer version beside the edits, to choose from. Null while a save is unconfirmed, which may
     * itself have made that version.
     */
    latest: (!shown?.pending && shown?.latest?.record) || null,
    changed: !!shown && !sameValue(shown.value, shown.base),
    /** The draft while `open` repeats an unconfirmed save. A change now would replace it. */
    settling: state?.confirming ? state.value : null,
    /** A save was sent and its outcome is not known yet. */
    unconfirmed: !!shown?.pending,
    /** False when this tab could not keep the newest changes. */
    stored: !shown || shown.stored,
  };
}
