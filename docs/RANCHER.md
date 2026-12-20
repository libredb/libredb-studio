# LibreDB Studio on Rancher

LibreDB Studio's Helm chart installs with default values on Rancher-managed clusters: no value is required, and the first start generates the admin credentials.
This document lists the supported versions, the install through Rancher, the combinations we validate, and Rancher mode, which serves one cluster's databases to its Rancher users.

LibreDB Studio is listed in the SUSE Partner Certification & Solutions Catalog as [LibreDB Studio](https://www.suse.com/pcsc/viewVersionPage?versionID=26969), with the platform SUSE Rancher and the certification SUSE Ready.

## Supported versions

These are the versions LibreDB Studio is supported on, and the versions Sekoya provides [commercial support](#commercial-support) for.

| Component | Supported | Validated |
|-----------|-----------|-----------|
| SUSE Rancher Prime and Rancher (community) | 2.12 or later | 2.15.2, 2.14.3 (community builds) |
| SUSE K3s | 1.26 or later | v1.31.14+k3s1, v1.35.5+k3s1 |
| SUSE RKE2 | 1.26 or later | None |
| Kubernetes | 1.26 or later (chart `kubeVersion: >=1.26.0-0`) | v1.31.14, v1.35.5 |
| Distributions | any CNCF-conformant Kubernetes distribution | None |
| Architectures | linux/amd64, linux/arm64 | linux/amd64 |

The chart uses only core Kubernetes APIs and has no distribution-specific dependency, so the floor is the chart's `kubeVersion`.
Support for a Rancher or distribution version is not withdrawn while that version is supported upstream.

The Rancher range follows [SUSE's lifecycle](https://www.suse.com/lifecycle/): 2.9 to 2.11 are end of life, so 2.12 is the oldest line declared.
Rancher publishes community builds of 2.12, 2.13 and 2.14 only up to v2.12.3, v2.13.3 and v2.14.3; the later patches of those lines are Rancher Prime builds, which we cannot run.
Of those, v2.14.3 is validated (see [Validated combinations](#validated-combinations)); 2.12 and 2.13 install the chart, not validated in Rancher mode, and are supported on the same chart-only terms as any version without a row.
That range is the chart's. Rancher mode and the LibreDB Rancher extension are validated on Rancher 2.15 only (see [Embedding in Rancher](#embedding-in-rancher)).

## Commercial support

LibreDB Studio is developed and maintained by **SEKOYA GRUP BİLİŞİM VE TEKNOLOJİ LİMİTED ŞİRKETİ** (Istanbul, Türkiye), trading publicly as **LibreDB**.
**Sekoya provides commercial support for LibreDB Studio on every Rancher, K3s, RKE2 and Kubernetes version declared in the table above**, covering chart installation and upgrades, configuration, defect triage and fixes, and security patches.

| Need | Channel |
|------|---------|
| Commercial support enquiries | <info@sekoya.tech> |
| Security vulnerabilities | [`SECURITY.md`](../SECURITY.md) - do not open a public issue |
| Community questions and bug reports | <https://github.com/libredb/libredb-studio/issues> |

LibreDB Studio is released under the [MIT license](../LICENSE) on a regular tagged release cadence; critical vulnerabilities are patched promptly and serious defects are disclosed in the release notes.

## Installing via Rancher Apps

1. In the Rancher UI, choose the cluster and open **Apps → Charts**.
2. Select the **Partners** repository, search for **LibreDB Studio** and click **Install**; the default values deploy a working instance.
3. Read the generated admin credentials from the pod log, which the post-install notes also show:

   ```bash
   kubectl --namespace <namespace> logs deployment/<release>-libredb-studio | grep -A 4 "generated admin credentials"
   ```

   The banner is printed once, by the container that ran the first start; the [chart README](../charts/libredb-studio/README.md#retrieving-the-generated-credentials) shows where else to find it.
4. Open the UI with a port-forward, or through the `ingress.*` values:

   ```bash
   kubectl --namespace <namespace> port-forward svc/<release>-libredb-studio 3000:80
   ```

For production, set explicit secrets or strict mode ([chart README](../charts/libredb-studio/README.md#auth-bootstrap-zero-config-vs-strict)).
`persistence.enabled=true` needs a StorageClass, which K3s and RKE2 offer (`local-path`) but Rancher's built-in `local` cluster lacks when Rancher runs as a single Docker container.
The kubelet does not apply the pod's `fsGroup` to a `hostPath` volume, so with a static hostPath PersistentVolume make the directory writable for uid and gid 1001, or set `persistence.fixPermissions=true`.

## Installing with Helm

```bash
helm repo add libredb https://libredb.org/libredb-studio/
helm repo update
helm install libredb libredb/libredb-studio
```

## Validating an install

The checks we run on every validated combination, usable on any cluster:

```bash
# 1. Install with default values; wait for the pod to become Ready
helm install libredb libredb/libredb-studio --wait --timeout 6m

# 2. Read the generated credentials from the first-run banner
kubectl logs deployment/libredb-libredb-studio | grep -A 4 "generated admin credentials"

# 3. Health and login checks
kubectl port-forward svc/libredb-libredb-studio 3000:80 &
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/db/health   # expect 200
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' \
  -d '{"email":"<email from banner>","password":"<password from banner>"}' \
  http://localhost:3000/api/auth/login                                          # expect 200

# 4. Pod recreation regenerates credentials (emptyDir without persistence)
kubectl delete pod -l app.kubernetes.io/instance=libredb
kubectl logs deployment/libredb-libredb-studio | grep -A 4 "generated admin credentials"  # new password
```

## Validated combinations

Every row passed the checks above, plus strict mode refusing an install with no secrets, credentials surviving a container restart, and old credentials invalidated after pod recreation without persistence.

| Distribution | Kubernetes | Validated on | Chart | Notes |
|--------------|------------|--------------|-------|-------|
| Rancher v2.15.2 (single-node Docker install, imported downstream cluster) | v1.35.5 | 2026-10-28 | 0.1.106 (appVersion 1.1.0) | downstream K3s v1.35.5+k3s1 in k3d v5.9.0, containerd 2.2.3; chart from the live Helm repository with default values |
| Rancher v2.14.3 (single-node Docker install) | v1.35.5 | 2026-07-07 | 0.1.9 | bundled K3s v1.35.5+k3s1; chart through the Rancher Apps catalog from a `ClusterRepo`; nine scenarios: zero-config, explicit secrets, strict-mode refusal, strict with the user account, `existingSecret`, the multi-replica refusal and shared-secret replicas, persistence across pod recreation, chart upgrade |
| K3s v1.31.14+k3s1 | v1.31.14 | 2026-07-07 | 0.1.8 (appVersion 0.9.49) | k3d v5.9.0, containerd 2.1.5 |
| K3s v1.35.5+k3s1 | v1.35.5 | 2026-07-07 | 0.1.8 (appVersion 0.9.49) | k3d v5.9.0, containerd 2.2.3 |

A supported version without a row is supported on the same terms, since the chart is distribution-agnostic.

## Embedding in Rancher

Inside Rancher Manager, Studio can serve one downstream cluster as its database tool.
People sign in with their Rancher identity, see the CloudNativePG databases of the namespaces a cluster owner chose, and open only those their own Rancher roles let them read; no database password is typed or shown.
This is Rancher mode: a set of chart values that a default install leaves off.
It is validated on Rancher 2.15 only, community v2.15.2. On 2.12 and 2.13 Rancher refuses the `groups` scope its values request.
It needs the first Studio release after 1.1.0, because the 1.1.0 image has neither the Kubernetes access review nor Kubernetes discovery and ignores their settings.

### How the pieces fit

- **Identity.** Rancher's OIDC provider signs people in, with an `OIDCClient` for Studio; the username is the Rancher user id, and Rancher's access token is dropped ([OIDC.md, Rancher](OIDC.md#rancher)).
- **Discovery.** An exporter with a ServiceAccount of its own reads the credential Secret of each discovered database resource, by default each CloudNativePG `Cluster`, in the chosen namespaces and hands the result to Studio as a mounted Secret, so Studio's own pod never holds a token that can read a database Secret ([SEED_CONNECTIONS.md, Platform discovery (Kubernetes)](SEED_CONNECTIONS.md#platform-discovery-kubernetes)).
- **Access.** For every discovered database, Studio asks the cluster through a SubjectAccessReview whether the signed-in user may `get` its credential Secret, on every list and every open; a denied database answers exactly like an unknown one ([SEED_CONNECTIONS.md, Kubernetes access review](SEED_CONNECTIONS.md#kubernetes-access-review)).
- **Admin.** A Studio admin is whoever may `update` Studio's own Deployment, in a default Rancher install the administrator and the cluster's owners; no group claim and no password makes an admin ([SEED_CONNECTIONS.md, Admin](SEED_CONNECTIONS.md#admin)).
- **Sign-in.** Only a member of the cluster signs in, by default whoever may list its `NavLink`s ([SEED_CONNECTIONS.md, Sign-in](SEED_CONNECTIONS.md#sign-in)).
- **Navigation.** A `NavLink` puts LibreDB Studio in the cluster's menu, and Studio opens in a new tab on its own HTTPS host; it is never framed into Rancher.
- **Containment.** Set `config.allowCustomConnections: false`, as the values below do; Studio does not force it.
  The review gates only discovered databases: with custom connections on, the default when the value is unset, a signed-in user can point Studio at any Service its pod reaches.
  MCP and the agent stay off while the review is on, and so does the built-in sample connection unless `LIBREDB_EMBEDDED_SAMPLE` is `true` ([SEED_CONNECTIONS.md, What the review switches off](SEED_CONNECTIONS.md#what-the-review-switches-off)).

### Setting it up

1. As a Rancher administrator, turn on the `oidc-provider` feature flag, which restarts Rancher, and create the `OIDCClient` with Studio's callback URL ([OIDC.md, Rancher](OIDC.md#rancher) has the manifest and the scope each Rancher line accepts).
2. As the cluster's owner, create a namespace for Studio outside every Rancher project, so project members cannot read its Secrets, and write the client id and secret into a Secret there as `oidc-client-id` and `oidc-client-secret`.
3. When Rancher's certificate comes from a private CA, give Studio that CA ([chart README, Trusting a private CA](../charts/libredb-studio/README.md#trusting-a-private-ca)).
4. Install the chart into that namespace with the [Rancher mode values](#rancher-mode-values), through Helm or Rancher's Apps page, whose form covers them and takes the ingress host in its YAML view ([HELM_CHART.md, Rancher mode](HELM_CHART.md#12-rancher-mode) has the reasons).
   Keep `config.allowCustomConnections: false`, so users reach only the databases the review allows.
   The discovered namespaces must exist first, and the access review's ClusterRole and the `NavLink` need a cluster owner.
5. Open LibreDB Studio from the cluster's menu.

### Rancher mode values

```yaml
authProvider: oidc
config:
  oidcIssuer: https://rancher.example.com/oidc
  oidcScope: openid profile groups
  oidcPrompt: omit
  oidcAutoRedirect: true
  sessionTtlSeconds: 900          # at most 900 with the review on
  allowCustomConnections: false
secrets:
  oidcExistingSecret: libredb-studio-oidc
agent:
  enabled: false
seedConnections:
  cacheTTL: 10000                 # the connection list, discovered databases included, is read every 10 s
accessReview:
  enabled: true
  cacheSeconds: 15
discovery:
  kubernetes:
    enabled: true
    namespaces: [team-a, team-b]
rancher:
  navLink:
    enabled: true
    label: LibreDB Studio
    group: Databases
    target: _blank
ingress:
  enabled: true
  hosts:
    - host: studio.example.com
      paths:
        - path: /
          pathType: Prefix
```

**Sign-in.** `secrets.oidcExistingSecret` sources only `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, from the keys `oidc-client-id` and `oidc-client-secret`, and the pod does not start until the Secret holds both; it needs `authProvider=oidc`, and the render fails with `secrets.existingSecret`, `secrets.oidcClientId` or `secrets.oidcClientSecret` beside it.
`config.oidcScope` must be set, because Rancher refuses the default's `email` scope.
Logout ends Studio's session only, since Rancher has no end-session endpoint.

**Connections.** `config.allowCustomConnections` unset writes nothing and the app keeps custom connections on; `false` keeps every user to the seed and discovered connections ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#custom-connections)).
Seed connections of your own come from `seedConnections.config`, `seedConnections.existingConfigMap`, or `seedConnections.existingSecret` for a seed file that holds passwords; `config.seedLiteralValues: true` forbids `${ENV}` and `${vault:...}` references in it.

**NavLink.** `rancher.navLink.enabled` renders a cluster-scoped `ui.cattle.io/v1` `NavLink` to `https://<first ingress host><config.basePath>`, only where the cluster serves that API; elsewhere the install notes say nothing was rendered.
The link is always https, so serve TLS for that host, through `ingress.tls` or in front of the ingress, and the render fails without `ingress.enabled` and a concrete first host (no wildcard).
`rancher.navLink.iconSrc` takes an https URL or a `data:image/` URI, and the link's `app.kubernetes.io/name` label stays `libredb-studio`, by which the LibreDB Rancher extension finds it.

**Access review.** `accessReview.enabled` turns the review on, names Studio's Deployment as the admin target, and grants Studio's ServiceAccount `create` on `subjectaccessreviews` through a ClusterRole and binding, with a projected token of that account mounted read-only.
`accessReview.cacheSeconds` (0 to 60) and `accessReview.signIn` are written only when set, and `accessReview.tokenExpirationSeconds` (600 to 86400) sets the projected token's lifetime, 3600 seconds by default.
Admin then comes only from the review, so no password account is created.
The render fails, naming the value, beside a setting the review cannot run with: another `authProvider`, `config.oidcRoleClaim`, `mcp.enabled`, `agent.enabled=true`, `governance.enabled`, a local password, or `config.sessionTtlSeconds` unset or above 900.
With `networkPolicy.enabled` the review also opens egress on 6443; another API server port goes in `networkPolicy.additionalEgress`.
When an install that already signs people in through OIDC turns the review on, rotate `secrets.jwtSecret` in the same upgrade, because an earlier session keeps its role until it expires.

**Discovery.** `discovery.kubernetes.enabled` runs the exporter as a one-replica Deployment `<fullname>-discovery`, with a ServiceAccount of its own that may `list` each discovered kind and `get` Secrets and Services in each namespace of `discovery.kubernetes.namespaces`, and never list or watch Secrets.
`discovery.kubernetes.kinds` (`cnpg` alone when empty), `intervalMs` (30000), `maxAgeMs`, `resources` and `clusterDomain` tune it ([SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#platform-discovery-kubernetes) lists the kinds).
Without the access review the discovered databases are listed for admins only.

The review and discovery each need one replica, because the groups of each sign-in and the caches live in one process, so `replicaCount` above 1 or `autoscaling.enabled` fails the render.
The OLM operator does not offer Rancher mode ([OPENSHIFT.md, What the operator may do](OPENSHIFT.md#what-the-operator-may-do)): set these values with Helm or Rancher's Apps page.

### What we measured

On community Rancher v2.15.2 with an imported K3s v1.35.5 cluster, CloudNativePG 1.30.1 and local Rancher users:

- With a live Rancher session, Studio signs in without a form, and a link that names a database keeps it through Rancher's sign-in page.
- The administrator and the cluster owner sign in as Studio admins; a project member signs in as a user and sees only the database of the project they may read; a Rancher user with no role in the cluster is refused.
- Compared with Rancher's own answers for local users, the review never allowed more; it denied only Secrets that Rancher grants through `system:authenticated` or `system:cattle:authenticated` alone (see Limits).
- A Rancher role removed or granted reached the cluster within about a second.
  By design Studio then follows within the review cache lifetime (`accessReview.cacheSeconds`, 30 when unset), and an open tab's list within that plus the list refresh (`seedConnections.cacheTTL`); scenario R5 of the E2E task measures it.
  A loaded Rancher or many clusters can be slower, so the bound is Rancher's own propagation plus those two times.
- A changed export Secret reached Studio's pod in 41 to 85 seconds, the kubelet's sync delay, so a new database appears within the exporter's interval plus that delay.
- Signing out of Rancher does not end a Studio session; it lasts until the session lifetime, at most 900 seconds with the review on, after which Studio sends the browser back to Rancher.

### Not tested yet

- Access bound to the group principals of an external identity provider connected to Rancher; only local users were compared.
- Rancher's project network isolation: whether Studio, in a namespace outside every project, still reaches the database Services of project namespaces.
- Rancher mode end to end on 2.14.3; there only the OIDC exchange was measured, and it answered as 2.15.2 does.
- Rancher Prime builds.

### Limits

- One Studio serves one cluster, with one replica.
- A Secret that Rancher grants only through `system:authenticated` or `system:cattle:authenticated` is denied in Studio, the safe direction.
- The OLM operator does not offer Rancher mode.

### The LibreDB Rancher extension

A Rancher UI extension that adds a Databases page, an "Open in LibreDB Studio" action and a setup wizard is in development in [libredb/libredb-studio-rancher-extension](https://github.com/libredb/libredb-studio-rancher-extension).
It is not released or listed yet, so set Rancher mode up with the steps above.
