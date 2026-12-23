# Private platform development installation

The platform uses its own application factory and database. The existing Stockpot
service and database are unchanged. Set an absolute path to a **new** file.
Use a separate file per worktree. For a changed development schema, select
another unused path and recreate synthetic fixtures. Leave existing files
untouched. Startup creates the complete schema on an unused path and otherwise
accepts only a file with exactly the current schema. It refuses any other file
without changing it and names the path. Then choose another path, or open that
file with the build that created it.
If the first start fails, the path stays unused, so start again.
Backup and restore are Python functions in [backup.py](../../backend/platform_app/backup.py)
and apply the same check. Keep the matching build with any backup you intend to reopen.
Before retaining real data, follow the [schema policy](implementation.md#schema-changes).

From `backend`, set `STOCKPOT_PLATFORM_DB` to the new file and
`STOCKPOT_PLATFORM_REGISTRATION_CODE` to a private code to enable registration.
Registration is disabled when no code is set. Each registration creates an
independent household. Start the isolated API with

```sh
uv run uvicorn platform_app.main:from_environment --factory --host 127.0.0.1 --port 8019
```

From `frontend` run `npx vite --config vite.platform.config.ts` and open
`http://127.0.0.1:5179/platform.html`. Set `PLATFORM_API_TARGET` if using another
private API port. For a production build use
`npx vite build --config vite.platform.config.ts`. Set
`STOCKPOT_PLATFORM_FRONTEND` to the absolute `frontend/dist-platform` directory
to serve that build at the API root. This is an isolated development installation.
Never point it at the household database or expose it publicly.

Use the [roadmap](tickets/README.md) to check feature availability and the [release rehearsal](tickets/R01B1.md) for startup and recovery checks.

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

