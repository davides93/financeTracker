# Repository Guide for Contributors and Coding Agents

This repository contains a TypeScript/React frontend (`src/`, `tests/`), a Tauri native scaffold (`src-tauri/`), privacy guard scripts (`scripts/`, `.githooks/`), and a Python forecasting research lab (`forecasting/`).

## Local Checks (Matching CI)

Run these commands from the repository root before pushing changes.

### Python Lint and Format (Python 3.12, Ruff 0.17.6)

Configuration lives in `pyproject.toml` and the pinned Ruff version is listed in `forecasting/requirements-ci.txt`.

```bash
# Check lint rules (must exit 0)
ruff check forecasting scripts tests

# Check formatting (must exit 0)
ruff format --check forecasting scripts tests

# Auto-format Python files
ruff format forecasting scripts tests
```

### Python Unit Tests

```bash
# Forecasting unit tests
python3 -m unittest discover -s forecasting/tests -v

# Privacy guard unit tests
python3 -m unittest discover -s tests -p 'test_privacy.py' -v
```

### Privacy Checks and Git Hooks

```bash
# Run the staged privacy check (requires gitleaks on PATH)
python3 scripts/check-privacy.py staged
# Equivalent npm script:
npm run privacy:check

# Install local git hooks (.githooks/pre-commit and .githooks/pre-push)
npm run hooks:install
```

`npm install` automatically runs `scripts/install-hooks.mjs`, which sets `core.hooksPath` to `.githooks`. The pre-commit hook runs `scripts/check-privacy.py staged` and then runs `ruff check` and `ruff format --check` on staged Python files.

### Frontend Lint, Tests, and Build

```bash
# Lint TypeScript/React code with oxlint
npm run lint

# Run frontend/engine unit tests
npm test

# Type-check and build production bundle
npm run build
```
