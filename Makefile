.PHONY: help install lint lint-backend lint-frontend test test-backend \
        test-frontend build typecheck dev-backend dev-frontend db-reset

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

install: ## Install backend + frontend dependencies
	cd backend && uv sync
	cd frontend && npm install

lint: lint-backend lint-frontend ## Run backend + frontend linters

lint-backend: ## Lint Python with Google's Pylint profile
	cd backend && uv run pylint app scripts tests

lint-frontend: ## Lint TypeScript/JavaScript with Google TypeScript Style
	cd frontend && npm run lint

test: test-backend test-frontend ## Run all tests

test-backend: ## Run backend tests (pytest, parallel)
	cd backend && uv run pytest -n auto --dist worksteal

test-frontend: ## Run frontend tests (vitest, one-shot)
	cd frontend && npm run test:run

typecheck: ## Type-check backend + frontend
	cd backend && uv run basedpyright
	cd frontend && npm run typecheck

build: ## Production build of the frontend (also type-checks)
	cd frontend && npm run build

dev-backend: ## Run the backend dev server (:8000, docs at /docs)
	cd backend && uv run uvicorn app.main:app --reload

dev-frontend: ## Run the frontend dev server (:5173, proxies /api -> :8000)
	cd frontend && npm run dev

db-reset: ## Delete the local SQLite DB (no migrations; recreated on next startup)
	rm -f backend/recipe.db
