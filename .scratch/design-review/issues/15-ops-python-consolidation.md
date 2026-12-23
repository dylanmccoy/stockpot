# Consolidate Python ops modules (DB checks, paths, accounts, CLI conventions)

Status: wontfix — replaced by [H02](../../../docs/platform/tickets/H02.md)
Type: task
Severity: med
Blocked by: 01
Parent: ../README.md

## Problem

- Three different "is this our DB" rules: restore (all tables, `restore.py:273`), backup_status (`recipes` only, `:238`), provision/recover (`users` only) — retention can keep snapshots restore refuses.
- DB target is a URL in some modules, a `Path` in others; `sqlite:///` parsed 3 ways.
- provision/recover are near-clones and repeat the auth router's case-insensitive username lookup (`routers/auth.py:77,121`).
- backup_status: unreadable log exits 1 (= "stale"); prune failure shares code 2.
- `backup-runs.log` format duplicated between `deploy/backup-run.sh:52` and a regex; multi-line reasons lost.
- Same-second snapshots overwrite (`backup.py:61-69`); `lib.sh:293-297` guesses the newest snapshot by sort instead of using the CLI output.
- CLI drift: secret-file encoding, silent password strip, doc'd exit codes wrong; test helpers copied 4–5×.

## Options

- **(recommended)** `app/ops/sqlite_file.py` (`open_ro`, `inspect_db`, `path_from_url`), all ops take `Path`; `services/accounts.py` (`find_user_ci`, `validate_credentials`) used by router + ops; `backup_status --record` owns the log format; `O_EXCL` snapshot names; `--print-path`; `scripts/_cli.py` with an exit-code table; `tests/ops_helpers.py`.

## Acceptance

- One DB-validity rule shared by backup_status and restore; one username lookup; documented exit codes tested.

## Source

Wave-1 ops #2–#10.

## Comments

- 2026-12-23: V1 is being retired. Dylan uses only the platform once it is ready. What still matters on the platform moved to [H02](../../../docs/platform/tickets/H02.md). The rest is not carried over.
