# Release report

[Planning index](README.md) · [Candidate rules](tickets/R01.md#candidate-rules) · [Release checks](README.md#release-checks)

One report for all release slices. Each one adds its own section. Only [R01D](tickets/R01D.md) gives the verdict.

| Slice | Result |
| --- | --- |
| [R01B1](tickets/R01B1.md) · installation, restart, recovery | Every check passed on 2026-12-27, one after a [correction of the guide](#startup). No product fault found |
| [R01B2](tickets/R01B2.md), [R01C1](tickets/R01C1.md), [R01C2](tickets/R01C2.md), [R01D](tickets/R01D.md) | Open |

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

## Limitations

For whoever uses this release.

- **It starts empty** · Recipes from v1 are not moved.
- **Recovery needs a terminal** · No page of the app makes or restores a backup.
- **Backups are on the same disk as the data** · A copy on another machine is not included.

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
