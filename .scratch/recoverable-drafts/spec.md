# One draft module for platform screens

Status: PR 1 merged ([#287](https://github.com/dylanmccoy/stockpot/pull/287)), PR 2 in review · Scope `frontend/src/platform/`

Seven platform screens keep unsaved work in this tab and recover it after a reload, a lost
reply or a change made elsewhere. Each hand-writes those rules and the copies disagree. One
module, `useRecoverableDraft`, will own a draft from the first edit to the confirmed save.
Each screen says only how it merges.

Plain refactor PRs, not a platform ticket. They come from the architecture review of 2026-12-22.

## Faults this fixes

PR 1 faults were traced in code at `49684da6`. All but the last have a screen test that failed
there. Every PR 2 fault has a screen test that failed at `d811a9c5`.

| Fault | Fixed in |
| --- | --- |
| The recipe editor says “Draft changes are stored in this tab until saved.” when the browser refused to store them. | PR 1 |
| After a lost reply, new ingredients, steps and groups get second identities on the next save ([E04A1-G6](../../docs/platform/followups.md)). Import corrections do this for outputs and linked recipes too. | PR 1 |
| “Keep my edits against latest review” in an import merges without knowing what the edits started from. It puts back an output food that was changed elsewhere. | PR 1 |
| After a lost reply and a reload, the recipe editor offers the cook's own save as someone else's change. Import already recognised its own. | PR 1 |
| The recipe editor forgets an unconfirmed save on 408 and 429. The retry then conflicts with it. | PR 1 |
| After a lost reply, a cooking plan or grocery list saved with later edits conflicts with the cook's own save. | PR 2 |
| After a lost reply and a reload, a cooking plan or grocery list offers the cook's own save as a change made elsewhere. | PR 2 |
| Closing and opening the cooking plan shows its grocery list as it was before the last save. | PR 2 |

## Interface

```ts
const draft = useRecoverableDraft<Saved, Value>(kind);
```

`kind` is what the screen knows:

| Field | Meaning |
| --- | --- |
| `scope(saved)`, `revision(saved)` | Where this tab keeps the draft |
| `value(saved)` | The editable part of the record |
| `prepare(value)` | The draft as it will be sent. New parts get a `temp:` name |
| `adopt(draft, sent, saved)` | The draft with the names the server gave |
| `merge(draft, latest, base)` | The draft moved onto a newer record |
| `send(save, saved)` | One request. Null when the reply is no longer this screen's. `saved` only identifies the record, because a retry can come with a newer one |

`draft` is what the screen uses:

- `open(saved, proposed?)` restores this tab's copy or starts a draft. `start(saved)` drops the draft and edits `saved` as it stands.
- `change(value)`, then `save()`, which gives `{ saved, edited }`. `edited` means the draft holds changes made after the confirmed save was sent.
- `review(latest)`, then `keep()` or `start(latest)`.
- `discard()` drops this tab's copy. `close()` leaves it.
- `value`, `record`, `revision`, `latest`, `changed`, `unconfirmed`, `stored`.

## Rules

**Storage**

- The module writes on every change, in the same step. No screen writes for itself.
- No copy is kept while the draft equals what it started from.
- `stored` is false after a write that failed. The recipe editor then says so instead of promising.
- A failed write leaves the last copy that worked at that revision. A reload goes back to that.
- A copy belongs to one sign-in. Signing out clears it.

**Unconfirmed saves**

- A save is frozen with its idempotency key before it is sent. Every retry sends exactly that.
- `isFinal` in `usePanelRequest` decides when it ends. Lost replies, 401, 408, 429 and 5xx keep it.
- Edits made since are never sent in its place. The save is confirmed first, then the cook reviews.
- `open` confirms it when the record has moved. If nothing was edited since and the record is that save, there is nothing to review. The screen shows no draft until this settles.
- If it cannot be confirmed on `open`, the latest record is shown and the next `open` tries again.
- `keep` gives up on a save that is still unconfirmed. Its new lines are then new again.

**What the edits were made in**

- A cooking plan and a grocery list keep the record they show inside the value. The request reads package sizes and versions from it, so a retry is frozen with them.
- The plan on screen can be a preview. It stays there after a reload. A draft that differs from a confirmed save only by its preview holds no later edits.
- Merge conflicts that wait for the cook are part of the value too.

**Identities**

- New lines have no ID until a save is sent. `prepare` names them, in the draft as well as the request.
- The server keeps the order of every list, so the names it gave are found by position in what was sent, never in the current draft.
- A graph follows the lines it refers to. A reading takes the server's names while it is unchanged.
- A plan or grocery save names nothing new. There `adopt` moves the later edits onto the saved record, so fields left alone take the server's form.
- A line that the latest record no longer has becomes new again, and so does its reading. Its group goes if that was removed too, as for any saved group.

**Saved elsewhere**

- `base` travels with the draft through storage, so a merge always has the common ancestor.
- Nothing new is sent while `latest` waits for a decision.
- `record` can be newer than the edits after a reload. A decision about the draft names `revision`, so the server refuses it if the record moved.

**Late replies**

- A reply for a draft that was closed or replaced changes nothing. The copy stays in this tab and the next `open` settles it.
- `save` then gives null, so the screen does not learn that the server saved. The recipe editor and the import screen are disabled while a save is on its way, Cancel and “Back to library” included. The one way out is signing out of an open import, which ends the session. A screen that lets the cook leave during a save must reload what it shows by itself.
- The cooking plan is read again whenever its panel is mounted.
- A grocery list can be closed with the plan while it saves. The panel tells the plan about every list the server confirms, even after closing. The plan holds the newest by version, and opening it again starts from there.
- A grocery list opened again before that reply still shows its edits as unsaved. Saving repeats the same save and confirms it. An open panel never takes a list from its parent.

**Refusals**

- What to do about a refusal stays with the screen. `save` rethrows it, and the screen calls `review` when `whyRefused` says it is `stale`.

## Left out

- Diagram layout, kitchen settings and the recipe view. They save themselves and have no draft to review.
- `LocalCheckPanel` and `PromptExchangePanel`. They only park a value and stay on `draftStorage`.
- A warning in the import screen when storage fails. It never promised a copy.
- Merging line text. Both screens still keep the draft's lines, as before.
- Drafts stored by the previous version. A tab with unsaved edits when this deploys does not restore them on reload.

## Tests

- [The module's own](../../frontend/src/platform/useRecoverableDraft.test.tsx): lost reply, failed storage, conflict, late reply and reload.
- Screens test their merge and wording. [p29-recovery](../../frontend/platform-e2e/p29-recovery.spec.ts) compares identities on the real server.

## Rollout

| PR | Contents |
| --- | --- |
| 1 | This spec, the module, the recipe editor and import corrections |
| 2 | Cooking plan and groceries |
| 3 and later | Image, conversion and meals, wherever the module fits without per-screen flags. If one does not fit, it stays and this file says why |

Expected before starting them:

- Meals hold several drafts at once, and their saves outlive the screen. `mealDrafts.ts` probably stays.
- Conversion polls and refreshes its record while edits exist. The screen can hold that record itself.

Decisions that stay as they are ([followups](../../docs/platform/followups.md#decisions)):

- E05A-D6 · Meals do not merge.
- E05A-D9 · A meal locks while saving.
- E04A2-D1 · A promotion preview saves the whole recipe draft first.
