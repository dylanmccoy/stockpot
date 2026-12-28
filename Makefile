.PHONY: help install lint lint-backend lint-frontend test test-backend \
        test-frontend build typecheck dev-backend dev-frontend

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

install: ## Install backend + frontend dependencies
	cd backend && uv sync
	cd frontend && npm install

lint: lint-backend lint-frontend ## Run backend + frontend linters

lint-backend: ## Lint Python with Ruff, as CI does
	cd backend && uv run ruff check

lint-frontend: ## Lint TypeScript/JavaScript with ESLint, as CI does
	cd frontend && npm run lint

test: test-backend test-frontend ## Run all tests

test-backend: ## Run backend tests (pytest, parallel)
	cd backend && uv run pytest -n auto --dist worksteal

test-frontend: ## Run frontend tests (vitest, one-shot)
	cd frontend && npm run test:run

typecheck: ## Type-check backend + frontend
	cd backend && uv run basedpyright
	cd frontend && npm run typecheck

build: ## Production build of the page (also type-checks)
	cd frontend && npm run build

# Each worktree gets a database of its own. Git ignores it. An exported variable changes nothing, so it is never the household's.
dev-backend: export STOCKPOT_PLATFORM_DB = $(CURDIR)/backend/dev.db
dev-backend: export STOCKPOT_PLATFORM_REGISTRATION_CODE = dev
dev-backend: ## Run the API (127.0.0.1:8019). Register with the code "dev"
	cd backend && uv run uvicorn platform_app.main:from_environment --factory --reload --host 127.0.0.1 --port 8019

dev-frontend: ## Run the page (127.0.0.1:5179), which asks the API
	cd frontend && npm run dev
