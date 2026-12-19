# AGENTS.md

Instructions and local verification commands for contributors and coding agents working in this repository.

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
npm run lint
npm test
npm run build
```

`npm run build` runs strict TypeScript project-reference typechecking (`tsc -b`, covering `src/`, `vite.config.ts`, and `tests/**/*.ts`) before the Vite production build; `npm run lint` runs `oxlint --deny-warnings`.

### Python lint, format, and type check (Ruff and mypy)

```bash
python3 -m pip install ruff==0.17.6 mypy==2.4.1
ruff check forecasting scripts tests
ruff format --check forecasting scripts tests
mypy
```

### Python Forecasting

```bash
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

```bash
python3 -m unittest discover -s tests -p 'test_privacy.py' -v
git ls-files --cached --ignored --exclude-standard
```

## Guardrails

- Never commit personal financial data, backups, exports, `.env` files, or secrets; keep all test fixtures synthetic.
- Pin all third-party GitHub Actions in `.github/workflows/` to full 40-character commit SHAs and set `persist-credentials: false` on `actions/checkout`.
- Keep workflow permissions read-only (`permissions: contents: read`).
