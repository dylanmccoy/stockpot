# One draft module for platform screens

Status: done 2026-12-23 ([#287](https://github.com/dylanmccoy/stockpot/pull/287), [#289](https://github.com/dylanmccoy/stockpot/pull/289), [#290](https://github.com/dylanmccoy/stockpot/pull/290)) · Scope `frontend/src/platform/`

Seven platform screens keep unsaved work in this tab and recover it after a reload, a lost
reply or a change made elsewhere. Each used to hand-write those rules and the copies disagreed.
One module, `useRecoverableDraft`, now owns a draft from the first edit to the confirmed save on
six of them. Each says only how it merges. [Meals](#why-meals-stay) keep their own module.

Plain refactor PRs, not a platform ticket. They come from the architecture review of 2026-12-22.

## Faults this fixes

PR 1 faults were traced in code at `49684da6`. All but the last have a screen test that failed
there. Every PR 2 fault has a screen test that failed at `d811a9c5`, and every PR 3 fault one
that failed at `a67023ab`.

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
| After a lost reply, image text or a conversion draft saved with later edits conflicts with the cook's own save. | PR 3 |
| After a lost reply, image text changed back to what it was cannot be saved, though the server may hold the other text. | PR 3 |
| After a lost reply and a reload, or while a local answer is awaited, a conversion draft offers the cook's own save as a change made elsewhere. | PR 3 |

## Interface

```ts
const draft = useRecoverableDraft<Saved, Value>(kind);
```

`kind` is what the screen knows:

| Field | Meaning |
| --- | --- |
| `scope(saved)`, `revision(saved)` | Where this tab keeps the draft |
| `value(saved)` | The editable part of the record |
| `prepare(value, revision)` | The draft as it will be sent, against the revision it is based on. New parts get a `temp:` name |
| `adopt(draft, sent, saved)` | The draft with the names the server gave |
| `merge(draft, latest, base, bases)` | The draft moved onto a newer record. With `reread` the edits can have started from any of `bases` |
| `send(save, saved)` | One request. Null when the reply is no longer this screen's. `saved` only identifies the record, because a retry can come with a newer one |
| `shows(saved, sent)` | Optional. Whether the record says what a save asked for, so that a repeat without an answer counts as made |
| `reread()` | Optional. Reads the record after a late save is confirmed, so that a newer version of someone else is found |
| `whole` | Optional. The value is kept or replaced as a whole, so it stays something to choose beside a newer version |

`draft` is what the screen uses:

- `open(saved, proposed?)` restores this tab's copy or starts a draft. When it first has to settle an unconfirmed save, it resolves to whether the record holds only that save. `start(saved)` drops the draft and edits `saved` as it stands.
- `change(value)`, then `save()`, which gives `{ saved, edited }`. `edited` means the draft holds changes made after the confirmed save was sent.
- `review(latest)`, then `keep()` or `start(latest)`.
- `spent(value)` drops this tab's copy if it still reads as the draft another request used, such as a receipt.
- `discard()` drops this tab's copy. `close()` leaves it.
- `value`, `record`, `revision`, `latest`, `changed`, `unconfirmed`, `stored`.

## Rules

**Storage**

- The module writes on every change, in the same step. No screen writes for itself.
- No copy is kept while the draft equals what it started from. While `latest` waits, that means everything it can have started from.
- `stored` is false after a write that failed. The recipe editor then says so instead of promising.
- A failed write leaves the last copy that worked at that revision. A reload goes back to that.
- A copy belongs to one sign-in. Signing out clears it.

**Unconfirmed saves**

- A save is frozen with its idempotency key before it is sent. Every retry sends exactly that.
- `isFinal` in `usePanelRequest` decides when it ends. Lost replies, 401, 408, 429 and 5xx keep it, unless the newest record `shows` it.
- Edits made since are not sent in its place while its outcome is unknown. The save is confirmed first, then the cook reviews. If the retry is refused, the save was never made and the later edits are sent.
- If the record can be read and shows no trace of the save, the screen can call `unsent`. The next save then takes the later edits under a new key. Only for a server that refuses the older one if it still arrives, as an import does ([U08A](../../docs/platform/tickets/U08A.md)).
- A screen that `completes` each value, such as with the answers that go with a recipe, gets the refusal of a retry back instead. It asks again before it sends the later edits.
- `kept` names what a save keeps of a value. A line that was only opened is no later edit.
- `open` confirms it when the record has moved. If nothing was edited since and the record is that save, there is nothing to review. The screen shows no draft until this settles.
- A copy that reads the same as the latest record needs no review, however the record got there. A plan, a grocery list and a conversion draft also name the version they started from, so theirs is still offered.
- If it cannot be confirmed on `open`, the edits show as an unconfirmed save. `latest` stays null while a save is unconfirmed, because that save may have made the newer record. The next `save` or `open` settles it first. If the record is someone else's, `save` gives null and `latest` then holds it ([U19](../../docs/platform/tickets/U19.md)).
- `keep` gives up on a save that is still unconfirmed. Its new lines are then new again.

**What the edits were made in**

- A cooking plan and a grocery list keep the record they show inside the value. The request reads package sizes and versions from it, so a retry is frozen with them.
- The plan on screen can be a preview. It stays there after a reload. A draft that differs from a confirmed save only by its preview holds no later edits.
- Merge conflicts that wait for the cook are part of the value too.
- A conversion draft keeps the saved version its edits started from. After “Keep my edits” it differs from the version they are saved over, and the server needs both.
- Approving an image closes its text without a new version, so its `revision` names the approval as well.

**Identities**

- New lines have no ID until a save is sent. `prepare` names them, in the draft as well as the request.
- The server keeps the order of every list, so the names it gave are found by position in what was sent, never in the current draft.
- A graph follows the lines it refers to. A reading takes the server's names while it is unchanged.
- A plan or grocery save names nothing new. There `adopt` moves the later edits onto the saved record, so fields left alone take the server's form.
- A line that the latest record no longer has becomes new again, and so does its reading. Its group goes if that was removed too, as for any saved group.

**Saved elsewhere**

- `base` travels with the draft through storage, so a merge always has the common ancestor.
- After a save without an answer the edits can have started from two versions: the one before it and what it sent. A screen that sets `reread` gets both in `bases`. A value that differs from any of them is an edit, so the cook is asked if the other device has something else there. `save` then also reads the record again after a repeated save, because the server can repeat an old answer. The cooking plan does this.
- Nothing new is sent while `latest` waits for a decision.
- Image text and conversion drafts keep the cook's edits whole, so nothing in them can conflict with the cook's own earlier save. When `save` returns `edited`, these screens call `keep` and save again in the same press. When `open` resolves to true, they call `keep` and leave the later edits unsaved.
- A conversion draft is polled while a local answer is awaited. The screen shows what that says about the request and the recipe beside the draft. Only a newer version goes to `review`, and not while a save is unconfirmed.
- `record` can be newer than the edits after a reload. A decision about the draft names `revision`, so the server refuses it if the record moved.

**Late replies**

- A reply for a draft that was closed or replaced changes nothing. The copy stays in this tab and the next `open` settles it.
- `save` then gives null, so the screen does not learn that the server saved. The menu, Back and any other link still work during a save. A page reads its record again each time it opens. The pages of one recipe share the record, so `LateSaveContext` of [`usePanelRequest`](../../frontend/src/platform/usePanelRequest.ts) has it read again once a late save is confirmed.
- A new recipe has no record that could show the save. `dropConfirmed` removes its copy when the late reply arrives. If the copy still holds a save (`keptSave`), the next visit sends that again before it shows the editor.
- The cooking plan, an image and a conversion draft are read again whenever their screen is mounted.
- A grocery list can be closed with the plan while it saves. The panel tells the plan about every list the server confirms, even after closing. The plan holds the newest by version, and opening it again starts from there.
- A grocery list opened again before that reply still shows its edits as unsaved. Saving repeats the same save and confirms it. An open panel takes a list from its parent only when it is newer than its own, or when the server called its own out of date. Edits stay beside it for review.

**Refusals**

- What to do about a refusal stays with the screen. `save` rethrows it, and the screen calls `review` when `whyRefused` says it is `stale`.

## Left out

- Diagram layout, kitchen settings and the recipe view. They save themselves and have no draft to review.
- `LocalCheckPanel` and `PromptExchangePanel`. They only park a value and stay on `draftStorage`.
- A warning in the import screen when storage fails. It never promised a copy.
- Merging line text. The recipe editor and the import screen still keep the draft's lines, as before.
- Drafts stored by the previous version. A tab with unsaved edits when this deploys does not restore them on reload.

### Why meals stay

[mealDrafts.ts](../../frontend/src/platform/mealDrafts.ts) already keeps these rules in one place, for one screen. Moving it would need special cases in the module:

- **Several drafts at once.** A tab holds a draft for each meal and one for a meal not saved yet, all listed on the same screen. The module holds one open draft.
- **A save outlives the screen.** Its meal stays locked until the reply lands, on whichever screen shows it (E05A-D9). The module drops a reply that arrives after its screen has gone.
- **A save can make another meal.** After “Save as copy” the draft moves to the new meal. A retry must also freeze whether it copies or updates.

Nothing merges either (E05A-D6), so the module's review step would add little.

## Tests

- [The module's own](../../frontend/src/platform/useRecoverableDraft.test.tsx): lost reply, failed storage, conflict, late reply and reload.
- Screens test their merge and wording. [p29-recovery](../../frontend/platform-e2e/p29-recovery.spec.ts) loses replies on the real server.

## Rollout

| PR | Contents |
| --- | --- |
| 1 | This spec, the module, the recipe editor and import corrections |
| 2 | Cooking plan and groceries |
| 3 | Images and conversions. Meals [stay as they are](#why-meals-stay) |

Decisions that stay as they are ([followups](../../docs/platform/followups.md#decisions)):

- E05A-D6 · Meals do not merge.
- E05A-D9 · A meal locks while saving.
- E04A2-D1 · A promotion preview saves the whole recipe draft first.
