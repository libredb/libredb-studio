# Windows packaging (issue #114)

Everything that turns the standalone payload into the `win32-x64` release zip
installed by winget, Chocolatey, and the npx launcher. The Linux siblings live
in [`packaging/linux/`](../linux).

| Piece | Purpose |
|---|---|
| [`launcher/`](launcher) | Go source of `libredb-studio.exe`: resolves its own directory, applies the local-first defaults (`HOSTNAME`/`LIBREDB_BIND`, `STORAGE_SQLITE_PATH` under `%LOCALAPPDATA%\LibreDB\Studio`, `WORKFLOW_LOCAL_DATA_DIR` beside that file, `NODE_ENV=production`, `NEXT_MANUAL_SIG_HANDLE=true` so Studio's shutdown handler ends the server), always sets `LIBREDB_BUNDLED_PROVIDERS_DIR` to the `providers` directory beside it, and runs the bundled `node\node.exe` against `server.js`, except that a first argument `providers` is refused by one sentence naming npx and the images, exit 2, and a `LIBREDB_BUNDLED_PROVIDERS_DIR` already in its environment, the empty one included, is refused by one sentence, exit 1 |
| [`fetch-node.sh`](fetch-node.sh) | Downloads the pinned Node runtime zip from nodejs.org, verifies the in-repo sha256, installs only `node.exe` into the payload |
| [`../winget/`](../winget) | winget manifest templates (`LibreDB.Studio`), rendered by [`scripts/render-windows-packaging.mjs`](../../scripts/render-windows-packaging.mjs) |
| [`../chocolatey/`](../chocolatey) | Chocolatey package templates (`libredb-studio`), rendered by the same script |

The release flow (`.github/workflows/release-artifacts.yml`, `windows-package`
job) builds the payload natively on `windows-latest`, bundles Node and the
launcher, re-packs the FLAT zip (`scripts/lib/pack-standalone-zip.sh`, flat so
winget's `NestedInstallerFiles.RelativeFilePath` stays `libredb-studio.exe` across releases
and Chocolatey unzips straight into its tools directory),
and smoke-boots `libredb-studio.exe` before anything is attached to the
release. After the release publishes, the `chocolatey` and `winget` jobs push
the community-catalog updates; their secrets and switches are in
[distribution/README.md](../../distribution/README.md#ci-secrets-that-gate-publishing).
Neither job runs for a release candidate.
Scoop's Extras bucket updates itself: its Excavator reads our release feed through the manifest's `checkver` regex, `releases/tag/([\d.]+)"`, and the hash from `SHA256SUMS`, so renaming the tag shape, the zip or `SHA256SUMS` stops Scoop updates without any failure here.

## First listing and back versions

A first listing in winget or Chocolatey is a human step; both are live, and every release updates them.
The `winget` job skips with a notice while the package id is not in `microsoft/winget-pkgs`, so a first manifest, or a back version published while the channel was switched off, is rendered from the templates and submitted by hand.
Never re-dispatch `release-artifacts` for a published version: its asset steps would fight the immutable release.

```bash
VERSION=<version>
gh release download "$VERSION" --pattern SHA256SUMS --dir dist
for t in packaging/winget/*.tmpl; do
  out="manifests/l/LibreDB/Studio/$VERSION/$(basename "${t%.tmpl}")"
  node scripts/render-windows-packaging.mjs "$t" dist/SHA256SUMS "$VERSION" "$out"
done
```

Then submit `manifests/l/LibreDB/Studio/$VERSION` with `wingetcreate submit --token <classic PAT>` (Windows only), or commit it to a branch of a `microsoft/winget-pkgs` fork and open the pull request, titled `New version: LibreDB.Studio version <version>`.
Upstream validation downloads the `InstallerUrl`, so the release must be published first.
A Chocolatey back version is pushed by hand from the same choco container the job uses.

winget is measured by the `github-dir-max-version` probe, since winget-pkgs lists every version and has no "latest" document.
Chocolatey is measured by a `remote_file` pin on the community OData feed filtered to `IsLatestVersion`, which lists approved versions only, so a Chocolatey DRIFT row means the version is still in moderation.

## Chocolatey moderation

The community repository is moderated: every new version waits for a human approval, from days to weeks, and until then `choco install libredb-studio` serves the previous one.
So the push step is `continue-on-error` and `choco pack` is not: `push.chocolatey.org` answers `403` while a version is in moderation with none approved, or when too many versions wait, which is no fault of the release, while a pack failure is our own broken template.
`tests/unit/release-chocolatey.test.ts` holds both halves.
The job summary's Chocolatey section shows the push outcome and the feed's status for that exact version, read from `Packages(Id='libredb-studio',Version='<version>')`.
A package with trusted status skips moderation; a moderator grants it by hand, usually to the software's author after a few clean approvals.

## Working on the launcher (any OS)

The launcher is dependency-free Go with its pure logic unit-tested
host-agnostically, no Windows box needed:

```bash
cd packaging/windows/launcher
gofmt -l .          # formatting (must print nothing)
go vet ./...
go test ./...
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o libredb-studio.exe .
```

The same commands run in the `windows-package` release job before every build.
