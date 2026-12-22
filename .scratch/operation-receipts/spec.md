# One module for operation receipts

Status: active · Agreed with Dylan 2026-12-22 · Scope `backend/platform_app/`

An **operation receipt** is the stored reply to one client write. A repeated idempotency
key (`operation_id`) gets that reply again instead of a second write. Always write
“operation receipt” in full, because a grocery receipt is a delivery.

Seven tables hold them, with 14 hand-written inserts and seven ideas of what “the same
request” means. One module, `operations.py`, will own all of it.

Plain refactor PRs, not a platform ticket.

## Faults this fixes

Checked against `5628d14`.

| Fault | Fixed in |
| --- | --- |
| A key reserved for the server (`internal:`) is refused by recipes but accepted by stock and catalog. | PR 1 for the `operations` table, PR 2 for the rest |
| One key works for a recipe save and a stock change. | PR 2 |
| Restore, fork, import approval, image approval and source merge each store a second receipt under a made-up key. | PR 1 |
| Four features keep a hand-written list of fields to leave out of the hash so that old receipts still replay. | PR 1 |
| Permanent removal finds receipts by searching their JSON, so a new receipt shape can be missed. | PR 2 |

## Interface

```python
operations.run(engine, actor, key, action, data, change)
operations.prior(connection, actor, key, action, data)
operations.sent(payload, recipe_id=recipe_id)
```

- `run` returns the stored reply to the same request, or runs `change(connection)` and stores its result in the same transaction.
- `prior` looks for that reply before slow work, such as reading an import again.
- `sent` builds `data`: the records named in the URL and the fields the client sent.

PR 2 adds:

- `about=` on `run`, with no default: the records this receipt is about.
- `operations.forget(connection, record, reason)`: a retry about that record then gets 410.
- `rebuild=` on `run`, for imports. They store a few IDs and build the reply from the current import.

## Rules

**The same request**

- Same action, same URL records, same fields sent (`exclude_unset`).
- A field added later is unset in an older client's request, so it needs no special case.
- Receipts stored before this change no longer replay. The client gets 409. Platform data is disposable.

**Keys**

- One key works for one write across the whole app. Any other use gets 409.
- `internal:` keys get 422 “Reserved operation key”, checked in `prior` and `run`.
- The image upload checks its key header before it reads the body, with its own message.

**Writes inside other writes**

- They use the outer write's key and store no receipt.
- Their observations carry that key too, so history shows which action caused the save.

**Removal**

- Removing a recipe forgets the receipts that list it in `about`. The messages stay the same.
- Import and meal receipts keep naming a removed recipe by ID only.
- A guard test fails if any other receipt names a recipe without listing it.

## Left out

- Keys that import checks keep on their own rows: `import_stages`, `import_stage_grants` and `owned_job_grants`.
- The `stock:` and `catalog:` prefixes in observation keys.
- Routes, browser code and other error messages.

## Rollout

| PR | Contents |
| --- | --- |
| 1 | This spec, `operations.py` and every write already on the `operations` table. No table change |
| 2 | Recipe history, catalog, stock, groceries, imports and learning. `about`, `forget`, `rebuild` and the guard test. Drops six tables, so the platform database is recreated once |

Until PR 2, recipe history, imports and `operations` each check the others for a reused key,
because their writes save recipes under the same key.
