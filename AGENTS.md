# AGENTS.md

Instructions and local verification commands for contributors and coding agents working in this repository.

## Automatic Git Hooks

Install the repository hooks with `npm run hooks:install` (or `node scripts/install-hooks.mjs`; also run automatically during local `npm install` via `prepare`). All hook checks fail closed when a required tool is missing or a check fails.

- **`.githooks/pre-commit`** runs automatically on `git commit`:
  - **Privacy and secrets**: `python3 scripts/check-privacy.py staged` (requires Python 3 and Gitleaks).
  - **Staged Python files (`*.py`)**: `ruff check` and `ruff format --check` (requires Ruff).
  - **Staged frontend files (`*.ts`, `*.tsx`, `*.js`, `*.mjs`, `*.css`)**: `oxlint --deny-warnings` on staged `*.ts`, `*.tsx`, `*.js`, and `*.mjs` files and `prettier --check` on staged `*.ts`, `*.tsx`, `*.js`, `*.mjs`, and `*.css` files (requires Node, `oxlint`, and `prettier` via `npm ci` or on `PATH`).
  - **Staged Rust files (`*.rs`)**: `cargo fmt --manifest-path src-tauri/Cargo.toml --check` (requires Cargo and `rustfmt`).
- **`.githooks/pre-push`** runs `python3 scripts/check-privacy.py push` before pushing.

Heavier cross-file and compilation checks—including TypeScript project-reference typechecking (`tsc -b` via `npm run build`), Rust Clippy (`cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings`), and all unit test suites (`npm test`, `cargo test`, Python forecasting tests, and privacy tests)—are intentionally kept out of pre-commit and remain in manual local verification below and `.github/workflows/ci.yml`.

## Local CI Verification Commands

Run the relevant checks below before opening a pull request so local runs match `.github/workflows/ci.yml`.

### Rust and Tauri (`src-tauri`)

The Tauri crate (`src-tauri/Cargo.toml`) requires Rust `>= 1.90` with the `rustfmt` and `clippy` components installed.

On Ubuntu 24.04, install the required Tauri 2 system libraries first:

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev \
  libgtk-3-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf \
  build-essential \
  pkg-config \
  libssl-dev
```

Ensure `dist/` exists so `tauri::generate_context!()` resolves `frontendDist` from `src-tauri/tauri.conf.json`, then run the exact CI checks:

```bash
mkdir -p dist
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
```

To reformat Rust files before checking:

```bash
cargo fmt --manifest-path src-tauri/Cargo.toml
```

### Frontend

```bash
npm ci
npm run format:check
npm run lint
npm test
npm run build
```

To reformat frontend files before checking:

```bash
npm run format
```

`npm run format:check` runs `prettier --check .` against tracked `.ts`, `.tsx`, `.js`, `.mjs`, and `.css` files; `npm run build` runs strict TypeScript project-reference typechecking (`tsc -b`, covering `src/`, `vite.config.ts`, and `tests/**/*.ts`) before the Vite production build; `npm run lint` runs `oxlint --deny-warnings`.

### Python lint, format, and type check (Ruff and mypy)

```bash
python3 -m pip install ruff==0.17.6 mypy==2.4.1
ruff check forecasting scripts tests
ruff format --check forecasting scripts tests
mypy
```

### Python Forecasting

```bash
python3 -m pip install -r forecasting/requirements-ci.txt
HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 python -m unittest discover -s forecasting/tests -v
```

### Container

Build the web container from `Dockerfile` and run the same port 8080 HTTP smoke test (HTTP 200, security headers from `deploy/nginx.conf`, and SPA fallback routing) as the CI `container` job:

```bash
docker build -t orizzonte-web:ci .
docker run -d --name orizzonte-smoke -p 127.0.0.1:8080:8080 orizzonte-web:ci
trap 'status=$?; [ "$status" -ne 0 ] && docker logs orizzonte-smoke; docker rm -f orizzonte-smoke >/dev/null 2>&1 || true' EXIT
for _ in $(seq 1 20); do
  [ "$(curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:8080/ || true)" = "200" ] && break
  sleep 1
done
headers="$(curl --fail --silent --show-error --dump-header - --output /dev/null http://127.0.0.1:8080/ | tr -d '\r')"
printf '%s\n' "$headers" | grep -qi '^content-security-policy:'
printf '%s\n' "$headers" | grep -qi '^x-content-type-options:[[:space:]]*nosniff[[:space:]]*$'
printf '%s\n' "$headers" | grep -qi '^referrer-policy:[[:space:]]*no-referrer[[:space:]]*$'
spa_body="$(curl --fail --silent --show-error http://127.0.0.1:8080/dashboard/smoke-check)"
printf '%s\n' "$spa_body" | grep -qi '<!doctype html>'
```

### Privacy and Secrets

Requires Python 3 and Gitleaks (`>= 8.30.1`, e.g. `brew install gitleaks` on macOS):

```bash
git ls-files --cached --ignored --exclude-standard
npm run privacy:check
python3 -m unittest discover -s tests -p 'test_privacy.py' -v
printf 'HEAD %s HEAD 0000000000000000000000000000000000000000\n' "$(git rev-parse HEAD)" | python3 scripts/check-privacy.py push
gitleaks git . --log-opts="HEAD" --redact --no-banner
```

`npm run privacy:check` runs `python3 scripts/check-privacy.py staged` against the Git index. Piping `HEAD` into `python3 scripts/check-privacy.py push` mirrors `.githooks/pre-push` and the CI `security` job by scanning every ancestor commit of `HEAD` (including deleted historical blobs) without scanning unrelated asset branches; to scan all local and remote refs with Gitleaks, run `gitleaks git . --log-opts="--all" --redact --no-banner`.

## Guardrails

- Never commit personal financial data, backups, exports, `.env` files, or secrets; keep all test fixtures synthetic.
- Pin all third-party GitHub Actions in `.github/workflows/` to full 40-character commit SHAs and set `persist-credentials: false` on `actions/checkout`.
- Pin every `FROM` line in `Dockerfile` to a multi-arch manifest list SHA-256 digest (keeping the tracked tag before `@sha256:`); see `docs/RELEASING.md` for digest refresh commands.
- Keep workflow permissions read-only (`permissions: contents: read`).
- Keep GitHub ruleset `27118584` ("Protect main: PR and passing CI") in sync with `.github/workflows/ci.yml`: `main` requires all 6 GitHub Actions (`integration_id: 15368`) status checks (`Secrets and private files`, `Frontend build and tests`, `Python lint, format, and type check`, `Python forecasting tests`, `Rust and Tauri checks`, and `Container build and smoke test`). Update ruleset `27118584` whenever a job in `.github/workflows/ci.yml` is added or renamed.
