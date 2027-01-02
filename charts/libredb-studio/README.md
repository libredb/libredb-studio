# LibreDB Studio Helm Chart

[![Artifact Hub](https://img.shields.io/endpoint?url=https://artifacthub.io/badge/repository/libredb-studio)](https://artifacthub.io/packages/search?repo=libredb-studio)

Web-based SQL IDE for cloud-native teams, for PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, ClickHouse and many more engines.
Each engine is served by a provider package the image bundles, and [docs/DATABASE_PROVIDERS.md](https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md) lists them all.
Why the chart renders what it renders is in [docs/HELM_CHART.md](https://github.com/libredb/libredb-studio/blob/main/docs/HELM_CHART.md).

## Prerequisites

- Kubernetes >= 1.26
- Helm >= 3.12

## Quick Start

```bash
# Add the Helm repository
helm repo add libredb https://libredb.org/libredb-studio/
helm repo update

# Zero-config install: first-run admin credentials are generated automatically
helm install libredb libredb/libredb-studio

# Retrieve the generated admin credentials from the pod log
kubectl logs deployment/libredb-libredb-studio | grep -A 4 "generated admin credentials"

# Access via port-forward
kubectl port-forward svc/libredb-libredb-studio 3000:80
# Open http://localhost:3000
```

For production, set your own secrets instead of generated ones:

```bash
helm install libredb libredb/libredb-studio \
  --set secrets.jwtSecret=$(openssl rand -base64 32) \
  --set secrets.adminPassword=MyAdmin123
```

With Terraform, the `helm` provider's `helm_release` resource installs the chart with these values.

### OCI Registry Install

```bash
helm install libredb oci://ghcr.io/libredb/charts/libredb-studio \
  --version 0.1.157 \
  --set secrets.jwtSecret=$(openssl rand -base64 32) \
  --set secrets.adminPassword=MyAdmin123
```

## Storage Modes

`config.storageProvider` decides where connections and settings are kept.

- `local` (default): the browser's localStorage, nothing on the server.
- `sqlite`: a file on a volume claim the chart creates.
  SQLite is single-writer, so keep one replica; with it `autoscaling.enabled` is ignored and the install notes warn.
- `libredb`: a LibreDB database file on a volume claim the chart creates.
  It needs an application image after 2.7.0; an earlier one does not know the value and keeps the data in the browser.
  One process at a time can open the store, so `replicaCount` above 1 fails to render and `autoscaling.enabled` is ignored.
  A pod that comes back after its container or its node went down opens the store again by itself.
  A pod that takes the place of one that was lost without a clean stop does not: it answers storage requests with an error that names the lock file the lost one left, so once that pod is surely gone, delete the file with `kubectl exec deploy/<release>-libredb-studio -- rm /app/data/libredb-storage.libredb.lock`.
- `postgres`: the bundled PostgreSQL or an external database.

```bash
# SQLite
helm install libredb libredb/libredb-studio \
  --set config.storageProvider=sqlite \
  --set secrets.jwtSecret=$(openssl rand -base64 32)

# The bundled PostgreSQL (Bitnami subchart); the storage provider becomes postgres on its own
helm install libredb libredb/libredb-studio \
  --set postgresql.enabled=true \
  --set postgresql.auth.password=pg-secret \
  --set secrets.jwtSecret=$(openssl rand -base64 32)

# An external PostgreSQL
helm install libredb libredb/libredb-studio \
  --set config.storageProvider=postgres \
  --set secrets.storagePostgresUrl="postgresql://user:pass@host:5432/libredb" \
  --set secrets.jwtSecret=$(openssl rand -base64 32)
```

The bundled PostgreSQL serves plain TCP, so the chart adds `sslmode=disable` to the URL it builds; with `postgresql.tls.enabled=true` it adds none and Studio uses TLS without verifying the certificate.
Its image comes from `docker.io/bitnamilegacy/postgresql`, which receives no security updates, so production installs use an external database or an operator such as [CloudNativePG](https://cloudnative-pg.io/).

With `sqlite`, `libredb` or `postgres`, saved connection credentials are encrypted with a key derived from `JWT_SECRET`.
Set `STORAGE_ENCRYPTION_KEY` to keep the two apart, so rotating the session secret does not make saved passwords unreadable, and so a snapshot of a `sqlite` or `libredb` volume does not also carry the key, which is otherwise stored beside the database file:

```bash
helm install libredb libredb/libredb-studio \
  --set 'extraEnv[0].name=STORAGE_ENCRYPTION_KEY' \
  --set 'extraEnv[0].valueFrom.secretKeyRef.name=libredb-studio-storage' \
  --set 'extraEnv[0].valueFrom.secretKeyRef.key=encryption-key'
```

Changing the key later leaves the saved connections without their passwords ([docs/STORAGE.md](https://github.com/libredb/libredb-studio/blob/main/docs/STORAGE.md#credential-encryption-at-rest)).

## Auth Bootstrap (Zero-Config vs Strict)

The chart follows the application's zero-config bootstrap (`config.authBootstrap: ""` writes no `AUTH_BOOTSTRAP`): when `secrets.jwtSecret` or `secrets.adminPassword` is not set, the first start generates it and stores it in `/app/data/auth-bootstrap.json`, and prints a generated admin password once to the pod log.
Values you set always win; only missing ones are generated.

- The default install is admin-only: the non-admin account exists only when `secrets.userPassword` is set.
- Without persistence `/app/data` is an emptyDir, so generated credentials survive a container restart but not a recreated pod.
  Set `persistence.enabled=true` or your own secrets for stable ones.
- The credentials appear in the pod log once; with central log collection prefer explicit secrets or strict mode.
- Each pod would generate its own JWT secret, so the chart refuses `replicaCount` above 1 or `autoscaling.enabled` unless `secrets.jwtSecret` or `secrets.existingSecret` is set.

**Strict mode** (`--set config.authBootstrap=off`) fails closed: `secrets.jwtSecret` is required, and `secrets.adminPassword` too while `authProvider=local`, unless `secrets.existingSecret` holds them, in which case the pod waits for the keys.
Under `authProvider=oidc` no admin password is needed, since the issuer authenticates users.
`secrets.userPassword` stays optional in every mode, and `config.authBootstrap=on` is the default made explicit.

### Retrieving the generated credentials

The banner is printed once, by the container that ran the first start:

```bash
# 1. The usual case
kubectl logs deployment/libredb-libredb-studio | grep -A 4 "generated admin credentials"

# 2. The container has restarted since first start - the banner is in the previous log
kubectl logs deployment/libredb-libredb-studio --previous | grep -A 4 "generated admin credentials"

# 3. Or read the file the app stored them in (mode 0600, survives restarts)
kubectl exec deploy/libredb-libredb-studio -- cat /app/data/auth-bootstrap.json
```

`kubectl logs deployment/...` picks one pod, so with more than one replica name the pod that started first (`kubectl get pods --sort-by=.status.startTime`).
Deleting `auth-bootstrap.json` makes the next start generate a fresh set.

### Serving over plain HTTP (LAN or home server)

Auth cookies carry the `Secure` flag in production, and a browser rejects a `Secure` cookie that arrives over plain `http` on a host that is not loopback, so the login form posts, succeeds and returns to the login form.
For that case set `config.authCookieSecure=false`; session cookies then travel in cleartext, so keep it to a trusted network:

```bash
helm install libredb libredb/libredb-studio \
  --set config.authCookieSecure=false
```

Unset, the default, writes no `AUTH_COOKIE_SECURE` and the app decides; TLS terminated at an ingress needs nothing, because the browser still speaks `https`.

## Two-Factor Authentication (TOTP)

A base32 secret in `secrets.adminTotpSecret` or `secrets.userTotpSecret` makes that local account present a 6-digit authenticator code after its password:

```bash
# Generate it, enrol the printed value in your authenticator app, then install.
ADMIN_TOTP_SECRET="$(openssl rand 20 | base32 | tr -d '=')"
echo "$ADMIN_TOTP_SECRET"

helm upgrade --install libredb libredb/libredb-studio \
  --set secrets.adminPassword=MyAdmin123 \
  --set secrets.adminTotpSecret="$ADMIN_TOTP_SECRET"
```

The secret travels in the chart's Secret, never in the Deployment spec, and its reference is optional in every mode, so it can never keep the pod from starting.
`values.schema.json` applies the app's own check, base32 of at least 128 bits, so a bad secret fails at install time.
Under `authProvider=oidc` the identity provider owns MFA and password sign-in is refused.
Enrolment and recovery: [docs/MFA.md](https://github.com/libredb/libredb-studio/blob/main/docs/MFA.md).

## OIDC SSO

```bash
helm install libredb libredb/libredb-studio \
  --set authProvider=oidc \
  --set config.oidcIssuer=https://dev-xxx.auth0.com \
  --set secrets.oidcClientId=your-client-id \
  --set secrets.oidcClientSecret=your-client-secret \
  --set secrets.jwtSecret=$(openssl rand -base64 32)
```

The issuer authenticates every user, so no admin password is set, and Studio signs its own session cookie with `secrets.jwtSecret`.
The optional settings are written only when set: `config.oidcUserRoles`, `config.oidcPrompt` (such as `omit` for silent single sign-on), `config.oidcAutoRedirect`, `config.oidcLogoutHint` and `config.sessionTtlSeconds` (300 to 86400).
`secrets.oidcExistingSecret` names a Secret of your own that holds only `oidc-client-id` and `oidc-client-secret`.
Behind a reverse proxy, set `config.oidcPublicUrl` to the URL people open Studio at, with `config.basePath` as its path, so the callback does not depend on forwarded headers ([docs/REVERSE_PROXY.md](https://github.com/libredb/libredb-studio/blob/main/docs/REVERSE_PROXY.md)).
Each identity provider's settings: [docs/OIDC.md](https://github.com/libredb/libredb-studio/blob/main/docs/OIDC.md).

## Trusting a private CA

When the OIDC issuer, Vault or a database without a `verify-ca` TLS mode uses a certificate from an internal CA, add the CA to `NODE_EXTRA_CA_CERTS`.
Mount it from a ConfigMap or Secret with `extraVolumes` and `extraVolumeMounts`, and point the variable at the file through `extraEnv`:

```yaml
extraVolumes:
  - name: internal-ca
    configMap:
      name: internal-ca          # holds ca.crt
extraVolumeMounts:
  - name: internal-ca
    mountPath: /etc/ssl/internal
    readOnly: true
extraEnv:
  - name: NODE_EXTRA_CA_CERTS
    value: /etc/ssl/internal/ca.crt
```

From a Secret that also holds a private key, project only the CA, so the key never reaches the pod: `secret: {secretName: <name>, items: [{key: ca.crt, path: ca.crt}]}`.
Studio refuses to boot when the file is missing, unreadable or holds no PEM certificate.
Node reads it only at start, so run `kubectl rollout restart` on the Deployment after the CA changes.

## AI Configuration

```bash
helm install libredb libredb/libredb-studio \
  --set config.llmProvider=openai \
  --set config.llmModel=gpt-4o \
  --set secrets.llmApiKey=sk-your-key \
  --set secrets.jwtSecret=$(openssl rand -base64 32) \
  --set secrets.adminPassword=MyAdmin123
```

With `config.llmProvider=openai`, `config.llmModelEffort` sets the model's reasoning effort; empty keeps the model's default.

The agent uses the context window the model server states.
Set `config.llmContextWindow` to a number of tokens when the server states none, or to use less than it serves.

With server storage (`config.storageProvider` `sqlite`, `libredb` or `postgres`, or `postgresql.enabled=true`), an administrator can set the model, the agent, MCP, the rate limits and the file limits on **Admin, Settings** instead, without an upgrade of the release.
A value the chart writes wins there and locks its field.
`LIBREDB_STORED_SETTINGS=false` in `extraEnv` leaves the chart's values and the defaults alone in charge ([docs/STORAGE.md](https://github.com/libredb/libredb-studio/blob/main/docs/STORAGE.md#the-settings-tables)).
Under [governance](#governance) the page is read-only, and `authProvider=openshift` and the Kubernetes access review keep the agent and MCP off whatever it says.

## Agent Runtime

There is no switch to turn the agent on: the app derives whether it can run from a configured model (the AI settings above) and a writable ledger.
The chart writes `WORKFLOW_LOCAL_DATA_DIR=/app/data/workflow`, inside the volume mounted on `/app/data` in every render, so the ledger is writable under `readOnlyRootFilesystem`; an `extraEnv` entry moves it ([Overriding a variable the chart writes](#overriding-a-variable-the-chart-writes)).
`GET /api/agent/config` says which condition failed when the agent cannot run.

- `agent.enabled=false` writes `LIBREDB_AGENT_ENABLED=false`, the way to keep AI and have no agent; unset writes nothing, and `true` cannot supply a model.
  An install that already sets `secrets.llmApiKey` has an agent after an upgrade unless it sets `agent.enabled=false`.
- `agent.threadContext=false` writes `LIBREDB_AGENT_THREAD_CONTEXT=false`, so no run is told about the earlier runs of its conversation.
- Run history lives in the ledger, so with `persistence.enabled=false` it is on an emptyDir and goes with the pod; set `persistence.enabled=true` to keep it.

The default ledger is single-instance: run state sits on each pod's own disk behind file locks, so a release that could run an agent with more than one replica fails to render.
Keep `replicaCount=1`, or set `agent.enabled=false` to run many pods with no agent.
`WORKFLOW_TARGET_WORLD=@workflow/world-postgres` in `extraEnv` lifts the guard, but that backend is not in the published image, so it needs an image of your own that carries it and a `WORKFLOW_POSTGRES_URL` of its own database.
The guard counts an inline `secrets.llmApiKey`, `config.llmProvider` `ollama` or `custom`, or `agent.enabled=true` as a model, and cannot see one configured in `secrets.existingSecret`, `extraEnvFrom` or `extraEnv`, or saved by an administrator on **Admin, Settings**: set `agent.enabled=false` yourself in those cases.

`agent.modelTuning.existingConfigMap` or `agent.modelTuning.document` layers measured settings for models the image does not know; an admin's `GET /api/agent/config` reports whether the document was applied or ignored.
The app reads it once per process, so after editing an `existingConfigMap` run `kubectl rollout restart deployment/<release>-libredb-studio`.
`config.aiOnUserConnections=true` lets the agent and MCP use a connection a user keeps in server storage, each user reaching only their own, and needs `sqlite`, `libredb` or `postgres` storage with custom connections on ([docs/MCP.md](https://github.com/libredb/libredb-studio/blob/main/docs/MCP.md#a-users-own-connections)).
`false` writes nothing, so an administrator can turn it on under **Admin, Settings**; `LIBREDB_AI_ON_USER_CONNECTIONS=false` in `extraEnv` keeps it off.
The agent's modes, limits and variables: [docs/AGENT.md](https://github.com/libredb/libredb-studio/blob/main/docs/AGENT.md).

### Overriding a variable the chart writes

An `extraEnv` entry whose name the chart also writes renders a second entry after the chart's, and Kubernetes uses the last one under Helm 3, Helm 4 with `--server-side=false` and the OLM operator.
Helm 4 applies server-side by default, and the API server refuses a container `env` with a repeated name, so with Helm 4 pass `--server-side=false`, or set the chart's own value where one exists.

## Engines in use

`config.enabledEngines` names the engines this install uses, as connection type ids separated by commas ([docs/DATABASE_PROVIDERS.md](https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md) lists them):

```yaml
config:
  enabledEngines: "<engine>,<engine>"
```

Studio loads and offers these engines and no others, so it starts faster and takes less memory.
Changing the list with `helm upgrade` restarts the pod, which applies it.
The value needs an application image after 2.9.0; an earlier one refuses connections of the other engines but still loads and shows them.

- Empty, the default, writes nothing: with browser storage every engine is in use, and with server storage those of the page **Admin, Engines** ([docs/PROVIDER_HOST.md](https://github.com/libredb/libredb-studio/blob/main/docs/PROVIDER_HOST.md#choosing-the-engines)).
  A new server store begins with a few widely used engines there, unless the install brings seed connections or discovery.
  While the value is set, that page is read-only.
- An id no engine on the server has is skipped and named in the log and on the page; when no id is known, every connection is refused.
- Saved connections of an engine not in use stay listed as not in use, and under [governance](#governance) a governed connection of one is left out.
- An `extraEnv` entry `LIBREDB_ENABLED_PROVIDERS` works too, and the render fails when both are set.

## Provider packages

`providers.install` installs a provider set from the npm registry in an init container at every pod start, for packages the image does not bundle ([docs/PROVIDER_HOST.md](https://github.com/libredb/libredb-studio/blob/main/docs/PROVIDER_HOST.md#installing-a-package)):

```yaml
image:
  tag: "<a release after 2.0.0>"
providers:
  install:
    enabled: true
    set:
      schema: libredb.provider-set/1
      catalog:
        version: "<catalog version>"
        integrity: "sha512-..."
      packages:
        - name: "@libredb/provider-<name>"
          version: "<exact version>"
          integrity: "sha512-..."
```

While `https://registry.npmjs.org` is unreachable the init container exits 3 and the new pod does not start.

`providers.screen` instead lets a Studio admin install packages from the admin screen ([docs/PROVIDER_HOST.md](https://github.com/libredb/libredb-studio/blob/main/docs/PROVIDER_HOST.md#installing-from-the-admin-screen)).
It needs a server store, a memory limit of at least `1088Mi` and a startup budget of at least 180 s, and the render fails without them:

```yaml
image:
  tag: "<a release after 2.0.0>"
config:
  storageProvider: postgres
resources:
  limits:
    memory: 1088Mi
startupProbe:
  failureThreshold: 90
providers:
  screen:
    enabled: true
```

An applied change reaches each pod at its next start, so run `kubectl rollout restart deployment/<release>-libredb-studio` when the screen asks for a restart; while the registry is unreachable a pod starts with its bundled packages only.
With [`config.enabledEngines`](#engines-in-use) set, name the engines of these packages there too: a package none of whose engines is named is not loaded, and the log and **Admin, Engines** name its engines as not in use.
Limits, floors and outage behaviour: [HELM_CHART.md, 16](https://github.com/libredb/libredb-studio/blob/main/docs/HELM_CHART.md#16-provider-install) and [17](https://github.com/libredb/libredb-studio/blob/main/docs/HELM_CHART.md#17-provider-install-screen).

## Production Setup (Ingress + HA)

```bash
helm install libredb libredb/libredb-studio \
  --set secrets.jwtSecret=$(openssl rand -base64 32) \
  --set secrets.adminPassword=StrongPass123 \
  --set postgresql.enabled=true \
  --set postgresql.auth.password=pg-secret \
  --set ingress.enabled=true \
  --set ingress.className=nginx \
  --set "ingress.hosts[0].host=libredb.example.com" \
  --set "ingress.hosts[0].paths[0].path=/" \
  --set "ingress.hosts[0].paths[0].pathType=Prefix" \
  --set "ingress.tls[0].secretName=libredb-tls" \
  --set "ingress.tls[0].hosts[0]=libredb.example.com" \
  --set autoscaling.enabled=true \
  --set podDisruptionBudget.enabled=true
```

With Traefik, set `ingress.className=traefik` and the entry point in `ingress.annotations`.
`route.main` renders a Gateway API HTTPRoute instead; an enabled route must set `parentRefs`, and the render fails without it.
To serve Studio under a path, build an image with that `BASE_PATH` and set `config.basePath` to it ([docs/REVERSE_PROXY.md](https://github.com/libredb/libredb-studio/blob/main/docs/REVERSE_PROXY.md#serving-under-a-path)).

### IPv6 and dual-stack

The ConfigMap writes an empty `HOSTNAME`, and the container then listens on `::` once it has checked that `::` also accepts IPv4, or on `0.0.0.0` otherwise; its log names the address it chose.
So a dual-stack Service is one setting:

```bash
helm install libredb libredb/libredb-studio \
  --set service.ipFamilyPolicy=PreferDualStack
```

`config.bindAddress` overrules the container: `"::"` forces a dual-stack listener and `"0.0.0.0"` pins IPv4.
Do not pin IPv4 behind a dual-stack Service: the Service's IPv6 address then refuses connections while the pod reports ready, and the install notes warn about it.
`service.ipFamilies` sets the family order and needs a dual-stack `service.ipFamilyPolicy`; its first entry is the primary family and cannot change on a live Service, and `RequireDualStack` fails on a single-stack cluster.
A `PreferDualStack` Service is not upgraded when the cluster later gains dual-stack, and dropping the second family again needs `service.ipFamilyPolicy=SingleStack` in the same upgrade.
With `service.type: LoadBalancer` these values govern the cluster IPs only; whether the external address is dual-stack is up to the cloud's load-balancer controller.

## Rate Limiting Across Replicas

Studio's rate limiter (sign-in, AI endpoints and every route that reaches a database) keeps its counters in the process, so N replicas allow N times the limit.
Above one replica, enforce the budgets at the ingress, with nginx for example:

```bash
helm install libredb libredb/libredb-studio \
  --set replicaCount=3 \
  --set ingress.enabled=true \
  --set ingress.className=nginx \
  --set-string "ingress.annotations.nginx\.ingress\.kubernetes\.io/limit-rpm=120" \
  --set-string "ingress.annotations.nginx\.ingress\.kubernetes\.io/limit-burst-multiplier=2"
```

Ingress annotations are strings, so a number needs `--set-string`, or the API server rejects the integer.

Studio refuses a POST, PUT, PATCH or DELETE whose Origin host does not match its own, so an ingress that rewrites `Host` without setting `x-forwarded-host` gets a 403 on every action, sign-in included.
Set `ALLOWED_ORIGINS` to the public origin through `extraEnv`:

```bash
helm install libredb libredb/libredb-studio \
  --set 'extraEnv[0].name=ALLOWED_ORIGINS' \
  --set-string 'extraEnv[0].value=https://libredb.example.com'
```

### The Content-Security-Policy escape hatch

The `Content-Security-Policy` is enforced.
If an upgrade blocks a resource you serve from another origin, `CSP_REPORT_ONLY=true` makes the browser only log the violation, with no rebuild; please also open an issue naming the directive.
Each `extraEnv` entry needs its own index, and `--set-string` keeps `true` a string, as the API server requires:

```bash
helm install libredb libredb/libredb-studio \
  --set 'extraEnv[0].name=ALLOWED_ORIGINS' \
  --set-string 'extraEnv[0].value=https://libredb.example.com' \
  --set 'extraEnv[1].name=CSP_REPORT_ONLY' \
  --set-string 'extraEnv[1].value=true'
```

The single quotes keep zsh from reading `extraEnv[0]` as a glob.

## External Secrets

`secrets.existingSecret` names a Secret managed by External Secrets Operator, Sealed Secrets or Vault, under these keys (`secrets.existingSecretKeys` renames them):

- `jwt-secret`, `admin-password`: required in strict mode, where the pod waits for them; generated at first start in zero-config mode when missing.
- Optional: `admin-email`, `user-email`, `user-password` (the non-admin account exists only with it), `admin-totp-secret`, `user-totp-secret`, `llm-api-key`, `oidc-client-id`, `oidc-client-secret`, `storage-postgres-url`.
- With `governance.enabled`: `governance-postgres-url` and `governance-private-keys` (see [Governance](#governance)).

```bash
helm install libredb libredb/libredb-studio \
  --set secrets.existingSecret=my-libredb-secret
```

`extraObjects` ships the `ExternalSecret` with the release; use strict mode, so the pod waits for the Secret instead of generating credentials first:

```yaml
config:
  authBootstrap: "off"
secrets:
  existingSecret: libredb-secrets
extraObjects:
  - apiVersion: external-secrets.io/v1
    kind: ExternalSecret
    metadata:
      name: libredb-secrets
    spec:
      secretStoreRef:
        kind: SecretStore
        name: vault
      target:
        name: libredb-secrets
      dataFrom:
        - extract:
            key: libredb/studio
```

The pod mounts no API token unless `serviceAccount.automountServiceAccountToken=true`, which Vault Kubernetes auth (`VAULT_ROLE`) needs, or a token projected through `extraVolumes` with `VAULT_K8S_TOKEN_PATH` pointing at it.

## Governance

`governance.enabled` runs Studio under a control plane: a PostgreSQL governance source is the only catalog of connections and grants, and OIDC the only sign-in.
It needs `authProvider=oidc`, a role claim, `config.oidcUserRoles`, `config.storagePostgresSchema`, `governance.allowedEngines` and the two Secret keys above, and the render fails, naming the value, without them or beside a setting governance turns off.
The values, the guards and the reasons: [docs/GOVERNANCE.md](https://github.com/libredb/libredb-studio/blob/main/docs/GOVERNANCE.md#studio-configuration) and [docs/HELM_CHART.md](https://github.com/libredb/libredb-studio/blob/main/docs/HELM_CHART.md#11-governance).

## Rancher

The chart installs with default values from Rancher's Apps page.
Inside Rancher Manager, Rancher mode signs people in with their Rancher identity, discovers the databases of chosen namespaces and opens each only for a user the cluster lets read its credentials; its values (`accessReview`, `discovery.kubernetes`, `rancher.navLink`) and steps are in [docs/RANCHER.md](https://github.com/libredb/libredb-studio/blob/main/docs/RANCHER.md#embedding-in-rancher).

## OpenShift

On OpenShift the chart adapts its security context to `restricted-v2` on its own, and renders on request a Route (`openshiftRoute`), the cluster's trusted CA bundle, Topology labels, sign-in with OpenShift accounts (`authProvider=openshift`), a console link and the console plugin.
The values, what each renders and refuses, and the operator install are in [docs/OPENSHIFT.md](https://github.com/libredb/libredb-studio/blob/main/docs/OPENSHIFT.md#install-with-helm).

## Upgrading

```bash
helm repo update
helm upgrade libredb libredb/libredb-studio
```

- A release with a volume claim on `/app/data` (`persistence.enabled`, or `config.storageProvider` `sqlite` or `libredb`) and one replica stops the old pod before it starts the new one, so expect a short outage on each upgrade.
- With `serviceAccount.create=false` the pod mounts no API token, so an install that logs in to Vault with the pod's token sets `serviceAccount.automountServiceAccountToken=true` before it upgrades from chart 0.1.82 or earlier.
- **From Studio 1.x with `config.storageProvider=postgres`, stop Studio first**, with one replica too: Studio 1.x cannot read a credential 2.x saved, so a save through the old pod drops the stored password for good.
  Back up the database, run `kubectl scale deployment <name> --replicas=0`, wait until no Studio pod is left, then `helm upgrade`; with autoscaling, scale the Deployment back yourself.
  `helm rollback` to a 1.x chart after the first save loses passwords the same way, so restore the backup instead ([docs/STORAGE.md](https://github.com/libredb/libredb-studio/blob/main/docs/STORAGE.md#upgrading-to-envelope-v2)).

## Uninstalling

```bash
helm uninstall libredb
```

Volume claims are not deleted; `kubectl delete pvc -l app.kubernetes.io/instance=libredb` removes the data.

## Configuration Reference

| Parameter | Description | Default |
|-----------|-------------|---------|
| `replicaCount` | Number of replicas | `1` |
| `resources` | The server container's requests and limits | requests `100m` CPU and `384Mi` memory, limit `1Gi` memory |
| `maxOldSpaceSizeMiB` | V8's old-space limit in MiB, written into `NODE_OPTIONS` beside the fixed `--max-semi-space-size=8`; set it together with `resources.limits.memory` from the [heap limit table](https://github.com/libredb/libredb-studio/blob/main/docs/HELM_CHART.md#15-heap-limit), since the chart computes nothing from the limit and refuses a heap that is not below it | `640` |
| `image.repository` | Container image | `ghcr.io/libredb/libredb-studio` |
| `image.tag` | Image tag | `""` (Chart appVersion) |
| `image.pullPolicy` | Pull policy | `IfNotPresent` |
| `authProvider` | Auth mode: `local`, `oidc` or `openshift` ([OpenShift sign-in](https://github.com/libredb/libredb-studio/blob/main/docs/OPENSHIFT.md#the-charts-openshift-mode)) | `local` |
| `config.authBootstrap` | Auth bootstrap: `""` (zero-config, app default), `on` (explicit zero-config), `off` (strict) | `""` |
| `config.authCookieSecure` | Whether auth cookies carry the `Secure` flag (`AUTH_COOKIE_SECURE`). Unset writes nothing and the app decides (Secure in production, except a loopback host reached over plain http); `false` drops the flag, which is what a browser reaching a non-loopback host over plain http needs - it rejects a Secure cookie and login silently loops; `true` forces it on. TLS terminated at an ingress does not need this | unset |
| `config.passkeyOrigin` | The public origin people open Studio at, written to `PASSKEY_ORIGIN` when set: scheme, host and port, no path (so no `config.basePath`), such as `https://studio.example.com`. Passkeys also need `config.storageProvider` `sqlite`, `libredb` or `postgres` and `authProvider` `local`; browsers offer them only over https or on `http://localhost`, and the app validates the value. Changing the host means users register their passkeys again. Guide: [`docs/PASSKEYS.md`](https://github.com/libredb/libredb-studio/blob/main/docs/PASSKEYS.md) | `""` |
| `secrets.jwtSecret` | JWT signing secret: empty (zero-config) or >= 32 chars (schema-enforced) | `""` |
| `secrets.adminEmail` | Admin email | `admin@libredb.org` |
| `secrets.adminPassword` | Admin password | `""` |
| `secrets.userEmail` | User email | `user@libredb.org` |
| `secrets.userPassword` | User password (optional; enables the non-admin account) | `""` |
| `secrets.adminTotpSecret` | Base32 TOTP secret for the admin account (optional second factor) | `""` |
| `secrets.userTotpSecret` | Base32 TOTP secret for the user account (optional second factor) | `""` |
| `secrets.existingSecret` | Use existing Secret | `""` |
| `config.basePath` | Must match the `BASE_PATH` your image was built with; prefixes the default probe paths | `""` |
| `config.bindAddress` | Container bind address (`HOSTNAME`): empty lets the image resolve one, preferring a verified dual-stack `::`; `::` forces it; `0.0.0.0` pins IPv4 | `""` |
| `config.storageProvider` | Storage: local, sqlite, libredb, postgres ([Storage Modes](#storage-modes)); `libredb` needs an application image after 2.7.0 | `local` |
| `config.storageLibredbPath` | The store file with `config.storageProvider=libredb` (`STORAGE_LIBREDB_PATH`), written only then | `/app/data/libredb-storage.libredb` |
| `config.storagePostgresSchema` | Schema of the PostgreSQL storage tables (`STORAGE_POSTGRES_SCHEMA`); empty writes nothing. Studio never creates it. Required under governance | `""` |
| `config.enabledEngines` | `LIBREDB_ENABLED_PROVIDERS`, the comma-separated connection type ids of the engines this install uses, the only ones Studio loads and offers ([Engines in use](#engines-in-use)); empty writes nothing. Needs an application image after 2.9.0 | `""` |
| `config.aiOnUserConnections` | `true` writes `LIBREDB_AI_ON_USER_CONNECTIONS=true`, so Agent, Plan and MCP may use a connection a user keeps in server storage, each user reaching only their own; needs server storage and custom connections on ([Agent Runtime](#agent-runtime)) | `false` |
| `config.oidcPublicUrl` | Browser-facing URL with `config.basePath` as its path (`OIDC_PUBLIC_URL`), written only under `authProvider=oidc`; empty writes nothing and the origin comes from the request | `""` |
| `config.oidcUserRoles` | Role values that make a user (`OIDC_USER_ROLES`); empty writes nothing. Required under governance | `""` |
| `config.oidcPrompt` | Prompt sent on sign-in (`OIDC_PROMPT`): `login`, `omit`, `consent` or `select_account`; empty writes nothing | `""` |
| `config.oidcAutoRedirect` | `true` writes `OIDC_AUTO_REDIRECT=true`, sending a signed-out visitor of `/login` to the identity provider | `false` |
| `config.oidcLogoutHint` | `true` writes `OIDC_LOGOUT_HINT=true`, sending `id_token_hint` on logout | `false` |
| `config.sessionTtlSeconds` | Session lifetime in seconds, 300 to 86400 (`AUTH_SESSION_TTL_SECONDS`); unset keeps the app's 86400, or 28800 with `authProvider=openshift` | unset |
| `governance.enabled` | Run Studio under governance (`GOVERNANCE_SOURCE=postgres`); see [Governance](#governance) | `false` |
| `governance.postgresSchema` | Schema of the governance source (`GOVERNANCE_POSTGRES_SCHEMA`) | `bridge` |
| `governance.instanceId` | Heartbeat instance id; empty uses the chart's fullname with one replica and each pod's name with more | `""` |
| `governance.refreshMs` | `GOVERNANCE_REFRESH_MS`, 1000 to 600000; unset keeps the app's 30000 | unset |
| `governance.maxStalenessMs` | `GOVERNANCE_MAX_STALENESS_MS`, up to 3600000; unset keeps the app's 120000 | unset |
| `governance.allowedEngines` | `GOVERNANCE_ALLOWED_ENGINES`, the comma-separated connection type ids Studio admits. Required under governance | `""` |
| `secrets.governancePostgresUrl` | Governance source URL, stored in the chart's Secret under `governance-postgres-url` | `""` |
| `secrets.governancePrivateKeys` | Keyring document, stored in the chart's Secret under `governance-private-keys` and mounted as a file | `""` |
| `stickySessions.enabled` | Records that cookie affinity is configured at the ingress; under governance, more than one replica or autoscaling renders only with it. Renders nothing itself | `false` |
| `config.llmProvider` | AI provider | `""` |
| `config.llmModelEffort` | `LLM_MODEL_EFFORT`, the reasoning effort for `config.llmProvider=openai` only: `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Empty writes nothing and the model keeps its own default. Which values a model takes is the model's own | `""` |
| `config.llmContextWindow` | `LLM_CONTEXT_WINDOW`, how many tokens the agent may count on, a whole number above zero. Empty writes nothing and the agent uses the window the model server states. It lowers a served window and never raises one. Needs an application image after 2.5.0 | `""` |
| `agent.enabled` | Explicit off-switch for the agent runtime. Unset writes nothing and the app derives availability (a configured model plus a writable ledger); `false` writes `LIBREDB_AGENT_ENABLED=false`; `true` declines the off-switch but cannot conjure a model. Rendering fails when an agent could run above one replica | unset |
| `agent.modelTuning.existingConfigMap` | A ConfigMap holding measured per-model settings to layer over the ones the image ships with; naming a source enables the feature. Mounted read-only at `/app/model-tuning` and named to the app through `AGENT_MODEL_TUNING_PATH` | `""` |
| `agent.modelTuning.document` | The same document inline, rendered into a ConfigMap by this chart and converted to JSON. For a short overlay; `existingConfigMap` wins when both are given | `{}` |
| `agent.modelTuning.configMapKey` | The key the document sits under, which is also the file name it is mounted as | `model-tuning.json` |
| `mcp.enabled` | Serve the MCP endpoint at `/api/mcp` (docs/MCP.md). `false` writes no `LIBREDB_MCP_*` variable; `true` writes all four as strings and requires `mcp.url` and `mcp.tokenLabel`, and the render fails without them | `false` |
| `mcp.url` | The address MCP clients use, which every token is bound to: an absolute http(s) URL ending in `/api/mcp`, with `config.basePath` when one is set | `""` |
| `mcp.tokenLabel` | Any non-empty value; changing it revokes every MCP token at once | `""` |
| `mcp.tokenTtlDays` | Days a minted MCP token stays valid, 1 to 365 | `30` |
| `providers.install.enabled` | Install `providers.install.set` from the npm registry in the init container `install-providers` at every pod start, and point `LIBREDB_PROVIDERS_DIR` at it ([Provider packages](#provider-packages)). Needs an image after 2.0.0 | `false` |
| `providers.install.set` | The provider set, a `libredb.provider-set/1` document; the render fails when it names no package | `{}` |
| `providers.install.grants` | The operator's grant rows, passed as `--grants`; empty grants nothing | `[]` |
| `providers.install.sizeLimit` | Size limit of the emptyDir the set is installed into | `128Mi` |
| `providers.install.resources` | The init container's requests and limits; a set above 38 packages needs a measured raise | requests `100m` CPU and `320Mi` memory, limit `640Mi` memory |
| `providers.screen.enabled` | Install provider packages from the admin screen: `LIBREDB_PROVIDER_INSTALL=store`, the set kept in the server store and installed into an emptyDir at every pod start ([Provider packages](#provider-packages)). Needs sqlite, libredb or postgres storage, an image after 2.0.0, a memory limit of at least `1088Mi` and a startup budget of at least 180 s; refuses `providers.install` and governance | `false` |
| `providers.screen.directory.sizeLimit` | Size limit of the emptyDir at `/providers`, which holds the installed set, a plan's trial install and a catalog read | `64Mi` |
| `providers.screen.grants` | The operator's grant rows, mounted from their own ConfigMap as `LIBREDB_PROVIDER_GRANTS_FILE`; the screen never writes grants, and empty grants nothing | `[]` |
| `persistence.enabled` | Enable PVC | `false` |
| `persistence.size` | PVC size | `1Gi` |
| `persistence.emptyDirSizeLimit` | Cap the `/app/data` emptyDir used when persistence is off (e.g. `512Mi`); empty means unlimited | `""` |
| `persistence.fixPermissions` | Chown the mounted volume to `runAsUser:fsGroup` in a root init container (hostPath / static PVs the kubelet does not `fsGroup`). Rendering fails when the OpenShift security-context adaptation is active - restricted-v2 rejects a root container and the UID/GID come from the namespace range there | `false` |
| `service.type` | Service type | `ClusterIP` |
| `service.port` | Service port | `80` |
| `service.ipFamilyPolicy` | Service address families: `SingleStack`, `PreferDualStack` or `RequireDualStack`; empty renders no field and leaves the cluster default in place | `""` |
| `service.ipFamilies` | Explicit family order, e.g. `[IPv4, IPv6]`; entry 0 is the immutable primary family. Two entries require a dual-stack `service.ipFamilyPolicy` (the chart refuses to render otherwise) | `[]` |
| `ingress.enabled` | Enable Ingress | `false` |
| `route.labels` | Labels added to every enabled route (a per-route label with the same key wins); `labels` is therefore a reserved key name and cannot be a route name | `{}` |
| `route.annotations` | Annotations added to every enabled route (a per-route annotation with the same key wins); reserved key name, as `route.labels` | `{}` |
| `route.main.enabled` | Enables or disables the route | `false` |
| `route.main.additionalRules` | Additional custom rules appended to `spec.rules` | `[]` |
| `route.main.annotations` | Annotations for this route only | `{}` |
| `route.main.apiVersion` | Route apiVersion, e.g. `gateway.networking.k8s.io/v1` or `gateway.networking.k8s.io/v1alpha2` | `gateway.networking.k8s.io/v1` |
| `route.main.filters` | Filters applied to requests matching this rule | `[]` |
| `route.main.hostnames` | Hostnames for the route | `[]` |
| `route.main.httpsRedirect` | Redirect to HTTPS (HTTP 301) instead of routing to the Service | `false` |
| `route.main.kind` | Route kind; only `HTTPRoute` is supported (schema-enforced) | `HTTPRoute` |
| `route.main.labels` | Labels for this route only | `{}` |
| `route.main.matches[0].path.type` | Path match type | `PathPrefix` |
| `route.main.matches[0].path.value` | Path match value | `/` |
| `route.main.parentRefs` | Gateways to attach to; required when the route is enabled (rendering fails without it, since it cannot be defaulted) | `[]` |
| `autoscaling.enabled` | Enable HPA (ignored with SQLite and LibreDB storage, which run one replica) | `false` |
| `autoscaling.minReplicas` | Min replicas | `2` |
| `autoscaling.maxReplicas` | Max replicas | `10` |
| `podDisruptionBudget.enabled` | Enable PDB | `false` |
| `podDisruptionBudget.minAvailable` | Min available pods (set only one of minAvailable/maxUnavailable) | `1` |
| `podDisruptionBudget.maxUnavailable` | Max unavailable pods (unset minAvailable with `null` to use) | unset |
| `networkPolicy.enabled` | Render the NetworkPolicy: `true` always, `false` never, unset only in openshift sign-in mode with discovery on, where it confines database egress to the discovered namespaces. On OpenShift, and in openshift mode, it also allows egress on UDP and TCP 5353 (DNS) and TCP 6443 (API server) | unset |
| `serviceAccount.create` | Create a ServiceAccount for the pod; `false` runs it as `serviceAccount.name`, or the namespace's `default` account when that is empty, and fails the render under the OLM operator | `true` |
| `serviceAccount.automountServiceAccountToken` | Mount an API token into the pod. Set on the pod spec as well as on the created ServiceAccount, so it also holds for an account the chart does not create; only `true` mounts one. Studio reads the token only for Vault Kubernetes auth (`VAULT_ROLE`) | `false` |
| `postgresql.enabled` | Deploy PostgreSQL subchart | `false` |
| `postgresql.tls.enabled` | Serve the subchart over TLS. Off, the chart adds `sslmode=disable` to the storage URL; on, it adds none and Studio connects with TLS | `false` |
| `extraVolumes` | Additional pod volumes (Kubernetes `Volume` objects), such as a private CA from a ConfigMap or Secret | `[]` |
| `extraVolumeMounts` | Additional volume mounts for the app container (Kubernetes `VolumeMount` objects). With a CA mounted, set `NODE_EXTRA_CA_CERTS` to the file through `extraEnv` so an OIDC issuer or Vault on an internal CA is trusted | `[]` |
| `extraObjects` | Additional Kubernetes manifests deployed with the release, each rendered through `tpl` so it can use release values and the chart's helpers; a string item is taken as a template as it is. Write a literal `{{`, such as one in a Prometheus alert, as `{{ "{{" }}`, or the install fails. Not available through the OpenShift operator, whose CRD refuses it | `[]` |
| `global.compatibility.openshift.adaptSecurityContext` | Drop fixed UID/GID fields for the OpenShift SCC: `auto`, `force`, or `disabled` | `auto` |
| `global.compatibility.openshift.apis` | How OpenShift objects detect their API: `auto` asks the API server, `force` renders them without detection (GitOps, offline `helm template`) | `auto` |
| `openshiftRoute.enabled` | Render an OpenShift Route to the Service's `http` port; needs `route.openshift.io/v1` or `apis=force` | `false` |
| `openshiftRoute.host` | Route host; empty lets the router generate one. A set host needs `routes/custom-host` | `""` |
| `openshiftRoute.tls.termination` | TLS termination; only `edge` (schema-enforced) | `edge` |
| `openshiftRoute.tls.insecureEdgeTerminationPolicy` | Plain HTTP handling: `Redirect`, `Allow` or `None` | `Redirect` |
| `openshiftRoute.timeout` | `haproxy.router.openshift.io/timeout`; must exceed the largest `queryTimeout` an admin allows. Empty omits it and the router's 30s applies | `120s` |
| `openshiftRoute.hstsHeader` | `haproxy.router.openshift.io/hsts_header`; empty omits it | `""` |
| `openshiftRoute.annotations` | Extra Route annotations | `{}` |
| `openshiftRoute.labels` | Extra Route labels (chart labels win on a collision) | `{}` |
| `openshift.trustedCABundle.enabled` | Mount the cluster's injected trusted CA bundle and set `NODE_EXTRA_CA_CERTS`; needs `config.openshift.io/v1` or `apis=force`, and refuses an `extraEnv` `NODE_EXTRA_CA_CERTS` | `false` |
| `openshift.topology.partOf` | `app.kubernetes.io/part-of` on every Deployment and pod template; empty renders none | `""` |
| `openshift.topology.runtime` | `app.openshift.io/runtime` on every Deployment and pod template; empty renders none | `""` |
| `openshift.signIn.tokenExpirationSeconds` | openshift mode: lifetime of the projected token, audience `libredb-studio-oauth-client`, Studio sends to the OAuth server as its client secret, 600 to 86400 | `600` |
| `openshift.signIn.reviewCacheSeconds` | openshift mode: `KUBERNETES_ACCESS_REVIEW_CACHE_SECONDS`, 0 to 60; unset keeps the app's 15 | unset |
| `openshift.signIn.review` | openshift mode: `KUBERNETES_ACCESS_REVIEW_SIGN_IN`, a review a person must also pass to sign in, as `oc auth can-i` takes it; empty writes nothing | `""` |
| `openshift.consoleLink.enabled` | Render a `console.openshift.io/v1` ConsoleLink to `https://<openshiftRoute.host><config.basePath>`; needs `console.openshift.io/v1` or `apis=force`, `openshiftRoute.host` and a cluster admin | `false` |
| `openshift.consoleLink.location` | `ApplicationMenu` or `NamespaceDashboard` | `ApplicationMenu` |
| `openshift.consoleLink.section` | The `ApplicationMenu` section | `LibreDB` |
| `openshift.consoleLink.text` | The link's text | `LibreDB Studio` |
| `openshift.consoleLink.imageUrl` | The `ApplicationMenu` icon, an https URL or a `data:image/` URI; empty renders none | `""` |
| `openshift.consoleLink.namespaces` | `NamespaceDashboard`: the namespaces whose dashboard shows the link | `[]` |
| `openshift.consoleLink.namespaceSelector` | `NamespaceDashboard`: a label selector for those namespaces | `{}` |
| `openshift.consolePlugin.enabled` | Render the console plugin's server and the ConsolePlugin `libredb-studio` ([The console plugin](https://github.com/libredb/libredb-studio/blob/main/docs/OPENSHIFT.md#the-console-plugin)); needs `console.openshift.io/v1` or `apis=force`, discovery, the `ApplicationMenu` console link and a cluster admin | `false` |
| `openshift.consolePlugin.namespace` | Where the plugin's server runs: a namespace a cluster admin made with `oc create namespace`, on a Helm install never the release's, a discovered one or a requested project; the operator sets its own, the cluster Studio namespace | `""` |
| `openshift.consolePlugin.image` | The plugin image, a whole reference pinned by digest; the operator sets it from `RELATED_IMAGE_PLUGIN` | the 0.1.0 release |
| `openshift.consolePlugin.imagePullPolicy` | `Always`, `IfNotPresent` or `Never` | `IfNotPresent` |
| `openshift.consolePlugin.replicas` | Plugin server replicas, 1 to 5 | `2` |
| `openshift.consolePlugin.resources` | `requests` and `limits`, `cpu` and `memory` only | requests `10m`, `50Mi` |
| `discovery.kubernetes.clusterDomain` | `SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN`, the cluster's DNS domain every discovered host ends in; unset keeps `cluster.local` | unset |
| `operator.managed` | Set by the OLM operator only: cross-namespace and cluster-scoped objects then render only for the release in `operator.clusterStudioNamespace` | `false` |
| `operator.clusterStudioNamespace` | Set by the OLM operator only, to the namespace it is installed in, the only one it reconciles; empty allows no cross-namespace or cluster-scoped object | `""` |

See [values.yaml](values.yaml) for the complete list of configurable parameters.
