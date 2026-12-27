# Release report

[Planning index](README.md) · [Candidate rules](tickets/R01.md#candidate-rules) · [Release checks](README.md#release-checks)

One report for all release slices. Each one adds its own section. Only [R01D](tickets/R01D.md) gives the verdict.

| Slice | Result |
| --- | --- |
| [R01B1](tickets/R01B1.md) · installation, restart, recovery | Every check passed on 2026-12-27, one after a [correction of the guide](#startup). No product fault found |
| [R01B2](tickets/R01B2.md) · busy queue, staged restore, replay, isolation | Every check passed on 2026-12-27. One [product fault](#a-worker-started-by-hand) found, fixed after this candidate |
| [R01C1](tickets/R01C1.md), [R01C2](tickets/R01C2.md), [R01D](tickets/R01D.md) | Open |

## Candidate

| | Commit | Location |
| --- | --- | --- |
| **Candidate** | `6ef3ab1f8583e95b70f98a37fd2173d4b075914b` | `~/.cache/stockpot/queue/R01B1/candidate` |
| **Prior build** | `cd7d0fe47581b57d263dcc443a216a791a86a6b3`, the last commit before [#474](https://github.com/dylanmccoy/stockpot/pull/474) | `~/.cache/stockpot/queue/R01B1/prior` |

- Both are detached worktrees. The last change of product code before the candidate is `a74de44a` (#474).
- The gap sweep was done at `013cb976` on 2026-12-26. Since then only U18 and B17 merged.
- Both builds have database version 1, with the identity `fbf061440672fca93164161ed04cb3383f5e48945155bb7dba084a9fc958097f`. Each opened a file that the other had written to.

### Environment

| Part | Version |
| --- | --- |
| System | Ubuntu 24.04.4 on WSL 2, Linux 6.18.33.2 |
| Backend | Python 3.13.15, SQLite 3.53.1, uv 0.12.5, FastAPI 0.141.1, uvicorn 0.52.4, SQLAlchemy 2.0.52, Pydantic 2.13.5 |
| Frontend | Node 24.19.0, npm 11.17.0, Vite 5.4.21, TypeScript 5.9.3, React 19.3.1 |

The lock files name every other package. From the root of the candidate:

```sh
sha256sum backend/uv.lock frontend/package-lock.json backend/tests/fixtures/selection_p20.json
git rev-parse 6ef3ab1f:backend/tests/fixtures
```

| Input | Digest |
| --- | --- |
| `backend/uv.lock` | `c899d7a4833e1eaaa2acb4005b34f3a9db855f52b898081815b765b89972149e` |
| `frontend/package-lock.json` | `c9e7e96b41f24501b410a6e80a6ca4670fbe99f8f96922ee9c6a3cce0ee029c6` |
| Datasets, all of `backend/tests/fixtures` | Git tree `ed77f632504c657e237dcba316ef18854f1aea29` |
| `selection_p20.json`, the dataset that this slice ran | `e5b75274323feb827eb7c3ee4b3d763e30b34b80bb7d1db1f7b7bad496368312` |
| The page of the first import | `d422d8e4ff9f94e509d8e3afaa2329d63cd8a7decfff825141a8252f4e0b6395` |

The page is `PAGE` in [`test_platform_r01b1.py`](../../backend/tests/test_platform_r01b1.py). It is invented: two recipes with a story and a comment line around them. The candidate does not have that test yet, so run this from `backend/` of main:

```sh
uv run python -c "import hashlib; from tests.test_platform_r01b1 import PAGE; print(hashlib.sha256(PAGE.encode()).hexdigest())"
```

### Configuration

Every path was unused before. All data is synthetic. Ports are on `127.0.0.1` only.

| Installation | Port | Database, below `~/.cache/stockpot/queue/R01B1/run1/` |
| --- | --- | --- |
| Candidate, with the built page | 9199 | `live/platform.sqlite` |
| Development page of the candidate | 6379, with `PLATFORM_API_TARGET` on 9199 | None |
| Candidate on the staged copy | 9200 | `staged/platform.sqlite` |
| Prior build on its own copy | 9201 | `prior/platform.sqlite` |
| Candidate as a [household installation](operations.md) | 9202 | `household/data/` |
| Refused files | 9203, never opened | `refused-version/`, `refused-table/` |
| Handoff script: candidate, prior build | 9210, 9211 | `../handoff/live/`, `../handoff/prior-copy/` |

| Setting | Value |
| --- | --- |
| `STOCKPOT_PLATFORM_DB` | The path above |
| `STOCKPOT_PLATFORM_REGISTRATION_CODE` | A throwaway code. Not set for the household installation |
| `STOCKPOT_PLATFORM_FRONTEND` | `frontend/dist-platform` of the build, on 9199 and 9201 |
| `STOCKPOT_PLATFORM_INFERENCE_URL` and the other inference settings | Not set anywhere |
| `STOCKPOT_TAILSCALE` | `/bin/false`, so that nothing could reach the real one |

## Installation, restart and recovery

[R01B1](tickets/R01B1.md), run on 2026-12-27 from 04:57 UTC. “Fixture” is `uv run python -m tests.test_platform_r01b1`, with the arguments under [Handoff](#handoff-to-r01b2). The [transcripts](https://github.com/dylanmccoy/stockpot/pull/475) are in comments of the pull request, without lists of packages. The backup of [Recovery](#recovery) was made after the restart and before the second cook.

| Check | Result |
| --- | --- |
| [Startup](#startup) | Passed |
| [Disabled AI and first import](#disabled-ai) | Passed |
| [Restart with records](#restart) | Passed |
| [Recovery into a copy](#recovery) | Passed |
| [Prior build](#prior-build) | Passed |
| [Refused files](#refused-files) | Passed |
| [Scheduled backup](#scheduled-backup) | Passed |
| [Tests](#tests) | 126 passed |

### Startup

The [installation guide](install.md) on an unused path.

| Command | Exit | Result |
| --- | --- | --- |
| `uv sync --frozen` | 0 | 85 packages |
| `npm ci`, then `npx vite build --config vite.platform.config.ts` | 0 | `dist-platform/platform.html` |
| `uv run uvicorn platform_app.main:from_environment --factory --host 127.0.0.1 --port 9199` | Runs | “Application startup complete” |
| `curl /api/health` | 0 | 200, `"build":"6ef3ab1f…"` |
| `curl /` and each file that it names | 0 | 200 |
| `curl /api/recipes`, signed out | 0 | 401 |
| `npx vite --config vite.platform.config.ts --port 6379` | Runs | The page answers and reaches the API |

Chromium signed in at phone width on 9199 and 6379 and showed the recipe. It sent nothing to another address, and the page had no error.

**First failure** · In a fresh checkout `npx vite build --config vite.platform.config.ts` exits 1: “Cannot find package `@tailwindcss/vite`”. The guide did not say to run `npm ci` first. It does now. With `npm ci` the same command exits 0.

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
| `kill -TERM` of the app | 0 | “Application shutdown complete”, and the port is free |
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
| Users, sessions | 1, 1 | 1, 1 | 1, 4 |

- `read` opens the purchase, stock with its history, the recipe, the import with its page, and the first cook. IDs, items and amounts are the same.
- `cook-again` first changes the recipe to 100 g butter and a new title. The new cook shows that. The first cook still shows its own revision, with 200 g butter.
- **Nothing ends with age** · No code deletes a source, record or observation because of its age. After a sign-in and a second cook ten years later, only the old session was gone (`test_nothing_goes_away_with_age`). Sessions end 30 days after their last use and join codes after a day.

### Recovery

With the app on 9199 running. Commands are `uv run python -m platform_app.admin <command>`, from `backend/` of the candidate.

| Command | Exit | Result |
| --- | --- | --- |
| `sha256sum` of the running file | 0 | `fb1b2c22…` |
| `backup` | 0 | `version: 1`, `build: 6ef3ab1f…` |
| `status --max-age-hours 30` | 0 | `age_hours: 0.00` |
| `verify` | 0 | The same archive |
| `restore --to <unused path>` | 0 | `sessions_ended: 2` |
| Candidate on the copy, 9200, then fixture `read` and `cook-again` | 0 | Every page is as it was saved. The copy takes a new cook |
| `sha256sum` of the running file, after this and the [prior build](#prior-build) | 0 | `fb1b2c22…`, and no other file beside it |
| `reset-password` and `migrate` on the copy | 0 | `sessions_ended: 2`, `version: 1` |

**Operator gap** · No page of the app makes, shows or restores a backup. Whoever runs the installation uses the [commands](install.md#operator-commands).

### Prior build

As in [Go back to an earlier build](install.md#go-back-to-an-earlier-build), from `backend/` of the prior build.

| Command | Exit | Result |
| --- | --- | --- |
| `git worktree add --detach <folder> cd7d0fe4`, `uv sync --frozen` | 0 | The build |
| `verify` of the candidate's archive | 0 | `version: 1` |
| `restore --to <unused path>` | 0 | Its own copy |
| Start on 9201, then `curl /api/health` | 0 | `"build":"cd7d0fe4…"` |
| Fixture `read` and `cook-again` | 0 | Every page is as it was saved. The copy takes a new cook |
| And back: `backup` of that copy, `restore` with the candidate, start on 9200 | 0 | It lists both cooks |

### Refused files

Both builds share a database version, so these files are synthetic. Each is a copy of the backup with one change.

| Change | Start on 9203 | The file afterwards |
| --- | --- | --- |
| Another version name | Exit 1: “Refusing an unrecognized or incompatible database”, with the path. Nothing listens | `9f5c1b8b…` before and after. No other file beside it |
| One table more | The same, with “unexpected table another” | `58ead440…` before and after. No other file beside it |

### Scheduled backup

The app keeps this schedule itself: `run` of [`deploy/platform.sh`](operations.md#commands) makes the backup at `STOCKPOT_BACKUP_TIME`. Windows would only start `run`, so here it was started by hand. No timer, task or address of this PC was changed.

| Command, as in [Household operation](operations.md) | Exit | Result |
| --- | --- | --- |
| `install --checkout <candidate> --commit 6ef3ab1f…` | 0 | `state: stopped` |
| `restore --archive <the backup from Recovery>` | 0 | A database with the records of the first cook |
| `run`, with `STOCKPOT_BACKUP_TIME=00:34` | Runs | `keeping … running` |
| `start` | 0 | `state: running` at 23:58:53, and one backup at once, because the restored database had none yet. That one does not count |
| `status`, after 00:34 | 0 | `backup: …/platform-20261227T053400493146Z.manifest.json` |
| `cat run/backup.json` | 0 | `"tried"` and `"good"` at `2026-12-27T00:34:00-05:00`, `"problem": null` |
| `verify` of that backup | 0 | `version: 1`, `build: 6ef3ab1f…`. It has the recipe, both bought items and the cook |
| `stop --all` | 0 | Nothing runs any more |

A backup that is due within half an hour of the last one waits until that time is over.

### Tests

| Command, from `backend/` | Exit | Result |
| --- | --- | --- |
| `uv run pytest -n 6 --dist worksteal tests/test_platform_r01b1.py tests/test_platform_f03.py tests/test_platform_persistence_contract.py tests/test_platform_p05.py tests/test_platform_p18.py tests/test_platform_p19.py` | 0 | 126 passed |
| `uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json` | 0 | 5 of 5 as expected |

The tests ran in the branch of R01B1. Its product code is that of the candidate: `git diff --stat 6ef3ab1f HEAD -- backend frontend deploy` names only the new test file.

### Not checked here

| What | Where |
| --- | --- |
| Busy or interrupted queue, damaged backups, repeated requests, separate households | [R01B2](tickets/R01B2.md) |
| Whole journeys in a browser, evaluation | [R01C1](tickets/R01C1.md) |
| Cooking, tablets, WebKit, accessibility | [R01C2](tickets/R01C2.md) |
| The Windows task, the private address, a start with nobody signed in, the way back to v1 | The [switch from v1](operations.md#switch-from-v1) |

### Handoff to R01B2

- **Ready to use** · `~/.cache/stockpot/queue/R01B1/handoff/` is what the script below left. No app runs on it.
  - `live/platform.sqlite` · The candidate's database, after the first cook. It matches `saved.json`, apart from sessions.
  - `archives/` · Its backup.
  - `prior-copy/platform.sqlite` · The same records in the prior build, with a second cook.
  - `candidate/`, `prior/` · Both builds.
- **A new one** · Save this as `handoff.sh`. Run `ROOT=<new folder> CHECKOUT=<checkout of main> bash handoff.sh`, both as absolute paths. It ended with exit 0. `PORT` and `PRIOR_PORT` choose other ports.
- **Account** · `alice`, with the password in the test file. The steps `read`, `compare` and `cook-again` need the records as `fill` left them.

```sh
#!/usr/bin/env bash
set -eu
CANDIDATE=6ef3ab1f8583e95b70f98a37fd2173d4b075914b
PRIOR=cd7d0fe47581b57d263dcc443a216a791a86a6b3
: "${ROOT:?a folder that does not exist yet}" "${CHECKOUT:?a checkout with backend/tests/test_platform_r01b1.py}"
[[ $ROOT == /* && $CHECKOUT == /* && ! -e $ROOT ]] || { echo "Use absolute paths, and a new ROOT" >&2; exit 2; }
PORT=${PORT:-9210} PRIOR_PORT=${PRIOR_PORT:-9211}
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

# A copy for the prior build, while the candidate runs
admin candidate backup --database "$ROOT/live/platform.sqlite" --archives "$ROOT/archives"
unset STOCKPOT_PLATFORM_FRONTEND
admin prior restore --archive "$(ls "$ROOT"/archives/*.manifest.json)" --to "$ROOT/prior-copy/platform.sqlite"
serve prior "$ROOT/prior-copy/platform.sqlite" "$PRIOR_PORT" & OLD=$!
ready "$PRIOR_PORT" "$OLD"
step read --address "http://127.0.0.1:$PRIOR_PORT"
step cook-again --address "http://127.0.0.1:$PRIOR_PORT"
```

## Busy queue, staged restore, replay and isolation

[R01B2](tickets/R01B2.md), run on 2026-12-27 from 06:40 UTC on `6ef3ab1f`, with real processes. “Step” is `uv run python -m tests.test_platform_r01b2`, from `backend/`. The [transcripts and scripts](https://github.com/dylanmccoy/stockpot/pull/476) are in comments of the pull request. The queue is a stand-in of the test on port 9230. No request went to the real one.

| Evidence | Result |
| --- | --- |
| [Prior build](#prior-build-on-its-copy) | Passed |
| [Purchase and cook while the queue is held](#purchase-while-the-queue-is-held) | Passed |
| [Crash and restart](#crash-and-restart) | Passed |
| [Staged restore](#staged-restore) | Passed |
| [Replay in the copy](#replay-in-the-copy) | Passed |
| [Isolation in the copy](#isolation-in-the-copy) | Passed |
| [AI off, and deleted imports](#ai-off-and-deleted-imports) | Passed with `platform-worker.sh`. [Fault](#a-worker-started-by-hand) in the worker started by hand |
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

`verify` and `restore` with `cd7d0fe4` on the backup of the [handoff](#handoff-to-r01b2) exit 0. It starts on 9236, `/api/health` names `cd7d0fe4…`, and after a new sign-in every page is as it was saved.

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

- The digest of the running file was `a3732005…` before and after all of them.
- **Compared with the running file** · Only the sessions of the copy of backup 2 differ. Recipes, revisions, purchase, stock, the open meal, requests and references are the same.
- **Observations** · 16, as the backup's manifest says.
- **Shared page** · Both imports still refer to the one stored page, and it can be read.
- **Open meal** · The sauce is recorded and the pasta is still to do.
- **Requests** · All 3 name the same job and key as before.

### Replay in the copy

In the copy of backup 2 on 9233, with local AI off.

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
- **Household installation** · The same on 9235: `restore` and `start` sent 3 requests at once. With AI off in the operator file nothing was sent, all 3 were cancelled in the app, and nothing followed after AI was on again.
- **Guide** · It said to start the worker straight away. It now says to [compare the requests](install.md#compare-the-ai-requests-of-a-backup) first.

### A worker started by hand

**Product fault** · [R01B2-G1](followups.md#bugs-and-gaps). With AI off, `uv run python -m platform_app.worker` sent what waited. [#477](https://github.com/dylanmccoy/stockpot/pull/477) fixes it, after this candidate.

Three requests wait, and AI is off unless the row says otherwise.

| Command | `6ef3ab1f` | `4231b910`, with #477 |
| --- | --- | --- |
| `platform-worker.sh start` | `inference disabled; no worker started`, 0 jobs | The same |
| `python -m platform_app.worker` | Ran until it was stopped after 10 s. **3 jobs** | `inference disabled; no worker started`, exit 0, **0 jobs** |
| `platform-worker.sh start`, AI on | Runs. Still 3 jobs | Runs. 3 jobs |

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
| `uv run pytest -n 6 --dist worksteal tests/test_platform_r01b2.py tests/test_platform_r01a.py tests/test_platform_p05.py tests/test_platform_p25.py tests/test_platform_preferences.py tests/test_platform_p18.py` | 0 | 151 passed |
| `uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json` | 0 | 5 of 5 as expected |
| All backend tests, in CI at `39b1326c` | 0 | 11,276 passed: 11,229 in the five `backend` shards of [CI](https://github.com/dylanmccoy/stockpot/actions/runs/52071738026) and 47 in `backend-checks` of [Checks](https://github.com/dylanmccoy/stockpot/actions/runs/52071738053) |

The first two ran in the branch of R01B2 at `629faf9e`, whose product code is that of the candidate. CI ran with `4231b910` merged in, so with #477.

### First failures

None of these was a fault of the product.

| First | Then |
| --- | --- |
| The first rehearsal passed each check but did not end, because its stand-in queue waited for itself. It had no diagram | Script corrected. The rerun is the evidence above |
| The first comparison of the two workers stopped at `4231b910`: the app of `6ef3ab1f` still had the port | The script waits for it. The rerun is the table above |

### Handoff to R01C1

- **Candidate** · `6ef3ab1f8583e95b70f98a37fd2173d4b075914b`, as under [Candidate](#candidate). A new one is pinned once the open fixes are merged. #477 changes only how the worker by hand starts, and [both workers](#a-worker-started-by-hand) ran with it, so nothing here needs a rerun for #477.
- **Same candidate** · The [command](tickets/R01.md#candidate-rules) from `6ef3ab1f` to `4231b910` names two files, both from #477: `backend/platform_app/worker.py` and `worker_supervisor.py`. So use the detached `candidate/` below, or the new candidate.
- **Ready to use** · In `~/.cache/stockpot/queue/R01B2/run2/`. No app runs on it. Copy a file before you use it.
  - `live/platform.sqlite` · 200 g butter, the open meal, and the 3 requests `complete`.
  - `archives-before/`, `archives-after/` · Backups 1 and 2.
  - `candidate/`, `prior/` · Both builds.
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
| [U18-G1](followups.md#bugs-and-gaps) | In one automated test, “Cook” did not open the cook after its choices had changed on another phone. Nobody could repeat it. If nothing opens, reload the page and look for the cook before you press again. |
| [F02-G2](followups.md#bugs-and-gaps) | Now and then a page froze in an automated test. The cause is unknown, and nobody has seen it on a device. Reload the page. |
| [H03-G1](followups.md#bugs-and-gaps) | Four things wait for the switch from v1: the real private address, the start by Windows, a start with nobody signed in, and the way back to v1. Keep v1 installed until they pass. |

Tried on the candidate, and still true:

- E03A1-G3 and E03A1-G5, with the advice in each.
- E03A1-G6, as far as the check goes: it accepts 60 g and 40 g for that step. No model made the suggestion.
- Both examples of T05-G1.
- A pasted page with a password field is refused, and its text alone, pasted as plain text, is not. Text that itself holds a password is refused too. The 13% was not measured again.
- Pictures are off without a setting.

**First failure** · The first run of these checks stopped before any of them, because the script registered with the wrong code. The rerun is what the list says.

The rest is taken from the register.
