# Releasing Orizzonte

Releases are published internally to this repository only.

1. Make sure `main` is green and bump the version in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml` (the release tag core version must match `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`).
2. Tag the commit on `main` and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The `Release` workflow (`.github/workflows/release.yml`) then:
   - verifies the tag is on `main` and matches `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`, then runs the full CI verification suite (`.github/workflows/ci.yml`: security/privacy, frontend, Python lint, Python forecasting tests, and Rust/Tauri checks) before publishing;
   - creates a GitHub Release with generated notes, the web bundle (`orizzonte-web-vX.Y.Z.tar.gz` plus SHA-256), and a SLSA build provenance attestation;
   - builds and pushes the container image `ghcr.io/<owner>/financetracker:X.Y.Z` (and `latest` for non-prerelease tags) after a smoke test, and pushes a SLSA build provenance attestation for the pushed image digest to GHCR;
   - builds unsigned desktop installers (macOS `.dmg`, Linux `.deb`/`.AppImage`/`.rpm`), attaches them with SHA-256 files, and generates SLSA build provenance attestations for the produced installers.

Tags with a suffix such as `v0.2.0-rc.1` are published as prereleases and do not move `latest`.

Run the image locally: `docker run --rm -p 8080:8080 ghcr.io/<owner>/financetracker:X.Y.Z`.
The package is private to the repository by default; grant access under the package settings on GitHub.

### Refreshing `Dockerfile` base image digests

`Dockerfile` pins its `FROM` base images to multi-arch manifest list SHA-256 digests so releases are reproducible and do not drift when upstream tags move. Because pinned images do not pick up upstream security patches automatically, refresh both digests before cutting a release by inspecting the top-level manifest list digest (not a single-architecture child manifest):

```bash
docker buildx imagetools inspect node:26-alpine
docker buildx imagetools inspect nginxinc/nginx-unprivileged:stable-alpine
```

Alternatively, with [`crane`](https://github.com/google/go-containerregistry/tree/main/cmd/crane):

```bash
crane digest node:26-alpine
crane digest nginxinc/nginx-unprivileged:stable-alpine
```

Update the `@sha256:<digest>` values on both `FROM` lines in `Dockerfile` (keeping the tag before `@sha256:`).

Desktop installers are unsigned. Code signing and notarization (Apple Developer ID) are not configured.

## Verifying release provenance

Every tagged release generates GitHub SLSA build provenance attestations for the web bundle, desktop installers, and GHCR container image. You can verify any downloaded artifact or container image with the [GitHub CLI (`gh`)](https://cli.github.com/):

- **Web bundle**:
  ```bash
  gh attestation verify orizzonte-web-vX.Y.Z.tar.gz --repo davides93/financeTracker
  ```
- **Desktop installers** (`.dmg`, `.deb`, `.AppImage`, or `.rpm`):
  ```bash
  gh attestation verify <installer-file> --repo davides93/financeTracker
  ```
- **GHCR container image**:
  ```bash
  gh attestation verify oci://ghcr.io/davides93/financetracker:X.Y.Z --repo davides93/financeTracker
  ```

For private repositories or private GHCR packages, authenticate the GitHub CLI first (`gh auth login` or set `GH_TOKEN` with access to the repository and package; container verification also requires registry access such as `docker login ghcr.io` or a token with `read:packages`).
