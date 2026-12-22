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
- Nothing restarts the supervising process itself or starts it at boot.
- Each new import queues one source-selection check. The result is a comparison only.
- `STOCKPOT_PLATFORM_INFERENCE_MODEL_POLICY` is `default` (primary model) or `auto`
  (lets the queue substitute). Exact model selection is not offered.
- The queue keeps its own history of prompts and results. Deleting an import does
  not delete that history.
- The queue and the worker must share a loopback address. From WSL this needs
  mirrored networking to reach a queue on Windows. That path is unverified.

Replay the selection examples with
`uv run python -m platform_app.selection_benchmark tests/fixtures/selection_p20.json`.

