# AGENTS.md

Single source of truth for every coding agent. Each `CLAUDE.md` here only points to
the `AGENTS.md` beside it, so put edits in `AGENTS.md`. The root one is a symlink:
an `@` import there is skipped when Claude starts in a subfolder.

## Communication style

- **Lead with the answer.** First 1–3 sentences (or a short table) state the
  outcome/conclusion. Supporting detail follows — never make the reader parse
  a paragraph to find the point.
- **Prefer lists and tables to prose.** If a sentence has more than one
  clause of justification or more than one item, it's probably a bullet list.
- **One idea per line.** Avoid stacking qualifiers/parentheticals into a
  single dense sentence — split them into short sentences or sub-bullets.
- **Rationale gets a clause, not a paragraph**, unless the user asks "why" or
  is choosing between options. State *what*, only elaborate *why* on request
  or when it changes a decision.
- **For multi-part work** (a plan, a multi-file change, several findings):
  give a one-line summary per part first (e.g. a table), then full detail
  underneath or on request — don't make the summary and the detail the same
  wall of text.
- Keep all the technical specifics (exact names, numbers, edge cases) — cut
  redundant framing and throat-clearing, not information.

## Commands

All backend commands run from `backend/`; all frontend commands from `frontend/`.

| Task | Command |
| --- | --- |
| Install backend deps | `uv sync` |
| Run backend (dev) | `uv run uvicorn app.main:app --reload` (serves on :8000, OpenAPI at `/docs`) |
| Run all backend tests | `uv run pytest -n auto --dist worksteal` (up to 12 parallel workers; drop both flags to debug with `-s` or `--pdb`) |
| Run one backend test | `uv run pytest tests/test_recipes.py::test_create_and_list_recipe` |
| Lint backend | `uv run ruff check` (mistakes only; rules in `pyproject.toml`) |
| Type-check backend | `uv run basedpyright` (fails on errors outside its [baseline](docs/platform/testing.md#python-type-baseline)) |
| Add a backend dep | `uv add <pkg>` (runtime) / `uv add --dev <pkg>` (dev) |
| Install frontend deps | `npm install` |
| Run frontend (dev) | `npm run dev` (serves on :5173, proxies `/api` → `:8000`) |
| Type-check + build frontend | `npm run build` |
| Type-check only | `npm run typecheck` |
| Update the platform's API types | `npm run api:types` after each change to a platform route or model, and after each merge of main (needs `uv` on PATH, no server) |
| Lint frontend | `npm run lint` (ESLint; `.eslintrc.cjs`) |
| Format frontend | `npm run format` / check with `npm run format:check` (Prettier) |
| Run frontend tests | `npm run test:run` (Vitest + MSW) |
| Run browser E2E / visual tests | `npm run test:e2e` (Playwright; boots the dev server itself, no backend. It also picks up `smoke.production.spec.ts`, which fails here) |
| Run auth integration E2E vs real backend | `npm run test:integration` (needs `uv` on PATH; `playwright.integration.config.ts` boots an isolated throwaway-DB backend + Vite on dedicated ports) |
| Run production-serving smoke E2E | `npm run build && npm run test:e2e:production` (needs `uv` on PATH; boots the *built* frontend behind a real backend, one origin, no dev proxy — see root `README.md` "Operating the server" #4) |
| Update visual baselines | `npm run test:e2e:update` (regenerate on the same OS CI uses) |
| One-time Playwright browser setup | `npx playwright install --with-deps chromium` (the `--with-deps` half needs root) |

Local dev needs two terminals: backend and frontend.

## Architecture

Two independent apps in one repo; the only contract between them is the JSON HTTP
API under `/api`.

**Per-area maps.** Each pairs features with source files, requirements and tests.
Read only the one you need, before opening spec files.

| Area | Backend | Frontend |
| --- | --- | --- |
| Platform | [platform_app](backend/platform_app/AGENTS.md) | [src/platform](frontend/src/platform/AGENTS.md) |
| V1 | [app](backend/app/AGENTS.md) | [v1 map](docs/frontend/v1-map.md) |

- **Backend** (`backend/app/`) — layered FastAPI, one-way imports
  `config → database → models → schemas/routers → main`. Mutating routers use
  `route_class=TransactionRoute`, which owns the commit; `get_db` only owns
  session lifetime — handlers commit nothing themselves. Tests wire the app
  via `create_app(test_settings, test_engine)`, the only test-database seam
  (real HTTP through `TestClient`, no dependency overrides). V1 creates
  missing tables at startup. Use a separate platform development database.
  Follow the [fresh schema policy](docs/platform/implementation.md#schema-changes)
  while fixtures are disposable. Never delete a database on model edits.
- **Frontend** (`frontend/src/`) — Vite + React 19 + TS strict, `react-router-dom`
  v6, CSS Modules + a token layer. V1 uses TanStack Query for all server state and
  MSW for tests. It was built mock-first against MSW, then wired to real endpoints.
  The platform uses its own [request module](frontend/src/platform/usePanelRequest.ts).

**Platform work** follows [the platform plan](docs/platform/README.md) and
[ticket order](docs/platform/tickets/README.md). Use the
[implementation workflow](docs/platform/implementation.md) and
[platform test commands](docs/platform/testing.md). These supersede v1 contracts
and phase rules for this initiative. Use isolated fixtures and leave v1 data alone.
Use only public names of other modules and [ask the owner](docs/platform/implementation.md#ask-the-owner).

**V1 specs.** For v1 work only. Do not read them for platform tickets.

- `.scratch/backend-v1/spec.md` is the API contract of v1.
- `docs/frontend/` covers the frontend only and is never a backend requirement source.
- [H04](docs/platform/tickets/H04.md) lists every v1 file and mention, and removes them after the switch.

## GitHub CLI

- `gh pr checks` exits non-zero while checks are **pending**. Never read that as
  failed or missing. Read the states: `gh pr view <n> --json statusCheckRollup`.
- For a ticket PR, use `ticket_workflow ready <ID> --wait` instead of a watcher.
- If `gh pr edit` fails on a GraphQL deprecation, run
  `gh api -X PATCH "repos/{owner}/{repo}/pulls/<n>" -F body=@<file>`.
- Before opening a PR, check that no open PR already has the change.

## Active efforts

| Effort (`.scratch/<slug>/`) | Status |
| --- | --- |
| `engineering-recipes-and-meals` | source requirements — read only the sections a platform ticket links |
| `post-v1-route` | closed, except the friction log (ticket 03), which waits for household use of the platform |
| `design-review` | closed: v1 is being retired. What still matters is in platform tickets H01 to H04 |

`backend-v1` and `private-household-deployment` shipped. Open them only when code
or a v1 map cites a section. Finished planning docs removed in December 2026 are in
git history: `git show 647fc5a:<path>`.

## Agent skills

- For `/implement`, `/stockpot-implement` or `$implement` on a platform ticket,
  follow the [project workflow](.agents/skills/implement/SKILL.md) once.
  It supersedes personal implement defaults for this repository. In Claude,
  `/stockpot-implement` selects it directly if a personal command shadows it.

- **Behind or conflicting PR** — follow [refresh-pr](.agents/skills/refresh-pr/SKILL.md).
- **Issue tracker** — issues and specs as markdown files under
  `.scratch/<feature-slug>/`. See `docs/agents/issue-tracker.md`.
- **Triage labels** — five canonical roles, each label string equal to its name.
  See `docs/agents/triage-labels.md`.
- **Domain docs** — single-context: `GLOSSARY.md` (a symlink to
  `CONTEXT.md`) + `docs/adr/` at the repo root. See `docs/agents/domain.md`.
