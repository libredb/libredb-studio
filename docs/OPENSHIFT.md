# LibreDB Studio on OpenShift

On OpenShift, Studio installs through its operator from the community catalog or with its Helm chart, signs people in with their OpenShift account, lists the databases of the cluster's database operators, and links itself from the web console.
Its console plugin adds a Databases page and an item on each database's details page to the web console, which open the database in Studio in a new tab.

## Supported versions

- The chart's openshift mode, the operator installed from OperatorHub (OLM v0), the console link and openshift sign-in are tested on OpenShift 4.22 (CRC 4.22.14).
  OLM v1 installs the operator only where the `NewOLMOwnSingleNamespace` feature gate is on (see [OLM v1](#olm-v1)).
- The operator bundle declares OpenShift 4.16 as its oldest release; 4.14 and 4.15 are untested.
- The console plugin needs OpenShift 4.19 or later; tested on 4.22 (CRC 4.22.14).
  On 4.16 to 4.18 the operator and the chart run without it, and the console link works.
- Sign-in with OpenShift accounts needs the cluster's built-in OAuth server.
  A cluster with direct external OIDC authentication has none: there Studio uses [OIDC sign-in](OIDC.md) without Kubernetes discovery, which the chart refuses with `authProvider=oidc` where `config.openshift.io/v1` is served, because the access review of an OIDC session denies every request there.
- Every `features.operators.openshift.io` annotation of the operator is false: openshift sign-in never uses a proxy, the image is referenced by tag, and there is no FIPS build, cluster TLS profile or cloud token authentication.

## Install from OperatorHub

A cluster admin installs the operator once per cluster, into the namespace of the cluster's Studio, and creates one `LibreDBStudio` there.
The operator reconciles only the `LibreDBStudio` of its own namespace.

1. Install **LibreDB Studio** (package `libredb-studio-operator`) from the Community catalog in the console's OperatorHub, or from the CLI.
   Its only install mode is **A specific namespace on the cluster**.
   Keep **Operator recommended Namespace** at `libredb-studio`, which the console creates when it does not exist, and choose Manual approval ([Upgrading the operator](#upgrading-the-operator)).
   When the form says that the namespace already exists, check it as step 2 shows before you install, or pick another name.
   From the CLI, as a cluster admin, create the namespace, an OperatorGroup for it and a Subscription in it:

   ```sh
   oc create namespace libredb-studio
   ```

   ```yaml
   apiVersion: operators.coreos.com/v1
   kind: OperatorGroup
   metadata:
     name: libredb-studio
     namespace: libredb-studio
   spec:
     targetNamespaces:
       - libredb-studio
   ---
   apiVersion: operators.coreos.com/v1alpha1
   kind: Subscription
   metadata:
     name: libredb-studio-operator
     namespace: libredb-studio
   spec:
     name: libredb-studio-operator
     channel: alpha
     source: community-operators
     sourceNamespace: openshift-marketplace
     installPlanApproval: Manual
   ```

   `oc create namespace` fails when the namespace exists; do not reuse one, because any user may request a project and then administers it.
   With Manual approval, OLM installs nothing until the first InstallPlan is approved:

   ```sh
   oc -n libredb-studio get installplan
   oc -n libredb-studio patch installplan <name> --type merge -p '{"spec":{"approved":true}}'
   ```

   Confirm the install in Installed Operators (Status Succeeded) or with `oc get csv -n libredb-studio`.

2. Check that only cluster admins may write in the namespace:

   ```sh
   oc get rolebindings -n libredb-studio
   oc get namespace libredb-studio -o jsonpath='{.metadata.annotations.openshift\.io/requester}'
   oc adm policy who-can create pods -n libredb-studio
   oc adm policy who-can update secrets -n libredb-studio
   ```

   Only the default ServiceAccount bindings and the ones OLM made for the operator should be listed, the second command should print nothing (a requested project names its requester), and the last two should name only cluster admins, the operator's service account and system accounts, since RoleBindings do not show a ClusterRoleBinding that gives a group `edit` or `admin` everywhere.
3. Create one `LibreDBStudio` in that namespace with openshift-mode values, and keep its RoleBindings to cluster admins only ([The cluster Studio namespace](#the-cluster-studio-namespace)).
   The spec takes the chart's values ([The chart's openshift mode](#the-charts-openshift-mode)):

   ```yaml
   apiVersion: studio.libredb.org/v1alpha1
   kind: LibreDBStudio
   metadata:
     name: studio
     namespace: libredb-studio
   spec:
     authProvider: openshift
     openshiftRoute:
       enabled: true
       host: studio.apps.example.com
     discovery:
       kubernetes:
         enabled: true
         namespaces: [team-a, team-b]
         kinds: [cnpg]
     openshift:
       consoleLink:
         enabled: true
   ```

   Under the operator, a Studio admin is whoever may `update` this `LibreDBStudio`.

A `LibreDBStudio` in any other namespace gets no status, finalizer or objects; a team's own Studio is a [Helm install](#install-with-helm).
The operator sets `operator.managed` and `operator.clusterStudioNamespace`, its own namespace, over the resource's spec, but the resource still chooses the namespaces discovery covers.

The cluster keeps one install of the operator, which this should show in one namespace:

```sh
oc get csv -A | grep libredb-studio-operator
```

OLM lets anyone who may edit a namespace create a Subscription there, and where an OperatorGroup names no `serviceAccountName`, OLM installs the subscribed operator with every right its CSV asks for, this one's cluster-wide rights included.
So an OperatorGroup in a namespace that users other than cluster admins edit names a `serviceAccountName`, whose rights then bound what OLM installs there.

### The cluster Studio namespace

The cluster Studio namespace is also the operator's namespace, so whoever may write in it controls what the operator does in the cluster.
Whoever may edit the `LibreDBStudio` there chooses the namespaces Studio discovers and is a Studio admin, and the operator carries out that choice with its own service account.
So only cluster admins may hold RoleBindings in that namespace: the operator's limits rest on it.
Create it with the console's recommended namespace or with `oc create namespace` as a cluster admin, never through a project request, since the user who requests a project administers it; a namespace that already existed needs its RoleBindings and requester checked first, as step 2 shows.
Run the one Studio with discovery there.

### What the operator may do

The operator applies the `LibreDBStudio` as a Helm release with its own service account.
In its own namespace it may manage the objects the chart renders, Routes with `routes/custom-host`, and Events.
Across the cluster it may manage Roles and RoleBindings, which discovery renders in each discovered namespace; `get` Secrets and Services and `get`, `list` and `watch` the kinds discovery lists, since it may create the exporter's Roles only with verbs it holds; manage ConsoleLinks and the ConsolePlugin `libredb-studio`; and `get` Namespaces.

Outside its namespace the operator can create no workload, Service, Secret, ConfigMap, NetworkPolicy, Route or Job, and it can neither list nor watch Secrets.
Its roles hold no ClusterRole or ClusterRoleBinding rule and nothing on `consoles`, so a resource with `accessReview.enabled` or a Rancher NavLink fails to reconcile.
Its service account creates token and subject access reviews only through the metrics auth role that guards its metrics endpoint.

### Upgrading the operator

With Automatic approval, the console's default, OLM upgrades the operator as soon as a release reaches the channel.
So install with Manual approval, and before approving an upgrade's InstallPlan check every `LibreDBStudio` (`oc get libredbstudios -A`) against the CRD's limits, which OLM's upgrade check does not apply:

- `extraObjects` is refused, since the operator would create those manifests with its own permissions.
- `postgresql` takes only `enabled`, `auth`, `image`, `primary`, `tls`, `metrics`, `volumePermissions` and `commonLabels`, and the API server drops any other key; with `postgresql.backup.enabled` the backup CronJob and its claim go with it, dumps included, so copy the dumps out first.
- Clear `postgresql.extraDeploy`, `postgresql.namespaceOverride`, `postgresql.metrics.serviceMonitor.namespace` and `postgresql.metrics.prometheusRule.namespace` first, or on OpenShift 4.16 the resource stops reconciling and its delete never completes.
- `route` takes at most 64 keys, and a route's `kind` must be `HTTPRoute` with an `apiVersion` of `gateway.networking.k8s.io`.
- The bundled PostgreSQL's ServiceMonitor and PrometheusRule move into the resource's namespace, so a monitoring stack must select them there.

### Moving from operator 1.1.0

Operator 1.1.0 installs for all namespaces, in `openshift-operators`, and OLM cannot move an install to another install mode: a later version's CSV fails with `UnsupportedOperatorGroup` while 1.1.0 keeps running, and so does an install in another namespace.
So 1.1.0 is uninstalled first, keeping its resources, each team's `LibreDBStudio` becomes a Helm release, and the new version is installed for the namespace of the cluster's Studio (tested on OpenShift 4.22 with Helm 4.1.3).

1. List the resources with `oc get libredbstudios -A`.
   The cluster's Studio is the one in the namespace only cluster admins write; the others are team Studios.
2. Approve no InstallPlan of the new version and install it in no other namespace yet: either applies the new CRD, under which 1.1.0 then runs on, so if one happened make the [upgrade checks](#upgrading-the-operator) on every resource at once.
3. Uninstall 1.1.0 and keep its resources: in Installed Operators in `openshift-operators`, run Uninstall Operator on the LibreDB Studio row that offers it (the new version's row, showing Failed, once an upgrade InstallPlan was approved), with "Delete all operand instances for this operator" left unchecked where the dialog shows it.
   The console removes the Subscription and that row's CSV only, so then delete every `libredb-studio-operator` CSV left in `openshift-operators` with the second command below.
   From the CLI, run both commands:

   ```sh
   oc delete subscription libredb-studio-operator -n openshift-operators
   oc get csv -n openshift-operators -o name | grep libredb-studio-operator | xargs oc delete -n openshift-operators
   ```

   Either way, check that `oc get csv -n openshift-operators | grep libredb-studio-operator` prints nothing before step 4, since a 1.1.0 CSV left in place keeps reconciling every namespace.
   Keep the CRD: deleting it deletes every `LibreDBStudio` and what each one owns.
   The Studios keep running, and nothing reconciles them until step 5.
4. Move each team Studio to a Helm release of the same name in the same namespace.
   Helm applies a release with the rights of whoever runs it, and the values file is the resource's spec, which anyone who may edit the namespace wrote, so the team runs these commands with its own rights, never a cluster admin.
   First a cluster admin removes what the release placed outside the team's namespace, which the team's rights cannot change: the discovery Roles and RoleBindings in other namespaces, the ConsoleLink, and what `postgresql.extraDeploy`, `postgresql.namespaceOverride` or the `postgresql.metrics` ServiceMonitor and PrometheusRule namespaces put elsewhere, each named in its `meta.helm.sh/release-name` and `meta.helm.sh/release-namespace` annotations; a PostgreSQL moved to another namespace holds the team's data, so its data is copied out first.
   Then a user with `edit` or `admin` in the team's namespace runs:

   ```sh
   helm repo add libredb https://libredb.org/libredb-studio/
   helm repo update libredb
   oc patch libredbstudio <name> -n <namespace> --type merge -p '{"metadata":{"finalizers":null},"spec":{"postgresql":{"extraDeploy":null,"namespaceOverride":null,"metrics":{"serviceMonitor":{"namespace":null},"prometheusRule":{"namespace":null}}}}}'
   oc get libredbstudio <name> -n <namespace> -o jsonpath='{.spec}' > <name>-values.json
   oc delete libredbstudio <name> -n <namespace> --cascade=orphan
   helm upgrade <name> libredb/libredb-studio --version 0.1.117 -n <namespace> -f <name>-values.json --set discovery.kubernetes.enabled=false --set openshift.consoleLink.enabled=false
   ```

   The patch removes the finalizer while nothing reconciles and clears the four values the new CRD refuses, since on OpenShift 4.16 a resource that still holds one takes no write; add any `route` entry the new CRD refuses.
   The orphaning delete leaves the Studio's objects and its data claim in place, and Helm upgrades the same release, which the operator installed through Helm.
   The two `--set` flags keep the release to the team's namespace.
5. Install the new version for a specific namespace, as [Install from OperatorHub](#install-from-operatorhub) shows; the install applies the new CRD, so make the [upgrade checks](#upgrading-the-operator) on the cluster's Studio first.
   Prefer the recommended `libredb-studio` with a new `LibreDBStudio`, moving the old cluster Studio to Helm as in step 4.
   Keep the old cluster Studio's namespace only when only cluster admins have written it since it was created: then create only the OperatorGroup and the Subscription there, and the operator takes the resource over in place.
6. A `LibreDBStudio` left in another namespace is ignored, but one that still carries the 1.1.0 finalizer blocks its own and its namespace's deletion until the finalizer is removed as in step 4.

### OLM v1

OLM v1 installs a bundle whose only install mode is OwnNamespace only behind the `NewOLMOwnSingleNamespace` feature gate, which OpenShift 4.19 to 4.22 enable only in the TechPreviewNoUpgrade and DevPreviewNoUpgrade feature sets.
There a `ClusterExtension` installs the bundle with `spec.config.inline.watchNamespace` set to the install namespace and a service account whose rights cover the bundle's; this path has not run.

## Install with Helm

A cluster admin installs the chart's openshift mode with Helm from the repository `https://libredb.org/libredb-studio/` or from `oci://ghcr.io/libredb/charts/libredb-studio`.
Discovery of other namespaces creates Roles there and a ConsoleLink is cluster-scoped, so such an install needs a cluster admin, and the [cluster Studio namespace](#the-cluster-studio-namespace) rule applies to the release's namespace.
Teams install their own Studio this way, in their own namespace and with their own rights; it discovers no other namespace and renders no ConsoleLink.

The console's Helm catalog lists the chart once its repository is added: anyone with `edit` in a namespace may add it there with a ProjectHelmChartRepository, and a cluster admin for every namespace with a cluster-scoped HelmChartRepository of the same `spec`:

```yaml
apiVersion: helm.openshift.io/v1beta1
kind: ProjectHelmChartRepository
metadata:
  name: libredb
  namespace: team-a
spec:
  name: LibreDB
  connectionConfig:
    url: https://libredb.org/libredb-studio/
```

### The chart's openshift mode

`authProvider=openshift` signs people in with their OpenShift account (see [Sign-in with the OpenShift OAuth server](#sign-in-with-the-openshift-oauth-server)):

```yaml
authProvider: openshift
openshiftRoute:
  enabled: true
  host: studio-data.apps.example.com
discovery:
  kubernetes:
    enabled: true
    namespaces: [team-a, team-b]
    kinds: [cnpg, pgo]
openshift:
  consoleLink:
    enabled: true
```

```sh
helm install studio libredb/libredb-studio --namespace data -f openshift-values.yaml
```

The chart wires the [OAuth client](#the-oauth-client-studios-serviceaccount) on Studio's ServiceAccount, with a token of `openshift.signIn.tokenExpirationSeconds` (600), and writes the `OPENSHIFT_*` [variables](#variables) and the admin target before `extraEnv`.
It writes no `ADMIN_PASSWORD`, `USER_EMAIL`, `USER_PASSWORD` or `SEED_CACHE_TTL_MS`, so `seedConnections.cacheTTL` is ignored in this mode; `config.sessionTtlSeconds` and `openshift.signIn.reviewCacheSeconds` override the app's 28800 and 15 seconds.

The render fails, naming the value, for every values set the mode cannot run: `openshiftRoute.enabled` off or `openshiftRoute.host` empty (the host is fixed at install time), `serviceAccount.create=false`, `serviceAccount.name=default` or, with discovery on, the exporter's `<fullname>-discovery`, `serviceAccount.automountServiceAccountToken=true`, `replicaCount` above 1 or `autoscaling.enabled` (the users' tokens and the caches live in one process), `config.oidcRoleClaim`, `mcp.enabled`, `agent.enabled=true`, `accessReview.enabled`, `accessReview.cacheSeconds` or `accessReview.signIn` (use `openshift.signIn.*`), `secrets.adminPassword` or `secrets.userPassword`, `governance.enabled`, another OAuth redirect in `serviceAccount.annotations`, an `extraVolumes` entry named `openshift-oauth` or an `extraVolumeMounts` entry at `/var/run/secrets/libredb/openshift`, and an effective `image.tag` that is a version at or below 1.1.0 (a tag that is not a version passes).
An install wired by hand moves to this mode by dropping those `extraVolumes` and `extraVolumeMounts`, the `OPENSHIFT_*`, `KUBERNETES_ACCESS_REVIEW_ADMIN_*` and `NEXT_PUBLIC_AUTH_PROVIDER` entries of `extraEnv`, and the two annotations, in the upgrade that sets `authProvider=openshift`.
In every mode, an `extraEnv` `NEXT_PUBLIC_AUTH_PROVIDER` naming another mode than `authProvider` fails the render, and so do `OPENSHIFT_OAUTH_CLIENT_ID` and `OPENSHIFT_OAUTH_TOKEN_FILE` outside this mode.

With discovery on, each person lists only the discovered databases whose credential Secret they may `get`, and the chart writes `ALLOW_CUSTOM_CONNECTIONS=false` unless `config.allowCustomConnections` is set; `true` lets a user's own connection reach any database the pod reaches, past the review.
The NetworkPolicy then renders by default: its database-port rule allows only the discovered namespaces, plus the release namespace while `postgresql.enabled` holds Studio's storage, while DNS (53, 5353), 443 and 6443 stay open to every destination, and ingress is TCP `service.targetPort` plus `networkPolicy.additionalIngress`.
Only the six database ports are confined: a policy matches after the Service rewrite, so a principal who may write EndpointSlices in a discovered namespace (the default `edit` role may not) could still point a Service elsewhere on 53, 5353, 443 or 6443.
An external storage database goes in `networkPolicy.additionalEgress`, and `networkPolicy.enabled=false` is the opt-out.
An upgrade with `--reuse-values` from chart 0.1.113 or earlier carries that release's `networkPolicy.enabled: false` and so opts out silently: upgrade with `--reset-then-reuse-values`, or set `networkPolicy.enabled=true`; the install notes warn when the policy is off in this mode.
Run one Studio with discovery per cluster, with `openshift.consoleLink` as its `ApplicationMenu` link; a team's own Studio runs without discovery, behind a `NamespaceDashboard` link ([Links from the web console](#links-from-the-web-console)).
Under the operator, cross-namespace and cluster-scoped objects render only for the release in `operator.clusterStudioNamespace`.

### Exposing Studio

| Values | Object | Where it works |
|--------|--------|----------------|
| `ingress.*` | Ingress | Any cluster with an Ingress controller; the OpenShift router turns it into a Route and reads `route.openshift.io/termination` from its annotations |
| `route.*` | Gateway API HTTPRoute | Any cluster with a Gateway API implementation |
| `openshiftRoute.*` | OpenShift Route | OpenShift |

The Route terminates TLS at the router (`edge`, the only termination the image supports) and redirects plain HTTP.
With `openshiftRoute.host` empty the router generates a host; setting one needs `routes/custom-host` in the namespace.
The router cuts a request after 30 s by default, so the chart sets `openshiftRoute.timeout` to `120s`, which must exceed the largest query timeout an admin allows: a query that fails with a JSON parse error after about 30 seconds was cut by the router, whose 504 page is not Studio's JSON.
`openshiftRoute.hstsHeader` adds the router's `hsts_header` annotation.
With `networkPolicy.enabled` on OpenShift, and in openshift mode, the policy also allows egress on UDP and TCP 5353, where `dns-default` forwards DNS, and TCP 6443, where `kubernetes.default.svc` lands.

### Other chart values on OpenShift

- **Security context.** With `global.compatibility.openshift.adaptSecurityContext: auto`, the default, the chart omits its fixed `runAsUser`, `runAsGroup` and `fsGroup` where `security.openshift.io/v1` is served, so `restricted-v2` assigns them; `force` always adapts and `disabled` never does.
- **Trusted CA bundle.** `openshift.trustedCABundle.enabled` renders a ConfigMap labelled `config.openshift.io/inject-trusted-cabundle: "true"`, which the Cluster Network Operator fills with the cluster's trusted bundle, mounts it and sets `NODE_EXTRA_CA_CERTS` to it, so Studio trusts every CA the cluster trusts.
  It refuses an `extraEnv` `NODE_EXTRA_CA_CERTS`, since the variable takes one file; for another CA see the chart README's [Trusting a private CA](../charts/libredb-studio/README.md#trusting-a-private-ca).
  A first start that races the injection exits, and the restart picks the bundle up.
- **Topology.** `openshift.topology.partOf` and `openshift.topology.runtime` set `app.kubernetes.io/part-of` and `app.openshift.io/runtime` on every Deployment and pod template, and with `postgresql.enabled` Studio's Deployment carries `app.openshift.io/connects-to` naming the database.
- **GitOps.** `helm template` without a cluster cannot detect OpenShift, so set `global.compatibility.openshift.apis=force` and `global.compatibility.openshift.adaptSecurityContext=force`.
- **Checking an install.** `helm test studio` runs one pod that asks `/api/db/health` through the Service.

The Route, the trusted CA bundle, the console link and the console plugin each fail the render where their API is not served and `apis` is not `force`.

## Links from the web console

With `openshift.consoleLink.enabled`, the console links to Studio at `https://<openshiftRoute.host><config.basePath>`, a host this release's Route or one of its `ingress.hosts` serves, so the link never points at a host anyone else could claim; the ConsoleLink is cluster-scoped and needs a cluster admin.

- An `ApplicationMenu` link lists Studio in the console's application launcher under `openshift.consoleLink.section` (`LibreDB`), with `openshift.consoleLink.imageUrl` as its icon, and opens it in a new tab.
  With discovery on it is named `libredb-studio` and labelled `app.kubernetes.io/name: libredb-studio`, which locates the cluster's Studio; any other link is named `<namespace>.<fullname>`.
- A `NamespaceDashboard` link shows on the dashboard of `openshift.consoleLink.namespaces` or of the namespaces `openshift.consoleLink.namespaceSelector` selects, and nowhere else; the render fails with neither, or with discovery on.
  It is for a team's Studio; under the operator there is only the cluster's Studio.
- Every authenticated user may read every ConsoleLink, so a link carries Studio's address, its name and the chart's common labels, never a discovered namespace.

A signed-out visit from the link goes to the cluster's login page, which may ask for the OpenShift password again even when the console tab is signed in, since the OAuth server keeps no login session another client could reuse.

## The console plugin

The console plugin `libredb-studio` adds a Databases page under Home and an item on the details page of each supported database resource (CloudNativePG and EDB `Cluster`, Crunchy `PostgresCluster`, `MongoDBCommunity`).
The item shows on the generic details page, the one Search and the resource's own list open (`/k8s/ns/<namespace>/<group>~<version>~<kind>/<name>`); the console renders no plugin details item on the operand details page that Installed Operators opens, and the Databases page lists the same database.
The page lists the resources the signed-in user may list in the chosen project, or in all projects for a user who may list them cluster-wide, and opens one in Studio in a new tab.
It finds Studio only through the ConsoleLink named `libredb-studio`, so it needs `discovery.kubernetes.enabled` and `openshift.consoleLink.enabled` with `location: ApplicationMenu`.
Per row it asks one access review, whether the user may `get` the row's credential Secret, only as a hint; the plugin never reads a Secret, and Studio reviews again with the user's own token when the database opens.
It needs OpenShift 4.19 or later.

### Turning it on

`openshift.consolePlugin.enabled` on the cluster Studio renders the plugin's server and the ConsolePlugin, a cluster-wide singleton, so one release per cluster and a cluster admin install it.
The plugin then stays off in the console until a cluster admin turns it on, in one of three ways:

- the operator's install form, whose console plugin toggle defaults to Disabled on a community catalog ("Ecosystem > Software Catalog" on 4.20 and later, "OperatorHub" on 4.19);
- the console's Console plugins page, Administration > Cluster Settings > Configuration > Console, tab Console plugins;
- this patch, which the chart's install notes print, and which adds `libredb-studio` to `spec.plugins` once and keeps the other plugins in their order:

  ```sh
  (
    set -eu
    plugins=$(oc get consoles.operator.openshift.io cluster -o jsonpath='{.spec.plugins}')
    case "$plugins" in *'"libredb-studio"'*) exit 0 ;; esac
    if [ -z "$plugins" ]; then
      oc patch consoles.operator.openshift.io cluster --type=json -p '[{"op":"add","path":"/spec/plugins","value":["libredb-studio"]}]'
    else
      oc patch consoles.operator.openshift.io cluster --type=json -p '[{"op":"add","path":"/spec/plugins/-","value":"libredb-studio"}]'
    fi
  )
  ```

  The parentheses run it in a subshell, so its `exit` and `set -eu` leave the shell it is pasted into running.

Turning it on restarts the console pods, which may sign people out once.
The chart renders no Job and the operator patches nothing: turning the plugin on changes every console session, so it stays a cluster admin's act ([HELM_CHART.md](HELM_CHART.md#14-openshift-console-plugin) has the reasons).
An upgrade with `--reuse-values` from chart 0.1.117 or earlier keeps values that have no plugin image, so turning the plugin on fails naming `openshift.consolePlugin.image`: upgrade with `--reset-then-reuse-values`, or set the image.

### The plugin's namespace

The console runs the plugin in every console session and sends each console user's token to the plugin's server on every asset fetch.
So whoever may change that server's Deployment runs code in every console session and receives every console user's token: only cluster admins may write the namespace it runs in, and anyone `oc adm policy who-can update deployments.apps -n <namespace>` lists there holds cluster-admin-grade power.

- Under the operator, the server runs in the operator's own namespace, the cluster Studio namespace ([The cluster Studio namespace](#the-cluster-studio-namespace)), which the operator sets; a `LibreDBStudio` chooses neither the namespace nor the image, and any other plugin namespace fails the render, as does an operator namespace that is a requested project.
  Studio gains nothing there: its ServiceAccount holds no right on the server's objects, and the chart refuses a `nameOverride`, `fullnameOverride` or release name that gives Studio the server's name `libredb-studio-console-plugin`.
- On a Helm install, `openshift.consolePlugin.namespace` names it.
  Create it with `oc create namespace <namespace>` right before the install, which fails if the name is taken, never with `oc new-project` or the console's Create Project.
  Then check that no RoleBinding there names a user or a group of users; the `system:deployers`, `system:image-builders` and `system:image-pullers` bindings OpenShift adds to every namespace are expected, and `oc adm policy who-can update deployments.apps -n <namespace>` decides.
  With the plugin on, the release's namespace falls under the [cluster Studio namespace](#the-cluster-studio-namespace) rule: only cluster admins may hold RoleBindings there.
  As the plugin namespace, the chart refuses Studio's own namespace, a discovered namespace and a project someone requested (it carries `openshift.io/requester`), and it refuses a release whose own namespace is a requested project; `helm template` and a client-side dry run skip that lookup, and a custom project request template that drops `openshift.io/requester` hides a requested project from it.

The server runs an image pinned by digest (`openshift.consolePlugin.image`, which the operator sets from `RELATED_IMAGE_PLUGIN`), as its own ServiceAccount with no token, with a read-only root and the nginx configuration the image bakes in, which logs no request header, and serves TLS on 9443 with a certificate from the service CA.
Its NetworkPolicy admits only the `openshift-console` namespace on TCP 9443 and allows no egress; NetworkPolicies add up, so another policy or an AdminNetworkPolicy allow rule that selects the server's pods widens what it may reach.
The ConsolePlugin declares no proxy and no content security policy.

## Sign-in with the OpenShift OAuth server

With `NEXT_PUBLIC_AUTH_PROVIDER=openshift`, people sign in to Studio with their OpenShift account, through the cluster's built-in OAuth server.
Studio runs the authorization code flow with PKCE (S256) and a signed state, with its own ServiceAccount as the OAuth client, and asks for exactly the scope `user:info user:check-access`.
The OAuth server is not an OpenID Connect provider, so this mode is separate from `oidc` ([docs/OIDC.md](OIDC.md)).

### Requirements

- OpenShift 4.16 or later with its built-in OAuth server and any identity provider configured in the cluster's OAuth resource; on a cluster with direct external OIDC authentication Studio answers `openshift_external_oidc`.
- One Studio replica: the signed-in users' tokens live in the memory of the Studio process ([Restart and replicas](#restart-and-replicas)).
- The chart and the operator render the mode from `authProvider: openshift` ([The chart's openshift mode](#the-charts-openshift-mode)); the rest of this section is what they write, for an install that uses neither.

### The OAuth client: Studio's ServiceAccount

A ServiceAccount acts as an OAuth client whose client id is `system:serviceaccount:<namespace>:<ServiceAccount name>`, and whose redirect URI comes from two annotations on it:

```yaml
metadata:
  annotations:
    serviceaccounts.openshift.io/oauth-redirectreference.first: '{"kind":"OAuthRedirectReference","apiVersion":"v1","reference":{"kind":"Route","name":"<Studio Route>"}}'
    serviceaccounts.openshift.io/oauth-redirecturi.first: api/auth/openshift/callback
```

With a base path, the second annotation is the callback path under it without the leading slash, such as `studio/api/auth/openshift/callback`; Studio answers the callback at that exact path only.

The client secret is a ServiceAccount token: mount a projected `serviceAccountToken` with an audience of its own, such as `libredb-studio-oauth-client`, never the API server's, with `expirationSeconds` of at least 600, and name the file in `OPENSHIFT_OAUTH_TOKEN_FILE`.
Studio reads the file again at every sign-in, so a rotated token is used at once.

### Variables

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_AUTH_PROVIDER` | Yes | `local` | `openshift` turns this mode on. It is read when the server starts, and any value other than `local`, `oidc`, `openshift` or unset stops the server at boot. |
| `OPENSHIFT_OAUTH_CLIENT_ID` | Yes | | `system:serviceaccount:<namespace>:<name>` of Studio's ServiceAccount. |
| `OPENSHIFT_PUBLIC_URL` | Yes | | The https URL people open Studio at, the Route host plus the base path when the build has one. The OAuth `redirect_uri` and every redirect of this mode are built from it, never from request headers. |
| `OPENSHIFT_OAUTH_TOKEN_FILE` | Yes | | The projected token file Studio presents as its client secret. |
| `OPENSHIFT_API_URL` | No | `https://kubernetes.default.svc` | The API server Studio reads the OAuth metadata and the signed-in user from. |
| `OPENSHIFT_API_CA_FILE` | No | `/var/run/secrets/kubernetes.io/serviceaccount/ca.crt` | The CA file of the API server, the `ca.crt` key of the `kube-root-ca.crt` ConfigMap. |
| `AUTH_SESSION_TTL_SECONDS` | No | `28800` in this mode | The session lifetime, capped by the access token's own expiry. |
| `KUBERNETES_ACCESS_REVIEW_ADMIN_DEPLOYMENT` | One of the two | | Studio's Deployment as `<namespace>/<name>`, for a Helm install: whoever may update it is a Studio admin. |
| `KUBERNETES_ACCESS_REVIEW_ADMIN_LIBREDBSTUDIO` | One of the two | | Studio's LibreDBStudio resource as `<namespace>/<name>`, for an operator install. |

Studio reads the OAuth metadata from `/.well-known/oauth-authorization-server`, checks that the issuer and both endpoints share one https origin, and caches it for five minutes.
Calls to the API server trust only `OPENSHIFT_API_CA_FILE`; the token call to the OAuth route also trusts Node's roots and `NODE_EXTRA_CA_CERTS`.
No call of this mode goes through a proxy, whatever `HTTPS_PROXY` and `NODE_USE_ENV_PROXY` say.

The server refuses to boot in this mode when a variable above is invalid, the token file is missing, unreadable or empty, the CA file holds no certificate, or any of `ADMIN_PASSWORD`, `USER_PASSWORD`, `OIDC_ROLE_CLAIM`, `OIDC_ADMIN_ROLES`, `OIDC_USER_ROLES`, `OIDC_ROLE_PREFIX` or `OIDC_ALLOWED_EMAIL_DOMAINS` is set, or `LIBREDB_MCP_ENABLED` or `LIBREDB_AGENT_ENABLED` is switched on.
It also refuses to boot in `local` or `oidc` mode when `OPENSHIFT_OAUTH_CLIENT_ID`, `OPENSHIFT_OAUTH_TOKEN_FILE` or `OPENSHIFT_PUBLIC_URL` is set, because whoever set them meant this mode.

### Signing in

A signed-out visit goes straight to the cluster's login page, and the password is asked on every sign-in: the OAuth server keeps no session Studio could reuse.
The first time a user signs in, OpenShift shows its Authorize Access page with two checkboxes, `user:info` and `user:check-access`; both must stay checked, and the choice is remembered per user.
A user who unchecked one is refused with `openshift_scope` until an administrator deletes the user's OAuth client authorization:

```sh
oc delete oauthclientauthorization <user>:system:serviceaccount:<namespace>:<ServiceAccount name>
```

Virtual accounts such as `kube:admin` and `system:admin` cannot sign in: the cluster gives them no user id, and Studio keys every session by it.
A user signs in as `admin` when their own RBAC allows `update` on Studio's Deployment or LibreDBStudio resource, and as `user` otherwise ([Database access and Studio admins](#database-access-and-studio-admins)); no role comes from groups, a claim, a header or a cookie field.

### Sessions and sign-out

A session lasts 8 hours by default, or `AUTH_SESSION_TTL_SECONDS`, and never longer than the access token the cluster issued.
The access token lives only in the Studio process's memory, in a record keyed by a random handle that the signed session cookie carries; it never reaches a cookie, a log, an audit record, storage or a response, and a session whose record is gone reads as signed out.

Sign-out ends the record and the session at once and sends nothing to the cluster; the access token stays valid at the API server until the cluster's `accessTokenMaxAgeSeconds`, able only to read the user's name and ask what the user may do, and the user revokes it on the console's API tokens page.
Server storage is filed under the user's uid, so a user re-created under the same name starts over, and rows from an earlier sign-in mode are not carried over.
MCP, the agent and password sign-in are off in this mode, and `POST /api/auth/login` answers 403.

### Restart and replicas

A restart empties the token records, so every signed-in user meets the cluster's login page once on their next action.
If a record goes missing again right after the sign-in that wrote it, Studio stops on its own login page with `openshift_session_lost` instead of looping; that happens when Studio runs as more than one replica, because each replica holds its own records.

### Troubleshooting

Every refused sign-in lands on the login page with one of these codes, which the audit trail records as the `login_failure` reason.

| Code | Cause and fix |
| --- | --- |
| `openshift_config` | A variable above is invalid, the token file or CA file cannot be read, the session secret is missing, or the OAuth metadata failed a check; the server log names the CA variable or the failed check. |
| `openshift_unreachable` | The API server or the OAuth route did not answer: a network failure, a deadline, a TLS failure (the log says `tls`: check `OPENSHIFT_API_CA_FILE`, and `NODE_EXTRA_CA_CERTS` for the OAuth route), or a 3xx or 5xx answer. |
| `openshift_external_oidc` | The cluster uses direct external OIDC authentication. Use OIDC sign-in instead. |
| `openshift_state_missing` | The callback arrived without the state cookie, for example in another browser or after more than five minutes. Sign in again. |
| `openshift_state_invalid` | The state cookie did not verify or had expired, or came from an older sign-in of another tab. Sign in again. |
| `openshift_denied` | The user pressed Deny on the Authorize Access page. |
| `openshift_scope` | The user unchecked a permission on the Authorize Access page. Delete the user's OAuth client authorization (see above) and sign in again with both checked. |
| `openshift_no_uid` | users/~ gave no user id or a `system:` name, as for `kube:admin`. Sign in with a regular user. |
| `openshift_no_access` | `KUBERNETES_ACCESS_REVIEW_SIGN_IN` is set and its review, made with the user's own token, did not allow them. |
| `openshift_failed` | Anything else, such as a code the OAuth server refused. Sign in again; the server log names the step. |
| `openshift_session_lost` | The session's token record went missing twice in a row. Check that Studio runs as one replica. |

A query that fails with a JSON parse error after about 30 seconds was cut by the router: raise `openshiftRoute.timeout` ([Exposing Studio](#exposing-studio)).

## Database access and Studio admins

In this mode Studio asks the cluster, with the signed-in user's own token and a SelfSubjectAccessReview the scope `user:check-access` allows, so its ServiceAccount needs no review rights.
A discovered database is listed and opened only for a user whose own RBAC allows `get` on its credential Secret, the answer `oc auth can-i get secret/<name> -n <namespace>` gives that user.
A Studio admin is a user whose own RBAC allows `update` on Studio's Deployment or LibreDBStudio resource, checked again on every request of an admin session.
A removed RoleBinding takes effect within the 15-second review cache, and an open tab drops the database at its next refresh, every 10 seconds by default; group changes and deleted tokens can take up to the API server's own authentication cache of about two minutes.
Studio cannot shorten that cache, so to cut a user off within the review cache, remove the RoleBinding that grants them.
The review is always on in this mode, and setting `KUBERNETES_ACCESS_REVIEW` to `off`, or setting `KUBERNETES_ACCESS_REVIEW_API_URL`, `KUBERNETES_ACCESS_REVIEW_TOKEN_PATH` or `KUBERNETES_ACCESS_REVIEW_CA_PATH`, which configure only the OIDC mode's review, stops the server at boot.
[SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md#on-openshift-openshift-sign-in) has which failures deny, what is logged, and the known limits.

## Supported database operators

Discovery lists the databases of the operator resource kinds the bundled provider packages declare, named by slug in `discovery.kubernetes.kinds` (`cnpg` alone by default).
Name every operator kind that runs in a discovered namespace and only those the cluster serves: a kind whose CRD is not served withdraws every discovered namespace.
[SEED_CONNECTIONS.md](SEED_CONNECTIONS.md#platform-discovery-kubernetes) has the exporter, its rights and what every discovered connection gets, and a provider package's own document what its kind needs.

## Browsing the cluster with the Kubernetes provider

To browse the cluster itself with the Kubernetes provider, give it a ServiceAccount token bound to `view` or a reader role.
Never paste a personal `sha256~` token, such as `oc whoami -t` prints: it carries every right of that user, stays valid until the cluster expires it, and is saved with the connection.

## Running the image with an arbitrary user id

OpenShift runs Studio's image with an arbitrary user id whose group is 0, and the image is built for it.
With Docker, `--user <uid>:0` does the same, but a named volume that a start as root used first belongs to `nextjs:nodejs`, so a later `--user <uid>:0` start on it fails with `EACCES`; use a new volume, or give group 0 the owner's access first:

```sh
docker run --rm -v <volume>:/app/data --entrypoint sh ghcr.io/libredb/libredb-studio:latest \
  -c 'chgrp -R 0 /app/data && chmod -R g=u /app/data'
```

## Uninstall

Delete the `LibreDBStudio` in the operator's namespace first and uninstall the operator after it: the operator's finalizer uninstalls the resource's release, its ConsoleLink, its ConsolePlugin and plugin server and the Roles in the discovered namespaces with it, and without the operator the resource's deletion, and its namespace's, never completes.
Resources in other namespaces carry no finalizer of this operator, except ones left from 1.1.0 (see [Moving from operator 1.1.0](#moving-from-operator-110)).
Remove the Subscription and the CSV only once the second `get` lists nothing:

```sh
oc get libredbstudios -n libredb-studio
oc delete libredbstudios --all -n libredb-studio --wait
oc get libredbstudios -n libredb-studio
oc delete subscription libredb-studio-operator -n libredb-studio
oc get csv -n libredb-studio -o name | grep libredb-studio-operator | xargs oc delete -n libredb-studio
```

The console's Uninstall Operator action replaces the last two commands.
OLM leaves the CRD with the four ClusterRoles it generated for the kind, which deleting the CRD removes once no `LibreDBStudio` is left anywhere, and the bundle's own ClusterRoles, which it does not:

```sh
oc delete crd libredbstudios.studio.libredb.org
oc delete clusterrole libredb-studio-operator-libredbstudio-admin-role libredb-studio-operator-libredbstudio-editor-role libredb-studio-operator-libredbstudio-viewer-role libredb-studio-operator-metrics-reader
```

Deleting the operator's namespace last removes its OperatorGroup, and the data claims below with it, so delete it only once they are no longer needed: `oc delete namespace libredb-studio`.

`helm uninstall` and an operator uninstall from the CLI leave `libredb-studio` in `spec.plugins` of `consoles.operator.openshift.io/cluster`; the console's Uninstall Operator action removes it, so check the list either way.
Removing a remaining entry is required: it trusts the next ConsolePlugin named `libredb-studio` in advance, so whoever creates one later has it load in every console session.
On a Helm install, remove the ConsolePlugin, with `helm uninstall` or `openshift.consolePlugin.enabled=false`, before deleting the plugin namespace or Studio's namespace.
The cluster-scoped ConsolePlugin outlives both and still names the server's Service, which anyone who may then create a namespace of that name, through a project request too, could serve to every console session.
Remove the entry by its index, which the first command finds; the `test` operation refuses the patch when that index holds another plugin, and a first command that prints `null` means nothing is left to remove:

```sh
i=$(oc get consoles.operator.openshift.io cluster -o json | jq '.spec.plugins | index("libredb-studio")')
oc patch consoles.operator.openshift.io cluster --type json \
  -p "[{\"op\":\"test\",\"path\":\"/spec/plugins/$i\",\"value\":\"libredb-studio\"},{\"op\":\"remove\",\"path\":\"/spec/plugins/$i\"}]"
```

A Helm install uninstalls with `helm uninstall`, which removes its ConsoleLink and the Roles in the discovered namespaces as well.

Either way, three things outlive the release.
The bundled PostgreSQL's data claims stay; delete them once the data is no longer needed, `<name>` being the release name, which under the operator is the `LibreDBStudio` name:

```sh
oc delete pvc -l app.kubernetes.io/instance=<name> -n <namespace>
```

Each user's OAuth client authorization and Studio access tokens stay too; a cluster admin deletes both for Studio's client id, the `OPENSHIFT_OAUTH_CLIENT_ID` of its Deployment, so note it before the uninstall:

```sh
oc get oauthclientauthorizations -o jsonpath='{range .items[?(@.clientName=="system:serviceaccount:<namespace>:<ServiceAccount name>")]}{.metadata.name}{"\n"}{end}' \
  | xargs -r oc delete oauthclientauthorization
oc get oauthaccesstokens -o jsonpath='{range .items[?(@.clientName=="system:serviceaccount:<namespace>:<ServiceAccount name>")]}{.metadata.name}{"\n"}{end}' \
  | xargs -r oc delete oauthaccesstoken
```
