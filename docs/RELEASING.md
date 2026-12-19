# Releasing Orizzonte

Releases are published internally to this repository only.

1. Make sure `main` is green and bump the version in `package.json`, `package-lock.json` and `src-tauri/tauri.conf.json` (they must match; `src-tauri/Cargo.toml` should follow).
2. Tag the commit on `main` and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The `Release` workflow (`.github/workflows/release.yml`) then:
   - verifies the tag is on `main`, matches the app version, and runs lint, tests and build;
   - creates a GitHub Release with generated notes and the web bundle (`orizzonte-web-vX.Y.Z.tar.gz` plus SHA-256);
   - builds and pushes the container image `ghcr.io/<owner>/financetracker:X.Y.Z` (and `latest` for non-prerelease tags) after a smoke test;
   - builds unsigned desktop installers (macOS `.dmg`, Linux `.deb`/`.AppImage`) and attaches them with SHA-256 files.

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
