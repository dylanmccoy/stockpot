# Private platform development installation

The platform uses its own application factory and database. The existing Stockpot
service and database are unchanged. Set an absolute path to a **new** file.
Startup rejects an existing database without the platform version marker.
Back up a platform database before applying future forward migrations. The
baseline is in `backend/platform_app/database.py`. Future versions must add
transactional migrations and reject unsupported versions.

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

P01 covers title-only and ordered manual entry, revision tokens, stable line
identities and saved-action observations. Import, history browsing, backup and
other capabilities remain unavailable until their assigned tickets.
