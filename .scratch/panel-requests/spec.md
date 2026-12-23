# One request module for platform panels

Status: done 2026-12-22 · Agreed with Dylan 2026-12-22 · Scope `frontend/src/platform/`

Platform panels each hand-write how they send requests, and the copies disagree on
retries, double submits and expired sign-in. One module, `usePanelRequest`, will own
those rules. Panels move to it a few at a time.

Plain refactor PRs, not a platform ticket.

## Faults this fixes

Traced in code at `61a5521`.

| Fault | Fixed in |
| --- | --- |
| A Refresh merge whose reply was lost cannot be retried. The page says “This refresh proposal is closed” and keeps the old revision, although the merge was saved. | PR 1 |
| Refresh, RegenerateStage, History and Stock show only a message on 401 and leave household data on screen. | PR 2 |
| Catalog, LocalCheck, ImportWorkspace and IngredientReview do the same. | PR 3 |
| LocalCheck keeps polling every 3 seconds after any error, including 401 and 404. | PR 6 |

## Interface

```ts
const { read, write, run, busy, error, setError } = usePanelRequest();
```

- `read(path)` and `write(path, method, body)` send one request. `write` adds the idempotency key as `operation_id`.
- `read(path, body)` asks for a preview. It is a POST that saves nothing, so it has no key.
- A body with its own `operation_id` keeps it, for a save whose key is stored with its draft. Added in PR 3.
- The server refuses fields it does not know. For a write that takes no key, such as cancelling a check, pass `operation_id: undefined`.
- `write(path, method, body, onSaved)` calls `onSaved` when the server confirms the save, even if the panel has closed. The cooking plan and grocery panels use it to drop the draft kept in the tab. Kitchen settings use it to send a choice made during the save. Added in PR 5.
- `run(action)` takes the submit lock, sets `busy`, and shows the error text if the action throws.
- `whyRefused(e)` turns a caught error into its cause: a typed `code`, the `message`, `stale` and the values sent with it. It returns `null` when the server gave no answer. Added 2026-12-23.
- `setError` shows an error from a read outside `run`, such as the first load or browsing where the latest choice wins. Added in PR 2.
- It replaces `useGuardedRequest`, `useWrite`, `useMeasurementSession`, `useFailure` and `sessionGuard`.

It is our own module because TanStack Query, which only v1 uses, has no retry keys,
private drafts or “recipe moved” handling.

## Rules

**Idempotency keys**

- One key per distinct request, so sending B never forgets A's unanswered key.
- Release the key on a final answer: success, or a 4xx other than 401, 408 and 429.
- Keep it on a lost reply, a 5xx, 401, 408 or 429. `mealDrafts.ts` already does this.
- A key lives as long as the component that called the hook.

**Expired sign-in**

- A 401 from an open panel in the current session signs the cook out.
- `run` signs out on a 401 from an upload too, although an upload cannot use `write`. Throw `refusal(...)` inside the action.
- Sign-out comes from a React context, not an `onUnauthorized` prop.
- The sign-in screen then says “Sign in required”. Added in PR 5.
- Sign-out clears private drafts, as it does today. This now also applies to the eight panels above.

**Late replies**

- `read` and `write` return `null` when the panel has closed or the sign-in has changed.
- A 401 for a closed panel is ignored. This keeps the F05-G3 fix in
  [followups](../../docs/platform/followups.md).

**Submit lock**

- `run` ignores a second action while one is in progress.
- A panel with independent actions, such as Evaluation, calls the hook once for each.
- The reload button in the food and span panels will do nothing during another action. Today the two can overlap.

**Refusals**

- The panel decides what to do about a refusal. It catches the error inside its action, reads the cause with `whyRefused`, then rethrows it.
- Check `code` or `stale`. Never test a bare 409, cast `detail` or match the text of `message`.
- Only a `stale` refusal means the edit is out of date, so only it may lock a save until the cook compares or reloads. An archived recipe is not stale. Any other refusal shows the server's reason and keeps the panel usable.
- A record closed or approved on another device is not stale either. ImageReview, Food and Span say so, and offer the approved text or the latest recipe.
- After any other cause a panel may quietly fetch again what it shows.
- CookPlan, Food and Span each act on a refusal differently on purpose.
- The code lists live in `usePanelRequest.ts`. A test compares them with `stale.py` and `refusals.py` on the server.

**“Send again” in Evaluation**

- A second “Send again” on one attempt has the same body as the first but is a new decision.
- Put the buttons in their own component, keyed on the attempt's call count, so its keys reset with it. Add a test.
- This replaces the `round` argument in `EvaluationPanel.tsx`.

## Left out

The first two keep their own sending code but still go through `run`. The third keeps its own keys and
passes them to `write`.

- File and URL uploads in ImageReview and ImportWorkspace.
- The image download in ImageReview.
- Saves that store a pending payload: import drafts, recipe view, diagram layout and kitchen settings.

Two files still call `request`:

- `main.tsx`. `App` owns the session and the recipe draft.
- `mealDrafts.ts`. A meal save outlives the panel.

## Polling

[`usePoll`](../../frontend/src/platform/usePoll.ts), a separate function beside the hook, added last.

- It never overlaps itself. Each wait starts after the reply.
- It stops on unmount, 401 or 404.
- It keeps trying after a lost connection or a 5xx.

## Tests

- One shared helper fakes `fetch`, so panel tests run the real `api.ts`.
- 27 test files mock `api.ts` today. Each converts when its panel moves.
- The module has its own tests: lost reply, each status in the key rule, double submit, 401 and late replies.

## Rollout

| PR | Contents |
| --- | --- |
| 1 | This spec and the Refresh merge fix |
| 2 | The module, sign-out context and test helper. Refresh, RegenerateStage, History and Stock. Correct the TanStack line in the root `AGENTS.md` and point the platform `AGENTS.md` at the module |
| 3 | Catalog, LocalCheck, ImportWorkspace, IngredientReview |
| 4 | ConversionReview, ConversionTransfer, LocalConversion, PromptExchange, SpanReview, Food, ImageReview, Evaluation |
| 5 | Planning, groceries, measurements, meals, preferences and any other caller. Delete the old helpers. Add an ESLint rule against importing `request` in a panel, with the exceptions above |
| 6 | The poller, in Evaluation, Food, Span, LocalCheck and LocalConversion |

E05B, E03B2, P23B1a and P23B4 edit panels in PRs 4 and 5. If one has started, move its
panel after that ticket merges.
