# One module for saved replies

Status: done 2026-12-22 · Agreed with Dylan 2026-12-22 · Scope `backend/platform_app/`

A [saved reply](../../CONTEXT.md) is the stored answer to one client write. A repeated
idempotency key (`operation_id`) gets it again instead of a second write. This work
first called it an “operation receipt”.

Seven tables held them, with 14 hand-written inserts and seven ideas of what “the same
request” means. One module, `operations.py`, now owns all of it.

Plain refactor PRs, not a platform ticket.

## Faults this fixes

Checked against `5628d14`.

| Fault | Fixed in |
| --- | --- |
| A key reserved for the server (`internal:`) is refused by recipes but accepted by stock and catalog. | PR 1 for the `operations` table, PR 2 for the rest |
| One key works for a recipe save and a stock change. | PR 2 |
| Restore, fork, import approval, image approval and source merge each store a second reply under a made-up key. | PR 1 |
| Four features keep a hand-written list of fields to leave out of the hash so that old replies still replay. | PR 1 |
| Permanent removal finds replies by searching their JSON, so a new reply shape can be missed. | PR 2 |

## Interface

```python
operations.run(engine, actor, key, action, data, change, about=…, rebuild=None)
operations.prior(connection, actor, key, action, data)
operations.sent(payload, recipe_id=recipe_id)
operations.forget(connection, record, reason)
operations.complete(engine, actor, key, reply, field)
```

- `run` returns the saved reply to the same request, or runs `change(connection)` and stores its result in the same transaction.
- `prior` looks for that reply before slow work, such as reading an import again.
- `sent` builds `data`: the records named in the URL and the fields the client sent.

- `about` has no default. It is a list of record IDs, or a function that reads them from the reply.
- `forget` erases every reply about a record. A retry then gets 410 with the reason.
- `complete` adds one derived field to the saved reply, once, for what is worked out after the commit. The first one stays.
- `rebuild` is for imports. They store a few IDs and build the reply from the current import.
- Two small helpers: `client_key` refuses a reserved key before outside work such as a download, and `used` says whether a key has a saved reply.

## Rules

**The same request**

- Same action, same URL records, same fields sent (`exclude_unset`).
- A field added later is unset in an older client's request, so it needs no special case.
- Replies stored before this change no longer replay. The client gets 409. Platform data is disposable.

**Keys**

- One key works for one write across the whole app. Any other use gets 409.
- `internal:` keys get 422 “Reserved operation key”, checked in `prior` and `run`.
- The image upload checks its key header before it reads the body, with its own message.

**Writes inside other writes**

- They use the outer write's key and save no reply of their own.
- Their observations carry that key too, so history shows which action caused the save.

**Removal**

- Removing a recipe forgets the replies that list it in `about`. The messages stay the same.
- A cooking plan or completed cook also lists the recipes of its linked batches, because its reply shows them.
- Replies that hold only a removed recipe's ID keep it: imports, meals, links inside a recipe document and learning subjects.
- The [write contract](../../backend/tests/test_platform_write_contract.py) fails if any other reply names a recipe without listing it.

## Left out

- Keys that import checks keep on their own rows: `import_stages`, `import_stage_grants` and `owned_job_grants`.
- The `stock:` and `catalog:` prefixes in observation keys.
- Routes, browser code and other error messages.

## Rollout

| PR | Contents |
| --- | --- |
| 1 | This spec, `operations.py` and every write already on the `operations` table. No table change |
| 2 | Recipe history, catalog, stock, groceries, imports and learning. `about`, `forget`, `rebuild` and the guard test. Drops six tables, so the platform database is recreated once |
