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
| Run backend (dev) | `make dev-backend` from the root (serves on 127.0.0.1:8019, OpenAPI at `/docs`, database `backend/dev.db`) |
| Run all backend tests | `uv run pytest -n auto --dist worksteal` (up to 12 parallel workers; drop both flags to debug with `-s` or `--pdb`) |
| Run one backend test | `uv run pytest tests/test_platform_p01.py::test_identity_reorder_edit_conflict_and_retry` |
| Lint backend | `uv run ruff check` (mistakes only; rules in `pyproject.toml`) |
| Type-check backend | `uv run basedpyright` (fails on errors outside its [baseline](docs/platform/testing.md#python-type-baseline)) |
| Add a backend dep | `uv add <pkg>` (runtime) / `uv add --dev <pkg>` (dev) |
| Install frontend deps | `npm install` |
| Run frontend (dev) | `npm run dev` (serves on 127.0.0.1:5179, proxies `/api` → `:8019`) |
| Type-check + build frontend | `npm run build` |
| Type-check only | `npm run typecheck` |
| Update the platform's API types | `npm run api:types` after each change to a platform route or model, and after each merge of main (needs `uv` on PATH, no server) |
| Lint frontend | `npm run lint` (ESLint; `.eslintrc.cjs`) |
| Format frontend | `npm run format` / check with `npm run format:check` (Prettier) |
| Run frontend tests | `npm run test:run` (Vitest) |
| Run browser tests | `npx playwright test --config playwright.platform.config.ts` (needs `uv` on PATH; builds the page and boots a disposable API itself) |
| One-time Playwright browser setup | `npx playwright install --with-deps chromium` (the `--with-deps` half needs root) |

Local dev needs two terminals: backend and frontend.

## Architecture

A backend and a frontend. The only contract between them is the JSON HTTP API under `/api`.

**Per-area maps.** Each pairs features with source files, requirements and tests.
Read only the one you need, before opening spec files.

| Area | Backend | Frontend |
| --- | --- | --- |
| Platform | [platform_app](backend/platform_app/AGENTS.md) | [src/platform](frontend/src/platform/AGENTS.md) |

- **Backend** (`backend/platform_app/`) — FastAPI, SQLAlchemy and SQLite. `create_app` in
  `main.py` lists the features, and each one installs its own routes. Every new write uses
  [`operations.run`](docs/platform/implementation.md#authenticated-reads-and-writes), which owns
  the transaction. Every change to a table or starter food needs a
  [migration](docs/platform/implementation.md#schema-changes). Never delete a database on model edits.
- **Household installation** (`backend/platform_deploy/`, `deploy/`) — installs, updates and
  rolls back releases on the household PC. See [operations](docs/platform/operations.md).
- **Frontend** (`frontend/src/platform/`) — Vite + React 19 + TS strict, `react-router-dom` v6.
  Requests go through its own [request module](frontend/src/platform/usePanelRequest.ts).

**Platform work** follows [the platform plan](docs/platform/README.md) and
[ticket order](docs/platform/tickets/README.md). Use the
[implementation workflow](docs/platform/implementation.md) and
[platform test commands](docs/platform/testing.md). Use isolated fixtures and leave the data of
the household alone.
Use only public names of other modules and [ask the owner](docs/platform/implementation.md#ask-the-owner).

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
| `household-use` | open: the [friction log](.scratch/household-use/issues/01-record-real-use-friction.md) of real household use |

[Household operation](docs/platform/operations.md) says where the code, plans and data of the first app are.
Planning docs removed in December 2026 are in git history: `git show 647fc5a:<path>`.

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
