# LibreDB Studio desktop shell

A Tauri v2 window around the standalone LibreDB Studio server. The shell adds no
features: it starts the same `node server.js` payload every other channel ships,
waits for it to become healthy, logs the local user in and shows the app.
Installing it is [docs/DISTRIBUTION.md, "Desktop app"](../docs/DISTRIBUTION.md#desktop-app).

It ships for Linux, macOS and Windows.
The macOS `.dmg` is signed and notarized; the Windows installer is **not signed**, because Windows code signing needs a certificate this project does not have, and SmartScreen warns on first run until it does.
A brew cask, a Microsoft Store MSIX and the Tauri updater are not built.

## Layout

```
desktop/
  src/index.html            splash page shown while the server boots
  src-tauri/
    tauri.conf.json         bundle config; app version comes from the repo-root package.json
    desktop-entry.hbs       desktop-file template (display name, StartupWMClass)
    src/lib.rs              boot sequence and supervision (the Tauri wiring)
    src/net.rs              free-port pick + /api/db/health gate
    src/sidecar.rs          the child process: env contract, log tail, shutdown
    src/handoff.rs          reads the bootstrap password, builds the login script
    src/layout.rs           finds the bundled node runtime and payload
    src/backoff.rs          restart policy
    icons/                  bundle icons (generated from public/logo.svg)
    bin/node-<triple>       staged by the build script, git-ignored
    payload/                staged by the build script, git-ignored
```

## How it boots

1. The window opens on the bundled splash page immediately.
2. A background thread picks a free loopback port and spawns
   `node server.js` from the bundled payload with `STORAGE_PROVIDER=sqlite`,
   `LIBREDB_ADMIN_FILE_ACCESS=full`,
   `STORAGE_SQLITE_PATH` inside the per-user data directory
   (`$XDG_DATA_HOME/org.libredb.Studio` on Linux, `~/.var/app/org.libredb.Studio/data/...`
   inside Flatpak), `WORKFLOW_LOCAL_DATA_DIR` beside it unless the shell sets one, and
   `LIBREDB_BUNDLED_PROVIDERS_DIR` at the payload's `providers` directory
   ([DISTRIBUTION.md](../docs/DISTRIBUTION.md#bundled-providers-directory)).
   A `LIBREDB_BUNDLED_PROVIDERS_DIR` the shell inherits, the empty one included, is refused
   before any of this: the splash shows the one sentence naming it and no server starts.
3. It polls `GET /api/db/health` until it answers 200 (30 s budget).
4. It reads the admin password the server's zero-config first run (#109) wrote to
   `auth-bootstrap.json` in that data directory and navigates the webview to `/`.
   With a session already in the webview's cookie jar that is the workspace; on a
   first run the server redirects to `/login`, where the shell evaluates a small
   script that POSTs the credentials to the existing `/api/auth/login` route and
   replaces the page with `/`. Landing on `/` either way is deliberate - going to
   `/login` directly would send a returning admin to the admin dashboard instead.
5. If the server dies later, the shell restarts it (1 s, 5 s, 15 s) and then
   gives up with the captured server log shown on the splash page.

Notes on the choices, since they are easy to get wrong later:

- **No credentials are invented by the shell.** `JWT_SECRET` and
  `ADMIN_PASSWORD` are left unset so the server generates and persists them
  itself, mode 0600, next to the storage database. Sessions therefore survive
  restarts, and `auth-bootstrap.json` stays the documented fallback if the
  automatic handoff ever fails - the user can read the password out of it and log
  in by hand. The shell also clears inherited `ADMIN_PASSWORD` / `AUTH_BOOTSTRAP`
  / storage variables so a developer's shell cannot break that contract.
- **The server is never exposed.** `HOSTNAME=127.0.0.1` and a random port; the
  parent process' `HOSTNAME` (the machine name on most desktops) would otherwise
  become the bind address.
- **The sidecar cannot outlive the shell.** Window close and app exit both run a
  SIGTERM-then-SIGKILL shutdown, `Drop` repeats it, and on Linux the child gets
  `PR_SET_PDEATHSIG` so even a killed shell takes the server with it.
  The shell starts the server with `NEXT_MANUAL_SIG_HANDLE=true` and gives it 30 s between SIGTERM and SIGKILL, over the 25 s Studio's shutdown handler may take (docs/DISTRIBUTION.md, "Stopping the server").
- **No shell plugin, no IPC surface.** The child process is spawned from Rust
  with `std::process`, so the webview has no command it could invoke.
- **`productName` stays space-free.** It names the bundled resource directory
  (`usr/lib/<productName>/payload`), which the Flatpak manifest's build commands
  and the build scripts then handle without quoting gymnastics. The display name
  lives in `desktop-entry.hbs` and the window `title` instead; the AppImage smoke
  test fails the build if a space reappears.
- **Symlinks do not survive bundling.** Turbopack resolves the externalized
  database drivers (`pg`, `mysql2`, `mongodb`, `ssh2`, `better-sqlite3`) through
  hashed symlinks under `payload/.next/node_modules`, and Tauri's resource copy
  drops symlinks silently - the directory is simply missing from the bundle and
  every request fails with `Failed to load external module <driver>-<hash>`, while
  the server still logs "Ready". The build script materializes those symlinks as
  real directories and the smoke test asserts the directory is present.

## Development

```bash
# One-time system dependencies (Debian/Ubuntu names)
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev patchelf file squashfs-tools

# Stage the payload + node sidecar, then bundle an AppImage (keeps the staging
# directories so `tauri dev` works straight after)
scripts/build-desktop-appimage.sh dist --smoke --keep-stage

# The same on macOS, which needs no system dependencies beyond the Xcode
# command line tools
scripts/build-desktop-dmg.sh dist --smoke --keep-stage

# The same on Windows, in Git Bash, which needs no system dependencies
# beyond the MSVC build tools
scripts/build-desktop-windows.sh dist --smoke --keep-stage

# Iterate on the shell itself against the staged payload
cd desktop/src-tauri && bunx @tauri-apps/cli@2.11.4 dev

# Unit tests (pure logic: port pick, env contract, handoff, backoff, shutdown)
cd desktop/src-tauri && cargo test
```

`cargo test` needs Rust >= 1.88 (the floor of the Tauri 2.11 dependency tree).

## Packaging

- **AppImage and GUI .deb:** one `scripts/build-desktop-appimage.sh` run produces
  both `libredb-studio-desktop-<version>-linux-<arch>.AppImage` and
  `libredb-studio-desktop_<version>_<debarch>.deb`, each with a `.sha256`
  sidecar. `--smoke` checks the .deb's layout and boots the bundled server out of
  the extracted AppDir (no display needed) to prove the bundle is complete.
  Release CI runs it per architecture in
  `.github/workflows/release-artifacts.yml`; both artifacts are required release
  assets. `--deb-only` skips the AppImage, which is the way to build on a host
  without the linuxdeploy GTK toolchain (`librsvg2-dev` and friends).
- **macOS .dmg:** `scripts/build-desktop-dmg.sh` produces
  `libredb-studio-desktop-<version>-macos-<arch>.dmg` with a `.sha256` sidecar,
  built natively per architecture. `--smoke` mounts the shipped image and boots
  the bundled server from inside the mounted `.app` - the artifact is what
  ships, so the test reads the artifact rather than the tree it was built from.
  Signing is environment-driven: with `APPLE_SIGNING_IDENTITY` and the rest of
  the `APPLE_*` variables set, Tauri signs and notarizes; with none set the
  script builds an **unsigned** bundle and says so, because a fork's pull
  request has no secrets and must still build something. An unsigned bundle is a
  build check only - Gatekeeper refuses it on any machine but the one that built
  it. `desktop/src-tauri/entitlements.plist` carries the three hardened-runtime
  entitlements the Node sidecar needs, each with its reason; the minimum system
  version is 13.5, which is what the pinned Node binaries themselves record
  (`otool -l` reports `minos 13.5` for both architectures).
- **Windows installer:** `scripts/build-desktop-windows.sh` produces
  `libredb-studio-desktop-<version>-windows-x64-setup.exe` with a `.sha256`
  sidecar, built on Windows in Git Bash. The installer is NSIS and installs for
  the current user, so it needs no administrator rights. The window uses
  WebView2, which Windows 10 and 11 already carry; the bootstrapper in the
  installer only runs where it is missing. `--smoke` installs the shipped
  installer silently into a temporary directory and boots the bundled server
  from the installed tree, so the test reads the artifact rather than the tree
  it was built from. The installer is unsigned today; `--require-signed` refuses
  to finish unless Authenticode reports a valid signature, and release CI should
  pass it in the same commit that brings a certificate.
  Two Windows-only behaviours are handled in the shell rather than the bundle:
  the sidecar is started with `CREATE_NO_WINDOW`, or Windows would open an empty
  console beside the app whose close button kills the server, and shutdown skips
  the grace period, since Windows has no SIGTERM to grant it and every close
  would otherwise hang for 30 seconds. A server that outlives a crashed shell -
  Windows has no parent-death signal, which is what the Linux build uses - is
  closed by `desktop/src-tauri/installer-hooks.nsh` before an install or an
  uninstall, so an orphan cannot lock the files either one has to replace - the
  window first and the server after it, because the template runs that hook
  before its own running-app check and closing the server first would only make
  the supervisor start another one.
  `--smoke` installs and uninstalls for real, so it refuses to run when Studio
  is already installed for the current user, passes `/NS` to create no
  shortcuts, and removes the saved install location afterwards.
- **The Linux bundler leaves one file unusable to anyone but its builder, and
  the build repacks the image to fix it.** linuxdeploy writes `AppRun.wrapped` into
  the AppDir as `0770 root:root`. The AppImage runtime hides that from the only
  case anyone tests: the squashfs is mounted through FUSE privately to the
  invoking user, and a private FUSE mount skips the kernel permission check, so
  double-clicking works whatever the recorded mode says. Read the same bytes
  WITH permission checks - an extracted AppDir owned by another uid, a container
  running as non-root, or firejail's `--appimage` mount, which is what
  AppImageHub's review CI uses - and `AppRun` cannot exec `AppRun.wrapped`: a
  bare `Permission denied`, no window, nothing to diagnose from. So
  `scripts/build-desktop-appimage.sh` audits the extracted modes with
  `scripts/check-appimage-perms.mjs` and, when the audit fails, widens the modes
  and repacks with `mksquashfs` (hence `squashfs-tools`). The repack reuses the
  **original runtime bytes and squashfs parameters** rather than calling
  appimagetool again: the runtime decides whether the image mounts on the user's
  machine at all, so swapping it to fix a file mode would trade this defect for a
  worse one.
- **The Linux bundler changes native files of the provider packages, and the repack puts the staged ones back.**
  linuxdeploy writes a run path into ELF files of the AppDir, and the packages' lock pins every byte, so the server refuses a changed package at start and its engine is missing.
  The `--smoke` run fails when the server refuses a package.
- **The x64 AppImage is built on the oldest still-supported Ubuntu LTS, and that
  is load-bearing.** An AppImage inherits the glibc of its build machine, so the
  runner label sets the floor for every user: built on 24.04 the bundled
  GTK/WebKit stack requires GLIBC_2.38 and the Tauri binary GLIBC_2.39, which
  means the loader refuses every shared object on Ubuntu 22.04 (glibc 2.35) with
  nothing but `version 'GLIBC_2.38' not found` to go on. No release gate can see
  that - the machine that would notice is not in the pipeline - so the matrix
  pins `ubuntu-22.04` and `tests/unit/desktop-appimage-portability.test.ts`
  refuses any floating label. The same applies to AppImageHub, whose review CI
  runs the submitted AppImage on 22.04. arm64 is still on 24.04-arm; see REL2 in
  the backlog.
- **The bundled Node sidecar is named `libredb-studio-node`, not `node`.** The
  .deb installs it into the real `/usr/bin`, where `node` is owned by the distro
  `nodejs` package and dpkg would refuse the install. `externalBin` in
  `tauri.conf.json`, `NODE_BIN` in the build script and `NODE_BIN` in
  `src/layout.rs` all have to agree; `layout.rs` still probes the old name so an
  AppDir built before the rename keeps working.
- **Flatpak:** [`packaging/flatpak/`](../packaging/flatpak/) repacks
  that AppImage; Flathub declined the submission, so the manifest is dormant.
  See its README for the local build.
- **FlatPark:** [`packaging/flatpark/`](../packaging/flatpark/) pins the GUI .deb
  as Flatpak extra-data instead, because FlatPark does not accept AppImages.
