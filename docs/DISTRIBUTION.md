# Distribution & Install Guide

How to install, configure and upgrade LibreDB Studio through each channel, and how the server behaves at start and stop wherever it runs.
Every channel is listed in [distribution/CHANNELS.md](../distribution/CHANNELS.md).

| Channel | Best for |
|---|---|
| [Docker](#docker) | Servers, PaaS, CI, the quickest start |
| [Helm](#helm-kubernetes) | Kubernetes, Rancher |
| [OpenShift operator](#openshift-operator-operatorhub) | OpenShift |
| [npx](#npx) | A laptop with Node.js 24 or later |
| [Homebrew](#homebrew) | macOS and Linux workstations |
| [.deb and .rpm](#linux-packages-deb--rpm), [AUR](#arch-linux-aur) | Linux servers under systemd |
| [Snap](#snap) | Ubuntu and other snapd systems |
| [Windows](#windows-winget--chocolatey--scoop--portable-zip) | winget, Chocolatey, Scoop or a portable zip |
| [Desktop app](#desktop-app) | A desktop window instead of a browser tab |
| [VS Code extension](#vs-code-extension-marketplace) | Studio inside VS Code |
| [One-click platforms](#one-click-platforms) | A hosted platform that deploys the image from a button or template |
| [App catalogs](#app-catalogs-unraid-sealos) | Unraid, Sealos, Dokku, Google Cloud Marketplace |

Every server channel runs the same standalone server payload (`node server.js`) on Node.js; Bun is used only to build and for local development.
Each release attaches the payload's archives and packages to its [GitHub release](https://github.com/libredb/libredb-studio/releases), named as in [Release artifacts](#release-artifact-naming).

## Docker

`ghcr.io/libredb/libredb-studio` is the canonical image; `libredb/libredb-studio` on Docker Hub is a mirror.

```bash
docker run --name libredb-studio -p 3000:3000 --memory 1g --restart unless-stopped \
  -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite \
  ghcr.io/libredb/libredb-studio:latest
docker logs libredb-studio   # the first run prints the generated admin password
```

Docker starts the container again after a crash or a reboot, until you stop it with Ctrl-C or `docker stop`.
`--memory 1g` gives the container 1 GiB, and the server's heap follows it; what else runs on the machine can call for another value ([MEMORY.md](MEMORY.md)).
The `/app/data` volume keeps the generated credentials and the server-side SQLite storage; without it a new container generates new credentials ([Zero-config first run](#zero-config-first-run)).
Without `STORAGE_PROVIDER` the image keeps connections in the browser, and **Admin, Settings** can only be read ([STORAGE.md](STORAGE.md)).
An administrator's SQL reaches the connection's own database file and no other file in the container; `LIBREDB_ADMIN_FILE_ACCESS=full` lifts that, for example to query with DuckDB a CSV file you mounted or a Parquet file at an address ([`.env.example`](../.env.example)).
For production, set the secrets yourself and turn generation off:

```bash
docker run --name libredb-studio -p 3000:3000 --memory 1g --restart unless-stopped \
  -v libredb-data:/app/data -e STORAGE_PROVIDER=sqlite \
  -e AUTH_BOOTSTRAP=off -e JWT_SECRET="<a secret of at least 32 characters you keep>" \
  -e ADMIN_EMAIL=admin@libredb.org -e ADMIN_PASSWORD="<password>" \
  ghcr.io/libredb/libredb-studio:<version>
```

Generate a secret with `openssl rand -base64 32` once and store it: a new `JWT_SECRET` signs everyone out, and without a `STORAGE_ENCRYPTION_KEY` of its own the store's saved passwords can no longer be read ([STORAGE.md](STORAGE.md#rotating-a-key-invalidates-stored-credentials)).
`ADMIN_PASSWORD` seeds the account on the first start only ([STORAGE.md](STORAGE.md#accounts)).
Every variable is in [`.env.example`](../.env.example).
The container listens on both address families by default ([Network exposure](#network-exposure-bind-address)).
The images serve Studio at `/`; to serve it under a path, build an image as [REVERSE_PROXY.md](REVERSE_PROXY.md#serving-under-a-path) describes.

To upgrade, pull the new tag and recreate the container on the same volume.

Every image also carries the `libredb-studio` command, which serves `providers lock` and `providers install` ([PROVIDER_HOST.md](PROVIDER_HOST.md#from-the-npm-registry-verified)):

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "<absolute directory>:/providers" \
  --entrypoint libredb-studio ghcr.io/libredb/libredb-studio:<tag> \
  providers lock --dir /providers
```

`--user` makes the lock your file; without it the command runs as root, or through the image's entrypoint as uid 1001, which cannot write a directory it does not own.
What it writes and refuses is under [Locking a providers directory](#locking-a-providers-directory).

### Image tag model

| Tag | Published from | Moves |
|---|---|---|
| `<version>`, also a release candidate's (`2.0.0-rc.1`) | A release | Never |
| `latest` | A release, never a candidate | On each release |
| `main` | Every push to `main` | On each push |
| `sha-<commit>` | Every build | Never |

Pin `<version>` or `sha-<commit>` for a reproducible deployment.
Every tag is a `linux/amd64` and `linux/arm64` manifest, published once per variant, with the variant's suffix appended (`2.5.0-alpine`, `latest-alpine-slim`):

| Suffix | Dockerfile | Base |
|---|---|---|
| none | `Dockerfile` | Official Node 26 image on Debian `trixie-slim`; every example here pulls it |
| `-alpine` | `Dockerfile.alpine` | Official Node 26 image on Alpine (musl), with a much smaller set of OS findings |
| `-alpine-slim` | `Dockerfile.alpine-slim` | `alpine` with Alpine's own `nodejs` package; the smallest |

Each Dockerfile's `FROM` line pins the exact Node release.
`-alpine-slim` is the one variant that trades features for size: it drops sharp/libvips and the native files of the packages `variants.alpine-slim.withoutNative` of [`distribution/bundled-providers.json`](../distribution/bundled-providers.json) names, so an engine that needs them does not open there and its package says so.
Its Node follows Alpine's package index, with English-only ICU data.
Each channel keeps of each bundled package only the native files its manifest declares for that channel's platforms, and a package's own document states what its engine does where no native file ships.

### Docker Compose

[`docker-compose.example.yml`](../docker-compose.example.yml) pulls the published image:

```bash
cp docker-compose.example.yml docker-compose.yml
cp .env.example .env   # set JWT_SECRET (at least 32 characters) and ADMIN_PASSWORD
docker compose up -d   # http://localhost:3000
```

It refuses to start without `JWT_SECRET` and `ADMIN_PASSWORD`, and keeps its data in SQLite on the `libredb-data` volume.
`STORAGE_PROVIDER=local` in `.env` keeps connections in the browser instead, `libredb` keeps the data in a LibreDB database file on the same volume, and the file's comments name the lines to uncomment for `postgres`.
The same file works on platforms that deploy a Compose file, such as Dokploy, Coolify and Portainer.
The repository's own `docker-compose.yml` builds from source for development.

## Helm (Kubernetes)

```bash
helm repo add libredb https://libredb.org/libredb-studio/
helm install libredb libredb/libredb-studio \
  --set secrets.jwtSecret="$(openssl rand -base64 32)" \
  --set secrets.adminPassword='<password>'
```

The chart is also at `oci://ghcr.io/libredb/charts/libredb-studio`.
With no values it starts in zero-config mode; `--set config.authBootstrap=off` requires explicit secrets.
The [chart README](../charts/libredb-studio/README.md) is the values reference, with storage, credentials, upgrades and dual-stack Services, and [HELM_CHART.md](HELM_CHART.md) explains its design.
On Rancher, install it from the Apps page as [RANCHER.md](RANCHER.md) describes.

## OpenShift operator (OperatorHub)

On OpenShift, install the operator from the Community catalog of OperatorHub, or the chart in its openshift mode: [OPENSHIFT.md](OPENSHIFT.md) has the install, upgrade checks, console plugin, sign-in and uninstall.
The operator does not offer the chart's Rancher mode.
How it is built and released is [operator/README.md](../operator/README.md).

## npx

```bash
npx @libredb/studio                # downloads and verifies the payload, then starts
npx @libredb/studio --port 8080    # or PORT
npx @libredb/studio --help
```

It needs Node.js 24 or later on Linux, macOS (x64, arm64) or Windows (x64); Node 24 LTS is the runtime the payload is built on, and every native module is a Node-API module, so later majors work too.
On an older Node, npm silently installs the last release that allowed it, and that release says so on install once it is deprecated.

The launcher downloads the release's standalone archive (the zip on Windows), checks it against the release's `SHA256SUMS` and its provenance ([Launcher provenance check](#launcher-provenance-check)), caches it in `~/.libredb-studio/<version>/` and starts it.
A later run starts from the cache, and `--verify-cache` checks and extracts it again.
`npx @libredb/studio@next` runs the newest release candidate, or the release that followed it.

- Data lives in `~/.libredb-studio/data` (`%USERPROFILE%\.libredb-studio\data` on Windows), outside every version's cache, so a newer version starts on the same data.
  The launcher sets `STORAGE_SQLITE_PATH` there when you set none, and `WORKFLOW_LOCAL_DATA_DIR` to `~/.libredb-studio/workflow-data`.
  It also sets `STORAGE_PROVIDER=sqlite` when you set none, so connections, accounts and the settings of **Admin, Settings** are kept there; `STORAGE_PROVIDER=local` keeps connections in the browser.
  An administrator's SQL can reach every file you can; `LIBREDB_ADMIN_FILE_ACCESS=database` keeps it to the connection's own database, which suits a server other people sign in to.
  `ADMIN_PASSWORD` and `USER_PASSWORD` seed the accounts on the first start only ([STORAGE.md](STORAGE.md#accounts)).
  Data written by an npx run of 1.3.0 or earlier stays inside that version's cache, under `~/.libredb-studio/<version>/`, and is not moved.
- Every environment variable reaches the server.
- It sets `LIBREDB_LAUNCH_DIRECTORY` to the directory you ran it from, so a relative path a provider package declares means what it meant where you typed it.
- It sets `LIBREDB_MCP_DEFAULT_URL` to the MCP address of this start, made from `--host` and `--port`, which the server uses while `LIBREDB_MCP_URL` is not set ([MCP.md](MCP.md#enabling-it)).
- `--archive <path>` (or `LIBREDB_STUDIO_ARCHIVE`) starts from a local archive and skips the checksum unless you pass `--archive-sha256 <hex>`; use it only for archives you built or trust.

The npm package is published with npm provenance: `npm i @libredb/studio && npm audit signatures` verifies it.

### Launcher provenance check

After the checksum passes on a download or `--verify-cache`, the launcher runs `gh attestation verify` on the archive, pinned to the release workflow (`--signer-workflow libredb/libredb-studio/.github/workflows/release-artifacts.yml`).

| Outcome | Launcher |
|---|---|
| Verified | Prints `Provenance verified` and starts |
| Cannot verify: no `gh`, not signed in (`gh auth login`), no network, a rate limit, or a release below 0.9.63 | Warns with the reason and starts on the checksum alone |
| Rejected: the attestation fails the policy, or a release from 0.9.63 on has none for the archive's digest | Refuses to start, exit 1 |

Whoever can replace a release asset can replace its checksum line too, but cannot forge an attestation, so a missing attestation is the tampering signal.
`LIBREDB_STUDIO_SKIP_PROVENANCE=1` starts anyway, for example during a GitHub attestation outage.

## Homebrew

```bash
brew trust libredb/tap                    # needs Homebrew 6.0.13 or later: run brew update first if older
brew install libredb/tap/libredb-studio
libredb-studio                            # foreground; the first run prints the admin password
brew services start libredb-studio        # or as a service on port 3000
```

The formula installs the payload on Homebrew's `node@24` and keeps data in `$(brew --prefix)/var/libredb-studio/`, which `brew upgrade` leaves alone; both run modes share it and use SQLite storage unless you set `STORAGE_PROVIDER` for the foreground command.
In the foreground an administrator's SQL can reach every file you can unless you set `LIBREDB_ADMIN_FILE_ACCESS=database`, as the service does.
`ADMIN_PASSWORD` and `USER_PASSWORD` seed the accounts on the first start only ([STORAGE.md](STORAGE.md#accounts)).
The service keeps no output, so read the generated password from `auth-bootstrap.json` there.
On Linux, `brew services` registers a per-user systemd unit that starts at login and stops with your last session unless lingering is on (`loginctl enable-linger $USER`).

In the foreground, export variables or prefix the command, and bind beyond loopback with `LIBREDB_BIND=0.0.0.0 libredb-studio`.
The service sets only SQLite storage, `LIBREDB_ADMIN_FILE_ACCESS=database` and `HOSTNAME=127.0.0.1`, and Homebrew offers no way to add variables to it.
With that storage an administrator sets the AI model, MCP and the limits on **Admin, Settings**.
For OIDC, PostgreSQL storage, strict mode or another bind address run the foreground command, or put a reverse proxy in front.
Upgrade with `brew upgrade libredb-studio`.

## Linux packages (.deb / .rpm)

The packages for amd64 (x86_64) and arm64 (aarch64) carry the payload with a private, checksum-verified Node.js under `/usr/lib/libredb-studio` and install a hardened systemd unit:

```bash
VERSION=<version>
base=https://github.com/libredb/libredb-studio/releases/download/$VERSION
# Debian, Ubuntu
curl -fsSLO "$base/libredb-studio_${VERSION}_amd64.deb" -O "$base/libredb-studio_${VERSION}_amd64.deb.sha256"
sha256sum -c "libredb-studio_${VERSION}_amd64.deb.sha256" && sudo dpkg -i "libredb-studio_${VERSION}_amd64.deb"
# RHEL, Fedora, Rocky
curl -fsSLO "$base/libredb-studio-${VERSION}.x86_64.rpm" -O "$base/libredb-studio-${VERSION}.x86_64.rpm.sha256"
sha256sum -c "libredb-studio-${VERSION}.x86_64.rpm.sha256" && sudo rpm -i "libredb-studio-${VERSION}.x86_64.rpm"

sudo systemctl enable --now libredb-studio
journalctl -u libredb-studio     # the first run prints the generated admin password here
```

- Configuration is `/etc/libredb-studio/env`, `KEY=value` lines read by the unit, mode 0600, a commented template that upgrades never overwrite.
  Restart the unit after editing it.
- State is `/var/lib/libredb-studio`, owned by the unit's `DynamicUser`.
- `/usr/bin/libredb-studio` also runs without systemd, configured from your shell, with state in `${XDG_STATE_HOME:-~/.local/state}/libredb-studio/` unless `STORAGE_SQLITE_PATH` is set.
  It uses SQLite storage, as the unit does, unless you set `STORAGE_PROVIDER`.
  An administrator's SQL can then reach every file you can unless you set `LIBREDB_ADMIN_FILE_ACCESS=database`, as the unit does.
  `ADMIN_PASSWORD` and `USER_PASSWORD` seed the accounts on the first start only ([STORAGE.md](STORAGE.md#accounts)).
- To upgrade, install the new package with `dpkg -i` or `rpm -U`; a running service restarts.
  Removing the package stops and disables it.

## Arch Linux (AUR)

```bash
paru -S libredb-studio-bin
sudo systemctl enable --now libredb-studio
```

`libredb-studio-bin` repackages the release tarball for x86_64 and aarch64 with the same launcher, unit and `/etc/libredb-studio/env` as the `.deb` and `.rpm`, so the section above applies.
It takes Node.js from `nodejs-lts-krypton` (24.x) rather than bundling it.
The channel is pending until the package's first push to the AUR; [packaging/aur/README.md](../packaging/aur/README.md) has the details.

## Snap

```bash
sudo snap install libredb-studio
sudo snap logs libredb-studio   # the first run prints the generated admin password here
```

The snap runs a daemon on port 3000, for amd64 and arm64, with SQLite storage and the generated credentials in `$SNAP_DATA` (`/var/snap/libredb-studio/current`).
It is strictly confined to the `network` and `network-bind` interfaces, so it reaches databases over TCP only.
Releases go to `stable` and `candidate`, a release candidate to `candidate` only (`--candidate`); the store updates the snap itself.
The `.snap` attached to each release installs with `sudo snap install --dangerous libredb-studio_<version>_amd64.snap`, which skips the store's own verification.

Set variables in a systemd drop-in, then restart:

```bash
sudo systemctl edit snap.libredb-studio.libredb-studio.service
sudo chmod 600 /etc/systemd/system/snap.libredb-studio.libredb-studio.service.d/override.conf
sudo systemctl restart snap.libredb-studio.libredb-studio.service
```

```ini
[Service]
Environment=HOSTNAME=0.0.0.0
Environment=AUTH_BOOTSTRAP=off
Environment=JWT_SECRET=<paste the output of openssl rand -base64 32>
Environment=STORAGE_PROVIDER=postgres
Environment=STORAGE_POSTGRES_URL=postgresql://user:pass@127.0.0.1:5432/libredb
```

systemd expands no `$(...)` and splits `Environment=` on whitespace, so paste literal values.
`systemctl edit` writes the drop-in world-readable, hence the `chmod` once it holds a secret.

## Windows (winget / Chocolatey / Scoop / portable zip)

```powershell
winget install LibreDB.Studio
# or
choco install libredb-studio
# or
scoop bucket add extras; scoop install extras/libredb-studio

libredb-studio   # the first run prints the generated admin credentials
```

All three install the same zip: the payload, a private Node.js and the `libredb-studio.exe` launcher; open http://127.0.0.1:3000.
winget and Chocolatey take releases only, and a new Chocolatey version waits in that repository's moderation before `choco install` serves it.
A bundled provider package's native addon needs the Microsoft Visual C++ 2015-2022 x64 redistributable; winget and Chocolatey install it, and with Scoop run `scoop install extras/vcredist2022` once.
From 2027-01-01 Chocolatey's terms restrict managing organizational fleets from its community repository: an organization installs from an internal mirror of it.

- The server binds `127.0.0.1` whatever `HOSTNAME` says; `LIBREDB_BIND=0.0.0.0` exposes it.
- State is in `%LOCALAPPDATA%\LibreDB\Studio\` unless `STORAGE_SQLITE_PATH` is set, so an upgrade or reinstall keeps it.
  The launcher uses SQLite storage unless you set `STORAGE_PROVIDER`.
  An administrator's SQL can reach every file you can; `LIBREDB_ADMIN_FILE_ACCESS=database` keeps it to the connection's own database.
  `ADMIN_PASSWORD` and `USER_PASSWORD` seed the accounts on the first start only ([STORAGE.md](STORAGE.md#accounts)).
- Configuration is environment variables, the same set as on Linux.
- Upgrade with `winget upgrade LibreDB.Studio`, `choco upgrade libredb-studio`, or `scoop update` followed by `scoop update libredb-studio`.

### Portable zip (no package manager)

Download `libredb-studio-standalone-<version>-win32-x64.zip` and `SHA256SUMS` from the release:

```powershell
Get-FileHash .\libredb-studio-standalone-<version>-win32-x64.zip -Algorithm SHA256   # compare with SHA256SUMS
mkdir libredb-studio
tar -xf .\libredb-studio-standalone-<version>-win32-x64.zip -C libredb-studio
.\libredb-studio\libredb-studio.exe
```

## Desktop app

The desktop app is a window, not a server you open in a browser: a Tauri shell starts the payload on a random loopback port, signs you in and shows the workspace.
It ships as an AppImage, a Debian package, a Flatpak from FlatPark, a macOS .dmg and a Windows installer.
It is built for Linux x64 and arm64, macOS x64 and arm64, and Windows x64; [desktop/README.md](../desktop/README.md) describes the shell.
State lives in `~/.local/share/org.libredb.Studio` on Linux (`~/.var/app/org.libredb.Studio/data/org.libredb.Studio` under Flatpak), in `~/Library/Application Support/org.libredb.Studio` on macOS and in `%APPDATA%\org.libredb.Studio` on Windows; deleting it resets the app.

```bash
# AppImage (needs FUSE, or run it with --appimage-extract-and-run)
curl -fLO https://github.com/libredb/libredb-studio/releases/download/<version>/libredb-studio-desktop-<version>-linux-x64.AppImage
chmod +x libredb-studio-desktop-<version>-linux-x64.AppImage && ./libredb-studio-desktop-<version>-linux-x64.AppImage

# Debian package: no FUSE, a menu entry, WebKitGTK from the distribution
sudo apt install ./libredb-studio-desktop_<version>_amd64.deb

# Flatpak from FlatPark (the Flathub remote only provides the GNOME runtime)
flatpak --user remote-add --if-not-exists flatpark https://dl.flatpark.org/flatpark.flatpakrepo
flatpak --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak --user install flatpark org.libredb.Studio

# macOS: open the .dmg and drag the app onto Applications
curl -fLO https://github.com/libredb/libredb-studio/releases/download/<version>/libredb-studio-desktop-<version>-macos-arm64.dmg

# Windows: run the installer (it installs for the current user, no administrator rights)
curl -fLO https://github.com/libredb/libredb-studio/releases/download/<version>/libredb-studio-desktop-<version>-windows-x64-setup.exe
```

The Windows installer is not code signed yet, so SmartScreen warns the first time it runs: choose More info, then Run anyway.
Check the download against its `.sha256` sidecar before you do.

Each release asset has a `.sha256` sidecar to check with `sha256sum -c`.
`libredb-studio-desktop_<version>_<arch>.deb` is the app; `libredb-studio_<version>_<arch>.deb` is the server package, and the two can be installed side by side.
The Flatpak has network access and no file access, so a database file on the host needs a grant: `flatpak override --user --filesystem=~/databases org.libredb.Studio`.
Studio is not on Flathub.

## VS Code extension (Marketplace)

```bash
code --install-extension libredb.libredb-studio
```

Or search for LibreDB Studio in the Extensions view.
It runs its own backend rather than this server; [vscode-extension/ARCHITECTURE.md](../vscode-extension/ARCHITECTURE.md) describes it, and [vscode-extension/RELEASING.md](../vscode-extension/RELEASING.md) how it is released.

Editors that read [Open VSX](https://open-vsx.org) instead of the Marketplace - VSCodium, Cursor, Windsurf and others - cannot install it yet.
The release workflow uploads the same tested VSIX there, and the namespace is waiting on the Eclipse Foundation ([#4103](https://github.com/libredb/libredb-studio/issues/4103)); the `open-vsx` row of [`distribution/channels.yaml`](../distribution/channels.yaml) stays `pending` until it arrives.
The extension publishes no VSIX of its own anywhere else, so until then those editors have no copy to install.

## One-click platforms

Each platform's template deploys the image.
What it sets up and what you set before the first start:

| Platform | The template sets up | You set first | Guide |
|---|---|---|---|
| DigitalOcean | A Droplet running the image under systemd; the first boot writes `JWT_SECRET` and both passwords to `/etc/libredb-studio.env`, with SQLite and `AUTH_COOKIE_SECURE=false` on port 3000 | Nothing; the login message names the file | [`deploy/digitalocean/README.md`](../deploy/digitalocean/README.md) |
| Koyeb | `ADMIN_EMAIL`, a too-short `JWT_SECRET` placeholder, `LLM_*` placeholders and browser storage on a free instance | A `JWT_SECRET` of at least 32 characters; an unset `ADMIN_PASSWORD` is printed to the log on every start | [`deploy/koyeb/README.md`](../deploy/koyeb/README.md) |
| Render | A Blueprint from [`render.yaml`](../render.yaml) that builds the Dockerfile, with browser storage | The secrets and accounts the Blueprint asks for; server-side storage needs a disk or PostgreSQL, as `render.yaml` explains | [`render.yaml`](../render.yaml) |
| Railway | Generated `JWT_SECRET` and passwords, SQLite on a volume | Nothing; the passwords are in the service's Variables | [`deploy/railway/README.md`](../deploy/railway/README.md) |
| Sealos | `JWT_SECRET`, strict mode, SQLite or a managed PostgreSQL | An admin email and password | [Sealos](#sealos-app-store) |
| CapRover | Generated `JWT_SECRET` and passwords, SQLite, `AUTH_COOKIE_SECURE=false`; an auto-connect entry also connects the server's databases | Nothing | [`deploy/caprover/README.md`](../deploy/caprover/README.md) |
| Fly.io | [`fly.toml`](../fly.toml): SQLite on a volume | A volume and secrets | [Fly.io](#flyio) |
| Dokploy | Generated `JWT_SECRET` and passwords, SQLite, `AUTH_COOKIE_SECURE=false` | Nothing; the passwords are on the Environment tab | [`deploy/dokploy/README.md`](../deploy/dokploy/README.md) |
| Easypanel | Generated `JWT_SECRET` and passwords, SQLite | The admin and user emails | [Template](https://github.com/easypanel-io/templates/tree/main/templates/libredb-studio) |
| ZopDay | The image and port 3000 only | Nothing; set your own `JWT_SECRET` so sessions survive a new container, and PostgreSQL storage so connections survive a redeploy | None |
| Pethost | `JWT_SECRET`, SQLite | `ADMIN_EMAIL` and `ADMIN_PASSWORD` | [Template](https://github.com/pethost-dev/templates/tree/main/libredb-studio) |
| Weeny Cloud | Pinned image, generated admin password and `JWT_SECRET`, SQLite on persistent storage, private HTTPS | Sign in with the generated credentials after retrieving the password from your server | [Setup and upgrade guide](https://weeny.cloud/recipes/libredb-studio) |
| Hostim | Pinned image, generated `ADMIN_PASSWORD` and `JWT_SECRET`, a managed PostgreSQL database, `/app/data` on a volume, HTTPS | Nothing; the generated password is in the app's environment variables | [Guide](https://hostim.dev/docs/templates/libredb-studio/) |
| Cosmos | Generated `JWT_SECRET` and passwords, SQLite, a route behind SmartShield | The app's URL | [`deploy/cosmos/README.md`](../deploy/cosmos/README.md) |
| Kubero | SQLite, `AUTH_COOKIE_SECURE=false`, empty secrets that the first start generates | Nothing | [`deploy/kubero/README.md`](../deploy/kubero/README.md) |

With storage in the browser (Koyeb, Render, ZopDay), connections live in each user's browser and the agent cannot use them ([AGENT.md](AGENT.md#reading-data-and-only-suggesting-queries)).
`AUTH_COOKIE_SECURE=false` sends the session cookie in cleartext until Studio is behind HTTPS; remove it then.
Most templates pin an image tag, so a new release reaches them when the template is bumped; Koyeb, ZopDay and Cosmos pull `latest`, and Render builds from source.

### Fly.io

Fly.io has no template gallery, so [`fly.toml`](../fly.toml) at the repository root is the recipe: the published image, SQLite on a volume at `/app/data`, a health check on `/api/db/health`, and a machine that stops when idle and wakes on the next request.
First set the image tag in `fly.toml` to the release you deploy: the file in the repository is not moved at every release.
With [flyctl](https://fly.io/docs/flyctl/install/):

```bash
git clone https://github.com/libredb/libredb-studio && cd libredb-studio
fly launch --copy-config --no-deploy --name <app name> --region <region>
fly volumes create libredb_data --size 1 --region <the same region>
fly secrets set JWT_SECRET="$(openssl rand -hex 32)" \
  ADMIN_EMAIL=admin@libredb.org ADMIN_PASSWORD='<password>' \
  USER_EMAIL=user@libredb.org USER_PASSWORD='<password>'
fly deploy
```

- Run one machine: a volume attaches to one machine, so a second one would get its own empty database.
  For several, use `STORAGE_PROVIDER=postgres` with `STORAGE_POSTGRES_URL`.
- The passwords seed the accounts on the first start only.
  To change the admin password, set the new `ADMIN_PASSWORD` with `ADMIN_PASSWORD_RESET=true`, sign in, then `fly secrets unset ADMIN_PASSWORD_RESET` ([STORAGE.md](STORAGE.md#accounts)); change the user account's under Admin, Accounts.
- Other settings, such as AI and OIDC, are `fly secrets set` too.
- To upgrade, move the image tag in `fly.toml` to the new release and run `fly deploy`.

## App catalogs (Unraid, Sealos)

These platforms list Studio in their own catalogs and deploy the published image.
A catalog serves a new release once its template is bumped.

### Unraid (Community Applications)

In the Unraid web UI: Apps, search for LibreDB Studio, Install.
The form asks for `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 8 characters) and `JWT_SECRET` (at least 32), so nothing is generated; keep what you typed.
The web UI defaults to host port 3006, and `/mnt/user/appdata/libredb-studio` holds the SQLite storage at `/app/data`.
`AUTH_COOKIE_SECURE=false` is set for a LAN over plain HTTP; set it to `true` once Studio is behind HTTPS.
Unraid offers the update once the template is bumped.

### Sealos (App Store)

In the [Sealos App Store](https://sealos.io/products/app-store/libredb-studio), Deploy Now and give an admin email and password (at least 8 characters).
The template generates `JWT_SECRET`, sets `AUTH_BOOTSTRAP=off`, and stores data in SQLite on a 1 GiB volume, or in a managed PostgreSQL when you tick Use PostgreSQL storage ([STORAGE.md](STORAGE.md)).

### Dokku plugin

```bash
sudo dokku plugin:install https://github.com/libredb/dokku-libredb-studio.git
dokku libredb-studio:install
dokku letsencrypt:enable libredb-studio
```

`libredb-studio:install` deploys a pinned image, connects Studio to every database service on the host, keeps that list current through the [seed connection file](SEED_CONNECTIONS.md), and prints the admin login.
The session cookie is `Secure`, hence the `letsencrypt` step; the [plugin's README](https://github.com/libredb/dokku-libredb-studio) has the rest.

### Google Cloud Marketplace

A free Terraform Kubernetes app: find LibreDB Studio in the Marketplace in the Google Cloud console and deploy it into your own GKE cluster, with the Kubernetes Engine Admin role on the project.
Its version number is the Marketplace's own and is not comparable with a release tag.

## Zero-config first run

A start that creates its server store begins with a few engines in use; an administrator adds the others under **Admin, Engines** and restarts Studio ([PROVIDER_HOST.md](PROVIDER_HOST.md#the-engines-a-new-server-begins-with)).

When `JWT_SECRET` is not set, and under local sign-in when `ADMIN_PASSWORD` is not set, the server generates the missing one on its first start, keeps it in `<data dir>/auth-bootstrap.json` (mode 0600) and prints the admin password once:

```
============================================================
 LibreDB Studio first run: generated admin credentials
 Email:    admin@libredb.org
 Password: <generated>
 Stored in <data dir>/auth-bootstrap.json (delete the file to regenerate)
============================================================
```

- The data dir is the directory of `STORAGE_SQLITE_PATH` (`./data` in the payload and the image).
  Without a persistent data dir, every new container generates new credentials.
- A variable you set always wins; only a missing one is generated.
- A `JWT_SECRET` you set must be at least 32 characters, or the server stops at start with exit code 1 and a banner saying so.
- `USER_PASSWORD` is never generated: without it the user account does not exist.
- Under `NEXT_PUBLIC_AUTH_PROVIDER=oidc` or `openshift` only the JWT secret is generated.
- The [Unraid](#unraid-community-applications) and [Sealos](#sealos-app-store) templates ask for credentials in their install form, so they print no banner and write no `auth-bootstrap.json`.

`AUTH_BOOTSTRAP=off` turns generation off and requires explicit `JWT_SECRET` and `ADMIN_PASSWORD`; use it in production.
A missing `ADMIN_PASSWORD` then shows as an error on the login page, and a missing `JWT_SECRET` stops the server at start.
Zero-config is the default of every channel that starts the server itself, the Helm chart included, except the Sealos template and the AWS and Azure Marketplace images, which set `AUTH_BOOTSTRAP=off` with explicit credentials.
Any other `AUTH_BOOTSTRAP` value logs a warning and keeps zero-config on.

## Network exposure (bind address)

The native channels bind `127.0.0.1` by default, and exposing them is an explicit choice.
A container binds all of its own addresses and is isolated by container networking instead.

| Channel | Default | To expose |
|---|---|---|
| npx | `127.0.0.1` | `--host 0.0.0.0`, `LIBREDB_BIND=0.0.0.0`, or a `HOSTNAME` that differs from the machine's own name |
| .deb, .rpm, AUR under systemd | `127.0.0.1` | `HOSTNAME=0.0.0.0` in `/etc/libredb-studio/env`, then restart |
| .deb, .rpm run directly, Homebrew, Windows | `127.0.0.1` | `LIBREDB_BIND=0.0.0.0` |
| Snap | `127.0.0.1` | `Environment=HOSTNAME=0.0.0.0` in the unit's drop-in |
| Docker, Helm | `::` where the container can serve both families, otherwise `0.0.0.0` | Publish or route the port; `HOSTNAME=0.0.0.0` (chart: `config.bindAddress`) pins IPv4 |

The wrappers that take `LIBREDB_BIND` ignore an inherited `HOSTNAME`, which under Docker is the container id; under systemd the unit's `HOSTNAME` still applies.
The .deb, .rpm and AUR wrapper takes a run for a unit's when `INVOCATION_ID` is set, except in a terminal whose processes systemd keeps in a scope: there the desktop session handed the variable on.
A unit of your own that starts it in `tmux` or through `su -P` can look like such a terminal, so set `LIBREDB_BIND` and `LIBREDB_ADMIN_FILE_ACCESS=database` there.
npx ignores a `HOSTNAME` equal to the machine's own name for the same reason, so a container started with `--hostname` naming itself needs `--host` or `LIBREDB_BIND`.

Any of these takes an IPv6 literal: `::` listens on every IPv6 and, in Node.js, every IPv4 address through one socket, and `::1` is IPv6 loopback.
Node.js keeps a `::` listener dual-stack even under `net.ipv6.bindv6only=1`, a setting each container network namespace starts at 0 anyway.
At start, the image's entrypoint takes an explicit `LIBREDB_BIND` or `HOSTNAME`; otherwise it binds a test listener on `::`, connects to it over `127.0.0.1`, and chooses `::` when that works, `0.0.0.0` when IPv6 is missing or refuses IPv4 while the container has a non-loopback IPv4 address, and `::` on an IPv6-only host.
It logs the address it chose and why.
A dual-stack Service needs only the chart's `service.ipFamilyPolicy`; pinning an IPv4 address behind it leaves the Service's IPv6 address refusing connections, which the chart warns about ([chart README](../charts/libredb-studio/README.md#ipv6-and-dual-stack)).

For anything reachable from a network, put a reverse proxy with TLS in front ([REVERSE_PROXY.md](REVERSE_PROXY.md)) and use strict mode.
In production the session cookie is `Secure`, so a browser reaching Studio over plain HTTP at an address other than localhost drops it, and password sign-in fails with an error naming the cause.
Serve Studio over HTTPS, or set `AUTH_COOKIE_SECURE=false` on a trusted network; TLS ended at an ingress or load balancer needs neither.
A request on a loopback host over plain HTTP gets a cookie without `Secure`, which is what the desktop app relies on.

## Uncaught errors and restarts

An exception that no code catches stops the server.
Such an exception comes from work outside a request's own handling, such as a timer, a socket or a driver callback; one thrown while a request is handled is still answered with a 500.
Studio logs one line and exits with code 70, so whatever started the server can start a fresh process instead of one that goes on in an unknown state.
Next.js prints the error as thrown, with its stack, before that line, and requests in flight on that process end without an answer.

A client that closes its connection before its request is answered is no such exception: that request ends, and nothing else does ([`src/lib/cut-request.ts`](../src/lib/cut-request.ts)).
Studio reads the same experimental channel for it as for the shutdown ([Stopping the server](#stopping-the-server)), and [`tests/unit/lib/cut-request-runtimes.test.ts`](../tests/unit/lib/cut-request-runtimes.test.ts) holds it on Node 24 and the images' Node in CI, and on the Bun that runs the tests.

The line names the exit code, the error's class with its `code` when that is a string, its message with those of an `AggregateError`'s inner errors, with credentials redacted, and last the provider packages its stack runs through, or that none is in it:

```text
[ERROR] [2026-11-20T16:34:36.188Z] {route=uncaught-exception} Uncaught exception, exiting with code 70: TypeError: connect failed for postgres://[REDACTED]@db.example:5432/app; no provider package is in its stack
```

Only Studio's line is redacted, and it carries no stack of its own unless the message quotes one.
Under governance, the query events still queued are not inserted on this exit, and the line counts them, for example `{route=uncaught-exception, queryEventsLost=12}` ([GOVERNANCE.md](GOVERNANCE.md#query-events)); the count includes an insert under way, whose rows may have landed, so the count is at most what was lost.

Code 70 is `UNCAUGHT_EXCEPTION_EXIT_CODE` in [`src/lib/uncaught-exception.ts`](../src/lib/uncaught-exception.ts), the `EX_SOFTWARE` value of `sysexits.h`.
No launcher gives it another meaning: 0 is a complete shutdown on SIGTERM or SIGINT, 143 and 130 a shutdown on that signal that did not complete or that Next.js's own handler ended ([Stopping the server](#stopping-the-server)), and 1 is a boot check that refused the configuration, a launcher's own failure, an exception before Next.js installed its handler, or, under npx, a server a signal ended, such as the out-of-memory killer's SIGKILL.

A promise rejection that nothing handles does not stop the server: Next.js logs it and keeps serving.
With Node.js started with `--unhandled-rejections=strict`, for example through `NODE_OPTIONS`, Node.js raises every unhandled rejection as an uncaught exception, so the server exits with 70 for it too, and the line begins `Unhandled rejection raised as an uncaught exception`.
An exception thrown in a provider package's code ends the server the same way, and where a provider package passed its lock, the line ends with `; provider packages in its stack: <name> <version>, ...` or `; no provider package is in its stack` ([PROVIDER_HOST.md](PROVIDER_HOST.md#what-a-packages-code-is-handed)).

How each channel brings the server back after code 70:

| Channel | What restarts it | Where the line and the code are |
|---|---|---|
| Helm chart, OpenShift operator | The kubelet, waiting longer each time (`CrashLoopBackOff`) | `kubectl logs <pod> --previous`; the pod's `lastState.terminated.exitCode` |
| [`docker-compose.example.yml`](../docker-compose.example.yml) | `restart: unless-stopped` | `docker logs libredb-studio`; `docker events --since 1h --until 0s --filter container=libredb-studio --filter event=die` shows `exitCode=70` |
| `docker run` | The container's restart policy, `--restart unless-stopped` in [the commands above](#docker); nothing without one | `docker logs <container>`; `docker events` as above, since `docker inspect` forgets the code once the container runs again |
| npx | Nothing: the launcher exits with 70 | The terminal |
| .deb, .rpm, AUR | The unit's `Restart=on-failure`, after 5 s | `journalctl -u libredb-studio` |
| Snap | The daemon's `restart-condition: on-failure` | `sudo snap logs -n=all libredb-studio`; `journalctl -u snap.libredb-studio.libredb-studio.service` shows systemd's `status=70/SOFTWARE` |
| Homebrew service | Nothing: the service has `keep_alive false` | Run `libredb-studio` in a terminal on macOS; `journalctl --user -u sh.brew.libredb-studio` on Linux |
| Windows | Nothing: `libredb-studio.exe` exits with 70 | The console |
| Desktop app | The shell, after 1, 5 and 15 s, then it shows the server's last lines | The failure page |

The VS Code extension's backend runs no Next.js, keeps Node.js's own handling of an uncaught exception, and is restarted by the extension ([vscode-extension/ARCHITECTURE.md](../vscode-extension/ARCHITECTURE.md)).

## Stopping the server

On SIGTERM or SIGINT exactly one handler ends the server, and `NEXT_MANUAL_SIG_HANDLE` at start decides which:

- `NEXT_MANUAL_SIG_HANDLE=true`: Next.js installs no signal handler, and Studio's shutdown handler ends the process.
- `NEXT_MANUAL_SIG_HANDLE` unset or empty: Next.js's own handler ends the process, and Studio's handler only runs the shutdown hooks beside it.
- Any other value: the server refuses to start with exit code 1 and a banner naming the variable.
- `NEXT_MANUAL_SIG_HANDLE=true` with the server on a Bun before 1.5.0: the server refuses to start with exit code 1 and a banner naming the variable and the runtime, since that Bun publishes no request start for the drain.
  A Bun version that is not exactly `x.y.z` is refused too.
  A canary is accepted or refused by its core version, `1.5.1` for `1.5.1-canary.1`, the only version it reports in `process.versions.bun`.

Set the variable in the environment that starts the server, never in a `.env` file: Next.js reads it before it loads `.env` files and Studio after, so a value there would leave both handlers ending the process.
The three images set `NEXT_MANUAL_SIG_HANDLE=true`, so Studio's handler ends a container started from one, which the Helm chart and the operator inherit; `docker run -e NEXT_MANUAL_SIG_HANDLE= ...` leaves the exit to Next.js's handler.
Every launcher that starts the server on Node.js sets it too:

| Channel | What sets it | When |
|---|---|---|
| npx | `bin/studio.js` | On Node.js |
| `bun start` in a source checkout | `scripts/next-with-seed-assets.mjs` | On Node.js; `bun dev` never sets it |
| Homebrew | The `libredb-studio` wrapper | Always |
| .deb, .rpm, AUR | `/usr/bin/libredb-studio` | Always |
| Snap | Its launcher | Always |
| Windows | `libredb-studio.exe` | Always |
| Desktop app | The shell | On every start |

Every launcher but the desktop app sets it only when it is absent and keeps a value the operator set, the empty one included.
So `NEXT_MANUAL_SIG_HANDLE=` where the server starts, in `/etc/libredb-studio/env` or the Snap's drop-in, leaves the exit to Next.js's handler.
Under `brew services` it reaches the wrapper only through the service manager's own environment (`launchctl setenv`, `systemctl --user set-environment`).
On Windows cmd.exe and PowerShell before 7.5 remove a variable set to the empty string, so the empty value needs PowerShell 7.5 or later.
npx and `bun start` start the server on their own runtime, and on Bun they add nothing and pass on a value the operator set; the server accepts `true` on Bun 1.5.0 or later.
`bun start` stops with exit code 1, before it starts the Next.js CLI, when the variable is absent from its environment and a `.env` file Next.js loads for `start` sets it, naming the file.
A `server.js` no launcher starts gets it only from whoever starts it: `NEXT_MANUAL_SIG_HANDLE=true node server.js`.

Studio's handler is installed at boot by `register()` in [`src/instrumentation.ts`](../src/instrumentation.ts) ([`src/lib/shutdown-handler.ts`](../src/lib/shutdown-handler.ts)).
On the first signal it logs one line naming the signal and the owner of the exit, then:

1. Where Studio owns the exit, it drains the HTTP server: it closes every server that has received a request to new connections, answers the last request in flight on each connection with `Connection: close`, ends each kept-alive connection as its last response ends, and waits at most 5 s for the requests in flight.
2. It runs the shutdown hooks, which insert the governance query events still queued and close the governance pool, all at once and for at most 5 s.
3. Where Studio owns the exit, it closes every cached database provider, all at once and for at most 15 s, each within 10 s and with no rollback step, logs one end line and exits with the code below.
   A provider that did not close is named by its connection and package, for example `Providers not closed: seed:orders (@libredb/provider-postgres 0.1.0)`.
4. Where Next.js owns the exit, Studio closes no server and no provider: Next.js closes the HTTP server, waits for the connections open at the signal and exits.

So a shutdown Studio owns takes 25 s at most.
A `libredb` store closes as the process exits, whichever handler ended it, and removes its lock file then; a killed process leaves that file ([STORAGE.md](STORAGE.md#libredb)).
Its start line counts the servers it closes and the requests in flight, as `servers` and `inFlight`, and its end line counts what did not complete: `responsesCut` for a request still running at the drain's bound, `responsesInFlightAtExit` for one still running at the exit, `requestsUnanswered` for a request pipelined behind an answer that closed its connection, and `queryEventsLost` for query events left unsent.
A connection whose next request had already begun at the drain is served once more, with `Connection: close`, beside the hooks and the closes.
The drain does not know a server that has received no request since boot; under Kubernetes the probes reach every server.
On Bun a connection younger than about a second that has sent nothing is reset at its first request after the drain.

The drain learns the servers and requests from node:diagnostics_channel's `http.server.request.start` channel ([`src/lib/shutdown-drain.ts`](../src/lib/shutdown-drain.ts)), which Node.js documents as Stability 1 Experimental.
[`tests/unit/lib/shutdown-drain-runtimes.test.ts`](../tests/unit/lib/shutdown-drain-runtimes.test.ts) holds it on Node 24 and the images' Node in CI, and on the Bun that runs the tests.
A release whose channel delivers another shape ends the process with 70 at its first request, naming the channel.
npx, `bun start`, Homebrew and the AUR run on the host's Node.js, so a new Node release reaches them first: a start line showing `servers=0` after requests were served means the channel delivers nothing, and `NEXT_MANUAL_SIG_HANDLE=` there leaves the exit to Next.js.
Bun published nothing on the channel before 1.5.0; from 1.5.0 it publishes the request start, and the drain's cases hold there.
`bun start` and `bunx @libredb/studio` on a host without Node.js, and `bun --bun` anywhere, run the server on Bun, where Next.js's handler ends it unless the operator sets `NEXT_MANUAL_SIG_HANDLE=true` on Bun 1.5.0 or later.

A second SIGTERM or SIGINT during the shutdown changes nothing, and npx delivers every Ctrl+C twice, once from the terminal and once from the launcher; `bun dev` and `bun start` do too.
`bin/studio.js` and `scripts/next-with-seed-assets.mjs` install that forwarding right before they spawn the server, so a launcher never ends and leaves its server running.
A signal that arrives earlier, while npx downloads or unpacks the payload or `bun start` reads the `.env` files, ends the launcher, which has started no server yet.
On Windows a forwarded signal ends the server at once, so a Ctrl+C under npx, `bun dev` or `bun start` cuts the shutdown part way; `libredb-studio.exe` forwards nothing and waits.

| Code | Meaning |
|---|---|
| 0 | Studio's handler ended the process and everything completed: no request was cut, in flight at the exit or unanswered, every hook and provider close finished in time, and no query event was left unsent |
| 143 | SIGTERM, and the shutdown did not complete, as the end line names (`responsesCut`, `responsesInFlightAtExit`, `requestsUnanswered`, a hook or provider close cut or failed, `queryEventsLost`); or Next.js's own handler ended the process |
| 130 | SIGINT, with the same meanings as 143 |
| 70 | An uncaught exception, which ends the process at once, during a shutdown too ([Uncaught errors and restarts](#uncaught-errors-and-restarts)) |
| 1 | A boot check refused the configuration, an unsupported `NEXT_MANUAL_SIG_HANDLE` among them |

143 and 130 are 128 plus the signal's number, the codes Next.js's own handler exits with.
Under systemd (.deb, .rpm, AUR, Snap) an exit with 143 or 130 is recorded as a failed unit.

Where Next.js ends the process, the stop has no bound of its own: an idle server exits at once, while a busy one waits for every request in flight and serves a keep-alive connection for as long as its client sends requests, so a long response such as an agent run's timeline stream holds the stop until the platform's SIGKILL.
During that wait, once the shutdown hooks closed the query event sink, a statement's query event is not inserted, and with `queryLog.onSinkFailure` at `refuse` Studio refuses such a statement with 503 `AUDIT_UNAVAILABLE` ([GOVERNANCE.md](GOVERNANCE.md#query-events)).
Under governance, from the start of the hooks the instance applies no further change of grants or sessions until it exits ([GOVERNANCE.md](GOVERNANCE.md#operating-notes)).

What each platform waits for before it kills the process, against the 25 s Studio's handler may take:

| Platform | Grace before SIGKILL |
|---|---|
| Kubernetes (Helm chart, OpenShift operator) | 30 s, the default `terminationGracePeriodSeconds` |
| `docker stop`, `docker compose stop` | 10 s by default; `docker run --stop-timeout 30` gives 30 s, and the Compose files here set `stop_grace_period: 30s` |
| AWS, DigitalOcean and Azure virtual machine images | 30 s: their unit starts the container with `--stop-timeout 30` |
| Fly.io (`fly.toml`) | 30 s: `kill_timeout = 30`, over Fly's default of 5 s |
| Railway (`deploy/railway/template.json`) | 30 s: `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` |
| Render (`render.yaml`) | 30 s, the default `maxShutdownDelaySeconds` |
| systemd (.deb, .rpm, AUR) | The default `TimeoutStopSec`: 90 s on Ubuntu and Arch Linux, 45 s on Fedora |
| Snap | 30 s, snapd's default |
| Homebrew service | 30 s: `stop_timeout 30`, which needs Homebrew 6.0.13 or later |
| Desktop app | 30 s |
| npx, `bun start`, the Windows launcher | None: the launcher waits for the server |

Every grace this repository sets is 30 s, 5 s over Studio's 25 s, and [`tests/unit/stop-grace.test.ts`](../tests/unit/stop-grace.test.ts) holds each.
CapRover and Portainer have no field for it, so Docker's 10 s applies there.

- `next dev` handles signals in a parent process that kills the server about 100 ms after the signal, and supports no manual signal handling.
- Windows delivers no SIGTERM; Ctrl+C reaches the server as SIGINT.
- A signal in the first fraction of a second, before the handlers are installed, gets Node.js's default, which ends the process or, as PID 1 in a container, ignores the signal until SIGKILL.

The npm package and the VS Code extension's backend run no Next.js server: importing `@libredb/studio` adds no signal listener, and an embedder that wants its pools closed calls `clearProviderCache()` from its own handler.

## Provider packages

A provider package serves an engine; [PROVIDER_HOST.md](PROVIDER_HOST.md) describes how Studio admits one.

### Bundled providers directory

The bundled providers directory holds the provider packages a distribution ships, beside their lock, in the layout of an operator's providers directory.
Each payload holds it as `providers/` beside `server.js`, the images as `/app/providers`, and the VS Code extension as `dist/providers/`; which packages it holds is [`distribution/bundled/package.json`](../distribution/bundled/package.json) ([distribution/README.md](../distribution/README.md#bundled-provider-set)).

The server reads it from `LIBREDB_BUNDLED_PROVIDERS_DIR`, which is Studio's own and not an operator setting.
Every launcher sets it to its payload's `providers/`: `bin/studio.js`, `/usr/bin/libredb-studio` of the .deb, .rpm and AUR, the Homebrew wrapper, the snap's launcher, `libredb-studio.exe` and the desktop shell.
Each refuses a value already set where it starts, the empty one included, with a sentence naming it and exit code 1, before a server starts.
The images set `ENV LIBREDB_BUNDLED_PROVIDERS_DIR=/app/providers`, which the chart and the operator inherit; a value given at run time replaces it, so do not set one.
The VS Code extension sets it for its backend and refuses one from VS Code's own environment.
A `server.js` no launcher starts, such as an extracted tarball, stops at boot with exit 1 while no providers directory is set, so set it yourself: `LIBREDB_BUNDLED_PROVIDERS_DIR="$PWD/providers" node server.js`.

At boot the bundled packages are admitted before the operator's (`LIBREDB_PROVIDERS_DIR`).
An operator package that serves an engine a bundled package serves, or has a bundled package's name, is refused as `PROVIDER_ID_COLLISION`, so a shipped engine cannot be replaced.
A bundled directory that is set but missing, or whose lock cannot be read, stops the boot with exit 1.
A bundled package's built-in sample is a file of its artifact, so every channel that carries the directory carries it; only a server seeds it ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#a-sample-a-provider-package-declares)), and a sample whose file is missing is listed unavailable while boot continues.

In a checkout, `bun dev` and `bun start` stage the directory under `node_modules/.cache/libredb-studio/bundled-providers/<digest>/`, reuse it while the inputs are unchanged, and need Bun on PATH; a `LIBREDB_BUNDLED_PROVIDERS_DIR` in the shell or a `.env` file stops them with exit 1.

### Provider installer

In provider install store mode the server installs the stored provider set at boot by running Studio's installer module as a child ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-from-the-admin-screen)), and `LIBREDB_PROVIDER_INSTALLER` names that module.
It is Studio's own, set by a launcher, and not an operator setting.
The images set it to `/usr/local/lib/libredb-studio/providers-install.mjs`, `bin/studio.js` to its package's `dist/providers-install.mjs`, and `scripts/next-with-seed-assets.mjs` to the checkout's, which `node scripts/build-install-module.mjs` writes.
The installer runs `providers-admit.mjs` beside it as its admission, and store mode refuses to start without it.
The two launchers refuse a value set where they start, by one sentence, with exit code 1.
The desktop, Windows and Linux packages carry no installer, so store mode does not start there.

### Locking a providers directory

A providers directory (`LIBREDB_PROVIDERS_DIR`, [`.env.example`](../.env.example)) is read only through its lock, `providers.lock.json` ([PROVIDER_HOST.md](PROVIDER_HOST.md#the-lock)):

```bash
npx @libredb/studio providers lock --dir /absolute/path/of/the/directory
```

npx runs it without a download and starts no server; the images run it as in [Docker](#docker).
The `libredb-studio` command of Homebrew, the Linux packages and Windows refuses `providers` by one sentence naming those two, with exit 2.
The directory holds each package as `<name>/<version>/` or `@<scope>/<name>/<version>/`.
The command writes the lock through a temporary file and a rename, prints `Wrote <directory>/providers.lock.json` and one line per package with its name, version and digest, and exits 0; the same directory always gives the same bytes.
With `--grants <absolute file>`, a JSON list of grant rows keyed by a package's name, version, digest and engine, it writes each row into its package's entry ([PROVIDER_HOST.md](PROVIDER_HOST.md#claims-and-grants)) and refuses a row that matches no package.
A lock written without it carries no grant.
With `--reserved-engines <absolute file>`, a JSON list of `{ "package", "engine" }` rows, it hands engine ids reserved for LibreDB packages to the packages the rows name ([PROVIDER_HOST.md](PROVIDER_HOST.md#reserved-engine-ids)) and refuses a row that matches no package or engine.
The row is for a server without the package the id is reserved for; where Studio ships that package or the directory holds it, take the other one out of the directory.

It writes nothing and exits 1 when it refuses the directory, printing each refusal on stderr, then `providers:lock wrote nothing`:

- a `--dir` that is not a directory;
- an entry that is not a package, a version directory or the lock (a `.DS_Store` among them), a package with no version or two;
- more than 256 packages, more than 4,096 imports in a package, or a lock over 1 MiB;
- a file the lock cannot hold: a link, a special file, a non-portable name, a file over the size limits, an unreadable package.json or manifest, a module that is not UTF-8 or that its parser cannot read;
- a module that loads at run time what the lock cannot record (`createRequire`, a `require` or `import()` of anything but a string), named by module, line and form;
- a package that serves an engine id reserved for a LibreDB package, without your row;
- a directory this user cannot write, or a temporary `.providers.lock.json.<pid>.tmp` another run left, which the command never removes.

Any other argument, a relative `--dir` included, prints the usage and exits 2.
In a checkout, `bun run providers:lock -- --dir <absolute directory>` writes the same bytes.

## Release artifact naming

Product release tags are bare versions with no `v` prefix; the chart's are `libredb-studio-<chart version>` and the VS Code extension's `vscode-extension-<version>`.
Each product release attaches, at `https://github.com/libredb/libredb-studio/releases/download/<version>/<artifact>`:

| Artifact | Name | Targets |
|---|---|---|
| Server tarball | `libredb-studio-standalone-<version>-<os>-<arch>.tar.gz` | `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64` |
| Windows zip | `libredb-studio-standalone-<version>-win32-x64.zip` | `win32-x64`, with Node.js and `libredb-studio.exe` |
| Checksums | `SHA256SUMS` | The tarballs and the zip |
| Debian package | `libredb-studio_<version>_<arch>.deb` | `amd64`, `arm64` |
| RPM package | `libredb-studio-<version>.<arch>.rpm` | `x86_64`, `aarch64` |
| Snap | `libredb-studio_<version>_<arch>.snap` | `amd64`, `arm64` |
| Desktop AppImage | `libredb-studio-desktop-<version>-linux-<arch>.AppImage` | `x64`, `arm64` |
| Desktop Debian package | `libredb-studio-desktop_<version>_<arch>.deb` | `amd64`, `arm64` |
| Desktop macOS disk image | `libredb-studio-desktop-<version>-macos-<arch>.dmg` | `x64`, `arm64` |
| SBOM | `libredb-studio-<version>.cdx.json` | [Software bill of materials](#software-bill-of-materials) |

Each `.deb`, `.rpm`, `.AppImage` and `.dmg` has its own `<artifact>.sha256`.
A tarball's entries sit under one `libredb-studio-<version>/` directory, so extract it with `tar xzf <artifact> --strip-components=1`; the Windows zip is flat.
The payload holds only `server.js`, `package.json`, `.next`, `node_modules`, `public`, `providers`, an empty `data/`, `LICENSE`, `README.md` and `THIRD_PARTY_NOTICES.txt`, and run by hand it needs `LIBREDB_BUNDLED_PROVIDERS_DIR` ([Bundled providers directory](#bundled-providers-directory)).

### Verifying a release artifact

Every release asset and the image of a release carry a GitHub build provenance attestation:

```bash
gh attestation verify libredb-studio-standalone-<version>-linux-x64.tar.gz --repo libredb/libredb-studio
gh attestation verify oci://ghcr.io/libredb/libredb-studio:<version> --repo libredb/libredb-studio
```

A pass prints the workflow and commit that built the artifact; `--bundle` verifies a downloaded bundle offline.
`SHA256SUMS` and the `.sha256` files are not attested, since they prove nothing about the artifact; images built from `main` are not attested; and the attestation is not an OCI referrer in the registry, so fetch it with `gh attestation verify`.
A Snap Store install is verified by the store.

## Software bill of materials

Every release carries `libredb-studio-<version>.cdx.json`, a CycloneDX 1.7 SBOM of the production dependency closure across npm, Go and Rust, signed with a build provenance attestation:

```bash
gh attestation verify libredb-studio-<version>.cdx.json --repo libredb/libredb-studio
```

It does **not** describe the pinned Node.js runtime that `packaging/linux/fetch-node.sh` and `packaging/windows/fetch-node.sh` download and bundle into every artifact but the npm package, since a shell script fetches it rather than a lockfile.
The table below describes it by hand.

### Bundled Node.js runtime

Read from the two fetch scripts; `bun run test` fails when this table drifts from them.

| | |
| --- | --- |
| Component | Node.js |
| Version | **24.18.0** (Krypton LTS) |
| Upstream | <https://nodejs.org/dist/v24.18.0/> |
| Linux artefacts | `node-v24.18.0-linux-x64.tar.xz`, `node-v24.18.0-linux-arm64.tar.xz` |
| Windows artefact | `node-v24.18.0-win-x64.zip` |
| Fetched by | `packaging/linux/fetch-node.sh`, `packaging/windows/fetch-node.sh` |
| Integrity | sha256, pinned in those scripts and verified after download |
| Licence | MIT, plus the licences of its own bundled dependencies |
| Ships in | standalone tarballs, Windows zip, `.deb`, `.rpm`, snap, AppImage, desktop |
| Does not ship in | the npm package, which uses the host's Node.js |

The digests are pinned in the scripts rather than read from the `SHASUMS256.txt` beside the download, so a compromised origin cannot serve a tampered archive with a matching checksum.
The pin stays at or above `package.json`'s `engines.node` floor (`>=24.0.0`).

### Container image

The release SBOM does not cover the image, which is built after the release is published.
Generate its SBOM from the immutable digest:

```bash
digest=$(docker buildx imagetools inspect ghcr.io/libredb/libredb-studio:<version> --format '{{json .Manifest.Digest}}' | tr -d '"')
trivy image --format cyclonedx --scanners license --output libredb-studio-image.cdx.json "ghcr.io/libredb/libredb-studio@$digest"
```

## Building a standalone payload locally

```bash
bun install && bun run bundled:install
bash scripts/build-standalone-payload.sh dist --smoke   # dist/libredb-studio-standalone-<version>-<os>-<arch>.tar.gz
npx @libredb/studio --archive dist/libredb-studio-standalone-<version>-<os>-<arch>.tar.gz
```

`--smoke` boots the packed payload and requires `GET /api/db/health` to answer 200.
On Windows the script runs under Git Bash and writes the flat zip ([packaging/windows/README.md](../packaging/windows/README.md)).
