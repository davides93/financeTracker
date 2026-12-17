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

### Python lint and format (Ruff)

```bash
python3 -m pip install ruff==0.17.6
ruff check forecasting scripts tests
ruff format --check forecasting scripts tests
```

### Python Forecasting

```bash
HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 python -m unittest discover -s forecasting/tests -v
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
- Keep workflow permissions read-only (`permissions: contents: read`).
