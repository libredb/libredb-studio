# Distribution & Install Guide

The canonical guide to every supported way of installing and operating LibreDB Studio, and to
how the release pipeline publishes each channel. For a one-line-per-channel overview, see the
[Install matrix in the README](../README.md#install).

| Channel | Best for | Section |
|---|---|---|
| Docker | Servers, PaaS, CI, quickest start | [Docker](#docker) |
| Helm | Kubernetes | [Helm (Kubernetes)](#helm-kubernetes) |
| npx | Trying it on a laptop with Node installed | [npx](#npx) |
| Homebrew | macOS / Linux workstations | [Homebrew](#homebrew) |
| .deb / .rpm | Debian/Ubuntu and RHEL/Fedora servers (systemd) | [Linux packages (.deb / .rpm)](#linux-packages-deb--rpm) |
| Snap | Ubuntu and other snapd systems | [Snap](#snap) |
| Windows (winget / Chocolatey / Scoop / portable zip) | Windows workstations | [Windows](#windows-winget--chocolatey--scoop--portable-zip) |
| Desktop app (AppImage, .deb, FlatPark) | Linux desktops - an application window, no browser tab | [Desktop app](#desktop-app-appimage-debian-package-flatpark) |
| Unraid | An Unraid server - one click from the Apps tab | [Unraid](#unraid-community-applications) |
| Sealos | One-click managed Kubernetes, nothing to install locally | [Sealos](#sealos-app-store) |
| One-click platforms (DigitalOcean, Koyeb, Render, Railway and others) | A hosted or self-hosted platform that deploys the image from a button or a template | [One-click platforms](#one-click-platforms) |

All non-Docker channels ship or download the same **standalone server payload** (Next.js
standalone output, started with `node server.js`) built by
[`scripts/build-standalone-payload.sh`](../scripts/build-standalone-payload.sh) and attached to
GitHub releases by [`.github/workflows/release-artifacts.yml`](../.github/workflows/release-artifacts.yml).
Standalone artifacts (tarballs, .deb/.rpm, Homebrew formula, snap) are published **on release**,
starting with the first release that includes the release-artifacts workflow - older releases
have Docker images only.

> **Runtime note:** every channel here runs the production server under Node (`node server.js`), including the Docker image: the default tag's runner stage is the official Node 26 `trixie-slim` image, the `-alpine` tag's is the official Node 26 `alpine3.25` image (each pinned to one Node 26 release by its Dockerfile's `FROM` line) and the `-alpine-slim` tag's is Alpine's own `nodejs` package (see [Image tag model](#image-tag-model)), and in all three `CMD` execs `node server.js`; Bun is only used to install dependencies and pack the bundled providers during the Docker build (see [Bundled providers directory](#bundled-providers-directory)) and for local development (`bun dev`).

## Zero-config first run

Every channel works with no configuration, except the two catalog templates that collect
credentials in their own install form (see the last bullet). When `JWT_SECRET` is not set, and under local sign-in when `ADMIN_PASSWORD` is not set, the
server generates the missing one on first start, persists it in
`<data dir>/auth-bootstrap.json` (file mode 0600), and prints a generated admin password **once**
to the server log:

```
============================================================
 LibreDB Studio first run: generated admin credentials
 Email:    admin@libredb.org
 Password: <generated>
 Stored in <data dir>/auth-bootstrap.json (delete the file to regenerate)
============================================================
```

- The data dir is the directory of `STORAGE_SQLITE_PATH` (default `./data` inside the payload /
  container). Each channel below documents where that is and how to read the log.
- Explicitly set environment variables always take precedence; only missing values are generated.
- If the data dir is not persisted (ephemeral container, no volume), new credentials are
  generated on every recreate.
- A `JWT_SECRET` you set must be at least 32 characters.
  A shorter one stops the server at startup with exit code 1 and a banner that says so, rather than starting a server whose every login returns 503.
  Unset it to have the first start generate one.
- `USER_PASSWORD` is never generated: without it the lower-privilege user account does not exist.
- Under `NEXT_PUBLIC_AUTH_PROVIDER=oidc` or `openshift` only the JWT secret is generated, never a password.
- **The two catalog templates are the exception**, because their install form asks for the
  credentials up front: the [Unraid](#unraid-community-applications) template requires
  `ADMIN_PASSWORD` and `JWT_SECRET`, and the [Sealos](#sealos-app-store) template collects an admin
  password and sets `AUTH_BOOTSTRAP=off`. Both therefore start with credentials you chose, print no
  generated-password banner, and write no `auth-bootstrap.json`. Zero-config describes what the
  server does when a channel leaves those variables unset.

**Strict mode:** set `AUTH_BOOTSTRAP=off` to disable generation and require explicit
`JWT_SECRET` and `ADMIN_PASSWORD` (recommended for production; a missing `ADMIN_PASSWORD` then
surfaces as a clear error on the login page instead of silently generated credentials in
collected logs, and a missing `JWT_SECRET` stops the server at boot with an actionable banner
rather than starting a deployment whose every login is 503). Every
channel that starts the server itself, the Helm chart included, defaults to zero-config and takes
strict mode as an opt-in; the [Sealos](#sealos-app-store) template is the one channel that ships
with it already on. Unrecognized `AUTH_BOOTSTRAP` values log a warning and keep bootstrap on.

## Network exposure (bind address)

Every native channel is **local-first**: the server binds to `127.0.0.1` by default, and
exposing it on the network is an explicit opt-in. That is a deliberate choice about a process
sharing a user's machine, and it has not changed. (The Docker image and the Helm chart are the
exception - a container binds all of its own addresses and is isolated by container networking
instead. Since chart 0.1.42 and the image that ships with it, that set is not hardcoded: the container's
entrypoint resolves a bind address at startup and prefers `::`, all addresses of both families.)
`HOSTNAME` is the bind address wherever the server is started directly and the value was chosen -
Docker, Helm and the systemd units, the Snap daemon included; the `.deb`/`.rpm` and Homebrew
wrappers, a direct `snap run` and the Windows launcher take `LIBREDB_BIND` instead and discard an
inherited `HOSTNAME`. The npx launcher reads both: `--host`, then `LIBREDB_BIND`, then `HOSTNAME`
only when it differs
from the machine's own hostname, so a value a shell or a container runtime exported is ignored
rather than bound (#813). The note below the table
covers the address family either one selects.

| Channel | Default bind | How to expose |
|---|---|---|
| npx | `127.0.0.1` | `npx @libredb/studio --host 0.0.0.0`, or `LIBREDB_BIND=0.0.0.0`, or a `HOSTNAME` that differs from the machine's own name |
| .deb / .rpm (systemd) | `127.0.0.1` | `HOSTNAME=0.0.0.0` in `/etc/libredb-studio/env`, then restart |
| .deb / .rpm (direct run) | `127.0.0.1` | `LIBREDB_BIND=0.0.0.0 libredb-studio` |
| Homebrew service | `127.0.0.1` | run the binary manually with `LIBREDB_BIND=0.0.0.0`, or front it with a reverse proxy |
| Snap | `127.0.0.1` | `sudo systemctl edit snap.libredb-studio.libredb-studio.service` with `[Service]` `Environment=HOSTNAME=0.0.0.0` |
| Docker / Helm | resolved at startup: `::` (container-internal, both families) where the namespace allows it, `0.0.0.0` where it does not | publish/route ports as usual (`-p`, Service/Ingress); `HOSTNAME=0.0.0.0` (chart: `config.bindAddress`) to pin it back to IPv4 |

For anything reachable from a network, prefer a reverse proxy with TLS in front and strict mode
(`AUTH_BOOTSTRAP=off`) with explicit credentials.

In production the session cookie carries the `Secure` flag, so a browser that reaches Studio over plain HTTP at an address other than localhost (`http://192.168.x.x:3000` on a LAN, for example) drops it.
The health check still passes, but password sign-in stops with an error that names the cause.
Serve Studio over HTTPS, or set `AUTH_COOKIE_SECURE=false` on a trusted network; TLS terminated at an ingress or a load balancer needs neither.

A direct run of the `.deb`/`.rpm` wrapper, the Homebrew binary or the snap launcher ignores any
inherited `HOSTNAME` (empty, or - under Docker - the container ID Next.js would otherwise bind to)
and defaults to loopback; `LIBREDB_BIND` is the explicit opt-in for that case. Under systemd,
`HOSTNAME` in `/etc/libredb-studio/env` or the snap unit's drop-in is still the override, since the
unit resolves it before the wrapper runs (detected via the systemd-set `INVOCATION_ID`, so the
wrapper leaves it untouched there). The
Windows launcher rebuilds `HOSTNAME` from `LIBREDB_BIND` on every run, with no systemd exception.

The npx launcher ignores an inherited `HOSTNAME` by the same rule and for the same reason: a value
equal to the machine's own hostname is exactly what Docker's container id and a kubelet's pod name
look like from inside, so it is not read as a choice (#813). Its overrides are `--host` first, then
`LIBREDB_BIND` - which is also the way out of the one case the rule costs: a container started with
`--hostname` naming itself, where that name and an injected one are indistinguishable.

**Address family (IPv4, IPv6, dual-stack).** The bind address accepts an IPv6 literal in every
channel, because whichever variable that channel reads ends up as the host argument of a plain
`server.listen(port, hostname)` in the standalone Next.js server
(`next/dist/server/lib/start-server.js`) - so it is Node, not Next, that gives `::` its meaning.
(Next touches `[::]` only to format the URL it prints at startup.) Use `HOSTNAME` where the server is started directly
(Docker, Helm, the systemd units, Snap), `--host` or `LIBREDB_BIND` on the npx launcher, and
`LIBREDB_BIND` in the
wrapper channels (a direct
`.deb`/`.rpm` run, Homebrew, the Windows launcher), per the paragraph above. The values that
matter:

| `HOSTNAME` | `LIBREDB_BIND` | Listens on |
|---|---|---|
| `0.0.0.0` | `0.0.0.0` | all IPv4 addresses (what the container resolver falls back to) |
| `::` | `::` | all IPv6 addresses and, in a Node server, all IPv4 addresses through the same socket, so one listener serves both families (see the caveat below) |
| `127.0.0.1` | `127.0.0.1` | IPv4 loopback (the native-channel default) |
| `::1` | `::1` | IPv6 loopback - the IPv6 equivalent of that local-first default |

The dual-stack behaviour of `::` has one documented caveat, `net.ipv6.bindv6only=1`, where a
socket bound to `::` accepts IPv6 only. Two things about it are worth stating precisely, because
both were measured rather than assumed:

- The sysctl is **network-namespace scoped**, not a host-wide property, and a fresh namespace
  initializes to `0`. A Docker container or a Kubernetes pod therefore gets `0` whatever the node
  reads, unless the namespace is overridden explicitly (`docker run --sysctl
  net.ipv6.bindv6only=1`, a pod `securityContext.sysctls` entry) or it shares the host's namespace
  (`docker run --network host`, `hostNetwork: true`). Checking the node and finding `1` does not
  mean `::` drops IPv4 in your container.
- Even under `bindv6only=1`, a **Node listener stays dual-stack**: libuv clears `IPV6_V6ONLY` on
  the socket unless `ipv6Only` is requested, and the standalone server calls a plain
  `server.listen(port, hostname)`, so it never requests it. Measured under `docker run --sysctl
  net.ipv6.bindv6only=1`: a `::` listener answered `127.0.0.1`, the container's own bridge address,
  and a published port from the host. A plain socket in another language, in the same namespace,
  was refused - so the sysctl was genuinely in force and Node was genuinely overriding it.

That caveat is therefore something the image **detects** rather than a reason its default cannot
change. The container's entrypoint resolves the bind address once at startup:

1. An explicit `LIBREDB_BIND`, or an explicit `HOSTNAME` distinguishable from the container id or
   pod name a runtime injects, is honoured verbatim and stops there.
2. Otherwise it proves dual-stack instead of inferring it: bind a throwaway listener on `::` on an
   ephemeral port, connect to it over `127.0.0.1`, and choose `::` if that connection is accepted.
   A positive probe is the only reliable test - under both `bindv6only=1` and `disable_ipv6=1` the
   bind itself *succeeds*, so a `try`/`catch` around it would never fire.
3. If `::` cannot be bound at all - a kernel with no `AF_INET6` - it chooses `0.0.0.0`.
4. If `::` bound but refused the IPv4 client, it chooses `0.0.0.0` **only when a non-loopback IPv4
   address exists**. `127.0.0.1` does not count: an IPv6-only container still has one, and counting
   it is exactly how an IPv6-only host ends up unreachable.
5. Otherwise - an IPv6-only listener with no IPv4 to lose - it stays on `::`.

It logs one line naming the address it picked and the evidence for it, so `docker logs` /
`kubectl logs` answers "what is it listening on" without a shell. No configuration that reaches
users over IPv4 today loses it, and an IPv6-only host works with no flags.

To overrule the resolver, set the address yourself. Docker:

```bash
docker run -p 3000:3000 -e HOSTNAME=0.0.0.0 ghcr.io/libredb/libredb-studio:latest
```

For Helm, `config.bindAddress` writes the ConfigMap key (empty by default, which is the "resolve
it" sentinel):

```yaml
config:
  bindAddress: "0.0.0.0"
```

`extraEnv` still wins over that - it renders into the container's `env:` list, which overrides the
same key delivered through `envFrom`.

> **A dual-stack Service no longer needs a second setting.** The chart's `service.ipFamilyPolicy` /
> `service.ipFamilies` values give the Service an IPv6 address, and the pod now listens on one by
> default. What has not changed is that Kubernetes never checks what address the container actually
> bound: the IPv6 EndpointSlice is populated from the pod's IPv6 address regardless, and traffic to
> it hits a pod with no IPv6 listener, which answers `connection refused`. The kubelet probes the
> pod's *primary* IP (IPv4 on a typical cluster), so the pod still reports Ready and nothing
> self-heals. That is now reachable only by **pinning** the pod to an IPv4 literal
> (`config.bindAddress`, or an `extraEnv` `HOSTNAME`) alongside a dual-stack Service, and the chart
> warns at install time when you do. See the chart
> [README](../charts/libredb-studio/README.md#ipv6-and-dual-stack).

The native channels are unaffected by all of this. They stay on `127.0.0.1` by default - a
deliberate local-first choice for a server sharing someone's machine, not an oversight the
container change should propagate - and treat any exposure, IPv4 or IPv6, as an explicit opt-in:
`LIBREDB_BIND=::` (or `LIBREDB_BIND=::1` for IPv6 loopback) for the wrapper channels, `HOSTNAME`
for the rest. There is no probe and no auto-selection in those channels.

## Uncaught errors and restarts

An exception that no code catches stops the server.
Such an exception comes from work outside a request's own handling, such as a timer, a socket or a driver callback; one thrown while a request is handled is still answered with a 500.
Studio logs one line and exits with code 70, so whatever started the server can start a fresh process instead of one that goes on in an unknown state.
Before that line, Next.js 16.4 prints the error as thrown, with its stack.
That order comes from where Next.js 16.4 registers its own handler, which Next.js does not document, so a later release may leave the stack out, while Studio's line and the exit code stay.
Requests in flight on that process end without an answer.

The line names the exit code, the error's class with its `code` when that is a string, its message with those of an `AggregateError`'s inner errors, with credentials redacted, and last the provider packages its stack runs through, or that none is in it:

```text
[ERROR] [2026-11-20T16:34:36.188Z] {route=uncaught-exception} Uncaught exception, exiting with code 70: TypeError: connect failed for postgres://[REDACTED]@db.example:5432/app; no provider package is in its stack
```

Only Studio's line is redacted: the error Next.js prints before it is the error as thrown.
The line carries no stack of its own, but a message that quotes one, as Node.js's `ERR_UNHANDLED_ERROR` does for an `error` event whose payload holds an Error, is logged as it is.
Under governance, the query events still queued are not inserted on this exit, unlike at a shutdown Studio's handler owns ([Stopping the server](#stopping-the-server)), and the line counts them, for example `{route=uncaught-exception, queryEventsLost=12}` ([GOVERNANCE.md](GOVERNANCE.md#query-events)).
The count includes an insert under way, whose rows may have landed, so the count is at most what was lost.

Code 70 is `UNCAUGHT_EXCEPTION_EXIT_CODE` in [`src/lib/uncaught-exception.ts`](../src/lib/uncaught-exception.ts), the `EX_SOFTWARE` value of `sysexits.h`, "internal software error".
No launcher gives it another meaning: 0 is a complete shutdown on SIGTERM or SIGINT, 143 and 130 a shutdown on that signal that did not complete or that Next.js's own handler ended ([Stopping the server](#stopping-the-server)), and 1 is a boot check that refused the configuration, a launcher's own failure, an exception that nothing caught before Next.js installed its own handler, which Node.js ends with its own 1, or, under npx, a server that a signal ended, such as the out-of-memory killer's SIGKILL.

A promise rejection that nothing handles does not stop the server: Next.js logs it and keeps serving.
That is Next.js's own choice: a server component may start a request early and drop its promise when the answer turns out not to be needed, and the rejection of such a promise is no fault.
Node.js started with `--unhandled-rejections=strict`, for example through `NODE_OPTIONS`, is the one case where it does: Node.js then raises every unhandled rejection as an uncaught exception before Next.js's rejection handling sees it, so the server exits with 70 for it too, and the line begins `Unhandled rejection raised as an uncaught exception`.
Whether Studio stops on an unhandled rejection too is open until such rejections have been counted in real sessions.
An exception thrown in a provider package's code ends the server the same way.
Where a provider package passed its lock in this process, the line ends with the packages a frame of the error's stack runs through, `; provider packages in its stack: <name> <version>, ...`, or with `; no provider package is in its stack` ([PROVIDER_HOST.md](PROVIDER_HOST.md#what-a-packages-code-is-handed)).

How each channel brings the server back after code 70:

| Channel | What restarts it | Where the line and the code are |
|---|---|---|
| Helm chart, OpenShift operator | The kubelet restarts the container, waiting longer each time while it keeps exiting (`CrashLoopBackOff`) | `kubectl logs <pod> --previous`; the pod's `lastState.terminated.exitCode` |
| [`docker-compose.example.yml`](../docker-compose.example.yml) | Its `restart: unless-stopped` | `docker logs libredb-studio`; once restarted the container shows exit code 0, so `docker events --since 1h --until 0s --filter container=libredb-studio --filter event=die` shows `exitCode=70`, and `docker inspect -f '{{.RestartCount}}' libredb-studio` counts the restarts |
| `docker run` | Nothing, unless the container was started with a restart policy such as `--restart unless-stopped` | `docker logs <container>`; with a restart policy as above, and with none `docker inspect -f '{{.State.ExitCode}}' <container>` |
| npx | Nothing: the launcher exits with 70 | the terminal |
| .deb / .rpm and AUR (systemd) | The unit's `Restart=on-failure`, after 5 s | `journalctl -u libredb-studio` |
| Snap | The daemon's `restart-condition: on-failure` | `sudo snap logs -n=all libredb-studio`, since the restarted process prints its own startup lines at once; `journalctl -u snap.libredb-studio.libredb-studio.service` also shows systemd's `status=70/SOFTWARE` |
| Homebrew service | Nothing: the service is declared with `keep_alive false` | on macOS the service keeps no output, so run `libredb-studio` in a terminal to see the line; on Linux the user journal keeps it, `journalctl --user -u sh.brew.libredb-studio` (`homebrew.libredb-studio` on older Homebrew) |
| Windows (winget, Chocolatey, Scoop, portable zip) | Nothing: `libredb-studio.exe` exits with 70 | the console |
| Desktop app | The shell, after 1, 5 and 15 s, three times in one app session, then it shows the server's last lines | the failure page, and the `[server]` lines on the shell's stderr |

Platforms not listed here apply their own policy to a container that exits with a non-zero code.
The VS Code extension does not run this server: its backend child runs no Next.js, keeps Node.js's own handling of an uncaught exception, and is restarted by the extension ([vscode-extension/ARCHITECTURE.md](../vscode-extension/ARCHITECTURE.md)).

## Stopping the server

On SIGTERM or SIGINT exactly one handler ends the server, and which one is decided by `NEXT_MANUAL_SIG_HANDLE` when the server starts.

- `NEXT_MANUAL_SIG_HANDLE=true`: Next.js installs no signal handler, and Studio's shutdown handler ends the process.
- `NEXT_MANUAL_SIG_HANDLE` unset or empty: Next.js's own handler ends the process, and Studio's handler only runs the shutdown hooks beside it.
- Any other value: the server refuses to start with exit code 1 and a banner naming the variable.
- `NEXT_MANUAL_SIG_HANDLE=true` with the server on Bun: the server refuses to start with exit code 1 and a banner naming the variable and the runtime, since the drain sees no request there.

Set the variable in the environment that starts the server, never in a `.env` file.
Next.js reads it before it loads `.env` files and Studio reads it after, so a value in `.env` would leave both handlers ending the process.
The three images set `NEXT_MANUAL_SIG_HANDLE=true` from 2.0.0, so Studio's handler ends a container started from one.
A container started from such an image with the variable set to the empty string, `docker run -e NEXT_MANUAL_SIG_HANDLE= ...`, leaves the exit to Next.js's handler.
The Helm chart and the OpenShift operator run that image and take the variable from it; the chart writes none itself.
Every launcher that starts the standalone server sets it too, where the server runs on Node.js:

| Channel | What sets it | When |
|---|---|---|
| npx | `bin/studio.js` | On Node.js; on Bun it sets nothing |
| `bun start` in a source checkout | `scripts/next-with-seed-assets.mjs` | On Node.js; on Bun it sets nothing, and `bun dev` never sets it |
| Homebrew, run directly and under `brew services` | The `libredb-studio` wrapper | Always: it runs Homebrew's `node@24` |
| .deb, .rpm and AUR, under systemd and run directly | `/usr/bin/libredb-studio` | Always: it runs the bundled Node.js, or the AUR package's `nodejs-lts-krypton` |
| Snap | Its launcher | Always: it runs the bundled Node.js |
| Windows (winget, Chocolatey, Scoop, portable zip) | `libredb-studio.exe` | Always: it runs the bundled Node.js |
| Desktop app (AppImage, Debian package, FlatPark) | The shell | On every start |

Every launcher but the desktop app sets it only when it is absent and keeps a value the operator set, the empty one included.
So `NEXT_MANUAL_SIG_HANDLE=` where the server is started, a line in `/etc/libredb-studio/env` for the .deb, .rpm and AUR service or in the unit's drop-in for the Snap, leaves the exit to Next.js's handler, as the empty value does for a container.
The formula's service block sets no `NEXT_MANUAL_SIG_HANDLE`, and `brew services` has no per-service setting for it.
Under `brew services` the empty value reaches the wrapper only through the service manager's own environment: `launchctl setenv` on macOS, `systemctl --user set-environment` or an environment.d file on Linux.
Run directly, the wrapper takes it from the shell, `NEXT_MANUAL_SIG_HANDLE= libredb-studio`.
On Windows the empty value has to come from a parent that keeps an empty variable, such as PowerShell 7.5 or later: cmd.exe's `set NEXT_MANUAL_SIG_HANDLE=` and `$env:NEXT_MANUAL_SIG_HANDLE = ''` in PowerShell before 7.5 remove the variable, and the launchers then set `true`.
The desktop app sets it on every start, as it does its storage path.
npx and `bun start` start the server on their own runtime (`process.execPath`), so on Bun they add nothing and pass on a value the operator set, which the server refuses at boot when it is `true`.
`bun start` stops with exit code 1, before it starts the Next.js CLI, when the variable is absent from its environment and a `.env` file Next.js loads for `start` sets it, since its own `true` would otherwise replace that value unseen; it names each such file.
It does so on Bun as on Node.js: Bun loads no `.env` file into the environment of the `start` script it runs.
A `server.js` that no launcher starts, such as the standalone tarball extracted and run by hand, gets it only from whoever starts it: `NEXT_MANUAL_SIG_HANDLE=true node server.js` on Node.js.
The variable needs the first Studio release after 1.3.0: 1.3.0 and earlier register their handler only once a route loads the provider factory, so with `NEXT_MANUAL_SIG_HANDLE=true` they have no SIGTERM listener until then and, as PID 1 in a container, ignore the signal until the platform's SIGKILL.
Next.js 16.4.6 documents the variable only for the Pages Router, in its self-hosting guide's "Manual Graceful Shutdowns", while Studio uses the App Router.
That `startServer` in `next/dist/server/lib/start-server.js` installs no handler while the variable is set holds for both routers, as read in Next.js 16.4.6, so the live check [`tests/live/shutdown-signal-live.ts`](../tests/live/shutdown-signal-live.ts) must pass on every Next.js upgrade.

Studio's handler is installed when the server boots, by `register()` in [`src/instrumentation.ts`](../src/instrumentation.ts), right after the [uncaught-exception exit](#uncaught-errors-and-restarts); the module is [`src/lib/shutdown-handler.ts`](../src/lib/shutdown-handler.ts).
On the first signal it logs one line naming the signal and the owner of the exit, then:

1. Where Studio owns the exit, it first drains the HTTP server: it closes every HTTP server that has received a request since the boot to new connections, answers the last request in flight on each connection with `Connection: close` when its headers have not gone out, and moves that header to each request that starts behind it from then on, ends each kept-alive connection as its last response ends, and waits at most 5 s for the requests in flight, those that start meanwhile on a connection already open included, so the query events they record are queued before the hooks run.
2. It runs the shutdown hooks, which insert the governance query events still queued and close the governance pool, all at once and for at most 5 s.
3. Where Studio owns the exit, it then closes every cached database provider, all at once and for at most 15 s, logs one end line and exits with the code below.
   Each provider, whether every caller shares it or it is one user's own, is torn down alike: it is closed within 10 s, inside those 15 s, with no rollback step, so the close ends whatever the database does.
   A provider that did not close is logged at its own cut and named in the close's failure line by its connection and its package's name and version, for example `Providers not closed: seed:orders (@libredb/provider-postgres 0.1.0)`.
   A provider still opening is closed as soon as it has connected and never kept.
4. Where Next.js owns the exit, it closes no server and no provider and never exits: Next.js closes the HTTP server, waits for the connections open at the signal to end and exits, and the process takes the open connections with it.

So a shutdown Studio owns takes 25 s at most.
Where Studio owns the exit, its start line counts the servers the drain closes and the requests in flight at the signal, as `servers` and `inFlight`.
A request still in flight at the drain's 5 s keeps running through the hooks and the closes and is cut by the exit; the end line counts it as `responsesCut`, and again as `responsesInFlightAtExit` when it is still running at the exit, and a query event it records after the flush is counted in `queryEventsLost`.
The drain cuts no busy connection before that.
A connection whose next request had begun at the drain, part of its headers or its first byte received, or whose request had been answered before all of its body arrived, is not idle, so the drain cannot end it: that one request is served, with `Connection: close`, even after the drain has ended, and on Node.js 24 so is the first request of a connection accepted that had sent nothing yet, which Node.js 26 closes at the drain.
Such a request runs beside the hooks or the closes: its query event is inserted by the shutdown flush when it is recorded while the flush runs, or, where no flush ran, by the query event sink's own flush before the exit, and is otherwise counted in `queryEventsLost`; a provider it opens after the closes stays open until the exit, and when it is still running at the exit the end line counts it as `responsesInFlightAtExit`.
A request pipelined behind an answer that has gone out or ended with the drain's `Connection: close` reaches its handler, but Node.js ends the connection after that answer and never sends one for it.
The drain does not wait for such a request, which runs beside the hooks and the closes, and the end line counts it as `requestsUnanswered`.
It does not see a request that reached the server before `register()` subscribed, in the first fraction of a second of the boot, and does not know a server that has received no request since then, which keeps accepting connections until the exit; under Kubernetes the probes reach every server.

The drain learns the servers and the requests in flight from node:diagnostics_channel's `http.server.request.start` channel ([`src/lib/shutdown-drain.ts`](../src/lib/shutdown-drain.ts)), which Node.js 24 and 26 document as Stability 1 Experimental.
[`tests/unit/lib/shutdown-drain-runtimes.test.ts`](../tests/unit/lib/shutdown-drain-runtimes.test.ts) holds the channel on Node 24 and on the images' Node release in the required CI job, so a Node release that changes it fails there by name.
A release whose channel delivers another shape ends the process with 70 at its first request, naming the channel; a server whose start line shows `servers=0` after it has served requests has a channel that delivers nothing.
npx and `bun start` run the server on the Node.js that runs them, any release from 24 on, and Homebrew and the AUR package on the newest 24.x their package manager installs, so such a release reaches them before CI sees it.
`NEXT_MANUAL_SIG_HANDLE=` there leaves the exit to Next.js's handler, and then nothing reads the channel.
Bun publishes nothing on the channel, so there the drain would see no server and no request.
`bun start` and `bunx @libredb/studio` on a host without Node.js, and `bun --bun run start` or `bunx --bun` anywhere, run the server on Bun, and with `NEXT_MANUAL_SIG_HANDLE=true` it refuses to start there.
npx and `bun start` set nothing there, so Next.js's handler ends the server; a value the operator sets is passed on, and the server refuses `true` at boot.
A second SIGTERM or SIGINT during the shutdown starts nothing, does not cut it and does not change its exit code; npx delivers every Ctrl+C twice, once from the terminal and once from the launcher.
In a source checkout, `bun dev` and `bun start` deliver it twice too, since `scripts/next-with-seed-assets.mjs` forwards SIGINT and SIGTERM to the Next.js CLI, which the terminal's Ctrl+C has already reached.
`bin/studio.js` and `scripts/next-with-seed-assets.mjs` install that forwarding right before they spawn the server, so a SIGTERM or SIGINT never ends a launcher and leaves its server running: one that reaches the launcher while the spawn runs is forwarded as soon as the server exists.
One that reaches the launcher earlier, while npx downloads, verifies or unpacks the payload or `bun start` and `bun dev` read the `.env` files, ends the launcher, which has started no server yet.
On Windows neither forward is a second signal: Node.js ends the process it forwards to at once (child_process `subprocess.kill()` on Windows), so a Ctrl+C under npx, `bun dev` or `bun start` cuts the shutdown part way.
The Windows launcher, `libredb-studio.exe`, forwards nothing and waits for the server.
Next.js's own handler ignores a repeated signal too, so under neither handler does a second Ctrl+C force the exit.

| Code | Meaning |
|---|---|
| 0 | Studio's handler ended the process, every request in flight ended within the drain's 5 s, none was in flight at the exit and none went unanswered, every hook and every provider close completed in time, and no query event was left unsent |
| 143 | SIGTERM, and the shutdown did not complete, as the end line names: requests were still in flight at the drain's bound (`responsesCut`) or at the exit (`responsesInFlightAtExit`), requests pipelined behind an answer that ended their connection went unanswered (`requestsUnanswered`), a hook or a provider close was cut at its bound or failed, or query events were left unsent (`queryEventsLost`); or Next.js's own handler ended the process |
| 130 | SIGINT, with the same meanings as 143 |
| 70 | An uncaught exception, which ends the process at once, during a shutdown too ([Uncaught errors and restarts](#uncaught-errors-and-restarts)) |
| 1 | A boot check refused the configuration, an unsupported `NEXT_MANUAL_SIG_HANDLE` among them, `true` on Bun included |

143 and 130 are 128 plus the signal's number, the codes Next.js's own handler exits with.
A provider close fails when a session's close fails or passes its 10 s deadline, or when an open still connecting has not ended by then, for an owned provider ([GOVERNANCE.md](GOVERNANCE.md#per-user-providers)) and a shared one alike; the end line's `cacheClosesFailed` counts it, and the error line before it names the providers.
Query events are left unsent when the flush could not insert them, or when a request recorded them after the flush had ended.
The flush runs only when the process recorded a query event before the shutdown hooks started, which is the signal where Next.js's handler owns the exit and the end of the drain where Studio's does; it sends the events recorded while it runs, and then closes the query event sink, which sends nothing after it.
Under systemd (the .deb, .rpm, AUR and Snap services) an exit with 143 or 130 is recorded as a failed unit, and only 0 as a clean stop.

Where Next.js ends the process, the stop has no bound of its own.
On an idle server it exits within milliseconds, while the hooks may still be running.
Otherwise it waits for every request in flight without a limit, and serves a keep-alive connection open at the signal for as long as a client keeps sending requests on it, the unauthenticated `GET /health` included.
A long response, such as an agent run's timeline stream, which stays open until the run ends, holds the stop as long.
Such a stop ends only with the platform's SIGKILL, or a `kill -9`, which the table below times.
When the process recorded a query event before the signal, the shutdown hooks closed the query event sink once their insert ended, so a statement run after that during the wait leaves a query event that is never inserted; with `queryLog.onSinkFailure` at `refuse` Studio refuses such a statement with 503 `AUDIT_UNAVAILABLE` instead, until the exit ([GOVERNANCE.md](GOVERNANCE.md#query-events)).
Without such an event the sink stays open and inserts the events of the wait as it does while the server runs.
Under governance, from the start of the shutdown hooks, which is the signal where Next.js's handler owns the exit and the end of the drain where Studio's does, this instance applies no further change of grants or sessions, a revocation included, until it exits: the hooks stop the governance listener and the reloads, so it keeps authorizing requests by the snapshot it held then ([GOVERNANCE.md](GOVERNANCE.md#operating-notes)).
As the process exits, unless the platform's SIGKILL ends it, Studio's handler logs `Exiting with 143 after SIGTERM`, as a warning carrying `queryEventsLost` and `hooksRunning` when the exit leaves query events unsent or cuts a hook still running; Studio's start line, `Received SIGTERM: running the shutdown hooks; Next.js's handler ends the process`, shows that its handler ran.

What each platform waits for before it kills the process, against the 25 s Studio's handler may take where it owns the exit; where Next.js owns it, the stop may last until this kill:

| Platform | Grace before SIGKILL |
|---|---|
| Kubernetes (Helm chart, OpenShift operator) | 30 s, the default `terminationGracePeriodSeconds` |
| `docker stop`, `docker compose stop` | 10 s by default; `docker run --stop-timeout 30` or `docker stop --timeout 30` gives a container 30 s, and the Compose files in this repository set `stop_grace_period: 30s` |
| AWS, DigitalOcean and Azure virtual machine images | 30 s: their unit starts the container with `--stop-timeout 30` |
| Fly.io (`fly.toml`) | 30 s: `kill_timeout = 30`, over Fly's default of 5 s |
| Railway (`deploy/railway/template.json`) | 30 s: `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, for which Railway documents no default |
| Render (`render.yaml`) | 30 s, the default `maxShutdownDelaySeconds` |
| systemd (.deb, .rpm, AUR) | The default `TimeoutStopSec`: 90 s on Ubuntu and Arch Linux, 45 s on Fedora 45 |
| Snap | 30 s, snapd's default stop timeout |
| Homebrew service | 30 s: `stop_timeout 30`, which `brew services` writes as launchd's `ExitTimeOut` and systemd's `TimeoutStopSec`; the formula needs Homebrew 6.0.13 or later, the first with `stop_timeout` |
| Desktop app | 30 s |
| npx, `bun start`, the Windows launcher | None: the launcher waits for the server |

Every grace this repository sets is 30 s, 5 s over Studio's 25 s, and [`tests/unit/stop-grace.test.ts`](../tests/unit/stop-grace.test.ts) holds each against the bounds above.
CapRover's one-click apps and Portainer's templates have no field for it, so Docker's and Docker Swarm's 10 s applies there, and Koyeb documents none.

Limits:

- `next dev` handles signals in its parent process, which kills the server `NEXT_EXIT_TIMEOUT_MS` after the signal, a variable Next.js does not document whose default is 100 ms in Next.js 16.4.6 (`next/dist/cli/next-dev.js`), and Next.js does not support manual signal handling there.
- Windows delivers no SIGTERM; Ctrl+C reaches the server as SIGINT.
- A signal in the first fraction of a second reaches no Studio handler, in one of two windows.
  Before Next.js adds its own listener, or with `NEXT_MANUAL_SIG_HANDLE=true` before `register()` has run, Node.js's default for the signal applies: it ends the process, or, as PID 1 in a container, ignores the signal until the platform's SIGKILL.
  With the variable unset, a signal after Next.js has added its listener but before `register()` has run ends the process through Next.js's handler with 143 or 130, and no Studio hook runs.

The npm package and the VS Code extension's backend child run no Next.js server: importing `@libredb/studio` adds no signal listener, and an embedder that wants its pools closed on a signal calls `clearProviderCache()` from its own handler.

## Built-in sample assets

A built-in sample is declared by a bundled provider package, and its file is part of that package's artifact in the [bundled providers directory](#bundled-providers-directory) ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#a-sample-a-provider-package-declares)).
So a channel that carries the bundled providers directory carries the samples, and no launcher sets anything else for them.
A sample whose file is not where its package declares it is listed unavailable with its reason, and boot continues ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#a-sample-that-could-not-be-created)).

In a source checkout, `bun dev` and `bun start` run Next.js through `scripts/next-with-seed-assets.mjs`, which names the bundled providers directory it stages for the checkout's inputs and, under `bun start` when the launcher runs on Node.js and its caller set no value, sets `NEXT_MANUAL_SIG_HANDLE=true` ([Stopping the server](#stopping-the-server)).
It learns whether a `.env` file sets one of the variables it reads from Next.js's own loader, `@next/env`, run on the working directory for that command, so a file Next.js does not load for it, or cannot read, sets nothing, and Next.js still reports a file it cannot read.
The launcher reads each of those files once before Next.js does, so a `.env` that is a named pipe has to serve every read.
An inspector set in `NODE_OPTIONS`, such as `--inspect` or `--inspect-brk`, is taken by the launcher, which starts first.
Under `bun start` the server then has no inspector, and under `bun dev` its server gets the next port, as before the launcher.
Debug the server with `bun start --inspect` or `bun run dev --inspect`.

## Release artifact naming

Release tags carry **no `v` prefix** (tag `0.9.41` == package.json version). Each release ships:

| Artifact | Name | Targets |
|---|---|---|
| Standalone server tarball | `libredb-studio-standalone-<version>-<os>-<arch>.tar.gz` | `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64` |
| Standalone server zip (Windows) | `libredb-studio-standalone-<version>-win32-x64.zip` | `win32-x64` (bundled Node runtime + `libredb-studio.exe` launcher) |
| Checksums | `SHA256SUMS` | covers all standalone tarballs and the win32 zip |
| Debian package | `libredb-studio_<version>_<arch>.deb` (+ `.sha256` sidecar) | `amd64`, `arm64` |
| RPM package | `libredb-studio-<version>.<arch>.rpm` (+ `.sha256` sidecar) | `x86_64`, `aarch64` |
| Snap | `libredb-studio_<version>_<arch>.snap` | `amd64`, `arm64` (also published to the Snap Store) |
| Desktop AppImage | `libredb-studio-desktop-<version>-linux-<arch>.AppImage` (+ `.sha256` sidecar) | `x64`, `arm64` (also the artifact the in-repo Flatpak manifest repacks) |
| Desktop Debian package | `libredb-studio-desktop_<version>_<arch>.deb` (+ `.sha256` sidecar) | `amd64`, `arm64` (from 0.9.62; the artifact FlatPark pins as extra-data) |

`SHA256SUMS` covers the standalone tarballs and the win32 zip; each `.deb`/`.rpm`/`.AppImage`
ships its own per-file `<artifact>.sha256` sidecar instead (those are built in separate jobs).

**Two different `.deb`s ship per release and they are not interchangeable.**
`libredb-studio_<version>_<arch>.deb` is the headless server: it installs a systemd unit and is
built by nfpm from `packaging/linux/nfpm.yaml`. `libredb-studio-desktop_<version>_<arch>.deb` is the
GUI app: a desktop entry, the Tauri shell, the pinned Node sidecar and the server payload, built by
the Tauri bundler in the same job as the AppImage. Different file names and different dpkg package
names (`libredb-studio` vs `libredb-studio-desktop`), so both can be installed on one machine.

Standalone tarball entries are rooted under a top-level `libredb-studio-<version>/` directory
(not a tarbomb) - extract with `tar --strip-components=1` (`tar xzf <artifact>
--strip-components=1`), which is what the npx launcher, the deb/rpm/snap packaging jobs, and
`scripts/build-standalone-payload.sh`'s own `--smoke` self-test all do; Homebrew strips the single
top-level directory automatically for its main `url`/`sha256` download, so the formula needs no
extra flag.

The **win32 zip is deliberately FLAT** (entries at the archive root, no versioned wrapper
directory - `scripts/lib/pack-standalone-zip.sh`): winget resolves the manifest's
`NestedInstallerFiles.RelativeFilePath` against the zip root and `wingetcreate update` never
rewrites that path, so it must stay `libredb-studio.exe` across releases; Chocolatey likewise
unzips straight into its package tools directory. Windows Explorer's "Extract All" already
defaults to a folder named after the zip, so manual extraction stays tidy.

The payload contains only the runtime (`server.js`, `package.json`, `.next`, `node_modules`,
`public`, `providers`, an empty `data/`, plus `LICENSE`, `README.md` and `THIRD_PARTY_NOTICES.txt`).
Next.js output file tracing copies into `.next/standalone` every project file whose path matches a file read of the server, which brings in source, tests and deploy manifests, so payload assembly prunes them via a deny-list
([`scripts/lib/prune-standalone-payload.sh`](../scripts/lib/prune-standalone-payload.sh)).
The build then holds the payload root to exactly the entries above ([`scripts/lib/check-standalone-payload-root.sh`](../scripts/lib/check-standalone-payload-root.sh)): any other entry, such as a leftover in a local checkout that tracing matched, stops the build with a line naming it, before anything is packed.

Download URL pattern:
`https://github.com/libredb/libredb-studio/releases/download/<version>/<artifact>`.

## Software bill of materials

Every release carries `libredb-studio-<version>.cdx.json`, a CycloneDX 1.7 SBOM of the production dependency closure, attached as a release asset and signed with a GitHub build-provenance attestation.
It covers all three ecosystems the release is built from, npm, Go and Rust, and so describes the dependency closure of the npm package, the standalone tarballs, the Windows zip, the `.deb` and `.rpm` packages, the snap, the AppImage and the desktop package alike.

Verify the SBOM:

```bash
gh attestation verify libredb-studio-<version>.cdx.json --repo libredb/libredb-studio
```

It does **not** describe the pinned Node.js runtime that `packaging/linux/fetch-node.sh` and `packaging/windows/fetch-node.sh` download and bundle into every one of those artefacts except the npm package.
That runtime is the largest single binary in most of them, it is fetched by a shell script rather than resolved from a lockfile, and the SBOM's only `node`-named component is `pkg:npm/@types/node`, a type-declarations package with no relationship to the runtime that ships.
This is a known gap.
Until the SBOM covers it, the component is described by hand below, so a reader can still answer "which Node.js is inside, and where did it come from".

### Bundled Node.js runtime

Maintained by hand, read from the two fetch scripts.
`bun run test` fails if this table drifts from them.

| | |
| --- | --- |
| Component | Node.js |
| Version | **24.18.0** (Krypton LTS) |
| Upstream | <https://nodejs.org/dist/v24.18.0/> |
| Linux artefacts | `node-v24.18.0-linux-x64.tar.xz`, `node-v24.18.0-linux-arm64.tar.xz` |
| Windows artefact | `node-v24.18.0-win-x64.zip` |
| Fetched by | `packaging/linux/fetch-node.sh`, `packaging/windows/fetch-node.sh` |
| Integrity | sha256, pinned in-repo in those scripts and verified after download |
| Licence | MIT (Node.js), plus the licences of its own bundled dependencies |
| Ships in | standalone tarballs, Windows zip, `.deb`, `.rpm`, snap, AppImage, desktop |
| Does not ship in | the npm package, which uses the host's Node.js |

The digests are pinned in the scripts rather than taken from the `SHASUMS256.txt` served alongside the download, so a compromised origin cannot supply a tampered tarball together with a matching checksum file.
The version and the digests move together when the pin is bumped; `package.json`'s `engines.node` floor (`>=24.0.0`) is the lower bound the pin must stay at or above.

### Container image

The container image is not covered by the release SBOM, because the image is built after the release is published and this project's releases are immutable.
Its SBOM is generated daily from the published image, and you can regenerate it yourself from any digest at any time.
A tag such as `:0.9.67` is mutable, it resolves to whatever manifest it currently points at, so resolve it to the immutable digest first:

```bash
digest=$(docker buildx imagetools inspect ghcr.io/libredb/libredb-studio:0.9.67 --format '{{json .Manifest.Digest}}' | tr -d '"')
trivy image --format cyclonedx --scanners license \
  --output libredb-studio-image.cdx.json \
  "ghcr.io/libredb/libredb-studio@$digest"
```

## Docker

`ghcr.io/libredb/libredb-studio` is the canonical image (no pull rate limits). Docker Hub
(`libredb/libredb-studio`) is a discoverability mirror only.

```bash
# Zero-config: the first run prints the generated admin password to the log
docker run --name libredb-studio -p 3000:3000 \
  -v libredb-data:/app/data \
  ghcr.io/libredb/libredb-studio:latest

docker logs libredb-studio   # shows the first-run credentials banner
```

The `/app/data` volume persists the generated credentials and the server-side SQLite storage;
without it, a recreated container generates new credentials.

Production (strict mode, explicit secrets):

```bash
docker run --name libredb-studio -p 3000:3000 \
  -e AUTH_BOOTSTRAP=off \
  -e JWT_SECRET="$(openssl rand -base64 32)" \
  -e ADMIN_EMAIL=admin@libredb.org \
  ghcr.io/libredb/libredb-studio:latest
```

Your shell expands `$(openssl rand -base64 32)` before `docker run` sees it, so the secret is a
real 44-character one and no secret is written down here - it is the same fix line the startup
banner prints when `JWT_SECRET` is too short, and a placeholder that cleared the 32-character
minimum would be a published working secret. It is a NEW secret on each run, though: recreate the
container and every existing session is invalidated, so pass a value you keep (from your own
secret store) for a container that is meant to be replaceable.

All environment variables are documented in [`.env.example`](../.env.example); a ready-to-use
compose file is [`docker-compose.example.yml`](../docker-compose.example.yml). The container
picks its own bind address at startup and prefers `::`, so it is reachable over both families
without a flag; add `-e HOSTNAME=0.0.0.0` to pin it to IPv4 - see
[Network exposure](#network-exposure-bind-address).

The published images serve Studio at `/`.
To serve it under a path such as `/tools/libredb` behind a reverse proxy, build an image with `BASE_PATH` set, as [SUBPATH.md](SUBPATH.md) describes.

Every image carries the lock command for a providers directory as `libredb-studio`, which serves only `providers lock` and `providers install` ([PROVIDER_HOST.md](PROVIDER_HOST.md#from-the-npm-registry-verified)):

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "<absolute directory>:/providers" \
  --entrypoint libredb-studio ghcr.io/libredb/libredb-studio:<tag> \
  providers lock --dir /providers
```

`--user` runs the command as you, so the lock it writes into your directory is your file: without it the command runs as the container's root, or, through the image's entrypoint, as the image's uid 1001, which cannot write into a directory it does not own.
`--entrypoint` runs the command alone, without the server entrypoint's bind-address check and its line on stderr.
What it writes, prints and refuses is described under [Locking a providers directory](#locking-a-providers-directory).

### Image tag model

Published by [`.github/workflows/docker-build-push.yml`](../.github/workflows/docker-build-push.yml):

| Tag | Published from | Mutability |
|---|---|---|
| `<version>` (e.g. `0.9.41`) | GitHub release (or manual dispatch) only | pinned, never overwritten by branch pushes |
| `<version>` of a release candidate (e.g. `2.0.0-rc.1`) | GitHub release (or manual dispatch) only | pinned like any version tag; no other tag moves to it |
| `latest` | GitHub release only | moves on each release, never to a release candidate |
| `main` | every push to `main` (including PR merges) | moving pre-release tag |
| `sha-<commit>` | every build | immutable |

Use `<version>` or `sha-<commit>` for reproducible deployments; `main` is for testing
unreleased code.
The `dev` tags that `feat/**` and `fix/**` pushes used to move are no longer published, and the last one no longer moves.

**Variants.** Every tag above is published three times, once per base image (#840). The suffix is
appended to whatever the tag would otherwise be, so `0.16.2`, `0.16.2-alpine` and
`0.16.2-alpine-slim` are the same release on three bases, and `latest-alpine` and `main-alpine` exist
for the same reason `latest` and `main` do.

| Suffix | Dockerfile | Base | Bundled providers | Use |
|---|---|---|---|---|
| none | `Dockerfile` | official Node 26 image on `trixie-slim` (glibc) | all, with each package's glibc native files | the default; unchanged, and what every example in this repository pulls |
| `-alpine` | `Dockerfile.alpine` | official Node 26 image on `alpine3.25` (musl) | all, with each package's musl native files | a much smaller OS attack surface: measured with Trivy 0.73.0 on 2026-09-15, the Debian base carries 3 CRITICAL / 52 HIGH OS findings that belong to the distro (the newest `node:26-trixie-slim` scores identically) against 0 / 2 for `node:26-alpine` |
| `-alpine-slim` | `Dockerfile.alpine-slim` | `alpine:3.25` with Alpine's own `nodejs` package | all, without the native files of the packages its variant names | smallest; see the trade below |

The two official Node bases are pinned to one exact Node 26 release in each Dockerfile's `FROM` line, which a Dependabot base-image bump moves, so the table names only the major; the Dockerfile is the authority for the exact release.

`-alpine-slim` trades features for size and is the only variant that does.
It keeps none of the native files of the packages `variants.alpine-slim.withoutNative` of [`distribution/bundled-providers.json`](../distribution/bundled-providers.json) names, so an engine that needs them does not open on this tag, and the package's own error says so.
It also drops sharp/libvips, and it runs Alpine's packaged Node rather than the official image's unstripped binary, which is the single largest saving.
Its Node version follows Alpine's package index rather than a Dependabot-tracked pin, and Alpine
ships English-only ICU data - safe here because every server-side locale call in `src` passes
`en-US` explicitly.

Each channel keeps, of each bundled package, only the native files its manifest declares (`runtime.native`) for that channel's platforms, and the VS Code extension keeps none, so what an engine can do on a platform its package ships no native file for, such as musl or darwin-x64, is stated in the package's own document.

**All three prune the payload.** Next's output file tracing copies into `.next/standalone` every project file whose path matches a file read of the server, such as `src/` and `tests/`, so every image used to unpack them onto `/app`. Each Dockerfile now runs `scripts/lib/prune-standalone-payload.sh` in its
builder stage - the same deny-list the release tarballs, `.deb`/`.rpm`, snap and the npx cache
already share (#124) - so a new repo-root file leaves every artifact family through one edit.

**Architectures:** every tag is a `linux/amd64` + `linux/arm64` manifest, because images are built
only from `main`, a release or a manual dispatch.

### Docker Compose

[`docker-compose.example.yml`](../docker-compose.example.yml) pulls `ghcr.io/libredb/libredb-studio:latest`, so it needs no source build.
It sets the common variables from a `.env` file and leaves the less common ones commented out; [`.env.example`](../.env.example) is the full list.

```bash
cp docker-compose.example.yml docker-compose.yml
cp .env.example .env   # then set JWT_SECRET (at least 32 characters) and ADMIN_PASSWORD
docker compose up -d   # http://localhost:3000
```

The file refuses to start without `JWT_SECRET` and `ADMIN_PASSWORD`, so it does not use zero-config bootstrap; `USER_PASSWORD` stays optional.
Storage defaults to `local`, in the browser.
For server-side storage set `STORAGE_PROVIDER=sqlite` or `postgres`; the comments in the file name each line to uncomment for either, the volume declarations included, and for PostgreSQL its service, `depends_on` and `STORAGE_POSTGRES_URL`.
The same file works on platforms that deploy a plain Compose file, such as Dokploy, Coolify and Portainer: point them at it and set the secrets as environment variables.
The repository's own `docker-compose.yml` builds the image from source (`build: .`) and is meant for local development.

## Helm (Kubernetes)

```bash
helm repo add libredb https://libredb.org/libredb-studio/
helm install libredb libredb/libredb-studio \
  --set secrets.jwtSecret=$(openssl rand -base64 32) \
  --set secrets.adminPassword=MyAdmin123
```

Or from the OCI registry:

```bash
helm install libredb oci://ghcr.io/libredb/charts/libredb-studio \
  --set secrets.jwtSecret=$(openssl rand -base64 32) \
  --set secrets.adminPassword=MyAdmin123
```

**The chart defaults to zero-config bootstrap** like every other channel (`config.authBootstrap: ""`
omits the variable, so the app default applies): `helm install` works with no values at all. For
production, inject real secrets as above, or enforce them with strict mode
(`--set config.authBootstrap=off`).

The chart's own [`README.md`](../charts/libredb-studio/README.md#auth-bootstrap-zero-config-vs-strict)
is the canonical description of that behaviour - credential retrieval, what strict mode requires per
auth provider, persistence and the single-replica constraint. Full values reference:
[`charts/libredb-studio/README.md`](../charts/libredb-studio/README.md); chart architecture:
[`docs/HELM_CHART.md`](HELM_CHART.md).

On a dual-stack cluster, set `service.ipFamilyPolicy` (and optionally `service.ipFamilies`) - that
is the whole recipe since chart 0.1.42, because the container resolves its own bind address and
prefers `::`. The pairing to avoid is the opposite one: an IPv4 literal in `config.bindAddress` (or
in an `extraEnv` `HOSTNAME` entry, which wins over it) in front of a dual-stack Service advertises
an IPv6 address that refuses every connection, and the install notes warn about exactly that. See
[Network exposure](#network-exposure-bind-address).

## OpenShift operator (OperatorHub)

`operator/` packages the published Helm chart as a codeless helm-operator
(operator-sdk helm plugin): a `LibreDBStudio` custom resource whose spec mirrors
the chart values.

The spec does not mirror two values.
`extraObjects` is refused by a CEL rule in the CRD (#1526).
The operator applies the release with its own service account, so a manifest listed there would be created with the operator's permissions instead of those of whoever wrote the resource, and the editor role is meant to grant no RBAC.
Plain Helm applies a release with the installer's own credentials, and Argo CD within the limits of its AppProject, so the chart offers the value there.
`postgresql`, the bundled PostgreSQL subchart, takes only the values Studio's storage needs: `enabled`, `auth`, `image`, `primary`, `tls`, `metrics`, `volumePermissions` and `commonLabels`.
The API server drops any other key under it (strict field validation, the `kubectl` default, refuses it instead) and refuses `postgresql.extraDeploy`, `postgresql.namespaceOverride` and the `metrics` ServiceMonitor and PrometheusRule namespaces with a message, so every object of the subchart stays in the resource's namespace.
`operator/watches.yaml` also pins those values empty at reconcile, for a resource stored before the CRD refused them.
A resource stored before this release keeps only the accepted keys when it is read back, so an upgrade drops any other `postgresql` value from the next reconcile.
Under `route`, the CRD accepts only the Gateway API route kinds the chart supports: a route's `kind` must be `HTTPRoute` and its `apiVersion` a `gateway.networking.k8s.io` version that serves it, `route` takes at most 64 keys, and the shared `labels` and `annotations` are not checked as routes.
Before upgrading the operator to this release, check each existing resource:

- A dropped key also drops the objects it rendered, and the next reconcile deletes them.
  With `postgresql.backup.enabled`, that is the backup CronJob and its PersistentVolumeClaim, and the claim is deleted with the dumps on it, since the subchart sets no keep policy on it by default.
  Copy the dumps out first.
- Clear the four refused values (`postgresql.extraDeploy`, `postgresql.namespaceOverride`, `postgresql.metrics.serviceMonitor.namespace` and `postgresql.metrics.prometheusRule.namespace`).
  On OpenShift 4.16 (Kubernetes 1.29) the API server refuses every later write to a stored resource that still holds one, including the operator's status update and the removal of its finalizer, so the resource stops reconciling and a delete never completes.
  Clearing the value lifts this; newer versions accept writes that leave the stored value unchanged.
  OLM's upgrade check of existing resources does not apply these rules, so it does not stop the upgrade.
- Under `route`, clear any `kind` other than `HTTPRoute` and any `apiVersion` outside `gateway.networking.k8s.io`, and keep at most 64 keys, for the same reason.
- The subchart's ServiceMonitor and PrometheusRule are created in the resource's namespace from now on, so a monitoring stack that selected them in another namespace must select that one.
The chart's Rancher mode is not offered through the operator in this release: the operator's role grants no `ui.cattle.io` `NavLink` and no ClusterRole or ClusterRoleBinding, so a resource with `rancher.navLink.enabled` or `accessReview.enabled` fails to reconcile, and Rancher installs go through Helm or Rancher's Apps page.
Kubernetes discovery is offered for the one resource the operator reconciles, the cluster's Studio in the operator's own namespace, as the next section says.

Publishing works in two stages:

- **Controller image** - `.github/workflows/operator-release.yml` builds and
  pushes `ghcr.io/libredb/libredb-studio-operator:<version>` (amd64+arm64) on
  every app release. Chart releases (`libredb-studio-x.y.z` tags) are skipped
  quietly. The embedded chart's declared dependencies are vendored with
  `helm dependency build` right before the image build; `charts/*.tgz` is
  never committed.
- **Catalog bundle** - `operator/bundle/` (generated by `make -C operator
  bundle`, which stamps the versioned `containerImage` CSV annotation and
  validates with `--select-optional suite=operatorframework` - the same suite
  the community pipelines run; no validator flags a missing `containerImage`,
  so the stamp is enforced by the Makefile, not by validation) is the
  submission source for both community catalogs:
  k8s-operatorhub/community-operators (operatorhub.io, plain bundle-directory
  PR) and redhat-openshift-ecosystem/community-operators-prod (OpenShift
  console). The community-operators-prod submission uses the FBC contribution
  mode (`fbc.enabled: true` plus a per-OCP-version `catalog_mapping` in the
  submission's `ci.yaml`): bundle-directory PRs without FBC are still
  accepted, but FBC is the pipeline's recommended mode and automates
  promotion into each new OpenShift version's catalog
  (`version_promotion_strategy`, default `review-needed`). Channel
  `operatorhub-community` in `distribution/channels.yaml` tracks it
  (`status: live` since both first listings merged; tracking issue #152). Both
  are the *community* catalogs - the OpenShift console lists the operator under
  Community with its unsupported-operator warning - and not the Red Hat
  certified catalog, which is a separate partner programme.

Two copies are kept honest by CI: the embedded chart copy
(`operator/helm-charts/`) is enforced by the required `chart:check` gate
(`chart:bump` refreshes it), and bundle freshness (`operator/config` vs the
generated `operator/bundle`) is checked in the Helm Chart Lint job whenever a
PR touches `operator/`. The operator Makefile derives `VERSION` from
`package.json`, so there is no fourth hand-maintained version string.

### OpenShift mode and the cluster Studio namespace

The operator renders the chart's OpenShift sign-in mode (`authProvider: openshift`, see [OPENSHIFT.md](OPENSHIFT.md)) and the console objects that go with it: the `route.openshift.io` Route with the host the resource sets, and with `openshift.consoleLink.enabled` a `console.openshift.io` ConsoleLink in the application menu or on the dashboards of the namespaces it names.
With `openshift.consolePlugin.enabled` it also renders the OpenShift console plugin: the cluster-scoped ConsolePlugin `libredb-studio` and the plugin's nginx server (a ServiceAccount, Deployment, Service and NetworkPolicy named `libredb-studio-console-plugin`) in the operator's own namespace.
Every authenticated user may read ConsoleLinks, so the operator ships no reader role, and a link carries no discovered namespace.

A ConsoleLink is cluster-scoped and Kubernetes discovery renders a Role in each namespace it discovers, while any user who may edit a namespace may create a `LibreDBStudio` there.
So the operator manages only its own namespace.
The CSV supports the OwnNamespace install mode and no other, and suggests the namespace `libredb-studio` (`operatorframework.io/suggested-namespace`), which the console's install form preselects and creates when it does not exist; OwnNamespace is the only mode that keeps the operator to one namespace the install itself can keep to cluster admins, and the only one the console offers besides all namespaces.
The controller watches only the namespace its pod runs in: `config/manager/manager.yaml` sets `WATCH_NAMESPACE`, the variable helm-operator reads (empty means every namespace), from the downward API field `metadata.namespace`, which is one name and never empty.
`generate bundle` rewrites every `WATCH_NAMESPACE` to the `olm.targetNamespaces` annotation, so `make -C operator bundle` puts `metadata.namespace` back and fails unless it landed exactly once.
A `LibreDBStudio` in another namespace never enters the controller's cache, so it gets no status, no finalizer and no objects.
`operator/watches.yaml` sets `operator.clusterStudioNamespace` from `$WATCH_NAMESPACE`, so the chart renders the ConsoleLink and discovery of other namespaces for the resource in the operator's own namespace, and the chart's guard refusing them elsewhere stays as defense in depth.
The operator sets `operator.managed` and `operator.clusterStudioNamespace` itself through `overrideValues` in `operator/watches.yaml`, which win over the resource's spec, so a resource cannot change either.
helm-operator applies `overrideValues` like `helm --set-string`, so each one reaches the chart as a string: the chart receives `operator.managed` as the string `"true"`, and a boolean must never be pinned that way, since the string `"false"` is truthy in a template.
Every key `overrideValues` pins accepts a string in the chart's `values.schema.json`, which `tests/unit/operator-openshift-watches.test.ts` checks key by key.

The console plugin's server receives every console user's token, so the resource chooses neither where it runs nor what it runs.
`overrideValues` pins `openshift.consolePlugin.namespace` to `$WATCH_NAMESPACE` and `openshift.consolePlugin.image` to `$RELATED_IMAGE_PLUGIN`, two variables of the manager's own Deployment (`operator/config/manager/manager.yaml`): `WATCH_NAMESPACE` is the operator's own namespace from the downward API, so the watched, cluster Studio and plugin namespaces are one value, and `RELATED_IMAGE_PLUGIN` is the plugin image pinned by digest, the same reference as the chart's default.
The plugin's server shares that namespace with the cluster Studio, and the chart refuses any other plugin namespace under the operator; the namespaced Role covers its ServiceAccount, Deployment, Service and NetworkPolicy, so only the two ConsolePlugin rules join the ClusterRole.
With either unset, a resource that enables the plugin fails to reconcile, naming it.
The ConsolePlugin renders, like the ConsoleLink, only for the resource in the operator's own namespace.
The CSV carries `console.openshift.io/plugins: '["libredb-studio"]'`, so the install form offers the plugin's toggle, which defaults to Disabled on a community catalog, and `make -C operator bundle` lists `RELATED_IMAGE_PLUGIN` in `spec.relatedImages`.
The plugin needs OpenShift 4.19 or later; the console link works without it.

The manager's rights are split in two.
The Role `manager-namespace-role` (`config/rbac/namespace_role.yaml`) holds everything a release renders in the operator's namespace, the Helm release Secrets and the `LibreDBStudio` kind included, and `make -C operator bundle` turns it into the CSV's `permissions`, which OLM grants in the install namespace only.
The ClusterRole `manager-role` (`config/rbac/role.yaml`) becomes the CSV's `clusterPermissions` and holds only what must reach other namespaces or cluster-scoped kinds: Roles and RoleBindings, `get` on Secrets and Services and read on the four kinds discovery lists (CloudNativePG and EDB `clusters`, Crunchy `postgresclusters` and `mongodbcommunity`), because Kubernetes lets the operator create the exporter's Roles only with verbs it holds itself, ConsoleLinks, ConsolePlugins in two rules, and `get` on Namespaces.
It holds no rule on `libredbstudios` and no `list` or `watch` on Secrets, so a controller whose watch is widened past its namespace cannot fill its cache and exits instead of reconciling.
The first `consoleplugins` rule holds `create`, `list` and `watch`, which a name cannot limit; the second holds `delete`, `get`, `patch` and `update` only for `resourceNames: [libredb-studio]`, the one name the chart renders, so the operator can rewrite or delete no other plugin.
Neither grants a ClusterRole, ClusterRoleBinding or access review, nor anything on `consoles`, and `tests/unit/operator-openshift-rbac.test.ts` pins both to reviewed lists.
The operator's service account still creates token and subject access reviews through the separate metrics auth role, which guards its metrics endpoint.
An operator 1.1.0 install, which runs for all namespaces, is not upgraded in place: the new CSV fails with `UnsupportedOperatorGroup` and 1.1.0 keeps running, so [OPENSHIFT.md](OPENSHIFT.md#moving-from-operator-110) gives the move.

The CSV declares the seven `features.operators.openshift.io` annotations OperatorHub reads, all `"false"` in this release: Studio's own image is still a tag (only the plugin's is in `relatedImages` by digest), no FIPS build, no cluster proxy for Studio's token exchange and API calls, no cluster TLS profile and no cloud token authentication.
`make -C operator bundle` stamps `com.redhat.openshift.versions: "v4.16"` into `bundle/metadata/annotations.yaml` after `generate bundle` rewrites it, so the bundle records OpenShift 4.16 as its floor; 4.14 and 4.15 are untested.
The annotation does not decide which catalogs list the bundle: in FBC mode the submission's `ci.yaml` `catalog_mapping` does, so the floor holds only once that mapping starts at v4.16.
The submission's `ci.yaml` maps v4.15 to v4.22 today (the rendered catalogs below); the intended mapping is v4.16 to v4.22 without the end-of-life v4.17 row, an owner pull request on community-operators-prod outside this repository.

OLM v1 installs a bundle whose only install mode is OwnNamespace only behind the `NewOLMOwnSingleNamespace` feature gate, which OpenShift 4.19 to 4.22 enable only in the TechPreviewNoUpgrade and DevPreviewNoUpgrade feature sets (4.18 does not define it), as a ClusterExtension with `spec.config.inline.watchNamespace` equal to its install namespace; that path is untested.

### An FBC release is two upstream PRs

A community-operators-prod release in FBC mode always takes two merges, and
only the first one is triggered by the bundle:

1. **Bundle PR** - `operators/libredb-studio-operator/<version>/` (a copy of
   `operator/bundle`) plus `ci.yaml`, `Makefile` and `catalog-templates/`.
   Merging it runs the release pipeline, which publishes
   `quay.io/community-operator-pipeline-prod/libredb-studio-operator:<version>`.
   The operator is released at this point but is in **no** catalog yet, so
   nothing is installable from the OpenShift console.
2. **Catalog PR** - the rendered
   `catalogs/v4.15..v4.22/libredb-studio-operator/catalog.yaml` files, one per
   OCP version in the `catalog_mapping`. Render them from a fork's checkout:

   ```bash
   cd operators/libredb-studio-operator
   make catalogs           # opm alpha render-template, driven by ci.yaml
   make validate-catalogs  # opm validate; must pass for every mapped version
   ```

   The renderer applies `--migrate-level bundle-object-to-csv-metadata` only
   for v4.17+, which is why the pre-4.17 catalogs keep the base64
   `olm.bundle.object` form and the newer ones do not.

`rh-operator-bundle-bot` opens that second PR by itself (updating both the
template and the rendered catalogs) **only when the bundle version directory
carries a `release-config.yaml`**; otherwise the release pipeline just prints
the manual instructions in its summary comment. 0.9.59 shipped without one, so
its catalog PR
([community-operators-prod#10581](https://github.com/redhat-openshift-ecosystem/community-operators-prod/pull/10581))
was rendered and opened by hand. Every submission since carries the file at
`operators/libredb-studio-operator/<version>/release-config.yaml`, written by
the `submit-catalogs` job rather than by hand:

```yaml
---
catalog_templates:
  - template_name: basic.yaml
    channels: [alpha]
    replaces: libredb-studio-operator.v<previous version in this catalog>
```

`replaces` and not `skipRange`. A skipRange contributes no edge to the FBC
graph, so the rendered channel keeps two heads and `opm validate` rejects the
catalog with `multiple channel heads found in graph` - measured on
community-operators-prod#11106, whose `add-bundle-to-fbc-dryrun` failed exactly
that way before the field was changed. The value is the same derived
predecessor the CSV's `spec.replaces` carries and is written at submission
time rather than stored in this repo; see
[The update graph](#the-update-graph).
Per the pipeline's own schema
([`release-config-schema.json`](https://github.com/redhat-openshift-ecosystem/operator-pipelines/blob/main/operatorcert/schemas/release-config-schema.json))
only `template_name` and `channels` are required; `replaces`, `skips` and
`skipRange` are all optional and all apply to `basic` templates only.
`version_promotion_strategy` in `ci.yaml` is a separate knob (promotion into
each *newly added* OpenShift version's catalog) and does not substitute for
`release-config.yaml`. The operatorhub.io submission
(k8s-operatorhub/community-operators) has no such second step: its
bundle-directory PR is the whole listing.

So on this catalog a merged version directory is not yet a node of the channel graph: that happens only when the bot's "Catalog update" PR adds it to `catalog-templates/basic.yaml`, and until then a submission that replaces it fails `add-bundle-to-fbc-dryrun` with `multiple channel heads found in graph` (measured on community-operators-prod#11290, submitted while 0.16.0's catalog update #11204 was still open).
The `submit-catalogs` job therefore reads that template and skips, naming the version, while the predecessor is a bundle but not yet a channel entry.

### Automated submission

Both submissions are opened by the `submit-catalogs` job in
[`.github/workflows/operator-release.yml`](../.github/workflows/operator-release.yml) (issue #656).
It runs with `needs: build-and-push`, because the catalog pipelines pull the controller image onto a real cluster and it has to exist and be public first.
The job is a matrix over the two catalogs with `fail-fast: false`: they have independent review queues and one failing must not cancel the other.

The submission is switched from `distribution/channels.yaml` like every other optional channel, via `update.ci_enabled` on `operatorhub-community`.
Every "nothing to do" branch exits 0 and names the condition, so a legitimately impossible submission never paints a release run red.
A skip that means a release did not reach a catalog is a `::warning::` rather than a `::notice::`, because one of them mutes every later release until somebody acts on it:

| Condition | Why it is not a failure |
|---|---|
| `update.ci_enabled` is not `true` | the channel is switched off in the inventory |
| `OPERATOR_CATALOG_TOKEN` absent | a fork has no token, and the workflow still has to run |
| the operator has no directory in that catalog | a first listing needs review and metadata this path does not carry |
| the catalog already carries this version | a rerun after a merge |
| an open submission for any other version | see below, this one is a hard stop |
| FBC only: the predecessor is a bundle directory but not yet an entry of the channel template | its catalog update has to merge first, or the new bundle replaces a node the graph does not have |
| the release is a prerelease | the catalogs take bare semver directories only |

Three conditions are hard failures rather than skips, because each is a misconfiguration on our side that would otherwise break the channel quietly:
the controller image is not anonymously pullable, the fork's `parent` is not the upstream, and a GitHub API read fails.

Two things it refuses rather than guesses.
A GitHub API read that fails stops the job instead of defaulting to "submit", because a decision made on an unread search is how a duplicate or a graph-breaking pull request gets opened.
And a fork whose `parent` is not the upstream stops the job: `gh repo sync --source` cannot be trusted for that check, since it calls `POST /merge-upstream` first and that endpoint takes neither a source nor a force parameter, so a fork pointing at the wrong parent would sync from the wrong repository and still exit 0.
The job asserts the parent, calls `merge-upstream` directly, then asserts the fork is `identical` or `behind`.

**Any unmerged submission for another version is a hard stop.**
The predecessor is derived from the catalog's `main`, so a submission that is open but unmerged is invisible to it.
Submitting past a pending version points the graph over it, and once both merge the pending bundle is dangling.
The skip names the blocking version and its pull request number, because a skip that does not say what to go and merge is a mute.
A version the catalog already carries is never treated as pending, whatever an open pull request does to its directory.
This is what lost VictoriaMetrics 0.48.2, and their record is the reason to take it seriously: `victoriametrics-bot` landed 45 of 50 submissions on operatorhub.io, and four of the five that did not land are versions the catalog has never carried.

Detection is **path-based, never title-based**.
The hub rewrites submission titles on open and on every push, inserting markers in a fixed order (`operator [O] [R] [N] [CI] [PK] <name> (<versions>)`) and listing more than one version for a multi-version pull request.
Our own #8794 was accepted and renamed to `operator [N] [CI] libredb-studio-operator (0.9.59)`.
So the job searches for open pull requests mentioning the operator and then reads each one's changed files, treating `operators/<operator>/<version>/...` as the submission and ignoring a `ci.yaml` edit or the bot's `catalogs/v4.x/...` follow-up.
`scripts/operator-catalog-submission.mjs` holds that logic as pure functions, tested in `tests/unit/operator-catalog-submission.test.ts`; the workflow step is a thin caller.

**Identity matters more than the fork does.**
Upstream's authorization check compares the account that OPENED the pull request against the operator's `ci.yaml` `reviewers` list on the base branch, and nothing reads the fork owner or the commit author: `opp-env.sh` does it case-insensitively for the hub's `authorized-changes` label, and `check_permissions.py` does the same for the prod `approved` label.
Our list is `cevheri` and `yusuf-gundogdu`, so the token must belong to one of them; a separate bot identity would have to be added upstream first, and every PR would wait for a human label until it was.
`OPERATOR_CATALOG_TOKEN` is therefore a **classic** PAT with `public_repo` on one of those accounts: a fine-grained token cannot be granted pull-request write on a repository we do not own, and `wingetcreate`'s secret carries the same constraint for the same reason.

Signing is DCO, not GPG.
`create-pull-request` writes the `Signed-off-by` trailer from its **committer** input, whose default is `github-actions[bot]`, so `committer` and `author` are both set to the same real identity; `sign-commits` stays off, because it recreates commits through the API and discards those identities, leaving a trailer that no longer matches the author.

The forks are `libredb/community-operators` and `libredb/community-operators-prod`.
They were **transferred** from the `cevheri` account rather than re-forked, which is the only way that keeps `parent` pointing at the upstream: an org fork created from a personal fork records the personal fork as its parent, a parent cannot be changed afterwards, and the only escape ("leave fork network") is permanent and destroys the pull requests.
The job asserts that parent on every run for the same reason.

What stays manual: the first listing in each catalog, the merge itself (the hub automerges once its checks pass, prod merges on its own pipeline), and the operatorhub.io index publication, which lags a merge by hours.

### The update graph

Both catalogs need to know where a new bundle sits relative to the last one, or the older bundle becomes a *dangling* bundle and the catalog build fails.
The graph is expressed in two fields, and only one of them is knowable from this repo.

**`olm.skipRange`, owned by the repo.**
`make -C operator bundle` stamps `>=0.0.0 <$(VERSION)` into the CSV annotations, next to the `containerImage` stamp, and greps it back.
"Supersede everything below me" is derivable from `package.json` and stays true however many releases go unsubmitted.
The upper bound is exclusive on purpose; `<=` would put the bundle inside its own skip range.
Note the upstream failure mode this stamp-and-verify guards against: an unparseable range is *ignored with a log warning* by `_resolve_skip_range` rather than rejected, so a typo would degrade to no range at all and only surface later as a dangling bundle.
The range is parsed by `semantic_version.NpmSpec`.

**`spec.replaces`, injected at submission time and deliberately absent here.**
Its only correct value is the version immediately preceding this one *in the catalog being submitted to*.
That is external state: it lags our releases by however many submissions are unmerged, and the two catalogs disagree with each other.
Nothing in this repo can derive it, so nothing in this repo declares it.
The submission path derives it from the catalog itself and patches it into the bundle copy.

The consequence looks like an omission and is not: **the committed bundle on its own does not pass `opm index add --mode replaces`.**
Measured, with a local registry and two bundle images:

| `--mode` | bundle | exit |
|---|---|---|
| `replaces` | committed bundle, skipRange only | 1, `add prunes bundle libredb-studio-operator.v0.9.59` |
| `replaces` | with `spec.replaces` injected | 0 |
| `semver` | committed bundle, skipRange only | 0 |

`tests/unit/operator-bundle-update-graph.test.ts` asserts that absence rather than merely documenting it, because the obvious "fix" is to add a declared value back, and a declared value is correct only by coincidence and stale by default.

Two facts about the gates, both learned the hard way on the first 0.14.1 submission:

- **The binding gate is the deploy job, not the static check.**
  The k8s-operatorhub deploy jobs (`kiwi`, `lemon`, `orange`) build a test catalog with `opm index add --mode replaces`, and the mode is read straight from the submission's `ci.yaml`: `Setting index add mode from 'updateGraph' value to 'replaces'` in the job log.
  That command reads `spec.replaces` and `spec.skips` and never `olm.skipRange`.
- **A green `check_dangling_bundles` proves nothing about that.**
  The static check in [operatorcert](https://github.com/redhat-openshift-ecosystem/operator-pipelines/blob/main/operatorcert/static_tests/community/bundle.py) seeds its graph from `_resolve_skip_range` before it looks at the pointers, so it passes on a skipRange alone; it is also decorated `@skip_fbc`, so it never runs for community-operators-prod.
  A submission that passes it can still fail to build.

**Do not switch `updateGraph` to `semver-mode` to avoid the pointer.**
It works, and it would remove the pointer entirely, since the graph becomes the sorted bundle list.
But upstream marks the switch as one-way and forbids `spec.replaces` under it, which would permanently cost us the ability to publish a leaf or out-of-order bundle.
Note also that the prose docs call `semver-mode` the default while the implementation defaults to `replaces-mode` (`config.get("updateGraph", "replaces-mode")`), so the mode stays written out explicitly in each submission's `ci.yaml`.

## npx

Requires Node.js 24+ on Linux, macOS (x64 / arm64), or Windows (x64); **Node 24 LTS is the
reference runtime** - it is what the release payload is built on. The launcher checks the runtime up
front and spells out what another Node cannot do (`scripts/engine-smoke.sh` tests every supported
tier in CI):

| Node | Support |
|---|---|
| 24 LTS (recommended) | Everything works |
| 25, 26+ | Everything works. The payload is built on Node 24, but every native module it carries, Studio's storage addon better-sqlite3 and the addons the bundled provider packages declare, is a Node-API module, so one binary is valid across Node majors - `STORAGE_PROVIDER=sqlite` included. The `node26` leg of `scripts/engine-smoke.sh` asserts exactly this by running a Node-24-built payload on Node 26. |
| < 24 | Below the `engines.node` floor. See the note below - these users are not refused, they are pinned. |

> **Below the floor, npm pins rather than refuses.** `engines.node` does not produce an error for a
> bare spec: npm's version picker silently resolves the newest *engine-compatible* release instead,
> so a Node 20/22 user running `npx @libredb/studio` lands on the last release that still allowed
> their runtime - with no notice that a newer Studio exists. That pin is only acceptable while it
> lands on a runnable release, which the `pinned` legs of `npx-engine-smoke.yml` assert against the
> live registry (issue #130 was this mechanism dropping users onto an ancient, bin-less version).
> To make the pin visible, the release runbook `npm deprecate`s the last pre-floor version with a
> pointer to the Node 24 requirement - a deprecation notice is the one message npm *does* print on
> install. A user who pins the new version explicitly (`npx @libredb/studio@<version>`) gets the
> launcher's own preflight refusal naming the required runtime.

The npm package ships no server build: the launcher downloads the matching standalone archive (tar.gz; the flat zip
on Windows) from the GitHub release, verifies it against the `SHA256SUMS` release asset, caches
it under `~/.libredb-studio/<version>/`, and starts `node server.js`:

```bash
npx @libredb/studio                # first run downloads + verifies, then starts
npx @libredb/studio --port 8080    # or set PORT
npx @libredb/studio --help
```

A release is published under the npm dist-tag `latest`, which a bare `npx @libredb/studio` resolves.
A release candidate (`x.y.z-rc.N`) is published under `next` only, so it runs only when asked for: `npx @libredb/studio@next`, or its exact version.
After a release, the `tag-next` job of `npm-publish.yml` points `next` at it too, so `@next` is never older than `latest`.

`--archive` starts from a local tarball and **skips checksum verification** unless you pin a
digest with `--archive-sha256 <hex>` - only use archives you built yourself or obtained from a
trusted source. Downloads retry transient failures with
backoff and abort when the connection stalls. The cache in `~/.libredb-studio/<version>/` lives
in your home directory's trust domain; `--verify-cache` re-checks the cached tarball against the
cached `SHA256SUMS` and re-extracts the payload. Re-extraction (`--verify-cache` and every
`--archive` run) replaces the whole payload and keeps nothing of it.

The server's data (the generated `auth-bootstrap.json` credentials, the SQLite storage database and the built-in sample databases) live in the per-user data directory `~/.libredb-studio/data` (on Windows `%USERPROFILE%\.libredb-studio\data`), outside every version's cache.
The launcher sets `STORAGE_SQLITE_PATH` to `libredb-storage.db` in that directory when you set none or an empty one, and a value you set names the storage file, and so the data directory, instead.
So a re-verify, a rebuilt archive and a newer version all start on the same data, and a previously printed admin password stays valid.
Data written by an npx run of 1.3.0 or earlier stays inside that version's cache, under `~/.libredb-studio/<version>/`, and is not moved.

- Later runs start straight from the cache (per-version directory; for a version after 1.3.0 it
  holds no data, so deleting it to force a re-download is safe).
- All environment variables are forwarded to the server (`PORT`, `HOSTNAME`, `JWT_SECRET`,
  `ADMIN_PASSWORD`, `AUTH_BOOTSTRAP`, `STORAGE_PROVIDER`, `STORAGE_SQLITE_PATH`, `LLM_*`, ...).
  Two have a launcher default when unset or empty: `STORAGE_SQLITE_PATH` (above) and `WORKFLOW_LOCAL_DATA_DIR`, `~/.libredb-studio/workflow-data`.
  Missing auth secrets are handled by the zero-config first run, which prints the admin
  password to the terminal.
- The launcher sets `LIBREDB_LAUNCH_DIRECTORY` to the directory it was run from, over any value
  you set, since the server runs from the cache.
  The server resolves a relative value of a variable a provider package's manifest declares as a
  path against it, so the value means what it meant where you typed it.
  The other channels set none, and such a value is handed to the package as set.
- `--archive <path>` (env: `LIBREDB_STUDIO_ARCHIVE`) starts from a local standalone tarball
  instead of downloading - useful for testing a tarball built with
  `scripts/build-standalone-payload.sh` (checksum verification is skipped and the archive is
  re-extracted on every run).
- On Windows the launcher downloads the win32 zip and extracts it with the built-in
  `System32\tar.exe` (bsdtar); see [Windows](#windows-winget--chocolatey--scoop--portable-zip)
  ([issue #114](https://github.com/libredb/libredb-studio/issues/114)).
- Versions released before the standalone tarballs existed have no artifacts; the launcher
  detects this (HTTP 404) and suggests `npx @libredb/studio@latest`.
- The npm package is published with **npm provenance** (`npm publish --provenance` in
  `npm-publish.yml`, from 0.9.63). npmjs stores a Sigstore attestation naming the repo, workflow
  and commit that built the tarball, so `npm audit signatures` verifies the package against a
  trust root outside the release:

  ```bash
  npm i @libredb/studio && npm audit signatures   # "verified registry signatures / attestations"
  ```

  This covers the package you install from npm. The standalone archive the launcher downloads
  from the GitHub release carries its own SLSA attestation, and from 0.9.63 the launcher checks
  it - see below.

### Locking a providers directory

A providers directory (`LIBREDB_PROVIDERS_DIR`, [`.env.example`](../.env.example)) is read only through its lock, `providers.lock.json`, which Studio's lock command writes ([PROVIDER_HOST.md](PROVIDER_HOST.md#the-lock)):

```bash
npx @libredb/studio providers lock --dir /absolute/path/of/the/directory
```

The launcher runs the command before and without any download: it reads no cache, starts no server and writes nothing outside the directory.
The command ships in the npm package and in the three images (see [Docker](#docker)); Homebrew, the Linux packages, Snap, Windows and the desktop app do not serve it yet.
The `libredb-studio` command of Homebrew, the Linux packages and Windows refuses a first argument `providers` by one sentence naming npx and the images, and exits 2 without starting a server.
The directory must be absolute, and holds each package as `<name>/<version>/` or `@<scope>/<name>/<version>/`.
The command writes the lock through a temporary file in the directory and a rename, prints `Wrote <directory>/providers.lock.json` and one line per package with its name, version and digest, and exits 0.
The same directory always gives the same bytes.
With `--grants <absolute file>`, a JSON list of grant rows each keyed by a package's name, version and digest and an engine, the command writes each row's grants into its package's entry ([PROVIDER_HOST.md](PROVIDER_HOST.md#claims-and-grants)), and refuses by name a row for a package the directory does not hold, for another version or digest of one, or for an engine it does not serve.
A lock written without `--grants` carries no grant, and Studio names at boot each claim an operator's grant loosens.

It writes nothing and exits 1 when it refuses the directory, printing every refusal on stderr, each naming its entry, then `providers:lock wrote nothing`:

- a `--dir` that does not exist or is not a directory;
- an entry of the directory that is neither a package nor the lock, and a scope directory holding no package;
- an entry of a package directory that is not a version directory (a `.DS_Store` among them), a package directory with no version, and two versions of one package;
- more than 256 packages, the most a lock holds;
- every refusal of a package's files (a link, a special file, a name outside the portable set, the size limits, a package.json or manifest it cannot read, more engine ids than an entry holds, a package.json naming another package, an entry that is not a file of the package);
- a module file its parser cannot read or that is not UTF-8, an import outside the lock's forms, more than 4,096 imports in a package, and a lock over 1 MiB;
- a module that loads at run time what the lock cannot record: one that names `createRequire`, reads `require` other than to call it with a string, calls `require()` or `import()` with anything but a string, or calls a member named `require`, each named by its module, line and form;
- a directory this user cannot write (`EACCES`, `EPERM` or `EROFS` when the command creates its temporary file or renames it), named by one sentence that says to run the command as a user who may write it;
- a temporary file `.providers.lock.json.<pid>.tmp` of another lock run, named as an entry of the directory when an earlier run that did not finish left it, or by one sentence when it appears while the command runs (`EEXIST`); the command never removes it, so remove it once no lock run is writing the directory.

Any other argument, a relative `--dir` included, prints the usage and exits 2.
Remove or fix what a refusal names, and run the command again.
In a checkout of Studio, `bun run providers:lock -- --dir <absolute directory>` runs the same command under Bun and writes the same bytes.

### Bundled providers directory

Studio's bundled providers directory holds the provider packages a distribution ships, beside their lock, in the layout of an operator's providers directory.
Each payload `scripts/build-standalone-payload.sh` builds holds it as `providers/`, beside `server.js`.
Which packages it holds is the list [`distribution/bundled/package.json`](../distribution/bundled/package.json), whose `dependencies` name each published provider package by its npm name at an exact version, and the bundled lock holds one entry for each package it names.
The list's lockfile, [`distribution/bundled/bun.lock`](../distribution/bundled/bun.lock), is written by `bun install` in that directory and never by hand.
A new version reaches the list as a bump of its pin ([TOOLCHAIN.md](TOOLCHAIN.md#the-provider-sdk-and-the-bundled-set)).
[`distribution/bundled-providers.json`](../distribution/bundled-providers.json) holds the variants alone, each naming by npm name the packages one image ships without their native files.
`scripts/bundled-providers.ts --out <absolute directory>` runs `bun install --frozen-lockfile --ignore-scripts` of that lockfile in a temporary directory of its own, for the native targets its command line states, and refuses by name an installed tree that holds a listed package at another version, an unlisted provider package or any package no listed manifest declares as a native package.
It copies each listed package and the native files its manifest declares into an empty directory outside the repository or inside its `node_modules/.cache/`, writes its lock with the lock command, so the bundled lock is written as an operator's is, and admits the directory with the server's own boot admission.
Bun checks each tarball's integrity against the lockfile when it downloads it, not when it links one from its cache, so the integrity holds where the install starts from an empty cache, as in every image build and CI runner, and a developer's machine trusts its own cache.
CI's `Engine Smoke - Build Payload` job runs `scripts/bundled-provenance.ts`, which installs the list for every target and refuses by name any package whose registry signature `npm audit signatures` does not verify and any provider package whose SLSA provenance does not name the release workflow of `libredb/libredb-studio-plugins`.
The bundled lock carries no grant: a bundled package's grants are each engine's `grants` member in its own manifest, reviewed with the manifest's change, and Studio refuses a bundled lock whose entry holds one.
The server reads the directory from `LIBREDB_BUNDLED_PROVIDERS_DIR`, which is Studio's own, set by a launcher, and not an operator setting.
Every launcher sets it to its payload's `providers/` as an absolute path: `bin/studio.js` for npx, `/usr/bin/libredb-studio` of the .deb, .rpm and AUR packages, the Homebrew wrapper, the snap's launcher, `libredb-studio.exe` of the Windows zip that winget, Chocolatey and Scoop install, and the desktop shell that the AppImage, the GUI Debian package and FlatPark run.
Each of them refuses a `LIBREDB_BUNDLED_PROVIDERS_DIR` set in the environment it starts in, the empty value included, by one sentence naming it, before a server starts: with exit code 1, and in the desktop shell's failure report.
The three images install and lock the listed packages in a build stage that has Bun, copy them to `/app/providers` and set `ENV LIBREDB_BUNDLED_PROVIDERS_DIR=/app/providers`, which the Helm chart and the OpenShift operator inherit.
A value given at run time, such as `docker run -e`, replaces the image's, so do not set it.
In a checkout, `scripts/next-with-seed-assets.mjs` stages it once per digest of its inputs, the list, its lockfile, the variants file, the platform and the step's own source, in `node_modules/.cache/libredb-studio/bundled-providers/<digest>/`, and a later `bun dev` or `bun start` with the same inputs reuses it without running the step.
Writing a new digest's directory removes the older ones of that checkout, so a server of the same checkout still running on an older one loses its directory.
The payload builder's `--smoke` boot sets it too.
The VS Code extension's VSIX holds it as `dist/providers/`, which the extension's build writes with the same step (`vscode-extension/scripts/bundled-providers.mjs`), so the extension's build needs Bun on PATH.
The extension host is that channel's launcher: it forks its backend with `LIBREDB_BUNDLED_PROVIDERS_DIR` set to that directory and refuses a value set in VS Code's own environment, in any letter case, as a failed start.
The backend admits the bundled directory alone before it answers any request, and reads no operator directory.
A `server.js` that no launcher starts, such as the standalone tarball extracted and run by hand, stops at boot with exit 1 while neither providers directory is set, so whoever starts it sets the variable, for example from the extracted directory: `LIBREDB_BUNDLED_PROVIDERS_DIR="$PWD/providers" node server.js`.
In a checkout, a `LIBREDB_BUNDLED_PROVIDERS_DIR` set in the shell or in a `.env` file Next.js loads stops `bun dev` and `bun start` with exit 1, naming where it is set, and `bun dev` and `bun start` need Bun on PATH to write the directory.
At boot the bundled directory's packages are admitted before the operator's (`LIBREDB_PROVIDERS_DIR`), each directory's in package-name order, under the same admission and catalog rules.
A package of the operator's directory that serves an engine a bundled package serves, or that has a bundled package's name, is refused as `PROVIDER_ID_COLLISION`, naming the bundled package, so an operator cannot replace a shipped engine or package.
A bundled directory that is set but missing, or whose lock cannot be read, stops the boot with exit 1 and a line naming the bundled lock.
A bundled package's built-in sample, which its manifest's `sample` member declares, is a file of its artifact that the package's own build writes, with its attribution beside it, so it travels in every channel that carries the directory: the payload's `providers/`, the images' `/app/providers`, the published library's `dist/providers` and the VSIX's `dist/providers`, none of which names it.
The lock's digest covers it as it covers every file of the artifact.
Only a server seeds it, after boot admitted its package ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#a-sample-a-provider-package-declares)); the published library and the VS Code extension seed no sample.

### Provider installer

In provider install store mode the server installs the stored provider set at boot by running Studio's installer module as a child ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-from-the-admin-screen)), and `LIBREDB_PROVIDER_INSTALLER` names that module.
It is Studio's own, set by a launcher, and not an operator setting.
The three images set `ENV LIBREDB_PROVIDER_INSTALLER=/usr/local/lib/libredb-studio/providers-install.mjs`, the module they already carry for `libredb-studio providers install`.
`bin/studio.js` sets it to its package's `dist/providers-install.mjs`, and `scripts/next-with-seed-assets.mjs` to the checkout's `dist/providers-install.mjs`, which `node scripts/build-install-module.mjs` writes.
The installer runs `providers-admit.mjs` beside it as its child admission, which `node scripts/build-admit-module.mjs` writes; every image and the npm package carry both, and store mode refuses to start with an installer that has no admission module beside it.
Each of the two refuses a value set in the environment it starts in, and the checkout's launcher one set in a `.env` file Next.js loads, by one sentence naming it, with exit code 1.
The payloads of the desktop, Windows and Linux packages carry no installer and their launchers set nothing, so store mode does not start there.
The module runs as a program, `node providers-install.mjs install <arguments>` or `catalog <arguments>`, as well as being imported by the image's `libredb-studio` wrapper and `bin/studio.js`.

### Launcher provenance check

After the checksum passes, the launcher runs `gh attestation verify` on the archive, pinned to the
workflow that signs releases (`--signer-workflow …/release-artifacts.yml`, so an attestation from
any other workflow or a branch build fails the policy). It runs where checksum verification runs:
on a fresh download and on `--verify-cache`, never on a plain cache hit, and never for `--archive`
(a local build was never claimed to come from a release).

The policy is tri-state, and the distinction is deliberate:

| Outcome | Launcher |
|---|---|
| Verified | prints `Provenance verified …` and starts |
| Cannot verify - no `gh`, not authenticated (`gh auth login`), no network, API rate limit, or a release older than 0.9.63 | prints a warning naming the reason and starts on checksum alone |
| Rejected - the attestation fails the signer policy, or a release from 0.9.63 on has **no** attestation for the archive's digest | refuses to start (exit 1) |

The last row is the case the whole feature exists for. An attacker who can replace a release asset
can replace its `SHA256SUMS` line too, so the checksum still matches - but they cannot forge an
attestation. For a release that must have one, "GitHub holds no attestation for this digest" is the
tampering signal itself, not missing information.

`gh` stays optional: the package's contract is zero runtime dependencies, so everything that merely
*prevents* verification warns and continues. To start anyway after a rejection (accepting the risk,
e.g. during a GitHub attestation outage): `LIBREDB_STUDIO_SKIP_PROVENANCE=1`.

Verify by hand at any time:

```bash
gh attestation verify ~/.libredb-studio/<version>/libredb-studio-standalone-<version>-<os>-<arch>.tar.gz \
  --repo libredb/libredb-studio \
  --signer-workflow libredb/libredb-studio/.github/workflows/release-artifacts.yml
```

## Homebrew

The formula tracks the latest release (it is rendered and pushed to
[`libredb/homebrew-tap`](https://github.com/libredb/homebrew-tap) by release CI):

```bash
# One-time: Homebrew's untrusted-tap policy requires trusting third-party
# taps. The formula needs Homebrew 6.0.13 or later, which also has
# `brew trust`: if `brew --version` is older, run `brew update` first.
brew trust libredb/tap

brew install libredb/tap/libredb-studio

# Foreground (first run prints the generated admin password to the terminal)
libredb-studio

# Or as a background service
brew services start libredb-studio
```

- The formula depends on Homebrew's `node@24` - the reference runtime the payload is built and
  smoke-tested on - and installs the standalone payload into the keg's `libexec`;
  `libredb-studio` on your PATH runs it. The pin used to be a hard requirement, because the
  bundled better-sqlite3 binding was compiled per Node ABI and a newer major could not load it.
  Since better-sqlite3 13 that is no longer true (N-API prebuilds, see the [npx](#npx) support
  table), so the pin is now conservatism rather than necessity: it keeps Homebrew users on the
  major CI actually exercises instead of whichever one the floating `node` formula points at.
- `brew services start libredb-studio` runs the server on port 3000 with server-side SQLite
  storage (it sets `STORAGE_PROVIDER=sqlite`) under `$(brew --prefix)/var/libredb-studio/` -
  the data dir where generated credentials are persisted. The service does not capture stdout,
  so read the generated password from `$(brew --prefix)/var/libredb-studio/auth-bootstrap.json`.
  On Linux, `brew services` registers a per-user systemd unit (`~/.config/systemd/user`): it
  starts at login - not at boot - and stops when your last session ends unless lingering is
  enabled (`loginctl enable-linger $USER`).
- Running `libredb-studio` directly also defaults `STORAGE_SQLITE_PATH` to
  `$(brew --prefix)/var/libredb-studio/libredb-storage.db` - the same location `brew services`
  uses - unless you set it explicitly. This keeps the zero-config `auth-bootstrap.json` (and any
  `STORAGE_PROVIDER=sqlite` data) outside the versioned keg so it survives `brew upgrade`, and
  lets both run modes share one data dir.

### Configuration

All configuration is environment-driven. The formula does not ship an env file (unlike
`.deb`/`.rpm`).

**Foreground** (`libredb-studio`): export variables in your shell, or prefix the command.
Explicit values override [zero-config first run](#zero-config-first-run). Bind with
`LIBREDB_BIND` (the wrapper maps it to `HOSTNAME` - see [Network exposure](#network-exposure-bind-address)):

```bash
# AI, auth, OIDC, or Postgres storage - same variables as .env.example
export LLM_PROVIDER=openai LLM_API_KEY=sk-... LLM_MODEL=gpt-4o
# export NEXT_PUBLIC_AUTH_PROVIDER=oidc OIDC_ISSUER=... OIDC_CLIENT_ID=... OIDC_CLIENT_SECRET=...
# export STORAGE_PROVIDER=postgres STORAGE_POSTGRES_URL=postgresql://user:pass@127.0.0.1:5432/libredb
# LIBREDB_BIND=0.0.0.0 libredb-studio   # expose beyond loopback
libredb-studio
```

**`brew services`:** the service block only sets `STORAGE_PROVIDER=sqlite`,
`STORAGE_SQLITE_PATH`, and `HOSTNAME=127.0.0.1`. Homebrew has no supported way to inject
extra env into that plist (upgrades regenerate it). For LLM, OIDC, Postgres storage, strict
auth, or a non-loopback bind, run the binary in the foreground with the env above (or put a
reverse proxy in front of the loopback service).

Full variable reference: [`.env.example`](../.env.example). OIDC: [`docs/OIDC.md`](OIDC.md).
Storage: [`docs/STORAGE.md`](STORAGE.md).

## Linux packages (.deb / .rpm)

Native packages for Debian/Ubuntu and RHEL/Fedora (amd64/x86_64 and arm64/aarch64) are attached
to every GitHub release. They bundle the standalone server together
with a private, checksum-verified Node.js runtime under `/usr/lib/libredb-studio` - nothing else
to install - and register a hardened systemd service:

```bash
VERSION=<version>   # e.g. 0.9.42 - release tags have no v prefix

# Debian / Ubuntu
curl -fsSLO "https://github.com/libredb/libredb-studio/releases/download/${VERSION}/libredb-studio_${VERSION}_amd64.deb"
curl -fsSLO "https://github.com/libredb/libredb-studio/releases/download/${VERSION}/libredb-studio_${VERSION}_amd64.deb.sha256"
sha256sum -c "libredb-studio_${VERSION}_amd64.deb.sha256"
sudo dpkg -i "libredb-studio_${VERSION}_amd64.deb"

# RHEL / Fedora / Rocky
curl -fsSLO "https://github.com/libredb/libredb-studio/releases/download/${VERSION}/libredb-studio-${VERSION}.x86_64.rpm"
curl -fsSLO "https://github.com/libredb/libredb-studio/releases/download/${VERSION}/libredb-studio-${VERSION}.x86_64.rpm.sha256"
sha256sum -c "libredb-studio-${VERSION}.x86_64.rpm.sha256"
sudo rpm -i "libredb-studio-${VERSION}.x86_64.rpm"
```

Operate it with systemd:

```bash
sudo systemctl enable --now libredb-studio   # start now and on boot
journalctl -u libredb-studio                 # first run prints the generated admin password here
sudo systemctl restart libredb-studio        # apply configuration changes
```

- **Configuration** lives in `/etc/libredb-studio/env` (`KEY=value` lines, loaded by the unit
  via `EnvironmentFile`). The installed file is a commented template covering `PORT`,
  `HOSTNAME`, `AUTH_BOOTSTRAP`, `JWT_SECRET`, `ADMIN_*` / `USER_*`, and `LLM_*`. It is mode
  0600 (read by systemd as root before privileges drop, so secrets stay away from other users)
  and marked as a config file - package upgrades never overwrite your edits.
- **State** (server-side SQLite storage and generated credentials) lives in
  `/var/lib/libredb-studio`, owned by the service's `DynamicUser` account.
- The unit runs with systemd hardening (`ProtectSystem=strict`, `NoNewPrivileges`, empty
  capability set, ...) and only writes its state directory.
- The `libredb-studio` command (`/usr/bin/libredb-studio`) can also be run directly without
  systemd; configuration then comes from your shell environment, and state defaults to
  `${XDG_STATE_HOME:-~/.local/state}/libredb-studio/` when `STORAGE_SQLITE_PATH` is unset (the
  payload directory under `/usr/lib` is read-only).
- Removal (`apt remove` / `rpm -e`) stops and disables the service; upgrades restart it if it
  is running (standard systemd maintainer scripts, `packaging/linux/scripts/`).

## Arch Linux (AUR)

`libredb-studio-bin` repackages the prebuilt standalone tarball for Arch Linux and its derivatives
(x86_64 and aarch64). It installs the same launcher, systemd unit and `/etc/libredb-studio/env`
template as the `.deb` and `.rpm`, so the operating notes in the section above (configuration,
state directory, `journalctl`) apply unchanged:

```bash
paru -S libredb-studio-bin        # or yay, or a manual makepkg from the AUR clone
sudo systemctl enable --now libredb-studio
journalctl -u libredb-studio      # first run prints the generated admin password here
```

- **Node.js comes from the distribution**, not from the package: it depends on
  `nodejs-lts-krypton` (24.x, which provides `/usr/bin/node`) and links the launcher's
  `node/bin/node` to it. Arch's plain `nodejs` is on 26.x; the 24.x line is the same pin the
  Homebrew formula uses (`node@24`). The two cannot be installed together.
- **Status.** The package is staged in [`packaging/aur/`](../packaging/aur) and the channel is
  `pending` in `distribution/channels.yaml` until the first push to the AUR ([#971](https://github.com/libredb/libredb-studio/issues/971)).
  The AUR account is the project's, registered with `channels@libredb.org`, and the first push is
  made by hand from it.
- **Updates are automatic once the channel is live.** The `aur` job in `release-artifacts.yml`
  renders the `PKGBUILD` for each stable tag, builds and lints it in an Arch container, and pushes
  it over SSH with the `AUR_SSH_PRIVATE_KEY` secret. The release switchboard reports the channel
  as enabled only while it is `live`, so flipping the status is the switch. Details and the manual
  first push: [`packaging/aur/README.md`](../packaging/aur/README.md#releases).
- **What was verified**, and what was not, is listed in that README.

## Snap

Published on the [Snap Store](https://snapcraft.io/libredb-studio) for amd64 and arm64 (live
since 0.9.52; release CI publishes every release to the `stable` channel):

```bash
sudo snap install libredb-studio
sudo snap logs libredb-studio   # first run prints the generated admin password here
```

- Installing the snap starts a background daemon serving on port 3000.
- State (SQLite storage, generated credentials) lives in `$SNAP_DATA`
  (`/var/snap/libredb-studio/current`).
- The snap is **strictly confined** with only the `network` / `network-bind` interfaces: TCP
  database connections are the supported path; unix-socket connections to databases on the
  host are not supported.
- The `.snap` file is also attached to each GitHub release for offline installs
  (`sudo snap install --dangerous libredb-studio_<version>_amd64.snap`).
- A release is published to the Snap Store's `stable` and `candidate` channels, a release candidate to `candidate` only.
  `sudo snap install libredb-studio --candidate` installs the candidate, and that install moves on to the release once it ships.

### Configuration

Unlike the `.deb`/`.rpm` packages (which ship `/etc/libredb-studio/env`), the snap has no
dedicated config file. Override environment variables with a systemd drop-in on the unit snapd
generates:

```bash
sudo systemctl edit snap.libredb-studio.libredb-studio.service
```

Add `[Service]` `Environment=` lines, then restart:

```bash
sudo systemctl restart snap.libredb-studio.libredb-studio.service
```

The drop-in is written to
`/etc/systemd/system/snap.libredb-studio.libredb-studio.service.d/override.conf`
(root-owned). Explicit values override the defaults in
[`snap/local/launch.sh`](../snap/local/launch.sh) and take precedence over
[zero-config first run](#zero-config-first-run) generation. The snap manifest deliberately sets
no environment: snap-exec applies a manifest `environment:` over the unit's, so a key set there
would silently ignore the drop-in (#807). Note that `systemctl edit`
creates the drop-in world-readable (mode 0644, like any systemd override), so after adding
secrets tighten it - systemd reads drop-ins as root, so this does not affect the service:

```bash
sudo chmod 600 /etc/systemd/system/snap.libredb-studio.libredb-studio.service.d/override.conf
```

Example drop-in (uncomment and fill what you need):

```ini
[Service]
# Bind (default is loopback - see Network exposure above)
#Environment=HOSTNAME=0.0.0.0

# Auth (optional; omit to keep zero-config bootstrap)
# JWT_SECRET must be 32+ chars: generate one with `openssl rand -base64 32` and
# paste the output. systemd does not expand a command here, and Environment= is
# split on whitespace, so a `$(...)` value is refused as an invalid environment
# block - the service then fails to start at all.
#Environment=AUTH_BOOTSTRAP=off
#Environment=JWT_SECRET=
#Environment=ADMIN_EMAIL=admin@libredb.org
#Environment=ADMIN_PASSWORD=

# AI query assistance
#Environment=LLM_PROVIDER=gemini
#Environment=LLM_API_KEY=
#Environment=LLM_MODEL=gemini-2.5-flash
#Environment=LLM_API_URL=http://127.0.0.1:11434/v1

# OIDC (login page reads NEXT_PUBLIC_AUTH_PROVIDER at runtime)
#Environment=NEXT_PUBLIC_AUTH_PROVIDER=oidc
#Environment=OIDC_ISSUER=https://example.auth0.com
#Environment=OIDC_CLIENT_ID=
#Environment=OIDC_CLIENT_SECRET=

# Persisted storage (default: sqlite under $SNAP_DATA - leave unset to keep it)
#Environment=STORAGE_PROVIDER=postgres
#Environment=STORAGE_POSTGRES_URL=postgresql://user:pass@127.0.0.1:5432/libredb?sslmode=disable
```

**Storage:** by default the snap sets `STORAGE_PROVIDER=sqlite` and
`STORAGE_SQLITE_PATH=$SNAP_DATA/libredb-storage.db` - no further config is required. To switch
to server-side Postgres, uncomment the `STORAGE_PROVIDER` / `STORAGE_POSTGRES_URL` lines above
(TCP only; unix-socket Postgres on the host is not reachable under strict confinement).

Full variable reference: [`.env.example`](../.env.example). OIDC setup details:
[`docs/OIDC.md`](OIDC.md). Storage providers: [`docs/STORAGE.md`](STORAGE.md).

## Windows (winget / Chocolatey / Scoop / portable zip)

The win32-x64 standalone zip is built and attached to every
[GitHub release](https://github.com/libredb/libredb-studio/releases) since 0.9.59.
**winget is live**: the first listing
([microsoft/winget-pkgs#402985](https://github.com/microsoft/winget-pkgs/pull/402985)) merged on
2026-07-31, so `winget install LibreDB.Studio` resolves from the community repository and every
release now submits its update PR automatically. **Chocolatey is live as well**: the first push
(0.9.59) was approved by a community moderator on 2026-08-24, so `choco install libredb-studio`
resolves from the community repository and every release packs and pushes automatically (track
[issue #114](https://github.com/libredb/libredb-studio/issues/114)).

**Scoop is live too**: the Extras bucket listing
([ScoopInstaller/Extras#18786](https://github.com/ScoopInstaller/Extras/pull/18786)) merged on
2026-09-25.
This repository's release CI does nothing for it.
The bucket's Excavator workflow checks our release feed every four hours and rewrites the
manifest's version, URL and hash itself.
It finds releases through the manifest's `checkver` regex, `releases/tag/([\d.]+)"`, and the hash
through the release's `SHA256SUMS`.
Renaming the release tag shape, the zip, or `SHA256SUMS` therefore stops Scoop updates without any
failure in this repository.

> **Chocolatey was switched off in the inventory until its moderation cleared**
> (`update.ci_enabled` in [`distribution/channels.yaml`](../distribution/channels.yaml) - see
> [Turning a channel's automation off](#turning-a-channels-automation-off)). Chocolatey is the
> reason the switch exists: `push.chocolatey.org` answers `403 Forbidden` for *every* version
> while an account's first submission is unapproved, which failed the 0.9.60 and 0.9.61 release
> runs even though both releases published correctly. The 2026-08-24 approval set
> `ci_enabled: true` and `status: live` in a single edit - exactly what winget got once its
> listing merged. The community feed has moved with every release since and serves 0.13.6 today,
> behind the current release, which is moderation lag; do not re-dispatch `release-artifacts` for an already-published version to
> backfill the feed, because its asset steps would fight the immutable release - push a back
> version by hand (the same choco container the job uses for Chocolatey; the [manual manifest
> recipe](#windows-first-listing-checklist) for winget).

```powershell
# winget
winget install LibreDB.Studio

# Chocolatey
choco install libredb-studio

# Scoop (Extras bucket)
scoop bucket add extras
scoop install extras/libredb-studio

# Then, from any terminal - first run prints the generated admin credentials
libredb-studio
```

winget and Chocolatey take releases only: the release workflow skips both jobs for a release candidate, since winget has no prerelease channel and every Chocolatey version waits in the moderation queue.

> **Organizations:** from **2027-01-01** Chocolatey's Terms of Service restrict *using* the
> community repository to manage organizational fleets - pull the package into an internal
> NuGet-compatible repository (Nexus, Artifactory, ProGet) or a proxy that caches the community
> repository upstream, and install from there
> ([policy update](https://blog.chocolatey.org/2026/06/updated-tos/)). The restriction is on
> consumption, not publication: it does not touch this repository's ability to publish, personal
> use stays permitted, and `choco install libredb-studio` is unchanged when it resolves from an
> internal mirror. winget carries no equivalent restriction.

Open http://127.0.0.1:3000 and log in with the printed credentials. All three packages install the same standalone zip: the server payload, a bundled private Node.js runtime (`node\node.exe`),
and the `libredb-studio.exe` launcher.
A bundled provider package's win32-x64 native addon also needs the Microsoft Visual C++ 2015-2022 x64 redistributable (it imports `VCRUNTIME140.dll`).
winget and Chocolatey install it as a declared dependency (`Microsoft.VCRedist.2015+.x64`, `vcredist140`); with Scoop, install it once with `scoop install extras/vcredist2022` if the machine lacks it.

The launcher mirrors the Linux packages' contract:

- **Local-first bind (issue #134):** the server binds `127.0.0.1` regardless of any inherited
  `HOSTNAME`; set `LIBREDB_BIND=0.0.0.0` to expose it on the network.
- **State:** server-side SQLite storage and generated first-run credentials live under
  `%LOCALAPPDATA%\LibreDB\Studio\` (created on first run) unless `STORAGE_SQLITE_PATH` is set,
  so upgrades and reinstalls never wipe state.
- **Configuration:** environment variables only - the same set as Docker and the Linux packages
  (`PORT`, `LIBREDB_BIND`, `JWT_SECRET`, `ADMIN_PASSWORD`, `LLM_*`, `OIDC_*`, `STORAGE_*`, ...).
  See [Configuration](#configuration) above and [`.env.example`](../.env.example).
  cmd.exe and PowerShell before 7.5 remove a variable set to the empty string, so `NEXT_MANUAL_SIG_HANDLE=` reaches the launcher only from a parent that keeps an empty variable, such as PowerShell 7.5 or later ([Stopping the server](#stopping-the-server)).

### Portable zip (no package manager)

Download `libredb-studio-standalone-<version>-win32-x64.zip` and `SHA256SUMS` from the
[release](https://github.com/libredb/libredb-studio/releases), verify, extract, run:

```powershell
# Verify (compare against the SHA256SUMS line for the zip)
Get-FileHash .\libredb-studio-standalone-<version>-win32-x64.zip -Algorithm SHA256

# Extract (Explorer "Extract All...", or - tar -C needs the directory to exist:)
mkdir libredb-studio
tar -xf .\libredb-studio-standalone-<version>-win32-x64.zip -C libredb-studio

# Run from the extracted directory
cd libredb-studio
.\libredb-studio.exe
```

The zip is flat by design (see [Release artifact naming](#release-artifact-naming)). `npx
@libredb/studio` also works on Windows (Node 24+): it downloads this zip, verifies it against
`SHA256SUMS`, and runs the payload with your own Node runtime.

## Desktop app (AppImage, Debian package, FlatPark)

Every other channel on this page ships LibreDB Studio as a server you open in a browser. The
desktop build ships it as an application window: a Tauri v2 shell starts the same standalone
server as a local sidecar on a random loopback port, waits for it to become healthy, signs you in
and shows the workspace. There is no browser tab, no port to remember and no password prompt for
your own machine. Details of the shell itself are in
[`desktop/README.md`](../desktop/README.md) (issue
[#232](https://github.com/libredb/libredb-studio/issues/232)).

State lives in the per-user data directory - `~/.local/share/org.libredb.Studio` for the
AppImage, `~/.var/app/org.libredb.Studio/data/org.libredb.Studio` under Flatpak - and holds the
SQLite storage database plus the generated admin credentials (`auth-bootstrap.json`, mode 0600).
Deleting that directory resets the app.

The session cookie is not marked `Secure` when a request arrives on a loopback host over plain
http, which is what makes the desktop session work: the cookie store behind WebKitGTK discards
a `Secure` cookie delivered over http instead of ignoring the flag the way Chromium does on
localhost. Nothing changes for any other deployment - a request on a public host, or one a
proxy forwarded with `x-forwarded-proto: https`, still gets `Secure`.

### AppImage

```bash
# Download the AppImage and its checksum sidecar from the release, verify, run
curl -fLO https://github.com/libredb/libredb-studio/releases/download/<version>/libredb-studio-desktop-<version>-linux-x64.AppImage
curl -fLO https://github.com/libredb/libredb-studio/releases/download/<version>/libredb-studio-desktop-<version>-linux-x64.AppImage.sha256
sha256sum -c libredb-studio-desktop-<version>-linux-x64.AppImage.sha256
chmod +x libredb-studio-desktop-<version>-linux-x64.AppImage
./libredb-studio-desktop-<version>-linux-x64.AppImage
```

The AppImage needs FUSE to mount itself; on a system without it (or in a container), run it with
`--appimage-extract-and-run`. Built for `x64` and `arm64` against current desktop distributions -
the server packages (.deb/.rpm, Snap, Docker) remain the path for headless or older systems.

### Debian package (GUI)

```bash
curl -fLO https://github.com/libredb/libredb-studio/releases/download/<version>/libredb-studio-desktop_<version>_amd64.deb
curl -fLO https://github.com/libredb/libredb-studio/releases/download/<version>/libredb-studio-desktop_<version>_amd64.deb.sha256
sha256sum -c libredb-studio-desktop_<version>_amd64.deb.sha256
sudo apt install ./libredb-studio-desktop_<version>_amd64.deb
```

Ships from 0.9.62 for `amd64` and `arm64`. Unlike the AppImage it needs no FUSE, integrates with
the desktop menu on install, and takes `libwebkit2gtk-4.1-0` and `libgtk-3-0` from the distribution
rather than bundling them - so it is the smaller, better-behaved choice on a Debian or Ubuntu
desktop, and the older-distro caveat that applies to the AppImage applies here too.

This is **not** the server package. `libredb-studio_<version>_<arch>.deb` installs a systemd
service; this one installs an application. They have different dpkg package names and can be
installed side by side.

The bundled Node sidecar is installed as `/usr/bin/libredb-studio-node`, not `/usr/bin/node`:
that path belongs to the distribution's `nodejs` package and dpkg refuses to let a second package
claim it.

### FlatPark (Flatpak)

[FlatPark](https://flatpark.org/) is a signed Flatpak remote and **the** Flatpak channel for
LibreDB Studio, live since 0.9.62 ([#241](https://github.com/libredb/libredb-studio/issues/241)):

```bash
flatpak --user remote-add --if-not-exists flatpark https://dl.flatpark.org/flatpark.flatpakrepo
# Flathub is added for the org.gnome.Platform runtime only - the app itself is not published there
flatpak --user remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak --user install flatpark org.libredb.Studio
flatpak run org.libredb.Studio
```

FlatPark pins the **GUI `.deb` as `extra-data`**: it builds nothing itself, so your own machine
downloads that exact release asset at install time and unpacks it inside the sandbox. It does not
accept AppImages at all - its runtime has no libfuse.

The Flatpak sandbox has network access and no filesystem access. Databases reachable over TCP -
including a database on the host at `127.0.0.1` - work out of the box; opening a database file
on the host needs an explicit filesystem grant, the same trade-off the strictly confined Snap
makes:

```bash
# A directory of database files
flatpak override --user --filesystem=~/databases org.libredb.Studio
# Revert every override
flatpak override --user --reset org.libredb.Studio
```

The descriptor set, the local build flow and the submission checklist live in
[`packaging/flatpark/README.md`](../packaging/flatpark/README.md).

### Flathub (submission declined)

**LibreDB Studio is not on Flathub, and `flatpak install flathub org.libredb.Studio` will not
work.** Install from the FlatPark remote above - same app id, same sandbox policy, same
`flatpak override` commands.

The submission ([flathub/flathub#9538](https://github.com/flathub/flathub/pull/9538)) was declined
on 2026-07-30 under Flathub's [generative AI
policy](https://docs.flathub.org/docs/for-app-authors/requirements#generative-ai-policy). The
reviewer's position was that developing with an AI assistant disqualifies the app, irrespective of
who designed, reviewed and released it. We closed the PR ourselves rather than argue the point; the
[closing comment](https://github.com/flathub/flathub/pull/9538#issuecomment-5136879185) leaves the
verifiable maintenance record on the thread.

[`packaging/flatpak/`](../packaging/flatpak/) stays in the tree and stays honest: the manifest
still renders, and [`flatpak-smoke.yml`](../.github/workflows/flatpak-smoke.yml) still builds the
AppImage and repacks it whenever those paths change. But a resubmission would also have to be built
from source - repacking a released AppImage is a second, independent blocker under Flathub's
requirements - so treat that directory as dormant rather than as pending work
([#232](https://github.com/libredb/libredb-studio/issues/232)).

### Building and running either Flatpak locally

Neither channel needs a published release to test. Both take a locally built artifact:

```bash
# FlatPark: build the GUI .deb, then the Flatpak that pins it.
# --deb-only skips the AppImage, so the linuxdeploy GTK toolchain (librsvg2-dev
# and friends) is not needed.
gh release download <version> --repo libredb/libredb-studio \
  --pattern "libredb-studio-standalone-<version>-linux-x64.tar.gz"
bash scripts/build-desktop-appimage.sh dist-desktop \
  --payload libredb-studio-standalone-<version>-linux-x64.tar.gz --deb-only --smoke
bash scripts/build-flatpark-local.sh \
  dist-desktop/libredb-studio-desktop_<version>_amd64.deb --install
flatpak run org.libredb.Studio//stable

# packaging/flatpak (dormant, see above): build the AppImage, then the Flatpak that repacks it.
bash scripts/build-desktop-appimage.sh dist-desktop --payload <tarball> --smoke
bash scripts/build-flatpak-local.sh \
  dist-desktop/libredb-studio-desktop-<version>-linux-x64.AppImage --install
flatpak run org.libredb.Studio
```

Drop `--payload` to build the payload from the working tree instead of a released tarball - slower,
but it tests the code you actually have.

Both need the builder and the runtime the manifests declare:

```bash
flatpak install -y flathub org.flatpak.Builder org.gnome.Platform//50 org.gnome.Sdk//50
```

The FlatPark script builds on branch `stable`, so its ref does not collide with a Flathub-style
local build of the same app id. Note that **both share `~/.var/app/org.libredb.Studio/`** - the app
id is the same - so deleting that directory resets connections and query history for whichever
builds you have installed. To remove a local FlatPark build:

```bash
flatpak --user uninstall -y org.libredb.Studio//stable
flatpak --user remote-delete libredb-flatpark-local
```

## One-click platforms

Each platform below has a template that deploys Studio.
The README has a deploy button for every one of them except Cosmos and Kubero, which install from their own catalogs.
The table says what each platform's template sets up and what you set before the first start; the linked guide has the rest.

| Platform | What the template sets up | What you set first | Guide |
|---|---|---|---|
| DigitalOcean | A Droplet that runs the image under a systemd unit. The first boot generates `JWT_SECRET` and both passwords into `/etc/libredb-studio.env`, with SQLite storage and `AUTH_COOKIE_SECURE=false` for plain HTTP on port 3000. | Nothing. The login message names the file that holds the passwords. | [`deploy/digitalocean/README.md`](../deploy/digitalocean/README.md) |
| Koyeb | `ADMIN_EMAIL`, a `JWT_SECRET` placeholder that is shorter than 32 characters on purpose, `LLM_*` placeholders and `STORAGE_PROVIDER=local`, on a free instance. | A `JWT_SECRET` of at least 32 characters, or the app stops at boot. An `ADMIN_PASSWORD` left unset is generated and printed to the runtime log, and again after every redeploy or wake from sleep, since the free instance has no disk. | [`deploy/koyeb/README.md`](../deploy/koyeb/README.md) |
| Render | A Blueprint from [`render.yaml`](../render.yaml) that builds the image from this repository's Dockerfile, with storage in the browser. | `JWT_SECRET` (at least 32 characters), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `USER_EMAIL` and `USER_PASSWORD`, which the Blueprint asks for. Server-side storage needs a paid instance with a disk, or PostgreSQL; `render.yaml` holds the SQLite variables and the disk commented out and says how to point it at PostgreSQL. | [`render.yaml`](../render.yaml) |
| Railway | `JWT_SECRET` and both passwords, generated once, and SQLite on a volume at `/app/data`. | Nothing. The passwords are in the service's Variables. | [`deploy/railway/README.md`](../deploy/railway/README.md) |
| Sealos | `JWT_SECRET`, strict mode, and SQLite on a 1 GiB volume or a managed PostgreSQL. | An admin email and password. | [Sealos (App Store)](#sealos-app-store) |
| CapRover | `JWT_SECRET` and both passwords, shown on the last install screen, SQLite on a persistent volume and `AUTH_COOKIE_SECURE=false` for plain HTTP. A second entry, auto-connect, also connects Studio to the databases on the server. | Nothing. The form also takes optional AI settings. | [`deploy/caprover/README.md`](../deploy/caprover/README.md) |
| Fly.io | The repository's [`fly.toml`](../fly.toml): SQLite on a volume at `/app/data`. | The volume, and `JWT_SECRET` and the account secrets through `fly secrets set`, before the first deploy. | [FLY.md](FLY.md) |
| Dokploy | `JWT_SECRET` and both passwords, SQLite on a volume and `AUTH_COOKIE_SECURE=false` for plain HTTP. | Nothing. The passwords are on the service's Environment tab. | [`deploy/dokploy/README.md`](../deploy/dokploy/README.md) |
| Easypanel | `JWT_SECRET` and both passwords, and SQLite on a volume at `/app/data`. | The admin and user emails. The passwords are on the service's Environment tab. | [Template](https://github.com/easypanel-io/templates/tree/main/templates/libredb-studio) |
| ZopDay | Nothing: the deploy screen holds only the image and port 3000. | Nothing is required, since an unset `JWT_SECRET` and admin password are generated on first start and the password is printed to the log. Set your own `JWT_SECRET` (at least 32 characters) so sessions survive a new container, and `STORAGE_PROVIDER=postgres` with `STORAGE_POSTGRES_URL` for connections that survive a redeploy. | None |
| Pethost | `JWT_SECRET`, and SQLite on a volume. | `ADMIN_EMAIL` and `ADMIN_PASSWORD`. | [Template](https://github.com/pethost-dev/templates/tree/main/libredb-studio) |
| Cosmos | `JWT_SECRET` and both passwords, SQLite on a volume at `/app/data`, and a route behind Cosmos's SmartShield proxy. | The app's URL. The passwords are in the servapp's environment variables. | [`deploy/cosmos/README.md`](../deploy/cosmos/README.md) |
| Kubero | SQLite on a 5Gi volume at `/app/data` and `AUTH_COOKIE_SECURE=false` for plain HTTP, with the passwords and `JWT_SECRET` left empty. | Nothing is required: left empty, the first start generates `JWT_SECRET` and the admin password, prints the password to the log and creates no user account. Fill them in to choose your own. | [`deploy/kubero/README.md`](../deploy/kubero/README.md) |

Where storage stays in the browser (`STORAGE_PROVIDER=local`, as on the Koyeb button, Render's Blueprint and ZopDay), each user's connections live in that user's browser, and an Agent or Plan run cannot start on them, since a run needs a connection the server can open ([AGENT.md](AGENT.md#plan-mode-and-agent-mode)).
Where a template sets `AUTH_COOKIE_SECURE=false`, the session cookie and every sign-in travel in cleartext until Studio is behind HTTPS; then remove the variable or set it to `true` ([Network exposure](#network-exposure-bind-address)).
Each template pins an image tag, except the Koyeb and ZopDay buttons and the Cosmos servapp, which pull `latest`, and Render, which builds from source; the [channel inventory](#channel-inventory-and-drift-check) tracks each pin.

## App catalogs (Unraid, Sealos)

Both channels install the same published container image through a catalog the platform itself
publishes, so a user browsing that platform finds LibreDB Studio without ever visiting this repo.
They are documented here rather than under `deploy/<provider>/` because neither descriptor lives in
this repo: the Sealos template lives upstream in
[`labring-actions/templates`](https://github.com/labring-actions/templates) and the Unraid template
in [`libredb/unraid-templates`](https://github.com/libredb/unraid-templates), and neither has a
`deploy/<provider>/` folder here at all.
Most catalog channels have no such folder; for each one, `links.docs` in [`distribution/channels.yaml`](../distribution/channels.yaml) names the page that documents it, and [`docs/CHANNELS.md`](CHANNELS.md), the full channel list, links that page in its Guide column.
The catalog channels that DO keep a folder keep their notes in `deploy/<provider>/README.md` - CapRover and Railway alongside the source
descriptor itself, Dokploy, Kubero and Cosmos as notes only, since those three descriptors are also
authored upstream.

Both templates pin an explicit **version tag**, not `latest`, so a new release reaches these users
only when the template is bumped - `on_demand` for both in
[`distribution/channels.yaml`](../distribution/channels.yaml).

### Unraid (Community Applications)

Listed in [Community Applications](https://ca.unraid.net/apps/libredb-studio-0a5x41a1cy1kay) (CA)
since 2026-08-04 ([issue #283](https://github.com/libredb/libredb-studio/issues/283)). In the Unraid
web UI: **Apps** tab, search for **LibreDB Studio**, then **Install**.

- **The web UI host port defaults to 3006**, mapped to container port 3000. Any free host port
  works; the template steers away from 3000 because it commonly collides with other apps.
- **App Data** is `/mnt/user/appdata/libredb-studio` mapped to `/app/data`, holding the server-side
  SQLite storage (`STORAGE_SQLITE_PATH=/app/data/libredb-storage.db`) - that database is what
  survives container updates and recreation. **No `auth-bootstrap.json` is written here**, because
  the template always supplies `ADMIN_PASSWORD` and `JWT_SECRET` and generation short-circuits when
  both are set: back up the database, and keep the credentials you typed into the template.
- **Credentials are entered in the Add Container form**, not read back from a log: the template
  marks `ADMIN_EMAIL`, `ADMIN_PASSWORD` (minimum 8 characters) and `JWT_SECRET` (minimum 32
  characters) as required fields. That is a template choice for a NAS audience, not an app
  requirement - see the exception noted under
  [Zero-config first run](#zero-config-first-run).
- `AUTH_COOKIE_SECURE=false` ships as the default because a LAN install is served over plain HTTP.
  The Helm chart exposes the same switch as `config.authCookieSecure` rather than shipping it set: a
  chart install is as likely to sit behind an ingress terminating TLS, where the flag must stay on.
  Set it to `true` once the app sits behind HTTPS (a reverse proxy); leaving it `false` on a
  public host sends the session cookie in cleartext.
- The container is unprivileged, on `bridge` networking, and needs no other service - databases are
  reached over TCP from the Unraid host's network.

Because the template repo is LibreDB-owned, a version bump is a commit in
`libredb/unraid-templates` rather than a PR here or upstream; CA then serves it after its next
catalog build, which is when Unraid offers the update.

### Sealos (App Store)

Listed in the [Sealos App Store](https://sealos.io/products/app-store/libredb-studio) since
2026-08-04 ([issue #276](https://github.com/libredb/libredb-studio/issues/276),
[labring-actions/templates#739](https://github.com/labring-actions/templates/pull/739)). Click
**Deploy Now** and supply an administrator email and password (minimum 8 characters); the template
provisions compute, networking, storage and ingress, so there is nothing to install locally.

- **Storage** defaults to SQLite on a 1 GiB PVC. The template also offers **Use PostgreSQL
  storage**, which provisions a KubeBlocks-managed PostgreSQL instance and points
  `STORAGE_PROVIDER` / `STORAGE_POSTGRES_URL` at it - see [`docs/STORAGE.md`](STORAGE.md).
- The template sets **`AUTH_BOOTSTRAP=off`** and generates `JWT_SECRET` itself, so the deployment
  starts in [strict mode](#zero-config-first-run) with the password you entered - there is no
  generated-credentials banner to read from the pod log.
- Bumps go in as a template PR to `labring-actions/templates`. That repo's default branch is
  **`kb-0.9`**, not `main` or `master`, which is what both the drift-check pin URL and any bump PR
  must target.

## Dokku plugin

Listed on Dokku's [community plugins page](https://dokku.com/docs/community/plugins/) since 2026-10-08 ([dokku/dokku#9116](https://github.com/dokku/dokku/pull/9116)).
Dokku has no application catalog, so the channel is a Dokku plugin, [`libredb/dokku-libredb-studio`](https://github.com/libredb/dokku-libredb-studio), rather than a template.
On the Dokku host:

```bash
sudo dokku plugin:install https://github.com/libredb/dokku-libredb-studio.git
dokku libredb-studio:install
dokku letsencrypt:enable libredb-studio
```

`libredb-studio:install` creates the `libredb-studio` app, deploys a pinned image tag, connects Studio to every `postgres`, `mysql`, `mariadb`, `mongo` and `redis` service on the host, and prints the admin login.
Services created or destroyed later are added to or removed from Studio by the plugin, through the [seed connection file](SEED_CONNECTIONS.md) Studio re-reads, with no restart.
The login cookie is Secure, hence the `letsencrypt` step; flags, the network model and password recovery are in the plugin's README.

The plugin is LibreDB-owned, so a version bump is a commit and a release in that repo, not a PR here or upstream.

## Google Cloud Marketplace

Publicly listed since **2026-09-04** as a free **Terraform Kubernetes app**: a customer finds
LibreDB Studio in the Marketplace catalog inside the Google Cloud console and deploys it into their
own GKE cluster. Deploying requires the **Kubernetes Engine Admin** role on the target project.

It is the one channel in the inventory with **no public artefact to read a version from**, and that
shapes everything below. The listing, its version and its Terraform module are all held in Google's
Producer Portal; the Helm chart and the container image are served from a private Artifact Registry
under the `libredb-public` project. So `pin.strategy` is `none` in
[`distribution/channels.yaml`](../distribution/channels.yaml) and the listed version is checked by
hand against the portal - the drift table cannot do it, and a pin that guessed would be worse than
no pin.

**The Marketplace version is its own number.** Google requires the chart and the image tags of a
Terraform Kubernetes app to share a MAJOR.MINOR, which the repo's chart version and the
application version do not. The published copy is therefore packaged with a version of
its own - `helm package --version <n> --app-version <n>` at submission time, leaving the repo's
chart untouched. The listing currently reads **0.10**, so a Marketplace version is not comparable
with a release tag and must not be read as one.

**Every change is a portal submission, not a pull request.** `update.method` is `manual_ui` and
`update.sla` is `on_demand` because each new version goes through Google's own review before it
reaches customers; nothing here can be driven from release CI, and no upstream repository accepts a
bump PR for it.

## Building a standalone payload locally

The single source of truth for the release archives also works locally (Linux and macOS; on
Windows it runs under Git Bash and produces the flat zip - the release job then adds the
bundled Node runtime and launcher, see [`packaging/windows/README.md`](../packaging/windows/README.md)):

```bash
bun install
bash scripts/build-standalone-payload.sh dist --smoke
# -> dist/libredb-studio-standalone-<version>-<os>-<arch>.tar.gz
```

`--smoke` boots the packed payload with `node server.js` and `LIBREDB_BUNDLED_PROVIDERS_DIR` at its `providers/`, and requires `GET /api/db/health` to return 200 and both built-in samples copied.
Run the result via the npx launcher: `npx @libredb/studio --archive dist/libredb-studio-standalone-<version>-<os>-<arch>.tar.gz`.

## VS Code extension (Marketplace)

LibreDB Studio for VS Code lives in [`vscode-extension/`](../vscode-extension), an npm package of its own with a version line of its own.
It has been on the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=libredb.libredb-studio) since 21 October 2026, under the publisher `libredb`: 0.1.0 and 0.1.1 as pre-releases, then 0.2.0 as its first release.
A listing with pre-releases only refuses a plain install (`code --install-extension libredb.libredb-studio` fails with "it has no release version"), which is why 0.2.0 is a release.
This section is its release runbook.

### The version line

The extension's version is the `version` of [`vscode-extension/package.json`](../vscode-extension/package.json), independent of the product's bare semver.
The Marketplace takes `major.minor.patch` only, with a pre-release as a flag rather than a suffix, and recommends an odd minor for pre-releases.
So every 0.1.x is a pre-release, 0.1.0 included, and the first release is 0.2.0.
A later pre-release takes the next odd minor, 0.3.x, and stays above the release users have, so only those who chose pre-releases get it.
`vscode-extension/test/unit/manifest.test.ts` holds the version to the 0.6.x line, the release after 0.4.x that serves the engines from LibreDB Studio's provider packages, so a version that leaves it changes that case in the same PR, and `test/unit/readme.test.ts` holds the README to calling itself a pre-release exactly on an odd minor.

### Cutting a version

1. The version step is a PR to `main` that runs `npm version <version> --no-git-tag-version` in `vscode-extension/`, which writes `package.json` and `package-lock.json` together; `vscode-extension/test/unit/manifest.test.ts` fails when the two drift.
2. The release notes are that PR's body.
   No `CHANGELOG.md` ships: the repository has no changelog generator, and `vscode-extension/scripts/check-vsix.mjs` refuses a packed changelog.
3. Once the PR has merged, dispatch `vscode-extension-insiders.yml` on `main` and read its `upgrade` job: it installs the new version over the published one `vscode-extension/test/upgrade-from.json` names and reads every stored item back.
4. When that job passes, the owner tags `main`'s merge commit `vscode-extension-<version>` and pushes the tag.
   The namespace is the extension's own, like the chart's `libredb-studio-<chart version>`, so product tags stay bare semver and `release-artifacts.yml` never sees it.
5. Once the version is on the Marketplace, a PR moves `vscode-extension/test/upgrade-from.json` to it: its `version` and the SHA-256 of the Marketplace's package.
   Until then the upgrade job's last step (`node scripts/upgrade-check.mjs --published`) fails, since it compares the file with the Marketplace's newest release.

### What the release workflow does today

[`vscode-extension-release.yml`](../.github/workflows/vscode-extension-release.yml) runs on a pushed `vscode-extension-*` tag.
Its `verify` job runs `vscode-extension/scripts/release-tag.mjs`, which refuses a tag that is not `vscode-extension-` plus the manifest's `version`, and then refuses a tag whose commit is not on `main`.
Its `gates` job then calls [`vscode-extension.yml`](../.github/workflows/vscode-extension.yml), the same reusable workflow every push to `main` runs, with its smoke on Windows as on `main`, which uploads the tested VSIX as the `vscode-extension-vsix` workflow artifact and the packaged build's `dist/*.js.map` as `vscode-extension-sourcemaps`.
Its `publish` job then uploads that same VSIX with `npm run publish:marketplace` ([`vscode-extension/scripts/publish.mjs`](../vscode-extension/scripts/publish.mjs)), which runs `vsce publish --oidc --packagePath <file>`, plus `--pre-release` on an odd minor; nothing is rebuilt.
It runs in the `vscode-marketplace` GitHub environment, which only `vscode-extension-*` tags can deploy to, and waits for no approval, like the product's automated channels: pushing the tag publishes the version, and only members with push access can push one.
Its only credential is the job's GitHub OIDC token (`id-token: write`), which vsce trades for a short-lived Marketplace token against the trusted publisher configured on the `libredb` publisher; no Marketplace token is stored in the repository.
`tests/unit/vscode-extension-workflow.test.ts` holds the job to that shape: after `gates`, the tested artifact, that environment, no stored secret, no Open VSX.
No GitHub Release is created.
`npm-publish.yml`, `docker-build-push.yml` and `aws-ami-build.yml` run on every `release: published` and skip only the chart's `libredb-studio-` prefix, so a GitHub Release for the extension would start a product publish and an AMI run, which fails where the tag differs from the root `package.json` version.
`operator-release.yml` runs on it too, but already skips a tag that is not an app semver.

### What the publish job relies on outside the repository

Two settings, both the owner's, configured on 31 October 2026:

1. The `vscode-marketplace` environment under the repository's Settings > Environments, with deployments limited to `vscode-extension-*` tags and no required reviewers.
   Its name is part of the trusted publishing policy below, so the job keeps the environment even without an approval step.
2. The trusted publishing policy `VS Code Extension Release` on the `libredb` publisher's management page (`https://marketplace.visualstudio.com/manage`, Trusted Publishing), provider GitHub Actions, naming the repository owner `libredb`, the repository `libredb-studio`, the workflow `vscode-extension-release.yml` and the environment `vscode-marketplace`.
   The Marketplace binds the owner and the repository by their numeric ids (251081537 and 1121989093), so a repository recreated under the same name does not match it.
   A change to any of those four names, such as renaming the workflow file or the environment, needs the policy edited in the same change, or the token exchange is refused.

The token exchange needs `@vscode/vsce` 4.1.0 or later, the first stable release with [microsoft/vscode-vsce#1337](https://github.com/microsoft/vscode-vsce/pull/1337); 4.0.0 fails it ([microsoft/vscode-vsce#1275](https://github.com/microsoft/vscode-vsce/issues/1275)).

### Publishing a version by hand

When the publish job cannot run, the owner uploads the VSIX the gates tested; nothing is rebuilt for the upload.

1. Download the `vscode-extension-vsix` artifact of the tag's `vscode-extension-release.yml` run, or of `main`'s `vscode-extension.yml` run at the tagged commit, and check that its manifest names `Publisher="libredb"`, the version, and, on an odd minor, the `PreRelease` property.
2. Install it into a fresh VS Code profile (`code --user-data-dir <dir> --extensions-dir <dir> --install-extension <file>`) and run one query on each v0 engine.
3. On https://marketplace.visualstudio.com/manage/publishers/libredb, upload it as a new version of LibreDB Studio, or through **New extension** > **Visual Studio Code** for a new extension.
4. When the Marketplace has verified it, check that `code --install-extension libredb.libredb-studio` installs that version in another fresh profile, with `--pre-release` on an odd minor.

A version number can be uploaded once, so a fix to a published version is the next patch.
The listing's text and images come from the packed `README.md`; the management page has no field for them, so changing them is a new version.

### Decisions taken for the first publish

- The Marketplace publisher id is `libredb`, display name LibreDB; it cannot change, and the extension's id is `libredb.libredb-studio`.
- The publisher is owned by named members' Microsoft accounts, added by User ID on the publisher's Members page, so no single account holds it.
- 0.1.0 was uploaded by hand from `main` at 15fff4b04 (the `vscode-extension-vsix` artifact of run 39575773660), with no token, after a check on the four v0 engines in a fresh VS Code profile.
- The publish job authenticates by trusted publishing (`vsce publish --oidc`), decided on 22 October 2026 over Entra ID workload identity federation and an organization-scoped PAT: it stores no secret and needs no Azure tenant, and global Azure DevOps PATs retire on 1 December 2026.
- The environment's required reviewers were removed on 31 October 2026, after 0.4.1: the reviewers were the same members who can push a tag, so the approval added a second click rather than a second person, and no other automated channel has one.
- 0.4.1 was the first version the publish job uploaded, on 30 October 2026 (UTC), from the `vscode-extension-0.4.1` tag on `main` at 0b97ace52 (run 41137115534); the Marketplace's Trusted Publishing page showed the policy as used by that run, and `code --install-extension libredb.libredb-studio` installed 0.4.1 in a fresh profile.
- The tag namespace is `vscode-extension-<version>`, as in "Cutting a version" above and in `AGENTS.md`.
- The listing tells what a version changed in the README's "What is new in <major>.<minor>" section, since no changelog ships; `vscode-extension/test/unit/readme.test.ts` holds its heading to the manifest's version, decided for 0.6.0.

### Still open

- When the `VS Code Extension` job and its Windows smoke become required checks.
- Whether the extension ever gets GitHub Releases; if it does, `npm-publish.yml`, `docker-build-push.yml` and `aws-ami-build.yml` must first learn to skip `vscode-extension-` tags.
- The Open VSX namespace `libredb`, and when to publish there (`ovsx publish --pre-release`) for Cursor, Windsurf and VSCodium, after their extension host runtimes are measured.

### Its channel row

The extension is the `vscode-marketplace` row of [`distribution/channels.yaml`](../distribution/channels.yaml): `kind: marketplace`, `runtime: channel_supplied`, `method: ci_publish`, `sla: on_demand`.
`evaluateChannel` in `scripts/distribution-check.mjs` compares a pinned row with the root `package.json` version, which is not the extension's, so the row has `strategy: none` and the listed version is checked by hand, as Azure's and AWS's are.
A pin that reads the listing's version against `vscode-extension/package.json` would need its own comparison in the checker, and its test.

## Maintainer notes

Release publishing starts at [`release-artifacts.yml`](../.github/workflows/release-artifacts.yml),
which runs on a pushed product tag (plus `workflow_dispatch`), publishes the GitHub release as its
last step and then dispatches the npm, image and operator workflows on the tag, since a release
published under `GITHUB_TOKEN` triggers no workflow:

- [`docker-build-push.yml`](../.github/workflows/docker-build-push.yml) - GHCR image
  (version + `latest` tags) and the Docker Hub mirror.
- [`release-artifacts.yml`](../.github/workflows/release-artifacts.yml) - standalone tarballs +
  the win32 zip + `SHA256SUMS`, `.deb`/`.rpm` (nfpm, [`packaging/linux/`](../packaging/linux)),
  the Homebrew formula ([`packaging/homebrew/`](../packaging/homebrew) rendered by
  [`scripts/render-homebrew-formula.mjs`](../scripts/render-homebrew-formula.mjs)), the snap
  ([`snap/snapcraft.yaml`](../snap/snapcraft.yaml)), and - after the release publishes - the
  Chocolatey push and winget update PR ([`packaging/chocolatey/`](../packaging/chocolatey) and
  [`packaging/winget/`](../packaging/winget) rendered by
  [`scripts/render-windows-packaging.mjs`](../scripts/render-windows-packaging.mjs)).
- The npm package (`@libredb/studio`, which carries the npx launcher `bin/studio.js`) is
  published by the separate npm-publish workflow, which `release-artifacts.yml` dispatches.

### Embedded-sample channel E2E

Every zero-config channel must prove - in a real browser - that a fresh install
serves the embedded sample connections ("Sample (LibreDB)", "Sample
(Employees)"). One `bun run test:e2e` is not enough: each channel boots the
payload through a different launcher, cwd, and `STORAGE_SQLITE_PATH`, so a
packaging bug (a payload missing a bundled package, a dropped fileset entry)
surfaces only in the affected channel.

The shared spec is [`e2e/embedded-samples.spec.ts`](../e2e/embedded-samples.spec.ts);
[`playwright.channel.config.ts`](../playwright.channel.config.ts) runs it against an
externally booted server (`CHANNEL_E2E_BASE_URL`, no `webServer`). The orchestrator
boots one channel, waits for health (and best-effort for the async seed), runs
Playwright, and tears down:

```bash
scripts/channel-embedded-sample-e2e.sh <channel> [artifact]
scripts/channel-embedded-sample-e2e.sh all            # every channel feasible here

# channels: tarball | npx | docker | deb | rpm | snap | homebrew
scripts/channel-embedded-sample-e2e.sh tarball dist/libredb-studio-standalone-*.tar.gz
scripts/channel-embedded-sample-e2e.sh docker ghcr.io/libredb/libredb-studio:main
```

`all` skips infeasible channels (no docker daemon, no passwordless sudo, not
macOS, missing artifact) and prints a summary. Where each channel runs in CI:

| Channel | CI gate |
|---------|---------|
| next-dev | `ci.yml` e2e job (regular Playwright run includes the spec) |
| tarball, npx | `ci.yml` channel-e2e job (payload artifact) |
| docker | `docker-build-push.yml` channel-e2e job (pushed image; gates the Helm release dispatch) |
| deb, rpm | `release-artifacts.yml` linux-packages job (amd64; alongside the zero-config smoke) |
| snap | `release-artifacts.yml` snap job (amd64; runs before the store publish) |
| homebrew | not in CI (linux runners) - run locally on macOS |

The samples are files of bundled provider packages ([Built-in sample assets](#built-in-sample-assets)), so each channel serves them from its bundled providers directory.
The tarball channel, which has no launcher, sets `LIBREDB_BUNDLED_PROVIDERS_DIR` to the extracted `providers/` itself, as a user running `server.js` directly would ([Bundled providers directory](#bundled-providers-directory)); every other channel runs on the value its launcher or image sets, and a launcher that sets a wrong one, or none, fails its channel.

### Rehearsing a release before the tag

`release-artifacts.yml` refuses every commit but its tag, and its snap job publishes to the store before the release itself is published, so a package leg that fails only at the tag costs a patch version.
These rehearsals run the same legs on the candidate commit first, and none of them publishes anything.
The release skill, [`.claude/skills/cut-release/SKILL.md`](../.claude/skills/cut-release/SKILL.md), gives the commands for the workflows and the upgrade in its Phase 2.

| Rehearsal | What it covers before the tag |
|---|---|
| [`package-rehearsal.yml`](../.github/workflows/package-rehearsal.yml) | The release's package jobs: both Linux tarballs, `.deb` and `.rpm`, the desktop AppImage and `.deb`, the snap, the Windows zip and the SBOM |
| `package-rehearsal.yml`, its `chart` job | The chart installed with the image its `image_tag` input names, where the release installs `appVersion` |
| [`payload-rehearsal.yml`](../.github/workflows/payload-rehearsal.yml) | The payload on all four tarball targets and the Windows zip, with the release's native file load checks |
| [`flatpak-smoke.yml`](../.github/workflows/flatpak-smoke.yml) | The desktop AppImage and the Flatpak repacked from it |
| [`npm-publish.yml`](../.github/workflows/npm-publish.yml) with `dry_run=true` | The npm package's validation and `npm publish --dry-run` under the release track's dist-tag |
| [`azure-marketplace-package.yml`](../.github/workflows/azure-marketplace-package.yml) | The Azure Marketplace package pinned to the candidate image's `sha-<short sha>` tag |
| The version bump in a worktree that is never pushed | `package.json`, `bun run chart:bump`, `make -C operator bundle` and the skill's validation list, then the packed npm launcher installed into a scratch prefix and started |
| The candidate image, one container at a time | Each distinct deploy template contract of the image channels: environment, port, volume, health path and command |
| `node scripts/operator-catalog-submission.mjs decide` | Whether each operator catalog takes the bundle, and which bundle it replaces |
| [`tests/live/upgrade-from-release-live.ts`](../tests/live/upgrade-from-release-live.ts) | The upgrade from the previous release's data directory, below |

The upgrade harness starts the previous release's payload on an empty data directory and seeds it through that server's own routes, then starts the candidate payload on the same directory and checks what it reads.
Nothing may be dropped, every secret must read back, accounts keep their roles and factors, and the credential envelope moves as documented.
It runs once per store, SQLite and PostgreSQL, and once per key source: `JWT_SECRET`, the zero-config bootstrap file, and a dedicated `STORAGE_ENCRYPTION_KEY`.
Its docblock lists its variables; it is not part of `bun run test`.

A red rehearsal is fixed before the tag, or the owner accepts it.

### First-release validation runbook

All channels have now had their first live run (the Snap publish completed its first with
0.9.52, validated per this runbook). Right after publishing a release:

1. Watch the `release-artifacts` run: all four tarball legs green (if the `macos-15-intel` or
   `macos-15` runner labels ever disappear, check the current labels in
   [actions/runner-images](https://github.com/actions/runner-images) - do not fall back to
   retired `macos-13` or paid `-large` labels blindly), `.deb`/`.rpm` uploaded with `.sha256`
   sidecars, `SHA256SUMS` complete, tap push and snap jobs behaving per their secrets.
2. `npx @libredb/studio@<version>` on a clean machine: download + checksum + first-run banner +
   login. The `npx Engine Smoke` workflow (`npx-engine-smoke.yml`) runs automatically after a
   successful NPM Publish: it waits for the registry to serve the released version, then runs
   **bare** `npx @libredb/studio` on Node 24/26 and asserts each resolves exactly that release,
   and on Node 22 asserts the engines floor pins it to an older but still *runnable*
   release (the #130 regression class - npm's picker avoids engine-incompatible versions for bare
   specs and never says so). Check that it went green; dispatch it manually to re-run. Then run
   the `npm deprecate` step below so the pin stops being silent.
   For a release candidate, the Node 24/26 legs start `npx -y @libredb/studio@next` instead and must read the candidate from the launcher banner, the Node 22 leg stays bare and must not resolve it, and every leg first checks that `latest` is still a release and `next` is the candidate.
3. `brew tap libredb/tap && brew install libredb-studio && brew services start libredb-studio`.
4. Download the `.deb` on Debian/Ubuntu: `dpkg -i`, `systemctl start libredb-studio`, health 200
   on `127.0.0.1:3000`; verify the arm64 package on an arm64 machine (the CI smoke covers amd64
   only; the bundled node arch is statically asserted for both).
5. Spot-check provenance on one downloaded asset and the image - a green release job proves the
   attestation step ran, not that the published asset is the one it covers:
   `gh attestation verify <asset> --repo libredb/libredb-studio` and
   `gh attestation verify oci://ghcr.io/libredb/libredb-studio:<version> --repo libredb/libredb-studio`,
   plus `npm audit signatures` after installing the package (see
   [Verifying a release artifact](#verifying-a-release-artifact)).
6. **Only when a release raises `engines.node`**: deprecate the last version below the new floor,
   so the users npm silently pins there are told why. `npm deprecate` is the only npm mechanism
   that prints a message on install, and it targets exactly the pinned population - callers who
   resolve a supported version never see it.

   ```bash
   npm deprecate '@libredb/studio@<=0.10.0' \
     'LibreDB Studio 0.11.0+ requires Node.js 24 LTS; npm pinned you to this release because your Node is older. Upgrade Node, or run: docker run -p 3000:3000 ghcr.io/libredb/libredb-studio:latest'
   ```

   Deprecating a version does not unpublish or hide it: it keeps installing and running exactly as
   before. Undo with `npm deprecate '@libredb/studio@<=0.10.0' ''`.
7. **For a release candidate**, check that nothing a person installs by default moved, against `node scripts/distribution-check.mjs --json` saved before the tag:
   - `gh release view <version> --json isPrerelease,isDraft` gives `true`, `false`, and `gh api repos/libredb/libredb-studio/releases/latest --jq .tag_name` still names the last release.
   - `npm view @libredb/studio dist-tags`: `latest` is the last release, `next` the candidate.
   - `latest`, `latest-alpine` and `latest-alpine-slim` keep the digests they had before the tag, on GHCR and the Docker Hub mirror, and the three `<version>` tags exist.
   - `snap info libredb-studio`: `stable` on the last release, `candidate` on the candidate, on both architectures.
   - No chart release: the chart workflow's push run is a green no-op with the candidate notice, and the Helm index's newest entry is unchanged.
   - The operator image tag exists, and neither catalog has a pull request for it.
   - The Homebrew tap step printed its candidate notice and pushed nothing, the winget, Chocolatey and AUR jobs were skipped, and the tap's formula still names the last release.
   - A day later, `node scripts/distribution-check.mjs --json` shows no `observed` value changed against the saved run, apart from the `helm` row, which reads the local `Chart.yaml`.

### Artifact provenance roadmap

Standalone tarballs and `.deb`/`.rpm` packages are checksum-verified against `SHA256SUMS` /
per-package `.sha256` sidecars (see [Release artifact naming](#release-artifact-naming)) - both
from the same GitHub release. That pairing detects corruption, not substitution: whoever can
replace an asset can replace its checksum line too. The `.snap` release asset ships no sidecar
(`--dangerous` installs skip the Snap Store's own verification).

Signed provenance moves the trust root out of the release - the signer is the workflow's GitHub
OIDC identity (repo + workflow + commit), recorded in a public transparency log. All three steps of
[issue #123](https://github.com/libredb/libredb-studio/issues/123) landed for 0.9.63:

| Step | Scope | State |
|---|---|---|
| npm provenance | npm tarball (`npm publish --provenance`, Sigstore bundle held by npmjs) | **done** (0.9.63) - verify with `npm audit signatures` |
| SLSA build provenance | standalone tarballs, win32 zip, `.deb`/`.rpm`, desktop AppImage + GUI `.deb`, `.snap`, GHCR image (`actions/attest-build-provenance`) | **done** (0.9.63) - verify with `gh attestation verify` |
| Launcher-side verification | `bin/studio.js` checks the downloaded archive's attestation when `gh` is present | **done** (0.9.63) - see [Launcher provenance check](#launcher-provenance-check) |

No step needed a new secret: the attestations live in GitHub's attestation store, not in the
release, so nothing an attacker can reach by replacing a release asset also lets them forge a
signature.

#### Verifying a release artifact

```bash
# Any release asset (tarball, zip, .deb, .rpm, .AppImage, .snap)
gh attestation verify libredb-studio-standalone-0.9.63-linux-x64.tar.gz \
  --repo libredb/libredb-studio

# The container image, by digest or by tag
gh attestation verify oci://ghcr.io/libredb/libredb-studio:0.9.63 \
  --repo libredb/libredb-studio
```

A pass prints the workflow and commit that produced the artifact. `gh attestation verify` reaches
GitHub for the bundle, so it needs network access; `--bundle` verifies a previously downloaded
one offline.

Notes on what is and is not covered:

- The `.snap` attestation only exists when the release actually built one (the job is gated on
  `SNAPCRAFT_STORE_CREDENTIALS`); Snap Store installs are verified by the store instead.
- `SHA256SUMS` and the `.sha256` sidecars are deliberately **not** attested - a signature over a
  checksum file proves nothing about the artifact it describes. The artifacts are the subjects.
- Images built from pushes to `main` (the mutable `main` tag) are not attested; only
  release-context builds are.
- The image attestation is not pushed to GHCR as an OCI referrer, so `cosign`-style registry-only
  verification will not find it - fetch it from GitHub with `gh attestation verify oci://…`.
- Buildx's own inline provenance on the manifest is unrelated and unsigned; it is left at the
  action's defaults on purpose (changing it rewrites the manifest structure, which the Docker Hub
  mirror's immutable-tag rules are sensitive to).

**Failure modes to expect on release day:** `npm publish --provenance` hard-fails if the job lacks
`id-token: write` or if Sigstore is unreachable, and `actions/attest-build-provenance` fails the
same way - with a job-level `attestations: write` missing, or if the GitHub attestation API is
down. A failed npm publish cannot be retried on the same tag (follow the usual rule and cut the
next patch version); a failed attestation happens before `gh release upload` in the same job, so
re-running that job is safe - the release is still a draft at that point.

### CI secrets that gate publishing

Optional-channel steps are skipped cleanly when their secret is absent, so forks and partial
setups still publish the rest:

| Secret | Gates | Without it |
|---|---|---|
| `TAP_GITHUB_TOKEN` | Rendering and pushing the Homebrew formula to `libredb/homebrew-tap` (needs write access to that repo) | Tap update skipped; tarballs still attach to the release |
| `SNAPCRAFT_STORE_CREDENTIALS` | The entire snap build/publish job (exported via `snapcraft export-login`) | Snap job skipped |
| `DOCKER_HUB_TOKEN` (+ `DOCKER_HUB_USERNAME` and `DOCKER_HUB_ORGANIZATION` variables) | The Docker Hub mirror push. Two variables, not one: `DOCKER_HUB_USERNAME` is the **owner who logs in** (an organization cannot sign in), `DOCKER_HUB_ORGANIZATION` is the **namespace the image is published under**. They were the same value while `libredb` was a user account; converting it to an organization on 2026-09-01 split them | GHCR-only publish |
| `CHOCO_API_KEY` | The chocolatey job: `choco pack` + `choco push` to `https://push.chocolatey.org/` (API key of the `libredb` community account) | Chocolatey publish skipped; the win32 zip still attaches to the release |
| - | Every row above whose channel is switchable also needs `update.ci_enabled: true` in [`distribution/channels.yaml`](../distribution/channels.yaml): the secret says CI *can* publish, the flag says it *should*. See [Turning a channel's automation off](#turning-a-channels-automation-off) | Channel skipped with a notice; the release publishes normally |
| `OPERATOR_CATALOG_TOKEN` | The `submit-catalogs` job in `operator-release.yml`: bundle PRs to `k8s-operatorhub/community-operators` and `redhat-openshift-ecosystem/community-operators-prod`. Classic PAT with `public_repo` on an account in the operator's upstream `ci.yaml` reviewers list, because that login is what upstream authorizes | Catalog submission skipped with a notice |
| `AUR_SSH_PRIVATE_KEY` | The aur job: render, build and `git push` of `libredb-studio-bin` to `ssh://aur@aur.archlinux.org/libredb-studio-bin.git`. The private half of the SSH key registered on the project's AUR account (`channels@libredb.org`). Runs only while the `aur` channel is `live` | AUR push skipped |
| `WINGETCREATE_GITHUB_TOKEN` | The winget job: `wingetcreate update --submit` PRs to `microsoft/winget-pkgs`. Classic PAT with `public_repo` scope - wingetcreate does not support fine-grained PATs | winget submission skipped |
| `CAPROVER_CATALOG_TOKEN` | `caprover-fork.yml`: fast-forwarding the `libredb/caprover-one-click-apps` fork, creating it first when `update.fork.mode` is `create_or_update`, and pushing the `libredb-studio-<version>` branch a member opens the CapRover catalog PR from. For `mode: update`, a fine-grained PAT with access to `libredb/caprover-one-click-apps` only and Contents read and write; `create_or_update` also needs GitHub's fork endpoint (Administration write on the org's repositories). See [Staging an upstream catalog change on a fork](#staging-an-upstream-catalog-change-on-a-fork) | The workflow validates the templates and pushes nothing |
| `PLUGIN_MIRROR_TOKEN` | `claude-plugin-mirror.yml`: pushing `plugins/libredb-studio` and `LICENSE` from `main` to the root of `libredb/libredb-studio-claude-plugin`, the read-only copy for Anthropic's plugin directory. A fine-grained PAT, resource owner `libredb`, access to `libredb/libredb-studio-claude-plugin` only, Contents read and write, with an expiry, stored in the `claude-plugin-mirror` environment, which only `main` can deploy to. A run with nothing to push still proves it with a dry-run push, so after replacing it, run the workflow on `main` | The run fails with an error naming the secret, and nothing is pushed |

`PLUGIN_MIRROR_TOKEN` is the exception: the plugin's copy is no channel, and its run fails without the token, because a copy that quietly stopped following `main` would be submitted stale.

The chocolatey and winget jobs run strictly **after** `publish-release`: both channels download
the zip from the release URL, which is public only once the release is published. A failure there
never *unpublishes* or blocks the release (same trust model as the npm/Docker dispatch chain) -
but it does make the workflow run report `failure` overall, which reads as a failed release when
it was not. That is why a channel known to be unable to publish is switched off in the inventory
rather than left to fail: the run's colour has to mean something.

By contrast, the `windows-package` job (which builds the win32 zip) **is a hard release gate**,
exactly like the POSIX build matrix: the zip is on the publish-release required-assets list, so
a Windows build failure blocks the whole release train by design - a release without its
Windows artifact would strand winget/Chocolatey (their manifests point at that exact asset) and
npx on win32.

### Windows first-listing checklist

The win32 zip has shipped in every release since **0.9.59**. The release automation for winget
and Chocolatey is secret-gated and ready - both `CHOCO_API_KEY` (API key of the `libredb`
account on community.chocolatey.org) and `WINGETCREATE_GITHUB_TOKEN` are configured in the
repo's Actions secrets. The FIRST listing in each community catalog is a one-time human step
(same pattern as the Snap Store name registration). Both first submissions were made with
0.9.59, and both are done: **winget merged on 2026-07-31** and **Chocolatey was approved on
2026-08-24**; each is `live` with `ci_enabled: true`.

1. **Chocolatey** - DONE: the 0.9.59 push was approved by moderator `flcdrg` on 2026-08-24 and
   the package is listed at
   [community.chocolatey.org/packages/libredb-studio](https://community.chocolatey.org/packages/libredb-studio).
   The release's chocolatey job packs and pushes every version automatically. The first push
   enters [human moderation](https://docs.chocolatey.org/en-us/community-repository/moderation/);
   while a version sits in the moderation queue, pushing further versions can be rejected -
   if a release-time push fails during that window, re-run the job after approval.
2. **winget** - DONE:
   [microsoft/winget-pkgs#402985](https://github.com/microsoft/winget-pkgs/pull/402985) (the
   Microsoft CLA is signed on that first PR). The first manifest could not be submitted by
   `wingetcreate update` - the package id did not exist yet, and the release job detects that and
   skips with a notice - so it was rendered from the in-repo templates and opened by hand. Later
   releases submit update PRs automatically; the same manual recipe still covers a **back
   version** (a release published while the channel was switched off, since re-dispatching
   `release-artifacts` for a published version is not an option):

   ```bash
   VERSION=<version>
   gh release download "$VERSION" --pattern SHA256SUMS --dir dist
   for t in packaging/winget/*.tmpl; do
     out="manifests/l/LibreDB/Studio/$VERSION/$(basename "${t%.tmpl}")"
     node scripts/render-windows-packaging.mjs "$t" dist/SHA256SUMS "$VERSION" "$out"
   done
   ```

   Then either `wingetcreate submit --token <classic-PAT> manifests/l/LibreDB/Studio/$VERSION`
   (Windows only - wingetcreate ships a win-x64 binary), or, from any OS, commit the three files
   to a branch on a `microsoft/winget-pkgs` fork and open the PR with `gh` - the whole submission
   is "add `manifests/l/LibreDB/Studio/<version>/`", nothing else changes. Title convention:
   `New package: <id> version <version>` for a first listing, `New version: <id> version
   <version>` for an update. Upstream's validation pipeline downloads the `InstallerUrl` and
   verifies `InstallerSha256`, so the release must already be published.
3. After each catalog goes live: flip its `distribution/channels.yaml` entry to `status: live`,
   set `links.first_pr`, and add a measurable pin where one exists. **Chocolatey is measured by a
   `remote_file` pin** on the community OData feed filtered to `IsLatestVersion`, which is what
   makes a single-match regex possible there: the feed enumerates every published version, so an
   unfiltered listing would yield as many disagreeing matches as there are versions. Note what that
   pin measures: the feed lists approved versions only, so a Chocolatey `DRIFT` row means the
   version is still in moderation, not that the push failed.
   **winget is measured by a probe, not a regex pin** (`pin.strategy: probe`,
   `github-dir-max-version`): it publishes no floating "latest" document - the winget-pkgs contents
   listing enumerates every published version - so the checker takes the highest version enumerated
   there. A regex pin cannot express that, because it requires all matches in a source to agree.
   The same probe measures `operatorhub-community`, with one `pin.urls` entry per community catalog.
   Note what a `local_file` pin would have measured there instead: `operator/bundle` is only the
   submission *source*, so it reads the version we are ready to submit, never the version either
   catalog serves.

### Chocolatey moderation, and why its push step cannot fail a release

`choco push` publishes nothing by itself. The community repository is a moderated feed: **every new
version is human-reviewed before approval** - only *trusted packages* skip that - and the moderation
team's own figure for the wait is "a few days to a few weeks"
([moderation](https://docs.chocolatey.org/en-us/community-repository/moderation/),
[Behind the Curtain](https://blog.chocolatey.org/2025/06/ccr-moderation-behind-the-curtain/)).
An unapproved version stays unlisted, so `choco install libredb-studio` keeps serving the previous
one until a moderator clicks approve.

This is the one structural difference from winget. There is no PR to open and nothing manual per
release - the community repository takes a `.nupkg` over an API and the `chocolatey` job pushes it -
but what follows the push is a volunteer's queue, not an automated merge. Two consequences are
encoded in the release path:

- **The push step is `continue-on-error`; `choco pack` is not.** `push.chocolatey.org` answers `403`
  for causes that belong to that queue rather than to this repository: *"package has a version in
  moderation and no approved versions"* (what failed the 0.9.60 and 0.9.61 runs) and *"package has
  too many existing versions in moderation"*
  ([common errors](https://docs.chocolatey.org/en-us/community-repository/maintainers/common-errors/)),
  the second of which becomes reachable whenever releases outpace the queue. A release that
  published correctly must not go red for that. A pack failure is our own broken template, so it
  still fails the run. `tests/unit/release-chocolatey.test.ts` locks both halves.
- **The run's job summary carries a "Chocolatey" section** with the push outcome and what the feed
  says about that exact version. It reads
  `Packages(Id='libredb-studio',Version='<version>')` - the only public read that answers for a
  version the feed does not list yet, since a feed-wide `$filter=IsApproved eq false` returns
  nothing while `eq true` returns rows.

**Trusted status is the fix, and it is a human decision.** The FAQ names two routes to it - *"You
write the underlying software that the package installs"* and a track record of clean submissions -
and is equally clear that switching a package to trusted *"is a manual change by a moderator. It is
not an automated process, and does not happen immediately even if you are the software author"*, in
most cases only *"after a few versions have been approved by moderators without any changes being
required"*. LibreDB qualifies on the first route and has one clean approval (0.9.59). After two or
three more, ask on the Chocolatey Community Hub (`#community-maintainers`) as the software vendor -
tracked as REL3 in the backlog. A trusted package skips human review entirely,
and the channel then behaves the way winget does today.

### Channel inventory and drift check

For the **coverage matrix** (live counts by category and platform, full channel
table), see [`docs/CHANNELS.md`](CHANNELS.md). Regenerate it with
`bun run distribution:matrix` after editing the inventory; `bun run distribution:matrix --check`
fails when the generated regions are stale.

[`distribution/channels.yaml`](../distribution/channels.yaml) is the machine-readable inventory
of every distribution channel: identity, business `category`, update policy, provenance links, and (where measurable)
where its pinned version lives. `bun run distribution:check`
([`scripts/distribution-check.mjs`](../scripts/distribution-check.mjs)) compares every live
channel's pin against `package.json` and prints a markdown drift table; the weekly
[`distribution-check.yml`](../.github/workflows/distribution-check.yml) workflow writes the same
table to its Job Summary (cron + manual dispatch - deliberately not `release: published`, which
GITHUB_TOKEN-published releases never fire). The checker only **reads** the inventory; bumping a
pin or editing a channel entry is always a human commit.

**Tiers** describe who controls publication:

| Tier | Meaning | Examples |
|---|---|---|
| 0 | Core registries, published directly by release CI | GitHub Releases, GHCR, Docker Hub, npm |
| 1 | Packaged formats owned by this repo, CI-published | Helm, Homebrew tap, Snap, .deb/.rpm, desktop AppImage |
| 2 | LibreDB-owned copies and listings, bumped by hand | Railway, Koyeb button, Fly.io config, Render Blueprint, Unraid CA template |
| 3 | Upstream community catalogs, bumped via PR | CapRover official, Dokploy, Cosmos, Kubero, Sealos, TrueNAS SCALE |
| 4 | Partner or curated catalogs (not self-serve) | Rancher partner charts, Koyeb catalog, DigitalOcean, Google Cloud Marketplace, winget, Chocolatey, Scoop, Flathub |

**Categories** (`category` on every channel) are the business-facing buckets rendered in
[`docs/CHANNELS.md`](CHANNELS.md): `registries-releases`, `containers`,
`kubernetes-operators`, `package-managers`, `os-desktop`, `paas-catalogs`,
`deploy-recipes`, `cloud-marketplaces`. They are independent of tier (who
publishes). `paas-catalogs` and `deploy-recipes` look similar but answer different
questions: `paas-catalogs` means the platform itself lists LibreDB Studio in its own
catalog, so a user browsing that platform discovers it without visiting this repo;
`deploy-recipes` means we publish a config file or instructions and the platform does
not list us anywhere, so discovery only happens through our repo. There is no `closed`
category: a declined or retired channel is `status: deprecated` with its `category`
unchanged (Flathub is `category: package-managers`, `status: deprecated`) - `category`
describes what the channel technically is, `status` describes its lifecycle, and an
earlier revision that conflated the two (Flathub filed under a `closed` category) is
what produced a false coverage claim in the scorecard.

**Kind** (`kind` on every channel) is the technical shape of the artefact - a Helm
chart, a container image, a curated marketplace listing - and is validated against a
fixed enum in `scripts/distribution-check.mjs` (`CHANNEL_KINDS`). It is independent of
`category`: `kubernetes-operators` (category) spans `helm-chart`, `operator-catalog`
and `partner-catalog` (kind), and `paas-template` (kind) spans both `paas-catalogs` and
`deploy-recipes` (category). Neither axis determines the other, so both are kept and
validated separately rather than collapsed into one.

**Platforms** (`platforms` on every channel, at least one) are the user-facing axis rendered
in [`docs/CHANNELS.md`](CHANNELS.md): `linux`, `macos`, `windows`, `container`, `kubernetes`,
`cloud`. They are independent of both tier (who publishes) and category (which business
bucket). A channel may list several; the matrix always renders them in that canonical order.

**Runtime ownership** (`runtime` on every channel) records who provides the Node.js the server
runs on, which is the axis that decides whether raising `engines.node` is a breaking change for a
channel's users or an invisible build detail (issue #326):

| Value | Meaning | Channels |
|---|---|---|
| `user_supplied` | The user's own `node` executes the payload, so the floor is theirs to meet. A release that raises it is user-visible here and nowhere else. | `npm`, `github-release` |
| `channel_supplied` | The channel provides the runtime - bundled inside the artefact (container image, snap, deb/rpm, Windows zip, Flatpak, the Tauri sidecar), inherited from an image a template deploys, or installed as a declared package dependency (Homebrew's `node@24`). Raising the floor is transparent. | every other channel |

It is deliberately not derived from `kind`: `os-package` covers deb/rpm, which ship a private Node
(`packaging/linux/fetch-node.sh` installs `bin/node` into the payload), while `package-registry`
covers npm, which does not. Issue #326 assumed deb/rpm were user-supplied; the packaging scripts
say otherwise, which is exactly why this is a stated field rather than an inference.

**SLAs** (`update.sla`) state how quickly a channel is expected to follow a release:
`every_release` (bumped as part of releasing), `minor_plus` (bumped for minor releases and
above), `major_only`, `on_demand` (bumped when someone gets to it - the honest default for PaaS
catalog templates).

**Pin strategies:** `local_file` (version lives in files in this repo), `remote_file` (fetched
from an upstream raw URL, best-effort - fetch failures degrade to UNKNOWN and never fail the
run), `probe` (see below), `none` (nothing to measure, stated explicitly with a `note`). The two
regex strategies carry an `extract` pattern with exactly one capture group; when a source yields
multiple *different* matches the channel is reported instead of silently using the first hit.

**Probes** (#182) measure the channels whose served state is not one document a single regex can
read. Each names a `probe` and the `urls` it needs; the URLs live in the inventory rather than in
the script so the unit tests can point them at a local server and the suite never touches the
real network. Probe failures degrade to UNKNOWN exactly like a failed `remote_file` fetch - but a
tag that is *genuinely absent* is DRIFT, not UNKNOWN, which is the whole point: a publish step
that skipped silently must not read as "could not measure".

| Probe | Channel | What it measures |
|---|---|---|
| `ghcr-tag-digest` | `docker-ghcr` | that the digest `:latest` resolves to equals the released version tag's (anonymous pull token - no secret, works from a fork) |
| `dockerhub-tag-digest` | `docker-hub-mirror` | the same digest equality on the mirror; an absent version tag is how an expired `DOCKER_HUB_TOKEN` (whose push step skips silently) becomes visible |
| `snap-store-channel` | `snap` | the `stable` version of every listed architecture, each as its own source, so one lagging build is drift rather than a pass; `edge` may legitimately differ and is ignored |
| `github-dir-max-version` | `winget`, `operatorhub-community`, `okxlin-appstore` | the highest version each named catalog directory enumerates, because none of them publishes a floating "latest" document. Every entry under `pin.urls` is measured as its own source, so the two operator catalogs (operatorhub.io and the OpenShift console, bumped by separate upstream PRs) report separately and a lagging one is drift rather than a pass |

Because a probe resolves versions in code, a channel measured this way needs no `extract`. A
probe that reports several sources (Snap's architectures) reuses the same rule as a multi-file
`local_file` pin: disagreeing sources are drift, with every source shown.

**Strict mode:** `bun run distribution:check --strict` exits non-zero only for `local_file`
channels with `sla: every_release` that are drifted or unmeasurable. Remote catalogs and
`on_demand` templates never gate, so strict is enableable today without first paying off
historical PaaS drift. For the Helm chart the enforcement remains the required `chart:check` CI
gate (#138) - the matrix row is visibility, not a second gate. `--json` emits the rows for
scripting.

#### The inventory also drives the login page

Since [#425](https://github.com/libredb/libredb-studio/issues/425) `channels.yaml` is read by the
product itself, not only by the docs and the drift table. `bun run channels:showcase`
([`scripts/generate-channel-showcase.mjs`](../scripts/generate-channel-showcase.mjs)) emits
[`src/lib/distribution/channels.generated.ts`](../src/lib/distribution/channels.generated.ts) - the
**live** channels, each mapped to one of the login hero's four rows (containers, Kubernetes, PaaS,
packages) by its `category`, plus the platforms those channels cover - and the login page renders
that module. `bun run channels:showcase:check` regenerates it in memory and fails on drift; it runs
in the required `lint-and-build` job next to `chart:check`, so the committed module is always the
inventory.

The consequence worth stating: **flipping a channel's `status` to `live` publishes it on the login
page, with no component edit** - the same one-line edit that already moves it in
[`docs/CHANNELS.md`](CHANNELS.md) and in the drift table. Only `live` reaches the UI, so a `pending`
submission or a `deprecated` listing renders nothing at all, and the count the page states is a
`.length` over that array rather than a written number. The generator refuses to guess: a `category`
with no row mapping throws instead of defaulting, so adding a business bucket to the inventory fails
the gate loudly rather than quietly dropping a channel out of the product's front door.

The channel's **label** on that page is its `short_name` when it has one and its `name` otherwise, so
a channel whose full name is too long for the hero is shortened in `channels.yaml` - never in the
component. The whole point of the generated module is that no channel name is typed into JSX.

#### Turning a channel's automation off

Some channels can be temporarily unable to publish for reasons outside this repository - a package
waiting in community moderation, a listing still under review. Left to fail they make a *published*
release report `failure`, which is worse than not publishing: the run's colour stops meaning
anything. `update.ci_enabled` in `channels.yaml` is the switch:

```yaml
  - id: chocolatey
    update:
      method: ci_publish
      sla: every_release
      ci_enabled: false   # 403 for every version while the first push is in moderation
```

That is the state `chocolatey` carried from 0.9.60 until its approval on 2026-08-24; it is kept
here as the worked example because it is the case the switch was built for.

The release workflow reads it (`distribution-check.mjs --ci-outputs` in the `channels` job, whose
outputs each channel's availability step consults), so **the edit is the whole switch** - no
secret to delete, no workflow change, and the decision is reviewable in a diff next to the
channel's `status` and note. A channel is published only when its flag says `true`, its
`status` is `live`, *and* its secret is present. The status half is what lets a channel be staged
before its account exists: the AUR package landed while the channel was `pending` (#971), and
setting it `live` is what starts its publish job.

Three deliberate constraints:

- **Only optional channels may carry the flag:** the set is
  `SWITCHABLE_CHANNEL_IDS` in [`scripts/distribution-check.mjs`](../scripts/distribution-check.mjs),
  which is the list - it is not restated here, because a copy would go stale
  the next time a channel joins. The core release path (`github-release`, `docker-ghcr`, `npm`, `helm`)
  and the assets `publish-release` requires (`.deb`/`.rpm`, AppImage, the win32 zip) have no
  switch, because one mistyped `false` there would silently ship a release with no npm package or
  no image. `parseChannels` **rejects** the flag anywhere else, so this is enforced, not just
  documented.
- **It is required, never defaulted,** on every channel in that set: CI behaviour for a channel
  has to be a stated decision in this file, not an omission.
- **Failure leaves channels off, never the release blocked.** The `channels` job is
  `continue-on-error`; if it cannot run, its outputs are empty, every gate reads "not true", and
  the optional channels skip while the release publishes normally. A forgotten re-enable surfaces
  in the weekly drift table rather than in a broken release.

Do not confuse it with `status`: `status` describes the channel's listing (`chocolatey` was
`pending` while its first push sat in moderation, even though the zip it points at was built and
required on every release), whereas `ci_enabled` describes only whether release CI may publish
it. The two move together when a listing lands - `winget` went `pending`/`false` to `live`/`true`
in a single edit once #402985 merged, and `chocolatey` did the same on its 2026-08-24 approval. A channel whose listing will never happen is
`deprecated`, not `pending` - `flathub` is the worked example.

**Adding a channel** = one new entry in `channels.yaml` (copy a neighbour of the same tier; the
schema is validated on every run). Set `links.first_pr` to the PR that landed the listing, and
update `links.last_bump_pr` whenever a version-bump PR for that channel merges - it is `null`
until the first post-listing bump and is displayed, not auto-discovered.

**Root-level PaaS configs.** Two tier-2 channels ship their descriptor at the repo root rather
than under `deploy/<provider>/`: [`fly.toml`](../fly.toml) (Fly.io) and
[`render.yaml`](../render.yaml) (Render). This is deliberate, not a stray file - their tooling
auto-detects the config at the working-directory root: `fly launch`/`fly deploy` read
`./fly.toml` (see [docs/FLY.md](FLY.md)) and Render's Blueprint auto-detects `render.yaml`, so
the documented "clone and deploy" flow only works from that location. Catalog-based channels
instead keep whatever they own under `deploy/<provider>/`, because the consumable artifact lives in
an external catalog. Only **CapRover** and **Railway** own a source descriptor there
(`deploy/caprover/libredb-studio.yml`, `deploy/railway/template.json`): the in-repo file is the
source that gets pushed or PR'd upstream, which is why Railway is pinned `local_file`. CapRover is
pinned `remote_file` even so - that pin must measure what the catalog actually serves - and its two
in-repo templates are held to `package.json` by `chart:check` instead: they once fell 45 patch
versions behind the catalog before anyone noticed
([#268](https://github.com/libredb/libredb-studio/issues/268)), and `chart:bump` now moves them with
every release. **Dokploy** and **Kubero** keep only a README there: their descriptors are authored in the upstream catalog repo, so both are pinned `remote_file` and a bump is an upstream PR with nothing to change here.
**Cosmos** keeps only a README there too, and its servapp pulls `:latest`, so it has no pin to bump. **Several catalog channels keep no
descriptor here at all.** Two of them are pinned `remote_file` against the repository that does
hold it - the Sealos template in `labring-actions/templates`, the Unraid CA template in
`libredb/unraid-templates` - and both are documented under
[App catalogs](#app-catalogs-unraid-sealos); TrueNAS SCALE is pinned the same way against
`truenas/apps`, CasaOS against `IceWhaleTech/CasaOS-AppStore`, YunoHost against
`YunoHost-Apps/libredb_studio_ynh`, the [Dokku plugin](#dokku-plugin) against
`libredb/dokku-libredb-studio`, Pethost against `pethost-dev/templates`, where Pethost
authors the template, Umbrel against `getumbrel/umbrel-apps` and Easypanel against
`easypanel-io/templates`. The open Portainer submission has nothing to
pin until its upstream PR merges, and its entry's note names the pin to add on that day.
[Google Cloud Marketplace](#google-cloud-marketplace) and [Railyard](https://railyard.run/templates/libredb-studio) have nothing to pin even in principle: Google holds the artefacts in its Producer Portal and a private Artifact Registry, and Railyard keeps the template on its own side and says it builds `main` at deploy time.
Neither Fly.io nor
Render has a marketplace or template gallery to publish into, which is why the repo file itself is the
deliverable (`pin.strategy: local_file` for the version-pinned `fly.toml`; `none` for
`render.yaml`, which builds from the repo Dockerfile and tracks whatever `main` builds).

**DigitalOcean measures the live listing**, not the Packer workflow's version
input: its `remote_file` pin reads `custom_data.version` from the public
Marketplace page. Drift and unreadable metadata remain visible in the weekly
report without blocking a release. Snapshot builds and Vendor Portal updates
stay manual and on demand; every successful `publish-release` job adds a
versioned build, test, submit and verify checklist to its summary. See the
[DigitalOcean build guide](../deploy/digitalocean/README.md).

#### Staging an upstream catalog change on a fork

Some catalogs take a version bump only as a pull request that a person tested, so release CI prepares the change and stops short of the pull request.
`update.fork` in `channels.yaml` holds what the workflow may do for such a channel.
The set of channels that carry it is `FORK_STAGED_CHANNEL_IDS` in [`scripts/distribution-check.mjs`](../scripts/distribution-check.mjs), and like `ci_enabled` the field is required there and rejected everywhere else.

```yaml
  - id: caprover-official
    update:
      method: upstream_pr
      sla: on_demand
      fork:
        mode: update   # or create_or_update: create a missing fork in the libredb org first
        push: auto     # or manual: a release run validates only, and a member pushes by hand
```

CapRover is the one such channel.
Its catalog's maintainer keeps bumps manual ([caprover/one-click-apps#1334](https://github.com/caprover/one-click-apps/pull/1334#issuecomment-5717266315)), so [`caprover-fork.yml`](../.github/workflows/caprover-fork.yml) stages both templates on `libredb/caprover-one-click-apps` after each release, and a member opens the pull request after testing them; [deploy/caprover/README.md](../deploy/caprover/README.md#releasing-to-the-official-catalog) has the steps.
`docker-build-push.yml` dispatches it once the release images passed their channel E2E.
The workflow reads the settings with `distribution-check.mjs --fork-outputs caprover-official`, pushes only for a `live` channel, and needs the `CAPROVER_CATALOG_TOKEN` secret; without it a run validates and pushes nothing.
It stages the release tag's templates unchanged, because `chart:bump` moves their version with `package.json` and `chart:check` holds every commit to it.
A prerelease is never staged: while `package.json` carries one, `chart:bump` leaves the templates on the last stable version, and the dispatch skips a tag with a suffix.

### Manual steps still open

- **Operator first listings and per-release submissions: done.**
  Submissions are automated, see [Automated submission](#automated-submission).
  What follows is how the first ones landed.
  The controller image was the first half:
  `ghcr.io/libredb/libredb-studio-operator:0.9.59` was built once by manual
  `workflow_dispatch` from the post-merge `main` commit (the `0.9.59` tag
  carries neither `operator/` nor the workflow file, and GitHub only dispatches
  workflows that exist on the chosen ref) and the GHCR package is public, which
  community catalog CI requires. From 0.9.60 on the tag ref carries the
  operator and the normal tag-pinned dispatch chain applies. Both catalogs then
  merged their first listing: the OpenShift console via the FBC bundle PR
  ([community-operators-prod#10497](https://github.com/redhat-openshift-ecosystem/community-operators-prod/pull/10497))
  plus its rendered catalogs
  ([community-operators-prod#10581](https://github.com/redhat-openshift-ecosystem/community-operators-prod/pull/10581)),
  and operatorhub.io via its bundle PR
  ([k8s-operatorhub/community-operators#8794](https://github.com/k8s-operatorhub/community-operators/pull/8794),
  merged 2026-09-08). `operatorhub-community` is `live` accordingly.
  Both catalogs carried only 0.9.59 for weeks after that, which is why the
  per-release submission is now automated; 0.14.1 was the catch-up, landing as
  k8s-operatorhub/community-operators#9219 and community-operators-prod#11106.
  One thing a merge still does not finish: operatorhub.io serves from its own
  index build, which lags by hours.
  `https://operatorhub.io/api/operator?packageName=libredb-studio-operator` is
  the read that answers for it, and it returned "can't find" for hours after
  #8794 merged while a control query for `argocd-operator` returned a full
  record.
- **Snap Store listing screenshots**: the description and icon ship with the snap
  (`snap/snapcraft.yaml`, `public/logo.svg`), but screenshots are a manual upload in the
  Snap Store web UI (https://snapcraft.io/libredb-studio/listing). The snap name is registered
  and `SNAPCRAFT_STORE_CREDENTIALS` is configured - the channel went live with 0.9.52.
- **Website install docs**: the libredb-website documentation must be updated with the new
  channels (npx, Homebrew, .deb/.rpm, Snap) - a cross-repo step and part of issue #111's
  "README and website docs" acceptance criterion (and implicitly of #110/#112/#113).
- **Windows first listings - done.** winget:
  [microsoft/winget-pkgs#402985](https://github.com/microsoft/winget-pkgs/pull/402985) merged on
  2026-07-31. Chocolatey: the 0.9.59 push cleared human moderation on 2026-08-24. Both channels
  are `live` with release-CI updates enabled, per the
  [Windows first-listing checklist](#windows-first-listing-checklist) -
  tracked in [issue #114](https://github.com/libredb/libredb-studio/issues/114).
- **Flathub submission - closed, not shipping.**
  [flathub/flathub#9538](https://github.com/flathub/flathub/pull/9538) was declined on 2026-07-30
  under Flathub's generative AI policy and closed from our side; see
  [Flathub (submission declined)](#flathub-submission-declined). The Flatpak channel is
  [FlatPark](#flatpark-flatpak), live since 0.9.62. The domain-verification file at
  `https://libredb.org/.well-known/org.flathub.VerifiedApps.txt` is served but carries no token,
  since Flathub only issues one after publication. Tracked in
  [issue #232](https://github.com/libredb/libredb-studio/issues/232).
- **Desktop app, remaining channels**: the Tauri v2 wrapper now ships as an AppImage on Linux
  (see [Desktop app](#desktop-app-appimage-debian-package-flatpark)). The macOS `.dmg` plus brew cask, the
  Microsoft Store MSIX and the Tauri updater are still open and need paid signing identities -
  see [`docs/DESKTOP_WRAPPER_SPIKE.md`](DESKTOP_WRAPPER_SPIKE.md).

### Issue close-out notes

Deviations and partial deliveries to record on the tracking issues when closing them, so the
record matches the implementation:

- **#110 (npx)**: the "Works on Linux, macOS, and Windows" acceptance criterion was initially
  NOT delivered for Windows (the launcher exited on `win32` with a Docker pointer); the win32
  path shipped with [#114](https://github.com/libredb/libredb-studio/issues/114) - the npx
  launcher now downloads the win32 zip and runs it with the user's Node runtime.
- **#111 (Homebrew)**: the website half of "Install instructions added to README and website
  docs" is a cross-repo step (see Manual steps above).
- **#113 (Snap)**: closed after the 0.9.52 live validation (store publish from release CI,
  amd64+arm64 on `stable`). Listing screenshots remain a store-side manual upload (see Manual
  steps above); version-bump auto-refresh is observable at the next release.
- **#115 (desktop wrapper spike)**: the written go/no-go recommendation is delivered
  ([`docs/DESKTOP_WRAPPER_SPIKE.md`](DESKTOP_WRAPPER_SPIKE.md)), but the hands-on spike scope
  (Tauri prototype, WebKitGTK/Monaco validation, unsigned PoC builds) was re-scoped into its
  Phase 1 - close as "recommendation delivered, hands-on spike open" and open the Phase 1
  follow-up issue.
- **#118 (Helm AUTH_BOOTSTRAP)**: the chart originally defaulted to strict mode
  (`config.authBootstrap: "off"`), deviating from the issue's "default to the app default (on)"
  wording - generated credentials in centrally collected pod logs are undesirable. This was
  later reversed for the Rancher partner-charts certification, whose repository requires charts
  to be deployable with default values: the chart now defaults to `""` (zero-config bootstrap),
  and strict mode remains available via `config.authBootstrap=off`.
