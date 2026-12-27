# Release report

[Planning index](README.md) · [Candidate rules](tickets/R01.md#candidate-rules) · [Release checks](README.md#release-checks)

One report for all release slices. Each one adds its own section. Only [R01D](tickets/R01D.md) gives the verdict.

| Slice | Result |
| --- | --- |
| [R01B1](tickets/R01B1.md) · installation, restart, recovery | Every check passed on 2026-12-27. No product fault found |
| [R01B2](tickets/R01B2.md) · busy queue, staged restore, replay, isolation | Every check passed on 2026-12-27. No product fault found |
| [R01C1](tickets/R01C1.md) · import, shopping, evaluation | Every check passed on 2026-12-27. One product fault found, fixed in this candidate |
| [R01C2](tickets/R01C2.md), [R01D](tickets/R01D.md) | Open |

## Candidate

| | Commit | Location |
| --- | --- | --- |
| **Candidate** | `1079a0bc09b8085f83a7e888a06af7de5f605a37` | `~/.cache/stockpot/queue/candidate-3`, with the built page |
| **Prior build** | `86ca75a713b9f47bf28cdf8249c65d063c7077ea`, the [candidate before it](#earlier-candidates) | `~/.cache/stockpot/queue/R01B-2/candidate`, with the built page |

- Both are detached worktrees. The candidate is [#491](https://github.com/dylanmccoy/stockpot/pull/491), which changed product code itself.
- The prior build is the earlier candidate and not the commit before the last ticket, because that build has evidence of its own.
- The gap sweep was done at `013cb976` on 2026-12-26. Since then U18, B17 and the fixes [below](#earlier-candidates) merged.
- Both builds have database version 1, with the identity `fbf061440672fca93164161ed04cb3383f5e48945155bb7dba084a9fc958097f`. Each opened a file that the other had written to.
- **CI of the candidate on main** · Passed: [CI](https://github.com/dylanmccoy/stockpot/actions/runs/52118765108), [Checks](https://github.com/dylanmccoy/stockpot/actions/runs/52118765159).

### What holds for R01B1 and R01B2

Their sections below, [Configuration](#configuration) and both of their handoffs belong to `86ca75a7`. There, “candidate” means that build and “prior build” means `6ef3ab1f`. The [limitations](#limitations) were tried on it too. They were not repeated in full: from `86ca75a7` to the candidate only eight files of the product changed, all below `frontend/src`. The rest are tests and docs. No table, deploy or lock file changed. These two ran again on the candidate:

| Check, with `86ca75a7` as the prior build | Result |
| --- | --- |
| The [handoff script](#handoff-to-r01b2): clean start with the built page, first import, purchase, cook, restart, comparison of every table, backup, and the prior build on a copy | Exit 0. No table differed after the restart. The prior build showed every page as it was saved, and recorded a second cook |
| [Update of a household installation](#update-and-back) to the candidate, back, and again | Every command exit 0. The app names the right build each time, on one database file. The session from before opens it throughout, and both cooks are there. `run` stays the old one until `stop --all`, as before |

Neither needed `--one-build-only asked`, because both builds write that field.

### Earlier candidates

**`86ca75a713b9f47bf28cdf8249c65d063c7077ea`** was the second. All checks of R01B1 and R01B2 ([#489](https://github.com/dylanmccoy/stockpot/pull/489)) and of R01C1 passed on it. Two faults were found beside them:

| Fault found on it | Fixed in |
| --- | --- |
| [R01C1-G1](followups.md#bugs-and-gaps) · “Keep my draft” [lost a section](#a-lost-section) | [#490](https://github.com/dylanmccoy/stockpot/pull/490) |
| [R01C2-G3](followups.md#bugs-and-gaps) · The second tap of a double tap acted on what had come under the finger | [#491](https://github.com/dylanmccoy/stockpot/pull/491) |

**`6ef3ab1f8583e95b70f98a37fd2173d4b075914b`** was the first. All checks of R01B1 ([#475](https://github.com/dylanmccoy/stockpot/pull/475)) and R01B2 ([#476](https://github.com/dylanmccoy/stockpot/pull/476)) passed on it.

Each was replaced because its fixes change product code, and the [rules](tickets/R01.md#candidate-rules) then ask for a new candidate. No table changed.

| Fault found after `6ef3ab1f` | Fixed in |
| --- | --- |
| A worker started by hand sent requests while local AI was off | [#477](https://github.com/dylanmccoy/stockpot/pull/477) |
| Two presses did nothing | [#478](https://github.com/dylanmccoy/stockpot/pull/478) |
| A full disk took the app down, and a failed update kept its room | [#479](https://github.com/dylanmccoy/stockpot/pull/479) |
| Purchase sizes in cans, can sizes under Foods, names merged into a draft food | [#480](https://github.com/dylanmccoy/stockpot/pull/480) |
| After an Undo, a typed amount could double | [#481](https://github.com/dylanmccoy/stockpot/pull/481) |
| Drafts, order of steps and saving in the recipe editor | [#482](https://github.com/dylanmccoy/stockpot/pull/482), [#487](https://github.com/dylanmccoy/stockpot/pull/487) |
| Imports that stopped at half an emoji, a long line or a redirect | [#483](https://github.com/dylanmccoy/stockpot/pull/483) |
| Replies that are not from the app, and two faults in dev mode | [#484](https://github.com/dylanmccoy/stockpot/pull/484) |
| Two balances for one food, and four more faults in stock | [#485](https://github.com/dylanmccoy/stockpot/pull/485) |
| The menu moved from under a tap | [#486](https://github.com/dylanmccoy/stockpot/pull/486) |

### Environment

| Part | Version |
| --- | --- |
| System | Ubuntu 24.04.4 on WSL 2, Linux 6.18.33.2 |
| Backend | Python 3.13.15, SQLite 3.53.1, uv 0.12.5, FastAPI 0.141.1, uvicorn 0.52.4, SQLAlchemy 2.0.52, Pydantic 2.13.5 |
| Frontend | Node 24.19.0, npm 11.17.0, Vite 5.4.21, TypeScript 5.9.3, React 19.3.1 |

The lock files name every other package. From the root of the candidate:

```sh
sha256sum backend/uv.lock frontend/package-lock.json backend/tests/fixtures/selection_p20.json
git rev-parse 1079a0bc:backend/tests/fixtures
```

| Input | Digest |
| --- | --- |
| `backend/uv.lock` | `c899d7a4833e1eaaa2acb4005b34f3a9db855f52b898081815b765b89972149e` |
| `frontend/package-lock.json` | `c9e7e96b41f24501b410a6e80a6ca4670fbe99f8f96922ee9c6a3cce0ee029c6` |
| Datasets, all of `backend/tests/fixtures` | Git tree `9a476622d9343268e3d7cc3bea0035b4cb3252be` |
| `selection_p20.json`, the dataset that this slice ran | `e5b75274323feb827eb7c3ee4b3d763e30b34b80bb7d1db1f7b7bad496368312` |
| The page of the first import | `d422d8e4ff9f94e509d8e3afaa2329d63cd8a7decfff825141a8252f4e0b6395` |

The page is `PAGE` in [`test_platform_r01b1.py`](../../backend/tests/test_platform_r01b1.py). It is invented: two recipes with a story and a comment line around them. From `backend/` of the candidate:

```sh
uv run python -c "import hashlib; from tests.test_platform_r01b1 import PAGE; print(hashlib.sha256(PAGE.encode()).hexdigest())"
```

### Configuration

The first table is for R01B1 and R01B2, on `86ca75a7`. [R01C1](#where-it-ran) has its own. Every path was unused before. All data is synthetic. Ports are on `127.0.0.1` only.

| Installation | Port | Database, below `~/.cache/stockpot/queue/R01B-2/` |
| --- | --- | --- |
| Candidate, with the built page | 9240 | `run1/live/platform.sqlite` |
| Development page of the candidate | 6390, with `PLATFORM_API_TARGET` on 9240 | None |
| Candidate on the staged copy | 9241 | `run1/staged/platform.sqlite` |
| Prior build on its own copy | 9242 | `run1/prior-rerun/platform.sqlite` |
| Candidate as a [household installation](operations.md) | 9243 | `run1/household/data/` |
| Refused files | 9244, never opened | `run1/refused-version/`, `run1/refused-table/` |
| Handoff script: candidate, prior build | 9245, 9246 | `handoff/live/`, `handoff/prior-copy/` |
| Household installation that is updated | 9247 | `update2/household/data/` |
| Household installation on a full disk | 9248 | On a disk in memory, gone since |
| R01B2: stand-in queue, apps, household installation | 9250; 9251, 9253, 9254 and 9256; 9255 | `run2/`, `house/`, `off/` |

| Setting | Value |
| --- | --- |
| `STOCKPOT_PLATFORM_DB` | The path above |
| `STOCKPOT_PLATFORM_REGISTRATION_CODE` | A throwaway code. Not set for the household installation |
| `STOCKPOT_PLATFORM_FRONTEND` | `frontend/dist-platform` of the build, on 9240 and 9245 |
| `STOCKPOT_PLATFORM_INFERENCE_URL` and the other inference settings | Not set for R01B1. The stand-in queue for R01B2 |
| `STOCKPOT_TAILSCALE` | `/bin/false`, so that nothing could reach the real one |

## Installation, restart and recovery

[R01B1](tickets/R01B1.md), run on 2026-12-27 from 10:12 UTC. “Fixture” is `uv run python -m tests.test_platform_r01b1`, with the arguments under [Handoff](#handoff-to-r01b2). The [transcripts and scripts](https://github.com/dylanmccoy/stockpot/pull/489) are in comments of the pull request, without lists of packages. The backup of [Recovery](#recovery) was made after the restart and before the second cook.

| Check | Result |
| --- | --- |
| [Startup](#startup) | Passed |
| [Disabled AI and first import](#disabled-ai) | Passed |
| [Restart with records](#restart) | Passed |
| [Recovery into a copy](#recovery) | Passed |
| [Prior build](#prior-build) | Passed |
| [Refused files](#refused-files) | Passed |
| [Scheduled backup](#scheduled-backup) | Passed |
| [Update of a household installation, and back](#update-and-back) | Passed |
| [Full disk and failed updates](#full-disk-and-failed-updates) | Passed |
| [Tests](#tests) | 126 passed |

### Startup

The [installation guide](install.md) on an unused path.

| Command | Exit | Result |
| --- | --- | --- |
| `uv sync --frozen` | 0 | 85 packages |
| `npm ci`, then `npx vite build --config vite.platform.config.ts` | 0 | `dist-platform/platform.html` |
| `uv run uvicorn platform_app.main:from_environment --factory --host 127.0.0.1 --port 9240` | Runs | “Application startup complete” |
| `curl /api/health` | 0 | 200, `"build":"86ca75a7…"` |
| `curl /` and each file that it names | 0 | 200 |
| `curl /api/recipes`, signed out | 0 | 401 |
| `npx vite --config vite.platform.config.ts --port 6390` | Runs | The page answers and reaches the API |

Chromium signed in at phone width on 9240 and 6390 and showed the recipe. It sent nothing to another address, and the page had no error.

**First failure, on the earlier candidate** · Without `npm ci`, `npx vite build --config vite.platform.config.ts` exits 1: “Cannot find package `@tailwindcss/vite`”. The guide did not say to run it first. It does now, and the steps above follow it.

### Disabled AI

| Command | Exit | Result |
| --- | --- | --- |
| Fixture `fill` | 0 | See below |
| `deploy/platform-worker.sh start --root <folder>` | 0 | `inference disabled; no worker started` |
| `uv run python -m platform_app.worker` | 1 | It names the two settings that it needs |

`fill` stops at the first difference. It checked:

1. **Cold start** · A new household gets chef mode, dinner at 18:30, original units, the traditional recipe view and no trusted estimates. No preference has any evidence behind it, and nothing is learned yet.
2. **Import** · The page with two recipes waits for the cook. The title is corrected and the recipe saved. It has its two groups, three steps in order and its address, and the page can still be read.
3. **No provider** · The import says that no check is set up, and no job waits.
4. **Purchase** · 500 g butter and 1,000 g flour go from the shopping list to stock.
5. **Cook** · The first cook takes 200 g butter and 300 g flour. 300 g and 700 g are left.

### Restart

| Command | Exit | Result |
| --- | --- | --- |
| Fixture `inventory`, before the stop | 0 | The counts below |
| `kill -TERM` of the app | 0 | “Application shutdown complete”, and nothing answers on the port |
| The same start command | Runs | Another process on the same file |
| Fixture `compare`, before anyone signed in | 0 | `different: nothing`, for every row of every table |
| Fixture `read`, after a new sign-in | 0 | Every page is as it was saved |
| Fixture `cook-again` | 0 | One new cook |

| Category | Before | After the restart | After the second cook |
| --- | --- | --- | --- |
| Recipes, revisions | 1, 1 | 1, 1 | 1, 2 |
| Imports, sources | 1, 1 | 1, 1 | 1, 1 |
| Bought items | 2 | 2 | 2 |
| Stock balances, changes | 2, 4 | 2, 4 | 2, 6 |
| Cook sessions, cook records | 1, 1 | 1, 1 | 2, 2 |
| Observations | 13 | 13 | 18 |
| Saved replies | 9 | 9 | 13 |
| Foods, other names of foods | 379, 500 | 379, 500 | 379, 500 |
| Users, sessions | 1, 1 | 1, 1 | 1, 3 |

- `read` opens the purchase, stock with its history, the recipe, the import with its page, and the first cook. IDs, items and amounts are the same.
- `cook-again` first changes the recipe to 100 g butter and a new title. The new cook shows that. The first cook still shows its own revision, with 200 g butter.
- **Nothing ends with age** · No code deletes a source, record or observation because of its age. After a sign-in and a second cook ten years later, only the old session was gone (`test_nothing_goes_away_with_age`). Sessions end 30 days after their last use and join codes after a day.

### Recovery

With the app on 9240 running. Commands are `uv run python -m platform_app.admin <command>`, from `backend/` of the candidate.

| Command | Exit | Result |
| --- | --- | --- |
| `sha256sum` of the running file | 0 | `7a920773…` |
| `backup`, made before the second cook | 0 | `version: 1`, `build: 86ca75a7…` |
| `status --max-age-hours 30` | 0 | `age_hours: 0.00` |
| `verify` | 0 | The same archive |
| `restore --to <unused path>` | 0 | `sessions_ended: 2` |
| Candidate on the copy, 9241, then fixture `read` and `cook-again` | 0 | Every page is as it was saved. The copy takes a new cook |
| `sha256sum` of the running file, after this and the [prior build](#prior-build) | 0 | `7a920773…`, and no other file beside it |
| `reset-password` and `migrate` on the copy | 0 | `sessions_ended: 2`, `version: 1` |

**Operator gap** · No page of the app makes, shows or restores a backup. Whoever runs the installation uses the [commands](install.md#operator-commands).

### Prior build

As in [Go back to an earlier build](install.md#go-back-to-an-earlier-build), from `backend/` of the prior build. The fixture ran from the branch of this report, because `--one-build-only` is new there, and the last `restore` from the candidate.

| Command | Exit | Result |
| --- | --- | --- |
| `git worktree add --detach <folder> 6ef3ab1f`, `uv sync --frozen` | 0 | The build |
| `verify` of the candidate's archive | 0 | `version: 1` |
| `restore --to <unused path>` | 0 | Its own copy |
| Start on 9242, then `curl /api/health` | 0 | `"build":"6ef3ab1f…"` |
| Fixture `read` and `cook-again`, with `--one-build-only asked` | 0 | Every page is as it was saved, apart from `asked`. The copy takes a new cook |
| And back: `backup` of that copy, `restore` with the candidate, start on 9241 | 0 | It lists both cooks |

**First failure** · Without that option `read` exits 1 at the page of the cook session. Since [#481](https://github.com/dylanmccoy/stockpot/pull/481) that page has the field `asked`, which the prior build does not know. A comparison of all ten pages found no other difference. It is no fault: `asked` is worked out for each reply and not stored. The step of the test now takes the name of a field that only one build has.

### Refused files

Both builds share a database version, so these files are synthetic. Each is a copy of the backup with one change.

| Change | Start on 9244 | The file afterwards |
| --- | --- | --- |
| Another version name | Exit 1: “Refusing an unrecognized or incompatible database”, with the path. Nothing listens | `d18f6140…` before and after. No other file beside it |
| One table more | The same, with “unexpected table another” | `5d404a1a…` before and after. No other file beside it |

### Scheduled backup

The app keeps this schedule itself: `run` of [`deploy/platform.sh`](operations.md#commands) makes the backup at `STOCKPOT_BACKUP_TIME`. Windows would only start `run`, so here it was started by hand. No timer, task or address of this PC was changed.

| Command, as in [Household operation](operations.md) | Exit | Result |
| --- | --- | --- |
| `install --checkout <candidate> --commit 86ca75a7…` | 0 | `state: stopped` |
| `restore --archive <the backup from Recovery>` | 0 | A database with the records of the first cook |
| `run`, with `STOCKPOT_BACKUP_TIME=05:52` | Runs | `keeping … running` |
| `start` | 0 | `state: running` at 05:15:25, and one backup at once, because the restored database had none yet. That one does not count |
| `status`, after 05:52 | 0 | `backup: …/platform-20261227T105200312460Z.manifest.json` |
| `cat run/backup.json` | 0 | `"tried"` and `"good"` at `2026-12-27T05:52:00-05:00`, `"problem": null` |
| `verify` of that backup | 0 | `version: 1`, `build: 86ca75a7…`. It has the recipe, both bought items and the cook |
| `stop --all` | 0 | Nothing runs any more |

A backup that is due within half an hour of the last one waits until that time is over.

### Update and back

A household installation of the prior build, on 9247 with throwaway paths. Its records are the backup in `~/.cache/stockpot/queue/R01B1/handoff/archives/`, which the prior build made after its first cook. Commands are those of [Household operation](operations.md). One session was opened before the update and used after each step.

| Command | Exit | Result |
| --- | --- | --- |
| `install --commit 6ef3ab1f…`, `run`, `restore`, `start` | 0 | It runs the prior build. Every page is as it was saved |
| `update --commit 86ca75a7…` | 0 | The app names `86ca75a7…`, on the same database file, after one more backup. The session still opens it |
| Fixture `read` and `cook-again`, with `--one-build-only asked` | 0 | Every page is as it was saved. One new cook |
| `rollback` | 0 | The app names `6ef3ab1f…`. The session still opens it, and it lists both cooks |
| `update` to `86ca75a7…` again | 0 | “is built already”. The session and both cooks are there |

**`run` stays the old one** · `update` changes the app and what supervises it. `run` itself, which Windows starts, stays until it ends:

| Moment | `run` | Supervisor | App |
| --- | --- | --- | --- |
| After the update | `6ef3ab1f` | `86ca75a7` | `86ca75a7` |
| After `stop --all`, `run` and `start` | `86ca75a7` | `86ca75a7` | `86ca75a7` |

So an installation made with the earlier candidate gets all of [#479](https://github.com/dylanmccoy/stockpot/pull/479) only after `stop --all` or a restart of Linux.

**First failure** · The first run listed no processes, because the script did not find them. Everything else passed. These tables are the rerun, on a new installation.

### Full disk and failed updates

**Full disk** · A household installation on a disk of 2.5 GB in memory, with the same backup. The disk was then filled up. The last block of each log was filled too. `kill -9` hit the app, and later its supervisor. Each look came 25 s after that.

| Moment | Prior build `6ef3ab1f` | Candidate |
| --- | --- | --- |
| The disk is full | Saved records can be read. A save gets 500 | The same. The 500 now says “Something went wrong on the server.” |
| `backup` | Exit 1, “database or disk is full” | The same |
| `kill -9` of the app | **`run`, the supervisor and the app are gone** | The app is back. Records can be read, and a save gets 500 |
| `kill -9` of the supervisor | Already gone | Both are back. `status` still shows the old start time of the app, until there is room |
| Room again | Nothing runs | A save and a `backup` succeed without a restart by hand |

**Failed updates** · On the candidate, with `run` of the candidate.

| `update` | Exit | Result |
| --- | --- | --- |
| To a commit whose page cannot be built | 1 | `releases` holds what it held before, and the size of the installation is unchanged. The app goes on, and so does the session |
| With 150 MB left, to a release that needs more | 1 | “No space left on device”. 150 MB are free again, nothing of the release is left, and a save succeeds |

**First failure** · In the first run on a full disk the prior build stayed up as well, so that run proved nothing. The last block of each log still had room for a few lines. The table is the rerun, which fills those blocks too.

### Tests

| Command, from `backend/` | Exit | Result |
| --- | --- | --- |
| `uv run pytest -n 6 --dist worksteal -rf -o addopts= tests/test_platform_r01b1.py tests/test_platform_f03.py tests/test_platform_persistence_contract.py tests/test_platform_p05.py tests/test_platform_p18.py tests/test_platform_p19.py` | 0 | 126 passed |
| `uv run pytest -n 6 --dist worksteal -rf -o addopts= tests/test_platform_h03.py`, the household deployment | 0 | 98 passed |
| `uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json` | 0 | 5 of 5 as expected |

The tests ran in the branch of this report, and the benchmark on the candidate. The product code of the branch is that of the candidate: `git diff --stat 86ca75a7 HEAD -- backend frontend deploy` names only `test_platform_r01b1.py`.

### Not checked here

| What | Where |
| --- | --- |
| Busy or interrupted queue, damaged backups, repeated requests, separate households | [R01B2](tickets/R01B2.md) |
| Whole journeys in a browser, evaluation | [R01C1](tickets/R01C1.md) |
| Cooking, tablets, WebKit, accessibility | [R01C2](tickets/R01C2.md) |
| The Windows task, the private address, a start with nobody signed in | The [switch from v1](operations.md#switch-from-v1) |

### Handoff to R01B2

- **Ready to use** · `~/.cache/stockpot/queue/R01B-2/handoff/` is what the script below left. No app runs on it.
  - `live/platform.sqlite` · The candidate's database, after the first cook. It matches `saved.json`, apart from sessions.
  - `archives/` · Its backup.
  - `prior-copy/platform.sqlite` · The same records in the prior build, with a second cook.
  - `candidate/`, `prior/` · Both builds.
- **A new one** · Save this as `handoff.sh`. Run `ROOT=<new folder> CHECKOUT=<checkout of main> bash handoff.sh`, both as absolute paths. The candidate's own copy of the test lacks `--one-build-only`. It ended with exit 0. `PORT` and `PRIOR_PORT` choose other ports.
- **Account** · `alice`, with the password in the test file. The steps `read`, `compare` and `cook-again` need the records as `fill` left them.

```sh
#!/usr/bin/env bash
set -eu
CANDIDATE=86ca75a713b9f47bf28cdf8249c65d063c7077ea
PRIOR=6ef3ab1f8583e95b70f98a37fd2173d4b075914b
: "${ROOT:?a folder that does not exist yet}" "${CHECKOUT:?a checkout with backend/tests/test_platform_r01b1.py}"
[[ $ROOT == /* && $CHECKOUT == /* && ! -e $ROOT ]] || { echo "Use absolute paths, and a new ROOT" >&2; exit 2; }
PORT=${PORT:-9245} PRIOR_PORT=${PRIOR_PORT:-9246}
trap 'kill ${APP:-} ${OLD:-} 2> /dev/null || true' EXIT
for name in $(compgen -e STOCKPOT_ || true); do unset "$name"; done
export STOCKPOT_PLATFORM_REGISTRATION_CODE=fixture-code
mkdir -p "$ROOT"/{live,prior-copy}

# Both builds
git -C "$CHECKOUT" worktree add --detach "$ROOT/candidate" "$CANDIDATE"
git -C "$CHECKOUT" worktree add --detach "$ROOT/prior" "$PRIOR"
for build in candidate prior; do (cd "$ROOT/$build/backend" && uv sync --frozen); done
(cd "$ROOT/candidate/frontend" && npm ci && npx vite build --config vite.platform.config.ts)

serve() {  # <build> <database> <port>
  cd "$ROOT/$1/backend"
  STOCKPOT_PLATFORM_DB="$2" exec .venv/bin/python -m uvicorn platform_app.main:from_environment --factory \
    --host 127.0.0.1 --port "$3" >> "$ROOT/$1.log" 2>&1
}
ready() {  # <port> <process>: the app that answers has to be the one just started
  curl -fsS --retry 40 --retry-delay 1 --retry-connrefused "http://127.0.0.1:$1/api/health"
  echo
  kill -0 "$2"
}
step() { (cd "$CHECKOUT/backend" && uv run python -m tests.test_platform_r01b1 "$@" --saved "$ROOT/saved.json"); }
admin() { (cd "$ROOT/$1/backend" && uv run python -m platform_app.admin "${@:2}"); }

# Clean start with the built page, first import, purchase and first cook
export STOCKPOT_PLATFORM_FRONTEND="$ROOT/candidate/frontend/dist-platform"
serve candidate "$ROOT/live/platform.sqlite" "$PORT" & APP=$!
ready "$PORT" "$APP"
step fill --address "http://127.0.0.1:$PORT"
step inventory --database "$ROOT/live/platform.sqlite"

# Restart
kill "$APP"; wait "$APP" || true
serve candidate "$ROOT/live/platform.sqlite" "$PORT" & APP=$!
ready "$PORT" "$APP"
step compare --database "$ROOT/live/platform.sqlite"
step read --address "http://127.0.0.1:$PORT"

# A copy for the prior build, while the candidate runs. It does not know the field `asked` of a cook session
admin candidate backup --database "$ROOT/live/platform.sqlite" --archives "$ROOT/archives"
unset STOCKPOT_PLATFORM_FRONTEND
admin prior restore --archive "$(ls "$ROOT"/archives/*.manifest.json)" --to "$ROOT/prior-copy/platform.sqlite"
serve prior "$ROOT/prior-copy/platform.sqlite" "$PRIOR_PORT" & OLD=$!
ready "$PRIOR_PORT" "$OLD"
step read --address "http://127.0.0.1:$PRIOR_PORT" --one-build-only asked
step cook-again --address "http://127.0.0.1:$PRIOR_PORT" --one-build-only asked
```

## Busy queue, staged restore, replay and isolation

[R01B2](tickets/R01B2.md), run on 2026-12-27 from 10:17 UTC, with real processes. “Step” is `uv run python -m tests.test_platform_r01b2`, from `backend/`. The [transcripts and scripts](https://github.com/dylanmccoy/stockpot/pull/489) are in comments of the pull request. The queue is a stand-in of the test on port 9250. No request went to the real one.

| Evidence | Result |
| --- | --- |
| [Prior build](#prior-build-on-its-copy) | Passed |
| [Purchase and cook while the queue is held](#purchase-while-the-queue-is-held) | Passed |
| [Crash and restart](#crash-and-restart) | Passed |
| [Staged restore](#staged-restore) | Passed |
| [Replay in the copy](#replay-in-the-copy) | Passed |
| [Isolation in the copy](#isolation-in-the-copy) | Passed |
| [AI off, and deleted imports](#ai-off-and-deleted-imports) | Passed, also with a [worker started by hand](#a-worker-started-by-hand) |
| [A backup from before sending](#a-backup-from-before-sending) | The risk is real. The guide now has the steps |
| [Learned preferences](#learned-preferences) | Passed |
| [Tests](#tests-of-this-slice) | 151 passed |

**Records** · Alice and Carol share a household. Bob has his own. One page is imported twice and a diagram is asked for, so three requests wait: two import checks and one diagram. The handoff's database already had butter and no request, so this one is new.

| Moment | Butter | Requests |
| --- | --- | --- |
| Imports and diagram saved. **Backup 1** | None | 3 waiting |
| Worker sends, queue holds them | None | 3 `submitted` |
| Two packs of 500 g bought | 1,000 g | Still running |
| Sauce batch cooked. It takes 800 g and saves 600 g of sauce. **Backup 2** | 200 g | Still running |
| In the copy of backup 2, the pasta is cooked too | 50 g | Unchanged |

### Prior build on its copy

`verify` and `restore` with `6ef3ab1f` on the backup of the [handoff](#handoff-to-r01b2) exit 0. It starts on 9256, `/api/health` names `6ef3ab1f…`, and after a new sign-in every page is as it was saved, apart from the field [`asked`](#prior-build).

### Purchase while the queue is held

| Command | Exit | Result |
| --- | --- | --- |
| Step `fill`, then `platform-worker.sh start` | 0 | The queue has 3 jobs, all held as `running` |
| Step `buy` | 0 | 1,000 g butter. All 3 requests still `submitted` |
| Step `cook` | 0 | 200 g butter and 600 g sauce. All 3 still `submitted` |

### Crash and restart

`kill -9` of the app, the supervisor, the worker and its child.

| Command | Exit | Result |
| --- | --- | --- |
| `platform-worker.sh status` | 3 | Stopped |
| Start of the app, then the comparison of every table, before anyone signed in | 0 | `different: nothing` |
| `platform-worker.sh start`, then step `read` | 0 | 200 g butter, and 3 requests `submitted` |
| Jobs at the queue | 0 | The same 3, by ID and key |
| At the end, once the queue let them go | 0 | All 3 `complete`, and still 3 jobs |

### Staged restore

`uv run python -m platform_app.admin restore`, with the app running and each `--to` a path that did not exist.

| Backup | Exit | Result |
| --- | --- | --- |
| One byte changed | 1 | “Snapshot digest/size mismatch”. The folder was not created |
| Cut short | 1 | The same |
| A stored page damaged | 1 | “Corrupt compressed blob”. The folder was not created |
| Another version name | 4 | “Incompatible platform schema … Use the build that created it.” The folder was not created |
| Backup 2 | 0 | `sessions_ended: 13` |
| Backup 1 | 0 | `sessions_ended: 3` |

- The digest of the running file was `cd1a31ba…` before and after all of them.
- **Compared with the running file** · Only the sessions of the copy of backup 2 differ. Recipes, revisions, purchase, stock, the open meal, requests and references are the same.
- **Observations** · 16, as the backup's manifest says.
- **Shared page** · Both imports still refer to the one stored page, and it can be read.
- **Open meal** · The sauce is recorded and the pasta is still to do.
- **Requests** · All 3 name the same job and key as before.

### Replay in the copy

In the copy of backup 2 on 9253, with local AI off.

| Command | Exit | Result |
| --- | --- | --- |
| An old session on the running app, then on the copy | 0 | 200, then 401 |
| Step `read`, after a new sign-in | 0 | 200 g butter and 600 g sauce |
| Step `repeat`: import, purchase and sauce batch with their saved keys | 0 | The first replies again. Still 200 g and 600 g |
| Comparison of every table | 1, as expected | `different: sessions`, from signing in. No import, purchase, credit or observation was added |
| Step `finish` | 0 | The pasta takes 150 g. 50 g left |
| Step `repeat` again | 0 | The first replies. Still 50 g |

The same keys with another request get 409 (`test_repeated_requests_change_nothing_in_the_copy`).

### Isolation in the copy

Step `apart` exits 0 as Bob. It stops at the first answer that is not 404. The other two rows are `test_only_a_new_sign_in_opens_the_copy` and `test_people_and_households_stay_apart_in_the_copy`.

| Who | Gets |
| --- | --- |
| Nobody signed in | 401 for the import, the purchase and the meal |
| Bob, from another household, with Alice's IDs | 404 for the import, its page, its check, the recipe, the diagram, the cook and its record. The same for his writes and cancellations. His own lists are empty |
| Carol, from the same household | The shared records, without Alice's personal choices |

### AI off, and deleted imports

`STOCKPOT_PLATFORM_INFERENCE_VERIFICATION=disabled`, in the copy of backup 2. The waiting requests are those in the copy of backup 1.

| What | What the app says |
| --- | --- |
| `platform-worker.sh start` | `inference disabled; no worker started` |
| A request that waits or was sent | Its state, on the import or diagram, and that AI is off. One that waits can still be cancelled |
| Delete one import of the page | `source_deleted: true`, `blob_deleted: false`, `remaining_blob_references: 1`. Nothing about the queue. Its check answers 404 |
| Delete the second import | The page is removed (`test_a_deleted_import_claims_no_cancellation`) |

**What can still be told** · Only the database keeps the job of a deleted import. Step `jobs` reads it.

| Moment | State here | Job | Cancellation |
| --- | --- | --- | --- |
| Deleted with AI off | `cancelled` | `job-1`, still running at the queue | `requested` |
| Worker on again | `cancelled` | `job-1`, still running at the queue | `unconfirmed` |
| Queue stopped the job before it ran | `cancelled` | Stopped | `confirmed`, only in the test |

### A backup from before sending

Backup 1 was made while all 3 requests waited. The queue has had them since.

| Copy of backup 1 | Jobs at the queue |
| --- | --- |
| AI off: `platform-worker.sh start` starts nothing | 3 |
| Compared: the 3 waiting keys are at the queue already, so all are cancelled in the app. Then the worker starts | 3 |
| **Not compared**: the worker starts at once | 6. Jobs 4 to 6 have the keys of jobs 1 to 3 |

- **Risk** · The queue may do the same work twice. A queue that recognizes a repeated key makes no second job (`test_a_copy_from_before_sending_can_send_twice`). Whether the real one does was not checked.
- **Household installation** · The same on 9255: `restore` and `start` sent 3 requests at once. With AI off in the operator file nothing was sent, all 3 were cancelled in the app, and nothing followed after AI was on again.
- **Guide** · It said to start the worker straight away. It now says to [compare the requests](install.md#compare-the-ai-requests-of-a-backup) first.

### A worker started by hand

On the earlier candidate it sent what waited, although AI was off: [R01B2-G1](followups.md#bugs-and-gaps), fixed in [#477](https://github.com/dylanmccoy/stockpot/pull/477). On this candidate it sends nothing.

Three requests wait. Each row follows the one before.

| Command | Result | Jobs at the queue |
| --- | --- | --- |
| `platform-worker.sh start`, AI off | `inference disabled; no worker started`, exit 0 | 0 |
| `uv run python -m platform_app.worker`, AI off | `inference disabled; no worker started`, exit 0 | 0. On the earlier candidate 3 |
| `platform-worker.sh start`, AI on | Runs | 3 |

### Learned preferences

By the tests. The first row is a new installation. The other two are restored copies.

| Check | Result |
| --- | --- |
| No evidence | Nothing is suggested |
| Rebuild with changed rules | A choice made by hand stays. What was reset does not come back. Both publishers of a cup weight keep their label |
| Stock that was not tracked for a while | The app asks for a count |

### Tests of this slice

| Command, from `backend/` | Exit | Result |
| --- | --- | --- |
| `uv run pytest -n 6 --dist worksteal -rf -o addopts= tests/test_platform_r01b2.py tests/test_platform_r01a.py tests/test_platform_p05.py tests/test_platform_p25.py tests/test_platform_preferences.py tests/test_platform_p18.py` | 0 | 151 passed |
| `uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json` | 0 | 5 of 5 as expected |
| All backend tests, in CI on the candidate | 0 | 11,422 passed: 11,375 in the five `backend` shards of [CI](https://github.com/dylanmccoy/stockpot/actions/runs/52093048863) and 47 in `backend-checks` of [Checks](https://github.com/dylanmccoy/stockpot/actions/runs/52093048786) |

The tests ran in the branch of this report, like [those of R01B1](#tests). The benchmark is the run named there. CI ran on main at the candidate itself.

### First failures

None of these was a fault of the product. All but the last are from the earlier candidate, and their corrections were in the scripts from the start this time.

| First | Then |
| --- | --- |
| The first rehearsal passed each check but did not end, because its stand-in queue waited for itself. It had no diagram | Script corrected |
| The first comparison of two builds of the worker stopped, because the app of the first still had the port | The script waits for it |
| On this candidate: the prior build lacks the field `asked` | See [Prior build](#prior-build). The rehearsal ran once, after that correction |

### Handoff to R01C1

- **Candidate** · `86ca75a713b9f47bf28cdf8249c65d063c7077ea`, as under [Candidate](#candidate). Its built checkout is `~/.cache/stockpot/queue/R01B-2/candidate`. Use it read-only.
- **Same candidate** · The [command](tickets/R01.md#candidate-rules) from `86ca75a7` to `origin/main` named no file on 2026-12-27. If it names one, use the detached checkout.
- **Ready to use** · In `~/.cache/stockpot/queue/R01B-2/run2/`. No app runs on it. Copy a file before you use it.
  - `live/platform.sqlite` · 200 g butter, the open meal, and the 3 requests `complete`.
  - `archives-before/`, `archives-after/` · Backups 1 and 2.
  - `candidate/`, `prior/` · Both builds, without a built page.
  - A simpler database, with one cook and no request, is in [`handoff/`](#handoff-to-r01b2).
- **Accounts** · `alice`, `carol` and `bob`, with the password in the test file of [R01B1](../../backend/tests/test_platform_r01b1.py).
- **Late answers** · `queue --port <port>` is the stand-in queue. It reads `hold`, `release` and `show` from its input.
- **A new one** · From `backend/`:

  ```sh
  uv run python -m tests.test_platform_r01b2 queue --port <queue port>
  uv run python -m tests.test_platform_r01b2 fill --address http://127.0.0.1:<port> --saved <file>
  ```

  The app needs `STOCKPOT_PLATFORM_REGISTRATION_CODE=fixture-code` and `STOCKPOT_PLATFORM_INFERENCE_URL` on the queue's port. `buy` and `cook` follow with the same arguments.

| Still open | Where |
| --- | --- |
| A late AI answer after an edit, whole journeys in a browser, evaluation | [R01C1](tickets/R01C1.md) |
| Cooking, tablets, WebKit, accessibility | [R01C2](tickets/R01C2.md) |
| The independent repeat and the verdict | [R01D](tickets/R01D.md) |
| Whether the real queue recognizes a repeated key | Not planned. Nobody may use it here |

## Import, shopping and evaluation

[R01C1](tickets/R01C1.md), on 2026-12-27, on the [candidate](#candidate) `1079a0bc09b8085f83a7e888a06af7de5f605a37`. Every criterion passed. One [product fault](#a-lost-section) was found on the candidate before it, and is fixed in this one.

| Same for every journey | |
| --- | --- |
| Build | The candidate's own built page (`dist-platform`, all files together `7e7bc6e3…`), and its backend |
| Browser | Chromium 151.0.7922.34, from Playwright, without a window |
| System | As under [Environment](#environment) |
| Phone | 390 × 844 |
| Desktop | 1280 × 720 |
| Account | New for each test, in a household of its own: `fixture_<random>`. In `p20` it is `p20_done_<random>`. `isolation` has two, `alice_<random>` and `bob_<random>`, in two households |
| AI | A stand-in in the test server. No model ran |

### Where it ran

Each run had a new database, on `127.0.0.1` only. The folders are below `~/.cache/stockpot/queue/R01C1/runs/`.

| Run | Ports | Folder |
| --- | --- | --- |
| Browser journeys, test server and built page | 9261, 6401 | `c3-4` |
| `late.py`: stand-in queue, real app | 9262, 9263 | `c3/late` |
| `evaluate.sh`, test server and built page | 9264, 6404 | `c3/evaluate` |
| Walks, real app. The first try is in `c3` | 9265 | `c3-2`, `c3/keep` |
| Handoff script: candidate, prior build | 9266, 9267 | `c3-handoff` |
| Household installation that is updated | 9268 | `c3-update` |
| Backend tests | None | `c3-3/focused` |

### Journeys

The tests are from `d9d2775b`. “Both” is phone and desktop.

| Criteria | Test in `frontend/platform-e2e` | Size | Expected and observed |
| --- | --- | --- | --- |
| A1–A5, S12, S15 | `p03.spec.ts` “one corrected card of a noisy page …”, with AI off | Both | “Local AI is not configured.” Two candidates. One corrected card gives one recipe, which reopens with its origin, groups and steps in order. “First reading” still shows 2 onions after the correction to 3 |
| A6, A7, S14 | `p20.spec.ts` “shows a late comparison beside an unchanged draft” | Both | The cook wrote 25 g sugar and the page says 30 g. The draft keeps 25 g, also after a reload. The comparison shows 30 g |
| A7, S10 | `p07b.spec.ts` “regenerate and merge” | Both | “Apply regenerated fields” waits for a choice for Ingredients |
| A8, S27 | `p07b.spec.ts` “policy skip”, with the policy `uncertain` | Both | “No check was queued: the policy checks only uncertain drafts, and this one is complete.” |
| A9, A11 | `p07b.spec.ts` “check, notes and policy” | Both | Notes stand apart from the method. The core attempts stay 1 after two requests for notes |
| A13 | `p07b.spec.ts` “by touch at 390 px” | Phone | A used-up limit goes on only after the cook says so |
| A13 | `p07b.spec.ts` “by keyboard”, “extend after reload” | Desktop | The same |
| A14, A15, A18, S5, S30 | `r01c1.spec.ts` “a chosen alternative is bought once …” | Both | 60 g and the chosen 100 g are one line of 160 g butter. The garnish that was left out is absent. A lost reply is sent again with the same key, and the later count of 90 g stays |
| A16, S28 | `p18.spec.ts` “checked purchases are received once …” | Both | Each package counts once, also after a reload |
| A16, S25, S28 | `e05c.spec.ts` “the steak dinner is shopped by keyboard on desktop” | Desktop | Shopped with the keyboard alone, with a visible focus |
| S26, S28 | `e05c.spec.ts` “a one-off is shopped by touch at 390 px” | Phone | Shopped by touch, without a long press |
| A17 | `e09a.spec.ts` “edit and finish a dinner by keyboard” | Both | 40 g and 30 g were reviewed, and 70 g left stock |
| S34 | `r01c1.spec.ts` “a count, a purchase and a cook stand in one history of the food” | Both | Counted 80 g, added 500 g, removed 60 g, in one list |
| A19 | `p06.spec.ts` “history, independent variants and reversible archive” | Both | The comparison names the changed field. A variant is made, archived and brought back |
| A19–A21 | `r01c1.spec.ts` “restoring and editing recipes …” | Both | A cook that has begun keeps its step after the recipe was brought back to version 1. A new step in the variant leaves the original as it was |
| A22 | `p25.spec.ts` “learning controls …” | Both | A reset stays after the replay. Nothing had been learned here. The backend test below resets a learned value |
| A23, S1, S2, S24 | `isolation.spec.ts` “private drafts and conflicts clear on cancel and sign out” | Both | Register worked at the first try. The other household gets “Page not found” and 404, the old sign-in 401. The pasted words of an unsaved recipe are gone from the tab |
| A24, S13 | `p23b2.spec.ts` “joins a copied line …” | Desktop | Only reviewed cases are in the file |
| A24, S13 | `p23b2.spec.ts` “works on a phone by touch and by keyboard” | Phone | The file downloads by touch and by keyboard. [`evaluate.sh`](#evaluation) checks the content of a file of its own |

Two more ran by script, in the same browser:

| Criteria | Script and account | Where | Expected and observed |
| --- | --- | --- | --- |
| A6, A7, S14 | `late.py`, `alice` | The real app with `platform-worker.sh`, both sizes | The app and its 3 worker processes got SIGKILL while the queue held the request. After the restart the answer came. The draft said 25 g, the comparison 30 g. The queue had one job |
| A24–A26, S11, S13 | `evaluate.sh`, `eval_<random>` | The test server with the built page, phone only. Then the commands on the file | See [Evaluation](#evaluation) |

### By test only

No page shows these fully. The names are in the [ticket](tickets/R01C1.md#verification).

| Criteria | Result |
| --- | --- |
| A10 | Only the bad decision was sent again |
| A12, S27, S29 | An unknown active time is said to be unknown, and a reached limit says why nothing runs |
| A22 | A learned value that was reset does not come back |
| S17 | A replay changes no recipe and no learned preference |

### Evaluation

One page and one line were reviewed and exported on a phone. The file held no username, token or record ID.

| Check | Result |
| --- | --- |
| Two offline replays | The same scores for each case, `"deterministic": true` |
| Named in each report | Dataset `stockpot-challenges-1`, manifest `002acb74…`, baseline `recipe-cards/6`, code `1079a0bc`, offline |
| `2 glugs milk` as reviewed | 0 invented numbers, no critical failure |
| The same with “2 glugs = 60 ml” | 1 invented number, `invented_number` as critical failure |

`replay` ends with 0 also when a case fails. Read `critical_failures` and `passed` in its report.

The [P09](tickets/P09.md) comparison accounts for all 9 cases for each baseline: 5 scored and 4 excluded. The totals are those that P09 recorded.

| Baseline | Representative | Challenge | Regression |
| --- | --- | --- | --- |
| `platform_cards` | 2/2 | 2/2 | 1/1 |
| `library_recipe_scrapers` 15.14.0 | 1/2 | 0/2 | 0/1 |
| `existing_website_import` | 1/2 | 0/2 | 0/1 |

Excluded: `excl_unreviewed`, `excl_accepted_not_verified`, `excl_household_pref`, `sealed_pasta`.

### Walks of a cook

Not a criterion. The faults fixed before this candidate were near these journeys, so a script went through them on both sizes, in the app as installed. No page error, no request to another address and no 5xx.

| Walk | Steps | What it checked |
| --- | --- | --- |
| A dinner from page to leftovers of stock | 27 | Two recipes on a page, a corrected line, shopping, usual package sizes, stock with three spellings of a state, cook, Undo and Done again, history, versions, a variant, sign-out |
| Faults fixed in #480 to #485 | 9 | Half an emoji, Undo of an answer, order of steps, a long reason, a can under Needs attention, a first count, tracking, merging into a draft food |

### Tests

Typecheck, Vitest and the browser suite are jobs of the [CI run of the candidate](https://github.com/dylanmccoy/stockpot/actions/runs/52118765108) on main. The pull request of this slice adds only tests and docs, and its own run is there.

| Outcome | Job | Result |
| --- | --- | --- |
| Typecheck, `tsc -b` | `frontend-checks` | Passed |
| Vitest | `frontend` | 3,934 passed in 189 files |
| Full platform browser suite | `platform-browser`, 5 shards | 1,204 passed, 2 skipped |

The two skipped tests are “policy skip” on both sizes. They need another policy and ran [above](#journeys).

| Run here | Exit | Result |
| --- | --- | --- |
| Browser, AI off | 0 | 2 passed |
| Browser, policy `uncertain` | 0 | 2 passed |
| Browser, AI on, 23 files | 0 | 122 passed, 2 skipped as above |
| Backend, 14 files | 0 | 1,164 passed |

### First failures

| First | Then |
| --- | --- |
| `p07b` “check, notes and policy” failed 6 of 6 times on a new assertion: it expected the second attempt at notes to count on. A new request starts a new count | Assertion corrected, passed |
| `r01c1` “one history” failed 14 times before it was finished. It looked for a link, and then pressed “Finish” within a second of “Cook”, which the app takes for a second press of “Cook” | The test presses again, passed 10 of 10. These counts were read on screen, and no log was kept |
| `late.py` ended twice with “never: the late answer is in”. Its page had the step in a paragraph, so the stand-in's answer led to a second reading | Page corrected, passed |
| `evaluate.sh` stopped at a key that the replay report has one level deeper | Script corrected, passed |
| The walks needed several tries for their selectors and for two expected values. Four of their steps could not fail | Corrected, passed |
| On this candidate, on the phone, one step of each walk did nothing where the script tapped twice at one place within 0.7 s: “…” of a line where a message had just been closed, and an answer just after a field was filled without a key. The [new rule](followups.md#bugs-and-gaps) takes that for a double tap | The script waits 0.8 s between taps, as a person does. Passed. Eight quick ticks in a row all counted |

None of these was a fault of the product.

### A lost section

On the earlier candidate `86ca75a7`, with a phone and a second device:

1. A recipe has “200 g flour”, “50 g sugar” in the section “Topping”, and the step “Bake.”
2. The phone opens Edit recipe and changes only the title.
3. The other device renames “Topping” to “Glaze”, gives the flour the section “Crust” and the step the section “Oven”, and saves.
4. The phone saves, presses “Keep my draft against this revision” and saves.

| Build | Then |
| --- | --- |
| `86ca75a7` | No line has a section, and the page does not say so |
| `1079a0bc`, with [#490](https://github.com/dylanmccoy/stockpot/pull/490) | Each line has its new section on both sizes, and the page names the lines |

It is [R01C1-G1](followups.md#bugs-and-gaps), and one reason for the new candidate.

### Limitations met here

- **Lines nobody can read for sure** · Of 325 everyday lines, 210 are `read` and 115 `unclear`. No line has a `gap`. An unclear line waits for the cook and is not guessed.
- **Two quick taps at one place** · Within 0.7 s the second does nothing on something that was not there at the first. So “…” of a line does not open right after a message was closed on top of it. Tap again.
- **Reasons of the AI check** · Why a check was skipped, its limits and its time are shown only in dev mode, under Tools.

### Run it again

The scripts are in two comments of the pull request, [journeys](https://github.com/dylanmccoy/stockpot/pull/488#issuecomment-8122434150) and [walks](https://github.com/dylanmccoy/stockpot/pull/488#issuecomment-8122434495), and with all output in `~/.cache/stockpot/queue/R01C1/`. `CANDIDATE=<folder of a build>` and `CHECKOUT=<checkout with the tests>` choose others. Each command needs a new folder.

```sh
bash scripts/journeys.sh <folder>
python3 scripts/late.py <folder>
bash scripts/evaluate.sh <folder>
bash scripts/walk.sh <folder>
WALK=./walk-fixes.mjs bash scripts/walk.sh <folder>
WALK=./walk-keep.mjs bash scripts/walk.sh <folder>
bash scripts/focused.sh <folder>
CANDIDATE=<sha, not a folder> CHECKOUT=<checkout of main> ROOT=<folder> bash scripts/handoff.sh
NEW=<sha> CHECKOUT=<checkout of main> bash scripts/update.sh <folder>
```

### Handoff to R01C2

- **Candidate** · Unchanged, `1079a0bc09b8085f83a7e888a06af7de5f605a37`, in `~/.cache/stockpot/queue/candidate-3`. Use it read-only.
- **Same candidate** · The [command](tickets/R01.md#candidate-rules) from `1079a0bc` to `origin/main` and to this branch named no file on 2026-12-27.
- **Engineering scenarios** · All eight are pending. None ran here.

| Not run here | Note |
| --- | --- |
| WebKit, on every size | iPhones use it, so it matters most |
| Tablet, for every journey above but `e09a` | `e09a` passed on it |
| Phone, for the dinner shopped by keyboard. Desktop, for the one-off meal shopped by touch | One size each |
| Real devices and accessibility tools | Also U22-G1 |
| Recovery from a conflict in the editor | Only [this one](#a-lost-section) ran |

## Limitations

For whoever uses this release.

- **It starts empty** · Recipes from v1 are not moved.
- **Recovery needs a terminal** · No page of the app makes or restores a backup.
- **Backups are on the same disk as the data** · A copy on another machine is not included.
- **A restored backup can ask the local AI for the same work twice** · [Compare its requests](install.md#compare-the-ai-requests-of-a-backup) before you turn local AI on. No record is doubled.

| Gap | What the report says |
| --- | --- |
| [E03A1-G3](followups.md#bugs-and-gaps) | The check of a diagram can refuse an amount that the recipe does give, such as “60 g of Irish butter”. Change the step to plain words, such as “Use 60 g butter, then the rest.” |
| [E03A1-G5](followups.md#bugs-and-gaps) | When a step says “1 cup flour” and the ingredient is in grams, the check of a diagram refuses the share, even if the app knows what a cup weighs. Write the grams in the step, as in “Use 120 g flour, then the rest.” |
| [E03A1-G6](followups.md#bugs-and-gaps) | A suggested diagram can misread an amount: “Melt 60 g butter. Keep back 20 g.” becomes 60 g and 40 g. Compare the amounts with the steps before you approve it. |
| [E03B2-G2](followups.md#bugs-and-gaps) | If pictures are turned on while the local AI cannot see them, it may invent what a picture says. Pictures are off unless the operator turns them on. Compare each number with the picture. |
| [B04-G1](followups.md#bugs-and-gaps) | Text that was removed for good can stay in unused parts of the database file and in backups. No page shows it. Keep both private. |
| [T04-G1](followups.md#bugs-and-gaps) | An imported page can lack steps, ingredients or section names, or have lines that are no part of the recipe. Most such imports wait for a check, but [some losses go unnoticed](tickets/B03B.md#what-no-rule-sees). Compare a new recipe with its page before you cook it. |
| [T05-G1](followups.md#bugs-and-gaps) | Unusual wording can be read wrong: “2 bowls strawberries” becomes 2 of “bowls strawberries”, and “1 and 1/2 onions” becomes 1. Open the ingredient and correct its amount and food. |
| [Credentials](import.md) | A page that is pasted or uploaded is refused when it seems to hold a password or key, as about 13% of public pages do. Import its link, or paste only its text. |
| [U22-G1](followups.md#bugs-and-gaps) | Two very quick swipes back can leave a page without the question about an unsaved photo. On an iPhone, a swipe back can leave the page when a sheet has opened by itself. After a sheet is closed, Forward does nothing once, or no longer goes where it went before. Save a photo before you go back. |
| [F02-G2](followups.md#bugs-and-gaps) | Now and then a page froze in an automated test. The cause is unknown, and nobody has seen it on a device. Reload the page. |
| [H03-G1](followups.md#bugs-and-gaps) | Three things wait for the switch from v1: the real private address, the start by Windows and a start with nobody signed in. Keep v1 installed until they pass. Nobody has tried the way back to v1. |

Tried on the candidate, and still true:

- E03A1-G3 and E03A1-G5, with the advice in each.
- E03A1-G6, as far as the check goes: it accepts 60 g and 40 g for that step. No model made the suggestion.
- Both examples of T05-G1.
- A pasted page with a password field is refused, and its text alone, pasted as plain text, is not. Text that itself holds a password is refused too. The 13% was not measured again.
- Pictures are off without a setting.

**First failure, on the earlier candidate** · The first run stopped before any of these checks, because the script registered with the wrong code. On this candidate they ran once.

The rest is taken from the register.
