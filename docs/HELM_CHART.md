# Helm Chart Architecture

This document explains why the chart in `charts/libredb-studio/` renders what it renders.
The [chart README](../charts/libredb-studio/README.md) is the values reference and the install guide, [OPENSHIFT.md](OPENSHIFT.md) and [RANCHER.md](RANCHER.md) cover those platforms, and [CONTRIBUTING.md](../CONTRIBUTING.md#helm-chart-changes) the steps for changing the chart.

## Architecture Decisions

### 1. Security Hardening

The pod runs as uid and gid 1001 with `runAsNonRoot`, the `RuntimeDefault` seccomp profile, no privilege escalation, every capability dropped and a read-only root filesystem.
Three volumes are the only writable paths: `/app/.next/cache` and `/tmp` as emptyDirs, and `/app/data` (`auth-bootstrap.json`, the sample database, the agent ledger), an emptyDir by default and the volume claim when persistence is on.

`serviceAccount.automountServiceAccountToken` defaults to `false` and is written on the pod spec as well as on the ServiceAccount, because the pod field wins: with `serviceAccount.create=false` the namespace's `default` account mounts no token either.
Studio reads the pod's token only for Vault Kubernetes auth (`VAULT_ROLE`); such an install sets the value to `true`, or projects a token through `extraVolumes` and points `VAULT_K8S_TOKEN_PATH` at it.

OpenShift's `restricted-v2` SCC assigns `runAsUser` and `fsGroup` from a per-namespace range and rejects pods that set IDs outside it.
`global.compatibility.openshift.adaptSecurityContext` (default `auto`, the same contract as the Bitnami subchart, so one value covers both) makes the `libredb-studio.podSecurityContext` helper omit `runAsUser`, `runAsGroup` and `fsGroup` where the API server serves `security.openshift.io/v1`, and keeps `runAsNonRoot` and the seccomp profile.
Any uid works, because every writable path is a volume and the entrypoint execs directly when it does not run as root.

### 2. Dockerfile Alignment

| Dockerfile | Chart |
|-----------|-------|
| `EXPOSE 3000/tcp` | `service.targetPort: 3000` |
| `adduser --uid 1001 nextjs` | `podSecurityContext.runAsUser: 1001` |
| `WORKDIR /app` | Volume mounts under `/app/` |
| `mkdir -p data` | `/app/data` volume: PVC when persistence is enabled, emptyDir otherwise |
| `GET /api/db/health` | Startup and liveness probes, and readiness without governance |
| `GET /api/ready` | Readiness under governance |

Liveness stays on `GET /api/db/health`, which depends on nothing, so a governance source that is down never gets a healthy pod restarted.
A server that meets an uncaught exception exits with code 70, and the kubelet restarts the container as it restarts any container that exits; `kubectl logs <pod> --previous` shows the line it logged ([DISTRIBUTION.md](./DISTRIBUTION.md#uncaught-errors-and-restarts)).
`GET /api/ready` ([GOVERNANCE.md](./GOVERNANCE.md#freshness-and-readiness)) answers `200` without governance, and under governance `503` while the snapshot is loading, misconfigured or incompatible, so a pod receives traffic only once it can serve data routes.
It reads only in-process state, so it is as cheap to probe as the liveness path.
Under `governance.enabled` the chart moves the default readiness path to `/api/ready` (section 11), and keeps a readiness probe the operator wrote with another path.

### 3. Storage Modes

- **local** (default): the browser's localStorage only, no server-side persistence.
- **sqlite**: the chart creates a volume claim.
  SQLite is single-writer, so the HPA is not rendered with it, and the install notes warn.
- **libredb**: the chart creates a volume claim, for a LibreDB database file.
  One process at a time can open the store, so the HPA is not rendered with it either, and `replicaCount` above 1 fails the render (`libredbStorageGuard` in `_helpers.tpl`), where SQLite only warns: a second pod could never open the store.
  It needs an application image after 2.7.0, and the chart README says what to do with the lock file a lost pod leaves.
- **postgres**: `postgresql.enabled=true` deploys the Bitnami subchart and writes `STORAGE_POSTGRES_URL` for it, or `secrets.storagePostgresUrl` names an external database.

`postgresql.enabled` with `config.storageProvider` left at `local` makes the effective provider `postgres` (`_helpers.tpl`), so enabling the subchart is enough.
The subchart's Secret follows the Bitnami name, `<release>-postgresql`, and the URL the chart builds is `postgresql://libredb:<password>@<release>-postgresql:5432/libredb_storage`.

### 4. PostgreSQL Subchart Integration

The subchart serves plain TCP unless `postgresql.tls.enabled`, so the chart adds `sslmode=disable` to the URL it builds and none with TLS on.
Its pinned image comes from `docker.io/bitnamilegacy/postgresql`, which receives no security updates, so production installs use an external database.

### 5. Secret Management

`secrets.existingSecret` names a Secret the operator manages (Vault, Sealed Secrets, External Secrets) and skips `secret.yaml`; `secrets.existingSecretKeys` maps the key names.
Otherwise `secret.yaml` holds the values that are set.
In strict mode (`config.authBootstrap=off`) the JWT secret and, with `authProvider=local`, the admin password are required.
In zero-config mode, the default, only the values that are set are written and the app generates the rest at first start.

### 6. ConfigMap / Environment Variables

Most non-sensitive configuration reaches the container through a ConfigMap:

| Variable | Source | Conditional |
|----------|--------|-------------|
| `NODE_ENV` | Fixed `production` | Always |
| `PORT` | `service.targetPort` | Always |
| `HOSTNAME` | `config.bindAddress`, empty by default | Always |
| `NEXT_TELEMETRY_DISABLED` | Fixed `1` | Always |
| `NODE_OPTIONS` | `--max-old-space-size` from `maxOldSpaceSizeMiB` ([section 15](#15-heap-limit)) and a fixed `--max-semi-space-size=8` | Always |
| `NEXT_PUBLIC_AUTH_PROVIDER` | `authProvider` | Always |
| `LOG_LEVEL` | `config.logLevel` | Always |
| `AUTH_BOOTSTRAP` | `config.authBootstrap` | When non-empty (chart default: `""`, omitted) |
| `STORAGE_PROVIDER` | The effective provider (section 3) | Always |
| `STORAGE_SQLITE_PATH` | `config.storageSqlitePath` | When sqlite |
| `STORAGE_LIBREDB_PATH` | `config.storageLibredbPath` | When libredb |
| `PASSKEY_ORIGIN` | `config.passkeyOrigin` | When non-empty |
| `SEED_CONFIG_PATH` / `SEED_CACHE_TTL_MS` | `seedConnections.*`, set on the Deployment, not in the ConfigMap | `SEED_CONFIG_PATH` when `seedConnections.enabled`; `SEED_CACHE_TTL_MS` then or with Kubernetes discovery on, and never in openshift sign-in mode |
| `LLM_PROVIDER/MODEL/API_URL` | `config.llm*` | When set |
| `OIDC_*` | `config.oidc*` | When `authProvider=oidc`; `OIDC_USER_ROLES`, `OIDC_PROMPT`, `OIDC_AUTO_REDIRECT` and `OIDC_LOGOUT_HINT` only when set |
| `AUTH_SESSION_TTL_SECONDS` | `config.sessionTtlSeconds` | When set |
| `STORAGE_POSTGRES_SCHEMA` | `config.storagePostgresSchema` | When non-empty |
| `LIBREDB_ENABLED_PROVIDERS` | `config.enabledEngines` ([section 18](#18-engines-in-use)) | When it names an engine |
| `GOVERNANCE_*` | `governance.*` (section 11) | When `governance.enabled` |

`extraEnv` renders into the container's `env:` list, which wins over the ConfigMap's `envFrom`, so it overrides any row; overriding `PORT` that way leaves the `http` port and the probes on `service.targetPort`, and the pod never becomes ready.
`HOSTNAME` is written empty on purpose: empty tells the image's entrypoint to choose the bind address itself ([DISTRIBUTION.md](./DISTRIBUTION.md#network-exposure-bind-address)), and writing the key keeps a pod name the runtime injects as `HOSTNAME` from reaching the server.
Kubernetes never checks what the container bound, so an IPv4 `config.bindAddress` behind a dual-stack Service leaves the Service's IPv6 address refusing connections while the pod reports ready; `NOTES.txt` warns on that pairing.

The chart follows the application's zero-config default, so a default-values install works, which certified catalogs such as the Rancher partner charts require.
The Deployment therefore references only Secret keys that exist: `JWT_SECRET`, `ADMIN_PASSWORD`, `USER_EMAIL` and `USER_PASSWORD` render only when their value is set or `existingSecret` is used.
A mandatory `secretKeyRef` is kept for the cases where a missing key is an error: strict mode with `authProvider=local`, and `secrets.oidcExistingSecret`, whose `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` references stop the pod rather than start Studio without its client credentials.
The bootstrap behaviour itself is documented once, in the [chart README](../charts/libredb-studio/README.md#auth-bootstrap-zero-config-vs-strict).

### 7. Pod Restart on Config Change

The pod template carries `checksum/config` and `checksum/secret` annotations over the rendered ConfigMap and Secret, so a changed value rolls the pods.

With a volume claim on `/app/data` (`persistence.enabled`, or `config.storageProvider` `sqlite` or `libredb`, which turns it on) and one replica, the Deployment gets `maxSurge: 0` and `maxUnavailable: 1`: the old pod stops before the new one starts.
The Kubernetes default keeps the old pod until the new one is ready, and the new one can never mount an exclusive claim the old one holds (a ReadWriteOnce volume attached to another node, or a ReadWriteOncePod claim), so the rollout would wait until `helm --wait` gives up.
Every Rancher-mode install has that shape.
The cost is a short outage on each upgrade or restart.
The type stays `RollingUpdate`, because a server-side apply (Helm 4, Rancher's Apps page) cannot remove the `rollingUpdate` field the API server defaulted on an installed Deployment, so a change to `Recreate` would be refused.
More than one replica shares the claim, which needs ReadWriteMany, and keeps the default; `tests/unit/helm-chart-rollout-strategy.test.ts` pins both.

### 8. Seed Connections

`seedConnections.enabled` needs a source: inline `seedConnections.config` (rendered into `seed-configmap.yaml`), `existingConfigMap`, or `existingSecret`, which refuses the other two beside it; with none the render fails, rather than ship a Deployment that mounts an object that does not exist.
The file is mounted at `/app/config/<seedConnections.configMapKey>` and `SEED_CONFIG_PATH` names it.
Credentials the seed file references resolve from the environment or Vault at runtime, so they stay out of the ConfigMap.

### 9. Agent Runtime

The agent has no on-switch: the app derives whether it can run from a configured model and a writable ledger ([AGENT.md](AGENT.md)), so the chart writes as little as it can.

- `agent.enabled` unset writes no `LIBREDB_AGENT_ENABLED`; `false` writes the off-switch, quoted because `EnvVar.value` is a string.
- The chart writes `WORKFLOW_LOCAL_DATA_DIR=/app/data/workflow`, inside the volume mounted on `/app/data` in every render, so an install pinned to an older `image.tag` whose Dockerfile lacks that default still gets a writable ledger under `readOnlyRootFilesystem`.
  `tests/unit/helm-chart-agent.test.ts` holds the two copies equal; the chart writes it before `extraEnv`, so an operator can move it.
- A release where an agent could run and more than one replica is asked for fails the render, because the default ledger takes file locks on each pod's own `/app/data`, and the one backend that lifts that (`@workflow/world-postgres`) is not in the published image.
  "Could run" means an inline `secrets.llmApiKey`, `config.llmProvider` set to a key-optional provider (`ollama`, `custom`), or `agent.enabled=true`, so a multi-replica install with no AI keeps rendering.
  The guard cannot read `secrets.existingSecret`, `extraEnvFrom` or `extraEnv`, nor a model an administrator saved on Admin, Settings, and the chart README and the helper's comment say so.
- Run history lives in that ledger, so with `persistence.enabled=false` it goes with the pod; `values.yaml`, the chart README and `NOTES.txt` say so.

### 10. MCP Server

The MCP server is off by default ([MCP.md](MCP.md)), and `mcp.enabled: false` writes no `LIBREDB_MCP_*` variable, so the endpoint answers 404 unless an administrator turned MCP on on Admin, Settings.
`mcp.enabled: true` writes `LIBREDB_MCP_ENABLED`, `LIBREDB_MCP_URL`, `LIBREDB_MCP_TOKEN_LABEL` and `LIBREDB_MCP_TOKEN_TTL_DAYS` as strings, before `extraEnv`.
Without `mcp.url` or `mcp.tokenLabel` the render fails, because the app accepts no token without them and only the operator knows the public address, its TLS termination and its base path.
The block is read through `default dict`, so a values set that predates it, as `--reuse-values` carries, keeps rendering; `tests/unit/helm-chart-mcp.test.ts` pins these rules.

### 11. Governance

Governance is off by default: the chart writes no `GOVERNANCE_*` variable, mounts no keyring and keeps readiness on `/api/db/health` until `governance.enabled` is true ([GOVERNANCE.md](./GOVERNANCE.md)).
Enabled, it wires what [Studio configuration](./GOVERNANCE.md#studio-configuration) describes:

- The ConfigMap carries `GOVERNANCE_SOURCE=postgres`, `GOVERNANCE_POSTGRES_SCHEMA` (default `bridge`), `GOVERNANCE_PRIVATE_KEYS_FILE`, `GOVERNANCE_ALLOWED_ENGINES` and, only when set, `GOVERNANCE_REFRESH_MS` and `GOVERNANCE_MAX_STALENESS_MS`.
- `GOVERNANCE_POSTGRES_URL` is a mandatory `secretKeyRef` to the chart's Secret or `secrets.existingSecret`, under the key `governance-postgres-url`.
- The keyring comes from the same Secret, key `governance-private-keys`, as one file at `/etc/libredb/governance/keyring.json` in a read-only volume with `defaultMode` 0400, never as an environment variable.
  The file is root-owned and the kubelet adds group read for `podSecurityContext.fsGroup`, which is how uid 1001 reads it, so the render fails without an `fsGroup` unless the OpenShift adaptation assigns one.
- Readiness moves to `/api/ready`; liveness and startup stay on `/api/db/health`.

**Instance id.** `GOVERNANCE_INSTANCE_ID` is `governance.instanceId`, or the chart's fullname when it is empty, so a rollout updates the same heartbeat row.
With more than one replica each pod reports its own name through the downward API, since one shared id would merge their heartbeats, and a set `governance.instanceId` fails the render.

**Render guards.** A values set the boot preflight would refuse fails the render, naming the value: `authProvider` other than `oidc`, an empty `config.oidcRoleClaim`, `config.oidcUserRoles`, `config.storagePostgresSchema` or `governance.allowedEngines`, a governance URL or keyring with neither an inline value nor `secrets.existingSecret`, `seedConnections.enabled`, `mcp.enabled`, `agent.enabled=true`, a set `config.oidcRolePrefix` or `config.allowCustomConnections=true`, a set `secrets.adminPassword` or `secrets.userPassword`, or an `extraEnv` entry whose name starts with `GOVERNANCE_`.
The chart also takes no `ADMIN_PASSWORD`, `USER_EMAIL` or `USER_PASSWORD` from `secrets.existingSecret` under governance.

**Replicas.** Studio keeps interactive transactions, rate limits and per-user providers in process memory, so `replicaCount` above 1 or `autoscaling.enabled` renders only with `stickySessions.enabled=true`.
That value only records that cookie affinity is configured at the ingress or load balancer, which owns it: the chart renders no affinity annotation.

`tests/unit/helm-chart-governance.test.ts` pins these rules, and the block is read through `default dict`.

### 12. Rancher mode

A Rancher-mode install sets values that every other install leaves alone, and a default install renders none of their objects ([RANCHER.md](RANCHER.md#rancher-mode-values), [SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md#kubernetes-access-review)).

- The access review's only right is `create` on `subjectaccessreviews`, through a ClusterRole and binding named `<namespace>.<fullname>-access-review`, cluster-scoped like the `NavLink`, so the namespace in the name keeps two releases apart.
  The reviews use a projected token of Studio's ServiceAccount with the cluster's CA from `kube-root-ca.crt`, so the pod's own token mount stays off and the token never outlives `accessReview.tokenExpirationSeconds`.
- The discovery exporter is a second Deployment from Studio's image with a ServiceAccount of its own, so Studio's process never holds a token that can read a database Secret.
  Its pods carry the component `discovery-exporter` and a name of their own, so Studio's Service, PodDisruptionBudget and NetworkPolicy never select them, and its Role and RoleBinding in each discovered namespace are named `<namespace>.<fullname>-discovery`, so two releases of one name may discover the same namespace.
- With `networkPolicy.enabled`, the review opens egress on 6443 as well as 443: a policy is matched after kube-proxy rewrites `kubernetes.default.svc` to the API server's endpoint, which listens on 6443 on RKE2, k3s and kubeadm.
- The export Secret is rendered with no `data`, so Helm's three-way merge leaves what the exporter wrote alone on every upgrade, and the exporter never has to create it.
  Studio mounts the whole Secret, because a projection of a key that does not exist yet would keep the pod from starting.

**Render guards.** `rancherModeGuards` in `_helpers.tpl` refuses every values set the access review's boot check refuses (`src/lib/kubernetes-access/preflight.ts`), the namespace's default ServiceAccount or the exporter's as the review's account, an `accessReview.signIn` Studio cannot parse, discovery with no namespace or under governance, an `extraEnv` entry that would override a variable the chart writes for either, and more than one replica or autoscaling with either on, since the groups record and the caches live in one process.
With the review on, the chart takes no `ADMIN_PASSWORD`, `USER_EMAIL` or `USER_PASSWORD` from `secrets.existingSecret`.

**Apps form.** `questions.yaml` asks for the Rancher-mode values and the engines in use, and `tests/unit/helm-chart-rancher-questions.test.ts` holds every question to a key of `values.yaml` with the same type and default.

**OLM operator.** The operator does not offer Rancher mode: its role grants no `ui.cattle.io` `NavLink`, no ClusterRole or ClusterRoleBinding and no read on CloudNativePG Clusters, so it cannot create the review's binding, and the API server refuses the exporter's Roles as an escalation.

`tests/unit/helm-chart-rancher-mode.test.ts`, `helm-chart-rancher-access-review.test.ts` and `helm-chart-rancher-discovery.test.ts` pin these rules.

### 13. OpenShift sign-in mode

`authProvider: openshift` renders what Studio's openshift sign-in reads (`src/lib/openshift-auth/config.ts`), keyed on that one value rather than a separate switch ([OPENSHIFT.md](OPENSHIFT.md#the-charts-openshift-mode)).

- Studio's ServiceAccount is the OAuth client, so it must be an account the chart creates and annotates, never the namespace's `default`.
- The client secret is a projected token of that account with the audience `libredb-studio-oauth-client`, which the API server does not accept, so the secret cannot call the API; the pod's own token mount stays off.
- No review ClusterRole or `system:auth-delegator` binding renders, because every review, the admin check included, runs with the signed-in user's own token.
- The chart writes no session lifetime or review cache unless a value asks, and never `SEED_CACHE_TTL_MS`, so the app's defaults for the mode stand.
- With discovery on, `ALLOW_CUSTOM_CONNECTIONS` defaults to `false` and the NetworkPolicy renders unless `networkPolicy.enabled` is `false`, because a user's own connection would otherwise reach any database the pod reaches, past the review.
  `networkPolicy.enabled` defaults to unset (`null`), so an upgrade with `--reuse-values` from a chart that carried `false` keeps the opt-out, and the install notes warn.

**Render guards.** `openshiftModeGuards` in `_helpers.tpl`, included in `deployment.yaml` right after `authProviderGuard`, refuses every values set the openshift preflight refuses or the mode cannot run, naming the value: no Route or no fixed Route host, an account the chart does not create, more than one replica, an identity provider role claim, MCP, the agent, the access review's own values, inline passwords, governance, a hand-wired `openshift-oauth` volume or mount, a mounted API token or, with discovery on, the exporter's account as Studio's, an OAuth redirect annotation beside the chart's two, under the operator an `extraEnv` admin target, and an image tag that is a version at or below 1.1.0, the last release without the mode.
Three guards hold in every sign-in mode: `authProviderGuard` refuses an `extraEnv` `NEXT_PUBLIC_AUTH_PROVIDER` naming another mode than `authProvider`, which every guard keys on; `discoveryOnOpenShiftGuard` refuses discovery with `oidc` sign-in where `config.openshift.io/v1` is served; and under `operator.managed`, `clusterStudioNamespaceGuard` lets the discovery template, the ConsoleLink, the access review's ClusterRole and binding and the Rancher NavLink render a cross-namespace or cluster-scoped object only for the release in `operator.clusterStudioNamespace`, which the operator sets to its own namespace, the only one it reconciles.
Under `operator.managed`, `operatorServiceAccountGuard` also refuses `serviceAccount.create=false`, because Studio's pod shares the operator's namespace and must never run as another account there.

**ConsoleLink.** `consolelink.yaml` renders the link only where `console.openshift.io/v1` is served or forced, and only for a host the release's Route or Ingress serves.
With discovery on, the `ApplicationMenu` link is the locator, named `libredb-studio` with the label `app.kubernetes.io/name: libredb-studio`; any other link takes the name `<namespace>.<fullname>` without that label.
No reader role ships: the console already lets every authenticated user read ConsoleLinks.

`tests/unit/helm-chart-openshift-mode.test.ts` pins these rules.

### 14. OpenShift console plugin

`openshift.consolePlugin` renders the server of the OpenShift console plugin and its cluster-scoped ConsolePlugin from `console-plugin.yaml` ([OPENSHIFT.md](OPENSHIFT.md#the-console-plugin)).
The plugin, built in its own repository, lists the database resources the signed-in user may list and opens one in Studio, which it finds through the locator ConsoleLink `libredb-studio`; it reads no Secret, and Studio reviews again with the user's own token.

**Values.** The block is closed: any key the [values reference](../charts/libredb-studio/README.md#configuration-reference) does not list, an enable switch or a patcher image included, fails the schema, and `image` must be a whole reference pinned by digest.
Under the operator, `operator/watches.yaml` pins `namespace` to the operator's own namespace (`$WATCH_NAMESPACE`), which is the cluster Studio namespace, and `image` to `$RELATED_IMAGE_PLUGIN`, so a `LibreDBStudio` can neither move the server nor swap its image.

**Objects.** A ServiceAccount, Deployment, Service and NetworkPolicy named `libredb-studio-console-plugin` in the plugin namespace, and the ConsolePlugin `libredb-studio` with a Service backend on 9443, `i18n.loadType: Preload`, no `proxy` and no `contentSecurityPolicy`.
The names are fixed whatever `nameOverride` or `fullnameOverride` say: the ConsolePlugin is a cluster-wide singleton, so a second release collides on it and Helm's ownership check refuses the install.
The Deployment runs as its own ServiceAccount with no token, the restricted security context, a read-only root, the service CA's serving certificate at `/var/cert` and an emptyDir at `/tmp`, and no command, arguments or environment: the image bakes its nginx configuration in, which logs no request header.

**Guards.** `consolePluginGuards` in `_helpers.tpl`, in this order, each naming the value to change:

1. `console.openshift.io/v1` not served and `global.compatibility.openshift.apis` not `force`.
2. Under the operator, a release outside `operator.clusterStudioNamespace` (`clusterStudioNamespaceGuard`).
3. An empty `namespace`; under the operator an unset `WATCH_NAMESPACE` empties `operator.clusterStudioNamespace` too, so guard 2 answers first.
4. On the Helm path, the release's own namespace.
   Under the operator, any namespace other than `operator.clusterStudioNamespace`, the operator's own namespace and, after guard 2, the release's: the server shares that namespace with the cluster Studio, which only cluster admins write.
5. A namespace `discovery.kubernetes.namespaces` lists.
6. On both paths, the plugin namespace, and on the Helm path also the release's namespace, when `lookup` finds it carrying `openshift.io/requester`, which the default project request template sets on every project made through a project request and whose requester administers it; skipped where `lookup` returns nothing (`helm template`, a client-side dry run, a namespace that does not exist yet), and blind to a requested project whose custom project request template drops that annotation.
   With the plugin on, the release's namespace falls under the cluster Studio namespace rule ([OPENSHIFT.md](OPENSHIFT.md#the-cluster-studio-namespace)): only cluster admins may hold RoleBindings there.
   Under the operator the two are one namespace, the operator's own, and the operator's ClusterRole already holds `get` on namespaces.
7. A release that renders no locator: discovery off, or no `ApplicationMenu` console link.
8. An empty `image` (and under the operator, an unset `RELATED_IMAGE_PLUGIN`).
9. A `nameOverride`, `fullnameOverride` or release name that gives Studio the server's name `libredb-studio-console-plugin`: Studio's selector labels would then match the server's pods, and under the operator its objects would take the server's names in the same namespace.

Guards 4 to 6 share one reason: the console sends every console user's token to the server and runs the plugin in every console session, so whoever may change that Deployment holds both, and the namespace must be one only cluster admins write.
On the operator path that is the operator's namespace itself: whoever writes it already controls the operator, Studio's ServiceAccount there holds no right on the server's objects, Studio's pod mounts no API token by default, and, by guard 9, the server's selector labels match none of Studio's.

**NetworkPolicy.** The server's policy selects exactly its pods and admits only the `openshift-console` namespace on TCP 9443, with no egress rule: while no other NetworkPolicy and no AdminNetworkPolicy allow rule selects those pods (policies add up), a compromised server cannot send what it receives anywhere.

**No enable Job.** The chart renders no Job, ClusterRole or ClusterRoleBinding for the plugin.
A hook Job that patches `consoles.operator.openshift.io` would need a ServiceAccount bound to `patch` on the console configuration, and the Helm the console embeds before v3.19.0 deletes only the failed hook when a later hook fails, leaving that binding behind, where `helm uninstall` never removes it.
Turning the plugin on changes every console session, so a cluster admin does it once, on the console's Console plugins page, with the patch the install notes print, or with the operator's install form toggle.

`tests/unit/helm-chart-openshift-plugin.test.ts` pins these rules.

### 15. Heap limit

The ConfigMap writes `NODE_OPTIONS` as `--max-old-space-size=<maxOldSpaceSizeMiB> --max-semi-space-size=8`.
`maxOldSpaceSizeMiB` is V8's old-space limit, one explicit value set together with `resources.limits.memory` from the table below; the chart computes nothing from the memory limit.
The image without the chart sets none, and Node.js derives it from the container's memory ([MEMORY.md](MEMORY.md)).
`--max-semi-space-size=8` is fixed: without it V8 grows the young generation to 64 MB or more at start-up and after bursts and keeps it resident, and with it the server is ready at about 190 MB instead of about 240 MB.

| `resources.limits.memory` | `maxOldSpaceSizeMiB` |
| --- | --- |
| `512Mi` | `384` |
| `1Gi` (default) | `640` (default) |

The chart refuses a `maxOldSpaceSizeMiB` that is not below `resources.limits.memory`, as `512Mi` alone is beside the default heap: set both.
It checks nothing without a limit, or with one in a form it does not parse, such as `0.5Gi`.
A namespace with a quota on `limits.memory` needs 1 GiB for each replica, 512 MiB more than up to chart 0.1.145.
The pod of `helm test` has the same limit while it runs, and so has a pod that a rolling upgrade starts beside the old one.

Measured with 42 bundled packages and 100 signed-in users working on ten of the bundled engines, SQLite among them:

- `512Mi` with `384` carries those users from about 12 API requests a minute per user, the rate a browser trace measured, up to the default rate limit of 200 requests a second; in a `--memory 512m` container the cgroup peaked at 342 MiB with no error or restart, and the live heap stayed near 125 MB.
- `1Gi` with `640` also carries about 150 installed packages beyond the bundled 42, or governance with 100 users: each was measured over 512 MiB at the rate limit.
- Each installed package adds about 0.8 MB of live heap, 0.9 MB of resident memory and 7 ms of boot.
- After a burst the resident memory stays near its peak while the server is idle, so size the limit on the peak.

Under governance the databases' connection limits bind before memory: each user holds up to five connections per governed connection, and at 100 requests a second 100 users filled Postgres's 100 and MySQL's 151, so size each database's `max_connections` for that or keep the request rate low.
A limit not in the table has not been measured.
The default memory request, `384Mi`, is what an idle server with 100 signed-in users holds.
`tests/unit/helm-chart-heap.test.ts` pins the rendered value, the refusal and the request.

### 16. Provider install

`providers.install` installs a provider set from the npm registry at every pod start, so the server runs provider packages its image does not bundle ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-a-package)).
It is off by default, and a default render has no init container, volume, ConfigMap, annotation or variable of it.

**Objects.** Enabled, the chart renders:

- the ConfigMap `<fullname>-provider-set`, with `set.json` and, when `providers.install.grants` is not empty, `grants.json`;
- the init container `install-providers`, from Studio's own image, running `libredb-studio providers install --set /etc/libredb-providers/set.json --out /providers/set-<digest> --owned-out`, with `--grants` when there are grants;
- the emptyDir `providers` (`providers.install.sizeLimit`, `128Mi`; the 42 published provider packages take 26 MiB installed), read-write in the init container and read-only in Studio's container at `/providers`;
- `LIBREDB_PROVIDERS_DIR=/providers/set-<digest>` in Studio's container, and the pod annotation `checksum/provider-set`, so a set change rolls the pods.

The digest is the sha256 of `set.json`, the set's JSON with its keys sorted and no whitespace.
The init container runs non-root with a read-only root, no privilege escalation, no capabilities and `TMPDIR` on the emptyDir, and takes none of Studio's environment, so the image's own `LIBREDB_BUNDLED_PROVIDERS_DIR` stands.
A restarted init container finds the emptyDir as the earlier run left it, and `--owned-out` removes that run's leftovers before it installs again.

**A package the image ships.** A set may name a package that the image bundles, as after an upgrade of Studio, and the pod still starts.
Studio's own copy is used, and the init container installs the other packages and names the package with both versions, and each grants row it does not use, in its log.
Read it there (`kubectl logs <pod> -c install-providers`): the Provider packages table under Admin, Engines knows no set that comes from values.

**Render guards.** `providersInstallGuards` in `_helpers.tpl` fails the render, naming the value, for a set that names no package, an `extraEnv` entry `LIBREDB_PROVIDERS_DIR`, and an image tag at or below 2.0.0, the last release whose image has no `providers install`; a tag that is not a semver is accepted.

**Init container memory.** The default request is the 10-package peak and the limit the 38-package peak times 1.5, each rounded up to a multiple of 64 Mi: a request of `320Mi` memory and `100m` CPU, and a limit of `640Mi`.
Each peak is the `memory.peak` of a cgroup holding the installer and its child admission, with the page cache they fill, starting from a cold page cache as on a node that has not read the image yet:

| Packages in the set | `memory.peak` | Installer's own peak resident memory |
| --- | --- | --- |
| 2 | 253 MiB | 152 MiB |
| 10 | 319 MiB | 191 MiB |
| 38 | 419 MiB | 247 MiB |

A set larger than 38 packages needs a measured raise of `providers.install.resources.limits.memory`.

**Registry outage.** The installer has no cached fallback: when a registry read fails it exits 3, names the URL and writes nothing, and Studio's container does not start.
In a rolling update the old pods keep serving, less the share `maxUnavailable` lets the update stop; with one replica on a volume claim the old pod stops first (section 7), so nothing serves until the registry answers.
A derived image or a volume installed once needs no registry at start ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-a-package)).

**NetworkPolicy.** The init container reads `https://registry.npmjs.org` on TCP 443, which the chart's policy already allows to every address; a cluster whose own policies narrow egress must allow it.

With `config.enabledEngines` set, a package none of whose engines it names is installed and not loaded (section 18).

`tests/unit/helm-chart-providers-install.test.ts` pins these rules.
`providers.install` and `providers.screen` (section 17) exclude each other.

### 17. Provider install screen

`providers.screen` lets a Studio admin install provider packages from the admin screen ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-from-the-admin-screen)).
The server keeps the provider set in its store, and every pod start installs the desired set afresh from the npm registry, running the installer as a child inside Studio's own container.
It is off by default, and a default render has no variable, volume, ConfigMap or annotation of it.

**Objects.** Enabled, the chart renders in Studio's container:

- `LIBREDB_PROVIDER_INSTALL=store` and `LIBREDB_PROVIDER_INSTALL_DIR=/providers`;
- `LIBREDB_DATA_PERSISTENCE`, `persistent` when `/app/data` is a claim (`persistence.enabled`, or SQLite or LibreDB storage) and `ephemeral` otherwise, which the screen's restart cost reads;
- the emptyDir `providers` (`providers.screen.directory.sizeLimit`, `64Mi`), mounted read-write at `/providers`, where each pod installs into `/providers/<pod name>/`;
- with `providers.screen.grants`, the ConfigMap `<fullname>-provider-grants` holding `grants.json`, mounted read-only at `/etc/libredb-provider-grants`, `LIBREDB_PROVIDER_GRANTS_FILE` naming it, and the pod annotation `checksum/provider-grants`.

No volume claim is offered: every boot installs afresh and trusts no directory an earlier boot left, so a volume would save no registry read.
The screen never writes grants; the values are their only source.

**Render guards.** `providersScreenGuards` in `_helpers.tpl` fails the render, naming the value, for an effective storage provider other than `sqlite`, `libredb` or `postgres`, since the set is kept in the server store; `providers.install.enabled` or `governance.enabled` beside it; an image tag at or below 2.0.0, by the tag rule of section 16; `resources.limits.memory` below `1088Mi` in a form the chart parses (an integer with `Ki`, `Mi`, `Gi`, `Ti`, `K`, `M`, `G`, `T` or none; another form and no limit are accepted); no `startupProbe`, or `failureThreshold` times `periodSeconds` below 180 s; and with the screen on, an `extraEnv` entry `LIBREDB_PROVIDERS_DIR` or `LIBREDB_DATA_PERSISTENCE`.
In every render it also fails for an `extraEnv` entry `LIBREDB_PROVIDER_INSTALL`, `LIBREDB_PROVIDER_INSTALL_DIR` or `LIBREDB_PROVIDER_GRANTS_FILE`, which only `providers.screen` writes, and `LIBREDB_PROVIDER_INSTALLER`, which is the image's own.
The chart raises neither the memory limit nor the startup probe: the operator sizes the pod.
More than one replica needs no rule of its own: each pod has its own emptyDir, and the chart's rules for the JWT secret and the single replica of SQLite and LibreDB storage already apply.

**Measured floors.** The memory floor is 1.5 times the highest measured peak, rounded up to a multiple of 64 Mi; the size limit is 1.5 times the highest measured size on disk, rounded up; the startup floor is 1.5 times the longest measured boot, but never under 180 s, the installer's 120 s deadline plus the 60 s the default probe gives a boot ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-from-the-admin-screen)).

| Set | Boot to ready (s) | `memory.peak` after boot (MiB) | Each trial (s) | `memory.peak` after two trials (MiB) | Installed set | Install directory at its fullest |
| --- | --- | --- | --- | --- | --- | --- |
| 10 packages | 4.75, 4.38, 4.50 | 339, 352, 350 | 3.7 to 4.2 | 457, 471, 474 | 3.9 MiB | 7.8 MiB |
| 38 packages | 22.56, 17.52, 14.17 | 480, 476, 502 | 11.8 to 13.5 | 661, 650, 706 | 21.3 MiB | 42.5 MiB |

Each run booted the standalone server with an old space of 384 MiB and SQLite storage from a cold page cache, then ran two plans, each a trial of one set, with an apply between them; no request load ran beside them, and the floor's margin covers section 15's load.
A set larger than 38 packages needs a measured raise.

**Restart cost.** An applied change only writes the store, and each pod installs it at its next start; the chart restarts nothing, so run `kubectl rollout restart deployment/<fullname>` once the screen's rollout view asks for a restart.
With one replica on a volume claim the old pod stops first (section 7), so the restart is an outage of a boot and its install.
With `LIBREDB_DATA_PERSISTENCE=ephemeral` and zero-config bootstrap, a new pod signs everyone out and generates a new admin password.
Every pod start, an eviction, a drain or a scale-out included, installs the desired set, so replicas can differ until a planned restart; the rollout view shows each.

**Registry outage.** Unlike section 16, a failed install does not hold the pod: the server starts, serves its bundled packages only, logs the failure at error and names it in the admin and rollout views as `install-failed`, and no boot retries it.

**NetworkPolicy.** Studio's container reads `https://registry.npmjs.org` on TCP 443, which the chart's policy already allows, as in section 16.

With `config.enabledEngines` set, a package none of whose engines it names is installed and not loaded (section 18).

`tests/unit/helm-chart-providers-screen.test.ts` pins these rules.

### 18. Engines in use

`config.enabledEngines` names the engines an install uses, as connection type ids separated by commas, and the ConfigMap carries it as `LIBREDB_ENABLED_PROVIDERS` ([PROVIDER_HOST.md](PROVIDER_HOST.md#choosing-the-engines)).
The default chart keeps connections in the browser, so its server has no store in which an administrator could save a choice, and the values are the place to make it.

- Empty, blank, or commas and spaces alone write nothing, so the install renders as it did before the value existed.
  With browser storage every engine is then in use, and with server storage those of the page Admin, Engines, which under governance is every one.
  A store that a new install creates begins with the list of [PROVIDER_HOST.md](PROVIDER_HOST.md#the-engines-a-new-server-begins-with), unless the install brings seed connections or discovery.
- Any other text is written as given.
  The chart knows no engine: the server skips an id it does not know and names it in the log and on the admin page, and when it knows none of them it refuses every connection.
- Another list changes `checksum/config`, which rolls the pods (section 7), and no annotation of its own is needed.
- While the value is set, Admin, Engines is read-only.
- It needs an application image after 2.9.0.
  An earlier one refuses connections of the other engines but still loads and shows them, and one id it does not know refuses every connection.
  The chart does not refuse an older `image.tag`.

**Render guard.** `enabledEnginesGuard` in `_helpers.tpl` fails the render when an `extraEnv` entry `LIBREDB_ENABLED_PROVIDERS` stands beside the value, since the entry would win over the ConfigMap and leave the value without effect.
The entry alone keeps working.

**Other values.** The chart compares the list with none of them:

- `providers.install` and `providers.screen`: a package none of whose engines is named is not loaded, and the log and Admin, Engines name its engines as not in use.
- `governance.allowedEngines`: it decides which governed connections Studio admits, and of those the ones of an engine not in use are left out.
- `seedConnections` and `discovery.kubernetes`: a seed connection of an engine not in use is listed as not in use, and a discovered database of one is skipped with that reason.

A `LibreDBStudio` resource takes the same value under `spec.config`.

`tests/unit/helm-chart-enabled-engines.test.ts` pins these rules.

## Versioning

`Chart.yaml` `version` is the chart's own SemVer, and `appVersion` is the application image it deploys, always equal to `package.json`'s version.
`bun run chart:bump` moves `appVersion`, the default image and the chart README's `--version` examples, and raises `version` by a patch when it tracks an application release.
A change to a packaged chart file needs a `version` that has not been released, because publishing a released version again would rewrite its index digest and OCI content; when the current one is released, raise `version` by hand and run `bun run chart:bump`, which then sets the README examples ([CONTRIBUTING.md](../CONTRIBUTING.md#helm-chart-changes)).
`bun run chart:check`, inside the required `Lint, Typecheck and Build` check, refuses both drifts.

### Versioning policy: version and appVersion stay independent (researched 2026-07)

Lockstep (`version` equal to `appVersion`) works only when chart-only releases never happen.
Here a chart-only fix would then either wait for the next application release or force one through every distribution channel, whose releases are immutable.
A prerelease suffix is no way out: it sorts below the version it suffixes, and Helm hides prereleases by default.
The application version stays visible wherever it matters: the `APP VERSION` column of `helm search repo`, ArtifactHub, and the `artifacthub.io/images` annotation.

A release candidate of the application (`x.y.z-rc.N`) publishes no chart, so `helm install` and every catalog that takes the newest chart stay on the last release; to try a candidate, install the chart with `--set image.tag=<candidate>`.

The two tag series share one GitHub repository, so `helm-release.yml` publishes every chart release with `gh release edit --latest=false`, and the repository page, the REST `releases/latest` endpoint and the GraphQL `latestRelease` field all name the application release.
A catalog that instead takes the first entry of the unordered releases list shows a chart version as the application version; send its maintainer to `latestRelease`, and never mark chart releases as prereleases, which would be false and would hide them from `helm search`.
