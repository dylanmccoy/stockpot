# Private platform development installation

The platform uses its own application factory and database. The existing Stockpot
service and database are unchanged. Set an absolute path to a **new** file and
use a separate file per worktree.

- **Unused path** · Startup creates the complete schema there. If the first start fails, the path stays unused, so start again.
- **Current file** · Startup opens it.
- **Older version** · Startup refuses it unchanged and names the [`migrate`](#move-to-a-newer-version) command. The app never migrates by itself.
- **Any other file** · Startup refuses it unchanged and names the path. Choose another path, or open the file with the build that made it.

From `backend`, set `STOCKPOT_PLATFORM_DB` to the new file and
`STOCKPOT_PLATFORM_REGISTRATION_CODE` to a private code to enable registration.
Registration is disabled when no code is set. Each registration creates an
independent household. Start the isolated API with

```sh
uv run uvicorn platform_app.main:from_environment --factory --host 127.0.0.1 --port 8019
```

From `frontend` run `npm ci` once, or `npx` takes another version of Vite and fails.
Then run `npx vite --config vite.platform.config.ts` and open
`http://127.0.0.1:5179/platform.html`. Set `PLATFORM_API_TARGET` if using another
private API port. For a production build use
`npx vite build --config vite.platform.config.ts`. Set
`STOCKPOT_PLATFORM_FRONTEND` to the absolute `frontend/dist-platform` directory
to serve that build at the API root. This is an isolated development installation.
Never point it at the household database or expose it publicly.

Use the [roadmap](tickets/README.md) to check feature availability and the [release rehearsal](tickets/R01B1.md) for startup and recovery checks.

## Operator commands

Run them from `backend` of the build in use, as `uv run python -m platform_app.admin <command>`. Linux only.

| Command | Arguments | Prints | Does |
| --- | --- | --- | --- |
| `backup` | `--database <file> --archives <folder>` | `archive`, `version`, `build` | Saves a checked copy. The app and worker can keep running |
| `verify` | `--archive <manifest>` | `archive`, `version`, `build` | Checks an archive completely |
| `status` | `--archives <folder> --max-age-hours <hours>` | `archive`, `version`, `build`, `age_hours`, then `damaged` for each damaged archive that is newer | Finds the newest good archive |
| `restore` | `--archive <manifest> --to <unused path>` | `database`, `version`, `build`, `sessions_ended` | Writes the archive to a new file |
| `reset-password` | `--database <file> --username <name>` | `username`, `sessions_ended` | Sets a new password and signs that person out everywhere |
| `migrate` | `--database <file> --archives <folder>` | `version`. After a move also `from`, `archive`, `kept` | [Moves a file to this build's version](#move-to-a-newer-version) |
| `cooking` | `--database <file> --hours <hours>` | `cooking`, which is `no` or what shows it | Says whether somebody cooked in that time or a timer runs. A [nightly update](operations.md#update-each-night) then waits |
| `readings` | `--database <copy>` | One line for each part and household, such as `stock/1/1`, with a count and a digest | Sums up what each household reads, so that two builds can be compared. It signs in, so give it a copy |

- Every argument is required, and every path is absolute. Nothing is read from the environment.
- Results are one `name: value` line each on stdout. Problems are on stderr.
- An archive is a `platform-<time>.manifest.json` file with the `.sqlite` file beside it. Keep the two together. Name the manifest in a command.
- Use one archive folder per database. Nothing is ever deleted from it. A new folder is readable by you alone.
- `version` is the version of the stored tables and starter foods, such as `1`. `build` is the commit that made the archive.
- `status` says on stderr why it passed over a newer archive. An archive of a later build is passed over too, but is not `damaged`.

### Exit codes

| Exit | Meaning | Commands |
| --- | --- | --- |
| 0 | Done. For `migrate` also: the file is current already | all |
| 1 | It failed or the archive is damaged. The database is unchanged | `backup`, `verify`, `restore`, `reset-password`, `migrate`, `cooking`, `readings` |
| 2 | An argument, a path or the password cannot be used | all |
| 3 | The file is in use or stayed locked, or another backup or restore is writing to the folder | `backup`, `restore`, `reset-password`, `migrate`, `cooking` |
| 4 | The file is no platform database, or of a version this command does not take | `backup`, `verify`, `restore`, `reset-password`, `migrate`, `cooking`, `readings` |
| 5 | No good archive is as young as the limit | `status` |

### Try them

On a temporary database, with the app running on it:

```sh
export STOCKPOT_TRY="$(mktemp -d)"
uv run python -m platform_app.admin backup --database "$STOCKPOT_TRY/platform.sqlite" --archives "$STOCKPOT_TRY/archives"
uv run python -m platform_app.admin status --archives "$STOCKPOT_TRY/archives" --max-age-hours 30
```

### Restore a backup

1. Run `verify` on the archive.
2. Run `restore` with an unused path. It never writes over a file.
3. Stop the app and its worker. Move the damaged database away, together with any `-journal` or `-wal` file beside it.
4. With local AI, [compare its requests](#compare-the-ai-requests-of-a-backup) first.
5. Start the app and worker on the restored file.

- Everyone is signed out, and open join codes are cancelled.
- The passwords are those of the day of the backup. Reset one again if it was reset since.
- If the archive has an older version, run `migrate` on the restored file, or use [the earlier build](#go-back-to-an-earlier-build).

### Compare the AI requests of a backup

A backup keeps the requests to the local AI as they were. One that still waited to be sent is **sent again**, even if the
queue got it after the backup. The queue may then do the same work twice. Nothing in the app is recorded twice.

1. Set `STOCKPOT_PLATFORM_INFERENCE_VERIFICATION=disabled` for the app and the worker. Nothing is sent now.
2. Start the app on the restored file and list the requests. From `backend/` of a checkout:

   ```sh
   uv run python -m tests.test_platform_r01b2 jobs --database /absolute/restored/platform.sqlite
   ```

   Each line has the key, the task, the state, the job at the queue and what became of a cancellation.
3. A `queued` line without a job (`None`) was not sent when the backup was made. Look for its key, `idempotency_key`, in the queue.
4. If the queue has it, cancel it in the app, in the tools of dev mode where it was asked for: the import, picture, diagram, food or evaluation run. A line with a job goes on with that job.
5. Remove the setting, or set it back, and start the app and the worker again.

### Reset a forgotten password

Run `reset-password`. It asks for the new password twice and does not show it. In a script, send it as one line on
stdin. It has 8 to 128 characters. The app can keep running. The next request from an old session is signed out.

### Move to a newer version

1. Stop the app and its worker. `migrate` exits 3 while either has the file open.
2. From the new build, run `migrate`.
3. Start the app and worker of the new build.

- It first makes and verifies a backup, then changes a copy of it. The copy takes the place of the file only when it passes every check.
- `kept` is the original, beside the database. Keep it until you trust the new version.
- After a failure or a kill, run the same command again. The original is still in place, or the finished new version is.
  In that case the second run prints only `version`. The original is beside the database as `<name>.version-<number>-<time>`, and `status` names the archive.
- The file must be on a Linux file system, not under `/mnt/c`. Otherwise `migrate` exits 1.

### Go back to an earlier build

A build opens its own version only, and nothing migrates backwards. What was recorded since the backup stays behind.

1. Run `verify` on the archive and note its `version` and `build`.
2. Get that build:

   ```sh
   git worktree add --detach /absolute/unused/folder <build>
   ```

   The archive that `migrate` made is older than the build it names. For that one use the release you ran before, or the
   last commit with that version. For version 1 that is the parent of the commit that added version 2. From the repository root:

   ```sh
   git rev-parse "$(git log --diff-filter=A --format=%H -- backend/platform_app/schema_versions/0002.json)^"
   ```

3. In its `backend` run `uv sync --frozen`, then its own `restore` to an unused path. After `migrate` you can also copy the `kept` file to an unused path.
4. Stop the newer app and worker. Start the earlier build on that file.

### Name the build

`backup` and `migrate` need to know their build. A release without Git holds one line in `backend/BUILD`, the commit it was built from.
A checkout needs no file. Its archives name the commit, with `-dirty` after it if `backend` has other changes.

## Local AI checks (optional)

Without this section nothing is sent anywhere and every draft works as before.

Set `STOCKPOT_PLATFORM_INFERENCE_URL` to the local queue for **both** the API and
the worker, for example `http://127.0.0.1:8080`. Only a loopback `http://` address
is accepted. From `backend`, start the worker beside the API with the same
`STOCKPOT_PLATFORM_DB`:

```sh
uv run python -m platform_app.worker
```

- One worker per database. A second one exits.
- It exits at once while `STOCKPOT_PLATFORM_INFERENCE_VERIFICATION` is `disabled`.
- It exits when the database has another schema. The log names the file, which stays unchanged.
- It restarts its own child after a crash, with a delay that doubles to 60 s.
- It touches `<database>.worker` as a heartbeat. The import review says when it is missing.
- Nothing starts it at boot. An [isolated installation](#supervise-an-isolated-worker) can also restart
  the worker process itself.
- Each new import queues one source-selection check. The result is a comparison only.
- `STOCKPOT_PLATFORM_INFERENCE_MODEL_POLICY` is `default` (primary model) or `auto`
  (lets the queue substitute). Only an evaluation run can name an exact model.
- `STOCKPOT_PLATFORM_INFERENCE_VERIFICATION` is `always` (default), `uncertain` (only incomplete
  or conflicting drafts) or `disabled`. Set it for the API and the worker. If verification is
  turned off, requests already queued stay queued. Cancel them first.
- `STOCKPOT_PLATFORM_INFERENCE_IMAGES` is `off` (default) or `on`. Any other value stops startup.
  Set it for the API and the worker. `on` lets a cook send a stored recipe picture to the queue.
  Turn it on only while the queue runs a model that reads pictures. Stockpot cannot check that.
- One import may use 100 queue calls and 60 minutes of active time, shared by its checks, notes
  and regenerations. One check may use 4 attempts. The import review shows the counts. It can
  extend calls or active time for one task at a time, never attempts.
- “Test connection to the local queue” says whether the queue is ready, paused or in another state. A paused
  queue keeps requests until it resumes. It also reports `paused` when it only has no work.
- The queue keeps its own history of prompts and results. Deleting an import does
  not delete that history.
- The queue and the worker must share a loopback address. From WSL this needs
  mirrored networking to reach a queue on Windows. That path is unverified.

Replay the selection examples with
`uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json`.

### Supervise an isolated worker

For rehearsing recovery on Linux or WSL, against a temporary database only. It is not part of the
household deployment, leaves the app service alone and registers no boot task.

From the repository, after `uv sync --frozen` in `backend`:

```sh
export STOCKPOT_R01A="$(mktemp -d)"
export STOCKPOT_PLATFORM_DB="$STOCKPOT_R01A/platform.sqlite"
export STOCKPOT_PLATFORM_INFERENCE_URL=http://127.0.0.1:8080   # the queue's actual loopback port
deploy/platform-worker.sh start  --root "$STOCKPOT_R01A"
deploy/platform-worker.sh status --root "$STOCKPOT_R01A"
deploy/platform-worker.sh stop   --root "$STOCKPOT_R01A"
```

`run` takes the place of `start` to stay in the foreground, until Ctrl-C or SIGTERM.

| Command | Result | Exit |
| --- | --- | --- |
| `start`, `run` | The queue URL is unset or verification is `disabled`. No worker is started | 0 |
| `start` | The new worker holds the database and has written its heartbeat | 0 |
| `run` | Stopped by a signal | 0 |
| `start`, `run` | Another supervisor or worker already has the database | 3 |
| `start`, `run` | The database belongs to another schema | 4 |
| `start` | No heartbeat within 30 s | 1 |
| `status` | Supervisor running / not running | 0 / 3 |
| `stop` | `stopped` or `not running` | 0 |
| any | Unsafe configuration: database not inside `--root`, household data, non-loopback queue | 2 |
| any | A process is not shown to be this installation's. It is not signalled | 1 |

`status` shows the supervisor, the worker parent and child, the heartbeat, replaced parents and the
current restart delay. While a lost parent’s group is being ended the worker reads `ending`.

| Lost | What happens |
| --- | --- |
| Worker child | Its parent starts another after 2 s, doubling to 60 s |
| Worker parent | The supervisor ends its process group, then starts another after 2 s, doubling to 60 s |
| Heartbeat only | `status` reads `missing` after 60 s. Nothing is restarted |
| Supervisor | Nothing restarts it. `status` reads `orphaned`. `start` replaces that worker, `stop` ends it |

Beside the database, readable by you alone: `.supervisor.lock`, `.supervisor.json`, `.supervisor.log`,
`.worker` (heartbeat) and `.worker.lock`. If `uncertain` names a process group that is not yours,
check it, then delete `.supervisor.json`.

