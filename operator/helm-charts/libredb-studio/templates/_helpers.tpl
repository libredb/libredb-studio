{{/*
Expand the name of the chart.
*/}}
{{- define "libredb-studio.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
We truncate at 63 chars because some Kubernetes name fields are limited to this (by the DNS naming spec).
*/}}
{{- define "libredb-studio.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "libredb-studio.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels
*/}}
{{- define "libredb-studio.labels" -}}
helm.sh/chart: {{ include "libredb-studio.chart" . }}
{{ include "libredb-studio.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "libredb-studio.selectorLabels" -}}
app.kubernetes.io/name: {{ include "libredb-studio.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/*
Create the name of the service account to use
*/}}
{{- define "libredb-studio.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "libredb-studio.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/*
Return the secret name (existing or generated)
*/}}
{{- define "libredb-studio.secretName" -}}
{{- if .Values.secrets.existingSecret }}
{{- .Values.secrets.existingSecret }}
{{- else }}
{{- include "libredb-studio.fullname" . }}
{{- end }}
{{- end }}

{{/*
Return the configmap name
*/}}
{{- define "libredb-studio.configMapName" -}}
{{- printf "%s-config" (include "libredb-studio.fullname" .) }}
{{- end }}

{{/*
Return the PVC name (existing or generated)
*/}}
{{- define "libredb-studio.pvcName" -}}
{{- if .Values.persistence.existingClaim }}
{{- .Values.persistence.existingClaim }}
{{- else }}
{{- printf "%s-data" (include "libredb-studio.fullname" .) }}
{{- end }}
{{- end }}

{{/*
Determine if persistence should be enabled.
Returns "true" if persistence.enabled OR the store is a file (storageInFile).
*/}}
{{- define "libredb-studio.persistenceEnabled" -}}
{{- if or .Values.persistence.enabled (include "libredb-studio.storageInFile" .) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Determine if strict auth mode is active (config.authBootstrap disables the
app's zero-config first run). values.schema.json accepts "", "on", "off" and
the app's isBootstrapEnabled() synonyms ("true"/"false"/"1"/"0",
case-insensitive, optionally whitespace-wrapped); this helper mirrors the
same off-synonyms so any accepted spelling - or an install that bypasses
schema validation (helm --skip-schema-validation) - stays strict in both the
chart and the app instead of splitting into a half-strict state.
*/}}
{{- define "libredb-studio.authStrict" -}}
{{- if has (.Values.config.authBootstrap | toString | trim | lower) (list "off" "false" "0") }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Determine if the local email/password provider is in use (issue #170). Only
that provider logs anybody in with ADMIN_PASSWORD: under authProvider=oidc the
app authenticates against the issuer and the password is never read, so
requiring it - or referencing it from a Secret that has no such key - would
block an OIDC install for no reason. Anything other than "local" is treated as
"not local", so an unknown provider never silently re-enables the password
requirements. JWT_SECRET is deliberately NOT scoped: both providers end up
issuing the app's own session cookie.
*/}}
{{- define "libredb-studio.localAuth" -}}
{{- if eq (.Values.authProvider | toString | trim | lower) "local" }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Return the effective storage provider.
If postgresql subchart is enabled and storageProvider is "local", auto-switch to "postgres".
*/}}
{{- define "libredb-studio.storageProvider" -}}
{{- if and .Values.postgresql.enabled (eq .Values.config.storageProvider "local") }}
{{- "postgres" }}
{{- else }}
{{- .Values.config.storageProvider }}
{{- end }}
{{- end }}

{{/*
Whether the effective store is one file in the data directory: storageProvider sqlite or libredb.
*/}}
{{- define "libredb-studio.storageInFile" -}}
{{- if has (include "libredb-studio.storageProvider" .) (list "sqlite" "libredb") }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Refuse libredb storage above one replica. One process at a time has a LibreDB store open, so a second
pod never opens it. SQLite storage only warns, in NOTES.txt. autoscaling.enabled needs no guard here:
it is ignored with a store in a file (autoscalingEnabled).
*/}}
{{- define "libredb-studio.libredbStorageGuard" -}}
{{- if and (eq (include "libredb-studio.storageProvider" .) "libredb") (gt (int .Values.replicaCount) 1) }}
{{- fail (printf "config.storageProvider=libredb needs replicaCount=1, not %d: one process at a time can open a LibreDB store, so sign-ins and storage requests would fail on every other pod; set replicaCount=1, or config.storageProvider=postgres to run more replicas" (int .Values.replicaCount)) }}
{{- end }}
{{- end }}

{{/*
Determine if autoscaling is effectively enabled. SQLite storage is
single-writer, so a multi-replica HPA would corrupt the shared database
file, and only one pod at a time can open a LibreDB store:
autoscaling.enabled is ignored (the HPA is not rendered and the deployment
falls back to replicaCount) when the effective store is a file
(storageInFile). NOTES.txt warns when this happens.
*/}}
{{- define "libredb-studio.autoscalingEnabled" -}}
{{- if and .Values.autoscaling.enabled (not (include "libredb-studio.storageInFile" .)) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
The explicit agent off-switch, when the operator set one. Empty means "unset":
the chart then writes no LIBREDB_AGENT_ENABLED and the app derives availability
itself (#331 T5), which is the whole point of the derived default and the one
thing this chart must not undo by hard-coding a value.

Absent, present-but-null and a key deleted by a user's `agent: null` all land on
"unset", so the caller never has to tell those three apart.
*/}}
{{- define "libredb-studio.agentFlagSet" -}}
{{- $agent := .Values.agent | default dict }}
{{- if and (hasKey $agent "enabled") (not (kindIs "invalid" (get $agent "enabled"))) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether the operator supplied a model-tuning document, from either source.

One definition for four call sites - the ConfigMap, the env var, the volume and the mount - because
the rule that either source counts is exactly the kind of condition that drifts when it is spelled
out in each place. Naming a source is what enables the feature: there is no separate flag to leave
inconsistent with it, so no values combination renders a pod that mounts a ConfigMap nobody created.
*/}}
{{- define "libredb-studio.agentTuningSet" -}}
{{- $tuning := get (.Values.agent | default dict) "modelTuning" | default dict }}
{{- if or (get $tuning "existingConfigMap") (get $tuning "document") }}
{{- true }}
{{- end }}
{{- end }}

{{/*
The file name the tuning document is mounted under, and therefore the tail of the path the app is
told to read. One definition so the ConfigMap key, the mount and the env var cannot disagree.
*/}}
{{- define "libredb-studio.agentTuningKey" -}}
{{- $tuning := get (.Values.agent | default dict) "modelTuning" | default dict }}
{{- get $tuning "configMapKey" | default "model-tuning.json" }}
{{- end }}

{{/*
Whether an agent run could start in this deployment - the chart's own, deliberately
conservative reading of the runtime's rule (a configured model plus a writable
ledger). It answers "true" only for what this chart can see in its values:

  - agent.enabled=true  -> the operator said so, model or not
  - agent.enabled=false -> never, whatever else is set
  - unset               -> true when the AI configuration in these values would
                           validate: an inline llmApiKey, or one of the providers
                           that needs no key at all

KEY-OPTIONAL PROVIDERS are taken from the app, not guessed: validateConfig
(src/lib/llm/utils/config.ts) requires an API key for "gemini" and "openai" only.
"ollama" needs neither key nor URL, and "custom" needs LLM_API_URL rather than a
key - so requiring an inline llmApiKey of either would miss a model that is fully
configured, and a multi-replica install would render and then derive an available
agent on every pod. Both therefore count on their own. Any provider added to the
llmProvider enum in values.schema.json must be classified into this list or the
one above it.

BLIND SPOTS - the complete list, because a partial one tells the reader the rest
were checked. This helper reads .Values and nothing else, so a model configured
in any of these four places passes it unseen:

  - secrets.existingSecret - a Secret the chart does not create and cannot read
  - extraEnvFrom           - envFrom sources, whose keys are not visible here
  - extraEnv               - rendered verbatim, and NOT inspected for LLM_API_KEY,
                             LLM_API_URL or LLM_PROVIDER (the one entry it does
                             look for is WORKFLOW_TARGET_WORLD, in
                             agentPostgresWorld, which is a different question)
  - Admin, Settings        - a model an administrator saved in Studio's store,
                             with server storage

None of the four is counted, and that is a deliberate trade rather than an
oversight: counting what cannot be read would refuse to render every existing HA
install that keeps a JWT secret in an existingSecret and configures no AI at all.
The cost is that a multi-replica release configuring its model any of those ways
needs agent.enabled=false set by hand.
*/}}
{{- define "libredb-studio.agentPossible" -}}
{{- $agent := .Values.agent | default dict }}
{{- $keyless := list "ollama" "custom" }}
{{- if include "libredb-studio.agentFlagSet" . }}
{{- if get $agent "enabled" }}{{- true }}{{- end }}
{{- else if or .Values.secrets.llmApiKey (has (.Values.config.llmProvider | toString | trim | lower) $keyless) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether this release can run more than one pod. The HPA governs when it is
effectively enabled (the deployment then renders no replicas at all), so its
ceiling is the number that matters there; otherwise replicaCount is.
*/}}
{{- define "libredb-studio.multiReplica" -}}
{{- if include "libredb-studio.autoscalingEnabled" . }}
{{- if gt (int .Values.autoscaling.maxReplicas) 1 }}{{- true }}{{- end }}
{{- else if gt (int .Values.replicaCount) 1 }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether extraEnv selects the multi-replica durable backend. There is no values
field for it on purpose: that backend also needs WORKFLOW_POSTGRES_URL, which
belongs in a Secret and therefore in an extraEnv entry with valueFrom - so the
chart reads the operator's own entry rather than adding a second way to say it.
*/}}
{{- define "libredb-studio.agentPostgresWorld" -}}
{{- range .Values.extraEnv }}
{{- if and (eq (.name | default "") "WORKFLOW_TARGET_WORLD") (eq (.value | default "" | toString) "@workflow/world-postgres") }}
{{- true }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Whether the chart's fixed UID/GID fields must be dropped for OpenShift.
OpenShift's restricted-v2 SCC assigns runAsUser/fsGroup from a per-namespace
range, so a pod that hard-codes IDs outside that range is rejected at
admission. Controlled by global.compatibility.openshift.adaptSecurityContext
(the same contract the Bitnami postgresql subchart honours, so one value
adapts both charts): "auto" adapts when the API server exposes
security.openshift.io/v1, "force" always adapts, "disabled" never does.
*/}}
{{- define "libredb-studio.adaptOpenShiftSecurityContext" -}}
{{- $mode := dig "compatibility" "openshift" "adaptSecurityContext" "auto" (.Values.global | default dict) }}
{{- if or (eq $mode "force") (and (eq $mode "auto") (.Capabilities.APIVersions.Has "security.openshift.io/v1")) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether an OpenShift API is served, for the OpenShift-only objects the chart
renders. Called as
  include "libredb-studio.openshiftApiServed" (dict "ctx" $ "api" "route.openshift.io/v1")
and returns "true" or empty. global.compatibility.openshift.apis "auto" asks
.Capabilities.APIVersions for the named API; "force" treats every OpenShift API
as served, so a GitOps or offline `helm template` with no cluster to ask can
still render the objects. Independent of adaptSecurityContext above, which
speaks only of the pod security context. Read with dig over a defaulted dict,
so a --reuse-values upgrade from a chart without the value behaves as "auto".
*/}}
{{- define "libredb-studio.openshiftApiServed" -}}
{{- $mode := dig "compatibility" "openshift" "apis" "auto" (.ctx.Values.global | default dict) }}
{{- if or (eq $mode "force") (.ctx.Capabilities.APIVersions.Has .api) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether openshift.trustedCABundle is on. Read with dig over a defaulted dict,
so a --reuse-values upgrade from a chart without the openshift block renders
as off.
*/}}
{{- define "libredb-studio.trustedCABundleEnabled" -}}
{{- if dig "trustedCABundle" "enabled" false (.Values.openshift | default dict) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
OpenShift Topology labels, each only when set: app.kubernetes.io/part-of names
the console's Topology application (a Helm install is still grouped by its
release) and app.openshift.io/runtime picks the node icon. Added to the metadata and pod template labels of every Deployment the
chart renders, never to a selector. A key that podLabels also sets fails the
render: the pod template would carry it twice. Read with dig over a defaulted dict, never
`with .Values.openshift.topology.partOf`, which fails on a nil openshift block
under --reuse-values.
*/}}
{{- define "libredb-studio.topologyLabels" -}}
{{- $openshift := .Values.openshift | default dict }}
{{- $podLabels := .Values.podLabels | default dict }}
{{- range $value, $label := dict "partOf" "app.kubernetes.io/part-of" "runtime" "app.openshift.io/runtime" }}
{{- with dig "topology" $value "" $openshift }}
{{- if hasKey $podLabels $label }}
{{- fail (printf "openshift.topology.%s=%s and podLabels %s=%v both set the pod label %s; set it in one place" $value . $label (get $podLabels $label) $label) }}
{{- end }}
{{ $label }}: {{ . | quote }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Pod security context with OpenShift adaptation applied: the fixed
runAsUser/runAsGroup/fsGroup are omitted so the SCC can inject range-valid
IDs (runAsNonRoot and seccompProfile are kept). The app image supports
arbitrary UIDs: all writable paths are volume mounts and the entrypoint
execs directly when not running as root.
*/}}
{{- define "libredb-studio.podSecurityContext" -}}
{{- $psc := .Values.podSecurityContext }}
{{- if include "libredb-studio.adaptOpenShiftSecurityContext" . }}
{{- $psc = omit $psc "runAsUser" "runAsGroup" "fsGroup" }}
{{- end }}
{{- toYaml $psc }}
{{- end }}

{{/*
The bind address this release pins the container to, or empty when it leaves
the choice to the image. An explicit env entry beats the same key delivered by
the ConfigMap through envFrom, so an extraEnv HOSTNAME wins over
config.bindAddress; both are read here, value included, because the value is
now what matters - empty means "the image resolves it and prefers a verified
dual-stack ::".

Blind spot, same as agentPossible: a HOSTNAME whose value the chart cannot read
at template time is invisible here, so such a release is treated as unpinned and
sees no warning. Two shapes reach that: extraEnvFrom, and an extraEnv entry using
valueFrom (a secretKeyRef or configMapKeyRef - legal, since extraEnv items are
free-form EnvVar objects). Neither is new; the key-presence check this replaced
stayed silent on them too. It is left silent rather than warned on because the
value may perfectly well be "::", and a warning aimed at a deliberate IPv4 pin
should not fire at someone who supplied the right answer through a secret. An
operator who does pin IPv4 that way keeps the diagnosis: the container prints the
address it bound and why.
*/}}
{{- define "libredb-studio.effectiveBindAddress" -}}
{{- $bind := .Values.config.bindAddress | default "" | toString | trim }}
{{- range .Values.extraEnv }}
{{- if eq (.name | default "" | toString) "HOSTNAME" }}
{{- $bind = .value | default "" | toString | trim }}
{{- end }}
{{- end }}
{{- $bind }}
{{- end }}

{{/*
Whether this release pins the container to an IPv4-only listener. True when the
effective bind address is set and carries no ":" - "0.0.0.0", "127.0.0.1" and
any other IPv4 literal - which is the one combination a dual-stack Service must
not be paired with. "::" and "::1" are IPv6 forms and are left alone, and empty
is the image-resolved default, which is dual-stack wherever the namespace
allows it.
*/}}
{{- define "libredb-studio.bindPinnedToIPv4" -}}
{{- $bind := include "libredb-studio.effectiveBindAddress" . }}
{{- if and $bind (not (contains ":" $bind)) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether these values ask the Service for an IPv6 address: either a dual-stack
policy, or an explicit IPv6 entry in service.ipFamilies (which needs no policy
when it is the only family, so templates/service.yaml's guard never sees it).

Kubernetes populates the IPv6 EndpointSlice from the pod's own IPv6 address
without ever checking what the process bound, so this is the condition under
which an IPv4-only listener turns into a silent misconfiguration: a green
install whose IPv6 address refuses every connection, on a pod that - probed
only on its primary IP - stays Ready. Since chart 0.1.42 the container resolves
its own address and prefers a verified dual-stack "::", so this can only happen
when the release pins IPv4 explicitly; NOTES.txt warns about exactly that
pairing.
*/}}
{{- define "libredb-studio.serviceWantsIPv6" -}}
{{- if or (has .Values.service.ipFamilyPolicy (list "PreferDualStack" "RequireDualStack")) (has "IPv6" (default (list) .Values.service.ipFamilies)) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Return the full image reference (repository:tag)
*/}}
{{- define "libredb-studio.image" -}}
{{- $tag := default .Chart.AppVersion .Values.image.tag }}
{{- printf "%s:%s" .Values.image.repository $tag }}
{{- end }}

{{/*
Return the PostgreSQL subchart fullname.
Bitnami subchart names resources as: <release>-postgresql (not <release>-<chart>-postgresql).
*/}}
{{- define "libredb-studio.postgresql.fullname" -}}
{{- printf "%s-postgresql" .Release.Name }}
{{- end }}

{{/*
Return the PostgreSQL URL when subchart is enabled.
The subchart serves plain TCP unless postgresql.tls.enabled is set, and Studio turns
TLS on for any non-local host whose URL names no sslmode, so sign-in failed with
"server does not support SSL". sslmode=disable is written only while the subchart's
TLS is off; with it on the URL keeps no sslmode and Studio's TLS default applies.
*/}}
{{- define "libredb-studio.postgresql.url" -}}
{{- $url := printf "postgresql://%s:$(POSTGRES_PASSWORD)@%s:5432/%s" .Values.postgresql.auth.username (include "libredb-studio.postgresql.fullname" .) .Values.postgresql.auth.database }}
{{- if dig "tls" "enabled" false (.Values.postgresql | default dict) }}
{{- $url }}
{{- else }}
{{- printf "%s?sslmode=disable" $url }}
{{- end }}
{{- end }}

{{/* Prefix only the shipped health path; preserve explicit HTTP/exec/TCP probes. With `ready` set
(the readiness probe under governance) the shipped path moves to /api/ready (docs/HELM_CHART.md#11-governance). */}}
{{- define "libredb-studio.probe" -}}
{{- $probe := deepCopy .probe -}}
{{- if and $probe.httpGet (eq ($probe.httpGet.path | default "") "/api/db/health") -}}
{{- $_ := set $probe.httpGet "path" (printf "%s%s" .basePath (ternary "/api/ready" "/api/db/health" (.ready | default false))) -}}
{{- end -}}
{{- toYaml $probe -}}
{{- end -}}

{{/*
Whether this release runs Studio under governance (GOVERNANCE_SOURCE=postgres, docs/GOVERNANCE.md).
`default dict` keeps a values set that predates the block, as an upgrade with --reuse-values carries,
rendering as before.
*/}}
{{- define "libredb-studio.governanceEnabled" -}}
{{- if get (.Values.governance | default dict) "enabled" }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether the governance release may run more than one pod: replicaCount above 1, or autoscaling.enabled
as the operator set it. The raw value rather than autoscalingEnabled, because governance needs
PostgreSQL storage, so the exception that helper makes for a store in a file never applies here.
*/}}
{{- define "libredb-studio.governanceMultiReplica" -}}
{{- if or .Values.autoscaling.enabled (gt (int .Values.replicaCount) 1) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
The Secret key of a governance value, `governancePostgresUrl` or `governancePrivateKeys`, as
secrets.existingSecretKeys maps it. The documented default stands in for a key the map lacks, as a
values set from before these keys carries.
*/}}
{{- define "libredb-studio.governanceSecretKey" -}}
{{- $defaults := dict "governancePostgresUrl" "governance-postgres-url" "governancePrivateKeys" "governance-private-keys" }}
{{- get (.root.Values.secrets.existingSecretKeys | default dict) .name | default (get $defaults .name) }}
{{- end }}

{{/* Where the keyring Secret is mounted, and the file GOVERNANCE_PRIVATE_KEYS_FILE names. */}}
{{- define "libredb-studio.governanceKeyringDir" -}}
/etc/libredb/governance
{{- end }}

{{/*
The governance render guards (docs/HELM_CHART.md#11-governance). Each mirrors a refusal of the boot preflight
(src/lib/governance/preflight.ts) or a v1 constraint, so a values set Studio would refuse to start
with fails the render instead, naming the value to fix. Included from deployment.yaml.
*/}}
{{- define "libredb-studio.governanceGuards" -}}
{{- if include "libredb-studio.governanceEnabled" . }}
{{- $gov := .Values.governance }}
{{- $sticky := get (.Values.stickySessions | default dict) "enabled" }}
{{- if ne (.Values.authProvider | toString | trim | lower) "oidc" }}
{{- fail (printf "governance.enabled requires authProvider=oidc, not %q: under governance the identity provider is the only way to sign in" (.Values.authProvider | toString)) }}
{{- end }}
{{- if not .Values.config.oidcRoleClaim }}
{{- fail "governance.enabled requires config.oidcRoleClaim, the ID-token claim that carries the roles, such as libredb_roles" }}
{{- end }}
{{- if not (get .Values.config "oidcUserRoles") }}
{{- fail "governance.enabled requires config.oidcUserRoles, the role values that make a user, such as user" }}
{{- end }}
{{- if not (get .Values.config "storagePostgresSchema") }}
{{- fail "governance.enabled requires config.storagePostgresSchema, the schema of Studio's storage tables, such as studio" }}
{{- end }}
{{- if not (regexReplaceAll "[,\\s]" (get $gov "allowedEngines" | default "" | toString) "") }}
{{- fail "governance.enabled requires governance.allowedEngines, a comma list of the connection type ids this install governs" }}
{{- end }}
{{- if and (not (get .Values.secrets "governancePostgresUrl")) (not .Values.secrets.existingSecret) }}
{{- fail "governance.enabled requires secrets.governancePostgresUrl, or secrets.existingSecret with the governance URL under its governancePostgresUrl key (default governance-postgres-url)" }}
{{- end }}
{{- if and (not (get .Values.secrets "governancePrivateKeys")) (not .Values.secrets.existingSecret) }}
{{- fail "governance.enabled requires secrets.governancePrivateKeys, or secrets.existingSecret with the keyring under its governancePrivateKeys key (default governance-private-keys)" }}
{{- end }}
{{- if .Values.seedConnections.enabled }}
{{- fail "governance.enabled refuses seedConnections.enabled: the governance source is the only catalog of connections" }}
{{- end }}
{{- if .Values.config.oidcRolePrefix }}
{{- fail "governance.enabled refuses config.oidcRolePrefix: governance mode reads connections from the governance source only" }}
{{- end }}
{{- if eq (get .Values.config "allowCustomConnections" | toString) "true" }}
{{- fail "governance.enabled refuses config.allowCustomConnections=true: governance mode serves only the connections of the governance source; leave it unset or set it to false" }}
{{- end }}
{{- if get (.Values.mcp | default dict) "enabled" }}
{{- fail "governance.enabled refuses mcp.enabled: MCP under governance is not supported in this release" }}
{{- end }}
{{- if eq (get (.Values.agent | default dict) "enabled" | toString) "true" }}
{{- fail "governance.enabled refuses agent.enabled=true: the agent under governance is not supported in this release; leave agent.enabled unset or set it to false" }}
{{- end }}
{{- if .Values.secrets.adminPassword }}
{{- fail "governance.enabled refuses secrets.adminPassword: under governance nobody signs in with a password" }}
{{- end }}
{{- if .Values.secrets.userPassword }}
{{- fail "governance.enabled refuses secrets.userPassword: under governance nobody signs in with a password" }}
{{- end }}
{{- range .Values.extraEnv }}
{{- if hasPrefix "GOVERNANCE_" (.name | default "" | toString) }}
{{- fail (printf "governance.enabled refuses extraEnv entry %s: the chart writes every GOVERNANCE_ variable from the governance values" .name) }}
{{- end }}
{{- end }}
{{- if and (include "libredb-studio.governanceMultiReplica" .) (not $sticky) }}
{{- fail "governance.enabled with replicaCount above 1 or autoscaling.enabled requires stickySessions.enabled: Studio keeps transactions, rate limits and per-user providers in process memory, so configure cookie affinity at the ingress and then set stickySessions.enabled=true" }}
{{- end }}
{{- if and (include "libredb-studio.governanceMultiReplica" .) (get $gov "instanceId") }}
{{- fail "governance.instanceId must stay empty with replicaCount above 1 or autoscaling.enabled: every pod then reports its own name as instance id, and one shared id would merge their heartbeats" }}
{{- end }}
{{- $fsGroup := get .Values.podSecurityContext "fsGroup" }}
{{- if and (or (kindIs "invalid" $fsGroup) (eq (toString $fsGroup) "")) (not (include "libredb-studio.adaptOpenShiftSecurityContext" .)) }}
{{- fail "governance.enabled requires podSecurityContext.fsGroup (1001): the keyring Secret file is root-owned, and uid 1001 reads it only through the group" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Guards for the values a Rancher-mode install sets (seedConnections.existingSecret,
secrets.oidcExistingSecret, rancher.navLink, accessReview, discovery.kubernetes). Each refuses a
combination whose meaning would otherwise depend on a precedence nobody chose, or that Studio would
refuse to start with, naming the value to fix. Included from deployment.yaml.
*/}}
{{- define "libredb-studio.rancherModeGuards" -}}
{{- $seed := .Values.seedConnections }}
{{- if and $seed.enabled (get $seed "existingSecret") (or $seed.existingConfigMap $seed.config) }}
{{- fail "seedConnections.existingSecret refuses seedConnections.existingConfigMap and seedConnections.config beside it: set one seed source only" }}
{{- end }}
{{- if get .Values.secrets "oidcExistingSecret" }}
{{- if ne (.Values.authProvider | toString | trim | lower) "oidc" }}
{{- fail (printf "secrets.oidcExistingSecret requires authProvider=oidc, not %q: no other provider reads the OIDC client credentials" (.Values.authProvider | toString)) }}
{{- end }}
{{- if .Values.secrets.existingSecret }}
{{- fail "secrets.oidcExistingSecret refuses secrets.existingSecret beside it: put the OIDC client credentials in one of the two Secrets only" }}
{{- end }}
{{- if or .Values.secrets.oidcClientId .Values.secrets.oidcClientSecret }}
{{- fail "secrets.oidcExistingSecret refuses secrets.oidcClientId and secrets.oidcClientSecret beside it: the client credentials come from that Secret only" }}
{{- end }}
{{- end }}
{{- include "libredb-studio.accessReviewGuards" . }}
{{- include "libredb-studio.discoveryGuards" . }}
{{- if or (include "libredb-studio.accessReviewEnabled" .) (include "libredb-studio.discoveryEnabled" .) }}
{{- if or .Values.autoscaling.enabled (gt (int .Values.replicaCount) 1) }}
{{- fail "accessReview.enabled and discovery.kubernetes.enabled run one replica only: the groups record of each sign-in and the review and export caches live in one process, so set replicaCount=1 and leave autoscaling.enabled false" }}
{{- end }}
{{- end }}
{{- $navLink := get (get (.Values.rancher | default dict) "navLink" | default dict) "enabled" }}
{{- if $navLink }}
{{- if not .Values.ingress.enabled }}
{{- fail "rancher.navLink.enabled requires ingress.enabled with a host: the NavLink points at the first ingress host" }}
{{- end }}
{{- if not (include "libredb-studio.navLinkHost" .) }}
{{- fail "rancher.navLink.enabled requires ingress.hosts[0].host, the host the NavLink points at" }}
{{- end }}
{{- if contains "*" (include "libredb-studio.navLinkHost" .) }}
{{- fail "rancher.navLink.enabled requires a concrete first ingress host, not a wildcard" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
The host the NavLink points at: the first ingress host, empty when there is none.
*/}}
{{- define "libredb-studio.navLinkHost" -}}
{{- with .Values.ingress.hosts }}{{ (first .).host | default "" }}{{ end }}
{{- end }}


{{/*
Whether the Kubernetes access review is on (accessReview.enabled). `default dict` keeps a values set
that predates the block, as an upgrade with --reuse-values carries, rendering as before.
*/}}
{{- define "libredb-studio.accessReviewEnabled" -}}
{{- if get (.Values.accessReview | default dict) "enabled" }}
{{- true }}
{{- end }}
{{- end }}

{{/* Whether Kubernetes discovery is on (discovery.kubernetes.enabled). */}}
{{- define "libredb-studio.discoveryEnabled" -}}
{{- if get (get (.Values.discovery | default dict) "kubernetes" | default dict) "enabled" }}
{{- true }}
{{- end }}
{{- end }}

{{/*
The discovery exporter's kinds, in the contract's order (src/lib/seed/kubernetes-discovery-contract.ts and CONTRACT in
docker/discover-kubernetes.mjs): each slug with the API group and resource its Role lists. A unit test holds this table
to the contract.
*/}}
{{- define "libredb-studio.discoveryKindRules" -}}
- slug: cnpg
  group: postgresql.cnpg.io
  resource: clusters
- slug: edbpg
  group: postgresql.k8s.enterprisedb.io
  resource: clusters
- slug: pgo
  group: postgres-operator.crunchydata.com
  resource: postgresclusters
- slug: mongo
  group: mongodbcommunity.mongodb.com
  resource: mongodbcommunity
{{- end }}

{{/* The kinds the exporter discovers: discovery.kubernetes.kinds, else cnpg alone, the exporter's own default. */}}
{{- define "libredb-studio.discoveryKinds" -}}
{{- $kinds := get (get (.Values.discovery | default dict) "kubernetes" | default dict) "kinds" | default (list "cnpg") }}
{{- toYaml $kinds }}
{{- end }}

{{/* The ClusterRole and ClusterRoleBinding of the access review: cluster-scoped, so the namespace keeps two releases apart. */}}
{{- define "libredb-studio.accessReviewName" -}}
{{- printf "%s.%s-access-review" .Release.Namespace (include "libredb-studio.fullname" .) }}
{{- end }}

{{/* Where the access review's projected token and CA are mounted. */}}
{{- define "libredb-studio.accessReviewDir" -}}
/var/run/secrets/libredb/access-review
{{- end }}

{{/* The exporter's Deployment and ServiceAccount, and its Role and RoleBinding in the release namespace. */}}
{{- define "libredb-studio.discoveryName" -}}
{{- printf "%s-discovery" (include "libredb-studio.fullname" .) }}
{{- end }}

{{/*
The exporter's Role and RoleBinding in each discovered namespace. Another release of the same name in
another namespace may discover the same namespace, so the release namespace keeps the two apart, as
for accessReviewName.
*/}}
{{- define "libredb-studio.discoveryRoleName" -}}
{{- printf "%s.%s" .Release.Namespace (include "libredb-studio.discoveryName" .) }}
{{- end }}

{{/* The export Secret the exporter writes and Studio mounts. */}}
{{- define "libredb-studio.discoveryExportSecret" -}}
{{- printf "%s-discovery-export" (include "libredb-studio.fullname" .) }}
{{- end }}

{{/* Where Studio mounts the export Secret; its export.json is SEED_KUBERNETES_DISCOVERY_PATH. */}}
{{- define "libredb-studio.discoveryMountDir" -}}
/var/run/libredb/kubernetes-discovery
{{- end }}

{{/*
The exporter's selector labels. Its app.kubernetes.io/name is not Studio's, so Studio's Service,
PodDisruptionBudget and NetworkPolicy, which select on Studio's name and instance, never match it.
The name is cut to 53 characters before the suffix, so a long nameOverride never truncates the
suffix away and leaves the two names equal.
*/}}
{{- define "libredb-studio.discoverySelectorLabels" -}}
app.kubernetes.io/name: {{ printf "%s-discovery" (include "libredb-studio.name" . | trunc 53 | trimSuffix "-") }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "libredb-studio.discoveryLabels" -}}
helm.sh/chart: {{ include "libredb-studio.chart" . }}
{{ include "libredb-studio.discoverySelectorLabels" . }}
app.kubernetes.io/component: discovery-exporter
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
The access review guards (docs/SEED_CONNECTIONS.md, "Kubernetes access review"). Each mirrors a refusal
of Studio's boot check with the review on (src/lib/kubernetes-access/preflight.ts), so a values set
Studio would refuse to start with fails the render instead, naming the value to fix.
*/}}
{{- define "libredb-studio.accessReviewGuards" -}}
{{- if include "libredb-studio.accessReviewEnabled" . }}
{{- if ne (.Values.authProvider | toString | trim | lower) "oidc" }}
{{- fail (printf "accessReview.enabled requires authProvider=oidc, not %q: a review asks about the identity provider subject of an OIDC sign-in" (.Values.authProvider | toString)) }}
{{- end }}
{{- if .Values.config.oidcRoleClaim }}
{{- fail "accessReview.enabled refuses config.oidcRoleClaim: with the review on, a Studio admin is whoever may update Studio's Deployment, and no identity provider claim may grant it; leave it empty" }}
{{- end }}
{{- if get (.Values.mcp | default dict) "enabled" }}
{{- fail "accessReview.enabled refuses mcp.enabled: this version does not run MCP under the access review" }}
{{- end }}
{{- if eq (get (.Values.agent | default dict) "enabled" | toString) "true" }}
{{- fail "accessReview.enabled refuses agent.enabled=true: this version does not run the agent under the access review; leave agent.enabled unset or set it to false" }}
{{- end }}
{{- if include "libredb-studio.governanceEnabled" . }}
{{- fail "accessReview.enabled refuses governance.enabled: governance decides who opens a connection from its own grants; switch one of the two off" }}
{{- end }}
{{- if .Values.secrets.adminPassword }}
{{- fail "accessReview.enabled refuses secrets.adminPassword: with the review on, every sign-in goes through the identity provider" }}
{{- end }}
{{- if .Values.secrets.userPassword }}
{{- fail "accessReview.enabled refuses secrets.userPassword: with the review on, every sign-in goes through the identity provider" }}
{{- end }}
{{- $ttl := get .Values.config "sessionTtlSeconds" }}
{{- if or (kindIs "invalid" $ttl) (eq (toString $ttl) "") (gt (int $ttl) 900) }}
{{- fail "accessReview.enabled requires config.sessionTtlSeconds of at most 900: a session keeps the groups of its sign-in, and signing out of the identity provider does not end it" }}
{{- end }}
{{- if and (not .Values.serviceAccount.create) (not .Values.serviceAccount.name) }}
{{- fail "accessReview.enabled requires serviceAccount.create=true or a serviceAccount.name: otherwise the namespace's default ServiceAccount, which every other pod there runs as, would be granted the review" }}
{{- end }}
{{- $account := include "libredb-studio.serviceAccountName" . }}
{{- if eq $account "default" }}
{{- fail "accessReview.enabled refuses serviceAccount.name=default: the namespace's default ServiceAccount, which every other pod there runs as, would be granted the review; name an account of Studio's own" }}
{{- end }}
{{- if and (include "libredb-studio.discoveryEnabled" .) (eq $account (include "libredb-studio.discoveryName" .)) }}
{{- fail (printf "accessReview.enabled refuses serviceAccount.name=%s: that is the discovery exporter's account, which may read Secrets in the discovered namespaces, and Studio's own process never holds a token that can read a database Secret" $account) }}
{{- end }}
{{- range .Values.extraEnv }}
{{- if hasPrefix "KUBERNETES_ACCESS_REVIEW" (.name | default "" | toString) }}
{{- fail (printf "accessReview.enabled refuses extraEnv entry %s: the chart writes every KUBERNETES_ACCESS_REVIEW variable from the accessReview values" .name) }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{/* The Kubernetes discovery guards (docs/SEED_CONNECTIONS.md, "Platform discovery (Kubernetes)"). */}}
{{- define "libredb-studio.discoveryGuards" -}}
{{- if include "libredb-studio.discoveryEnabled" . }}
{{- if not .Values.discovery.kubernetes.namespaces }}
{{- fail "discovery.kubernetes.enabled requires discovery.kubernetes.namespaces, the namespaces to discover, such as {team-a,team-b}" }}
{{- end }}
{{- if include "libredb-studio.governanceEnabled" . }}
{{- fail "discovery.kubernetes.enabled refuses governance.enabled: the governance source is the only catalog of connections" }}
{{- end }}
{{- range .Values.extraEnv }}
{{- if hasPrefix "SEED_KUBERNETES_DISCOVERY" (.name | default "" | toString) }}
{{- fail (printf "discovery.kubernetes.enabled refuses extraEnv entry %s: the chart writes every SEED_KUBERNETES_DISCOVERY variable from the discovery values" .name) }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Whether Studio signs people in with their OpenShift account (authProvider: openshift, trimmed and
lower-cased as the app reads NEXT_PUBLIC_AUTH_PROVIDER). Every openshift-mode object and variable
gates on it.
*/}}
{{- define "libredb-studio.openshiftSignIn" -}}
{{- if eq (.Values.authProvider | toString | trim | lower) "openshift" }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Where openshift mode mounts its projected volume: the OAuth client token is oauth-client-token
(OPENSHIFT_OAUTH_TOKEN_FILE) and the cluster's CA is ca.crt (OPENSHIFT_API_CA_FILE).
*/}}
{{- define "libredb-studio.openshiftSignInDir" -}}
/var/run/secrets/libredb/openshift
{{- end }}

{{/*
The audience of the projected token Studio sends to the OAuth server as its client secret. Fixed,
not a value: the one requirement is that it is not the API server's audience, so the token can do
nothing at the API server.
*/}}
{{- define "libredb-studio.openshiftOAuthAudience" -}}
libredb-studio-oauth-client
{{- end }}

{{/*
The OAuth client id of a ServiceAccount client, system:serviceaccount:<namespace>:<account>. The
chart annotates the account with the redirect it accepts, so it must be an account the chart
creates, and never the namespace's default one, which every other pod there runs as.
*/}}
{{- define "libredb-studio.openshiftClientId" -}}
{{- if not .Values.serviceAccount.create }}
{{- fail "authProvider=openshift requires serviceAccount.create=true: Studio's ServiceAccount is the OAuth client, and the chart can annotate only an account it creates" }}
{{- end }}
{{- $account := include "libredb-studio.serviceAccountName" . }}
{{- if eq $account "default" }}
{{- fail "authProvider=openshift refuses serviceAccount.name=default: the namespace's default ServiceAccount, which every other pod there runs as, would become the OAuth client; name an account of Studio's own or leave serviceAccount.name empty" }}
{{- end }}
{{- printf "system:serviceaccount:%s:%s" .Release.Namespace $account }}
{{- end }}

{{/*
Whether the OLM operator renders this release (operator.managed, which only operator/watches.yaml
sets). Read with dig over a defaulted dict, so a --reuse-values upgrade from a chart without the
block renders as a Helm install, and compared as text, so only true counts.
*/}}
{{- define "libredb-studio.operatorManaged" -}}
{{- if eq (dig "managed" false (.Values.operator | default dict) | toString) "true" }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether this release may render cross-namespace and cluster-scoped objects (O14): always for a Helm
install, and under operator.managed only for the release in operator.clusterStudioNamespace, which
the operator sets to its own namespace (WATCH_NAMESPACE in its Deployment), the only one it
reconciles. The operator never renders another namespace's resource, so this holds in a correct
install and stays as defense in depth: an empty or other value lets no such object render.
*/}}
{{- define "libredb-studio.clusterStudioNamespaceOK" -}}
{{- if not (include "libredb-studio.operatorManaged" .) }}
{{- true }}
{{- else }}
{{- $namespace := dig "clusterStudioNamespace" "" (.Values.operator | default dict) | toString | trim }}
{{- if and $namespace (eq $namespace .Release.Namespace) }}
{{- true }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Fails the render, naming operator.clusterStudioNamespace, when clusterStudioNamespaceOK does not
hold. Called as include "libredb-studio.clusterStudioNamespaceGuard" (dict "ctx" $ "what" "<the
object>").
*/}}
{{- define "libredb-studio.clusterStudioNamespaceGuard" -}}
{{- if not (include "libredb-studio.clusterStudioNamespaceOK" .ctx) }}
{{- $namespace := dig "clusterStudioNamespace" "" (.ctx.Values.operator | default dict) | toString | trim }}
{{- fail (printf "operator.managed is set and %s: the operator renders cross-namespace and cluster-scoped objects only for the LibreDBStudio in the namespace operator.clusterStudioNamespace names, which the operator sets to its own namespace (WATCH_NAMESPACE in its Deployment), and which is %s, not this release's namespace %s" .what (ternary (printf "%q" $namespace) "unset" (ne $namespace "")) .ctx.Release.Namespace) }}
{{- end }}
{{- end }}

{{/*
Under operator.managed, refuses serviceAccount.create=false. The operator runs in the cluster
Studio's namespace, so another account there may be the operator's own; Studio's pod always runs
with the ServiceAccount its release creates. Included from deployment.yaml.
*/}}
{{- define "libredb-studio.operatorServiceAccountGuard" -}}
{{- if and (include "libredb-studio.operatorManaged" .) (not .Values.serviceAccount.create) }}
{{- fail "serviceAccount.create=false is not available through the operator: Studio's pod runs with the ServiceAccount its release creates, never another account of the operator's namespace" }}
{{- end }}
{{- end }}

{{/*
The openshift-mode render guards. Each mirrors a refusal of Studio's openshift preflight or a
constraint of this mode, so a values set Studio would refuse to start with fails the render
instead, naming the value to fix. Included from deployment.yaml.
*/}}
{{- define "libredb-studio.openshiftModeGuards" -}}
{{- if include "libredb-studio.openshiftSignIn" . }}
{{- $route := .Values.openshiftRoute | default dict }}
{{- if not (get $route "enabled") }}
{{- fail "authProvider=openshift requires openshiftRoute.enabled=true: the ServiceAccount's redirect reference names the Route, so the OAuth server accepts no callback without it" }}
{{- end }}
{{- if not (get $route "host") }}
{{- fail "authProvider=openshift requires openshiftRoute.host: OPENSHIFT_PUBLIC_URL and the ConsoleLink need the public host at install time, so set the host the router serves, such as studio-<namespace>.apps.<cluster domain>" }}
{{- end }}
{{- $_ := include "libredb-studio.openshiftClientId" . }}
{{- $account := include "libredb-studio.serviceAccountName" . }}
{{- if and (include "libredb-studio.discoveryEnabled" .) (eq $account (include "libredb-studio.discoveryName" .)) }}
{{- fail (printf "authProvider=openshift refuses serviceAccount.name=%s: that is the discovery exporter's account, which may read Secrets in the discovered namespaces, and Studio's own process never holds a token that can read a database Secret" $account) }}
{{- end }}
{{- /* The OAuth server accepts every redirect any oauth-redirect annotation of the account names, so
       one more reference or URI would let it send the code past Studio's callback. The chart's own
       two keys may still collide: serviceaccount.yaml lets the chart's value win. */}}
{{- range $key, $_ := .Values.serviceAccount.annotations | default dict }}
{{- if and (hasPrefix "serviceaccounts.openshift.io/oauth-redirect" $key) (not (has $key (list "serviceaccounts.openshift.io/oauth-redirectreference.first" "serviceaccounts.openshift.io/oauth-redirecturi.first"))) }}
{{- fail (printf "authProvider=openshift refuses the serviceAccount.annotations entry %s: the chart registers Studio's one callback itself, and another redirect annotation would let the OAuth server send the code elsewhere, so remove it" $key) }}
{{- end }}
{{- end }}
{{- if include "libredb-studio.operatorManaged" . }}
{{- range .Values.extraEnv }}
{{- if hasPrefix "KUBERNETES_ACCESS_REVIEW_ADMIN_" (.name | default "" | toString) }}
{{- fail (printf "authProvider=openshift with operator.managed refuses extraEnv entry %s: under the operator a Studio admin is whoever may update this LibreDBStudio, and the resource may not move that target" .name) }}
{{- end }}
{{- end }}
{{- end }}
{{- if .Values.serviceAccount.automountServiceAccountToken }}
{{- fail "authProvider=openshift refuses serviceAccount.automountServiceAccountToken=true: Studio's process holds only the OAuth client token, whose audience the API server rejects, and reviews every request with the signed-in user's own token; leave it false" }}
{{- end }}
{{- if gt (int .Values.replicaCount) 1 }}
{{- fail "authProvider=openshift requires replicaCount=1: the OpenShift tokens of signed-in users, the review cache and the export cache live in one process" }}
{{- end }}
{{- if .Values.autoscaling.enabled }}
{{- fail "authProvider=openshift refuses autoscaling.enabled: the OpenShift tokens of signed-in users, the review cache and the export cache live in one process, so leave it false" }}
{{- end }}
{{- if .Values.config.oidcRoleClaim }}
{{- fail "authProvider=openshift refuses config.oidcRoleClaim: a Studio admin is whoever may update Studio's Deployment, or the LibreDBStudio resource under the operator, and no claim may grant it; leave it empty" }}
{{- end }}
{{- if get (.Values.mcp | default dict) "enabled" }}
{{- fail "authProvider=openshift refuses mcp.enabled: this version does not run MCP with openshift sign-in" }}
{{- end }}
{{- if eq (get (.Values.agent | default dict) "enabled" | toString) "true" }}
{{- fail "authProvider=openshift refuses agent.enabled=true: this version does not run the agent with openshift sign-in; leave agent.enabled unset or set it to false" }}
{{- end }}
{{- $review := .Values.accessReview | default dict }}
{{- if get $review "enabled" }}
{{- fail "authProvider=openshift refuses accessReview.enabled: openshift sign-in reviews every request with the signed-in user's own token, never Studio's ServiceAccount; leave it false" }}
{{- end }}
{{- $reviewCache := get $review "cacheSeconds" }}
{{- if and (not (kindIs "invalid" $reviewCache)) (ne (toString $reviewCache) "") }}
{{- fail "authProvider=openshift refuses accessReview.cacheSeconds, a setting of the ServiceAccount review it does not run: set openshift.signIn.reviewCacheSeconds instead" }}
{{- end }}
{{- if trim (get $review "signIn" | default "" | toString) }}
{{- fail "authProvider=openshift refuses accessReview.signIn, a setting of the ServiceAccount review it does not run: set openshift.signIn.review instead" }}
{{- end }}
{{- if .Values.secrets.adminPassword }}
{{- fail "authProvider=openshift refuses secrets.adminPassword: everyone signs in with an OpenShift account, and Studio refuses to start with ADMIN_PASSWORD set" }}
{{- end }}
{{- if .Values.secrets.userPassword }}
{{- fail "authProvider=openshift refuses secrets.userPassword: everyone signs in with an OpenShift account, and Studio refuses to start with USER_PASSWORD set" }}
{{- end }}
{{- if include "libredb-studio.governanceEnabled" . }}
{{- fail "authProvider=openshift refuses governance.enabled: governance signs people in through an OIDC identity provider; switch one of the two off" }}
{{- end }}
{{- $dir := include "libredb-studio.openshiftSignInDir" . }}
{{- range .Values.extraVolumes }}
{{- if eq (.name | default "" | toString) "openshift-oauth" }}
{{- fail "authProvider=openshift refuses the extraVolumes entry openshift-oauth: the chart renders that volume itself, so remove the hand-wired entry (and its extraVolumeMounts, extraEnv and serviceAccount.annotations)" }}
{{- end }}
{{- end }}
{{- range .Values.extraVolumeMounts }}
{{- if eq (.mountPath | default "" | toString | trimSuffix "/") $dir }}
{{- fail (printf "authProvider=openshift refuses the extraVolumeMounts entry %s at %s: the chart mounts the OAuth client token and the cluster CA there itself, so remove the hand-wired entry" (.name | default "" | toString) $dir) }}
{{- end }}
{{- end }}
{{- /* Release 1.1.0 and earlier have no openshift sign-in and run password sign-in under it, so a
       semver tag at or below 1.1.0 fails; a tag that is not a semver (latest, a branch, a digest)
       cannot be compared and is accepted. A pre-release or build of 1.1.0 counts as 1.1.0. */}}
{{- $tag := default .Chart.AppVersion .Values.image.tag | toString }}
{{- if regexMatch `^v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]*)?$` $tag }}
{{- if semverCompare "<=1.1.0" (regexReplaceAll "[-+].*$" (trimPrefix "v" $tag) "") }}
{{- fail (printf "authProvider=openshift needs an application image after 1.1.0, and image.tag is %s: release 1.1.0 and earlier have no openshift sign-in and would sign people in with a generated password; set image.tag to a later release" $tag) }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Every mode guard and mode object keys on authProvider, but the app reads its sign-in mode from
NEXT_PUBLIC_AUTH_PROVIDER, which the ConfigMap writes from authProvider and an extraEnv entry of the
same name overrides. So an extraEnv NEXT_PUBLIC_AUTH_PROVIDER must name the same mode (trimmed and
lower-cased, as the app reads it), and the two variables only openshift sign-in reads are refused in
every other mode: the hand wiring of the first verify windows (authProvider local and openshift in
extraEnv) would otherwise run openshift sign-in with none of the mode's guards, egress policy or
custom-connection default. Every mode, so included from deployment.yaml before the mode guards. An
extraEnvFrom source carrying the name is a blind spot, as in effectiveBindAddress.
*/}}
{{- define "libredb-studio.authProviderGuard" -}}
{{- $provider := .Values.authProvider | toString | trim | lower }}
{{- range .Values.extraEnv }}
{{- $name := .name | default "" | toString }}
{{- if and (eq $name "NEXT_PUBLIC_AUTH_PROVIDER") (ne (.value | default "" | toString | trim | lower) $provider) }}
{{- fail (printf "extraEnv entry NEXT_PUBLIC_AUTH_PROVIDER must name the same sign-in mode as authProvider (%q): set the mode in authProvider, which every mode guard and object keys on, and remove the extraEnv entry" $provider) }}
{{- end }}
{{- if and (has $name (list "OPENSHIFT_OAUTH_CLIENT_ID" "OPENSHIFT_OAUTH_TOKEN_FILE")) (ne $provider "openshift") }}
{{- fail (printf "extraEnv entry %s is read only by openshift sign-in, and authProvider is %q: set authProvider=openshift, which writes it, and remove the hand-wired extraEnv entries" $name $provider) }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Kubernetes discovery on OpenShift (config.openshift.io/v1 served, or global.compatibility.openshift.apis=force)
needs openshift or local sign-in: with oidc the review would ask about the identity provider's subject,
which the cluster's RBAC does not know. Every mode, so included from deployment.yaml beside the
openshift-mode guards. The same values on another cluster, the Rancher path, still render.
*/}}
{{- define "libredb-studio.discoveryOnOpenShiftGuard" -}}
{{- if and (include "libredb-studio.discoveryEnabled" .) (include "libredb-studio.openshiftApiServed" (dict "ctx" . "api" "config.openshift.io/v1")) }}
{{- if not (has (.Values.authProvider | toString | trim | lower) (list "openshift" "local")) }}
{{- fail (printf "discovery.kubernetes.enabled on OpenShift requires authProvider=openshift or local, not %q: the review would ask the cluster about the identity provider's subject, which its RBAC does not know" (.Values.authProvider | toString)) }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Whether the NetworkPolicy renders: networkPolicy.enabled true always, false never, and unset (null,
"" or absent, as Helm 4.2 drops a null default) only in openshift sign-in mode with Kubernetes
discovery on, where it is the network control that holds even against a forged Service in a
discovered namespace.
*/}}
{{- define "libredb-studio.networkPolicyEnabled" -}}
{{- $enabled := get (.Values.networkPolicy | default dict) "enabled" }}
{{- if or (kindIs "invalid" $enabled) (eq (toString $enabled) "") }}
{{- if and (include "libredb-studio.openshiftSignIn" .) (include "libredb-studio.discoveryEnabled" .) }}
{{- true }}
{{- end }}
{{- else if eq (toString $enabled) "true" }}
{{- true }}
{{- end }}
{{- end }}

{{/*
Whether the OpenShift console plugin renders (openshift.consolePlugin.enabled). Read with dig over a
defaulted dict, so a --reuse-values upgrade from a chart without the block renders as off.
*/}}
{{- define "libredb-studio.consolePluginEnabled" -}}
{{- if dig "consolePlugin" "enabled" false (.Values.openshift | default dict) }}
{{- true }}
{{- end }}
{{- end }}

{{/*
The plugin server's name, fixed whatever nameOverride or fullnameOverride say: the ConsolePlugin
libredb-studio is a cluster-wide singleton whose backend names this Service, so a second release
collides on the ConsolePlugin and Helm's ownership check refuses it.
*/}}
{{- define "libredb-studio.consolePluginName" -}}
libredb-studio-console-plugin
{{- end }}

{{/* The plugin server's selector labels: its own name, so no selector of Studio's matches its pods. */}}
{{- define "libredb-studio.consolePluginSelectorLabels" -}}
app.kubernetes.io/name: {{ include "libredb-studio.consolePluginName" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* The chart's common labels, with the plugin server's name and component. */}}
{{- define "libredb-studio.consolePluginLabels" -}}
helm.sh/chart: {{ include "libredb-studio.chart" . }}
{{ include "libredb-studio.consolePluginSelectorLabels" . }}
app.kubernetes.io/component: console-plugin
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{/*
The console plugin guards, in this order, each naming the value to change. The console sends every
console user's bearer token to the plugin server on each asset fetch and runs its bundle in every
console session, so whoever may change the server's Deployment runs code in every console session
and receives every console user's token: the server runs only in a namespace only cluster admins
write. Included from console-plugin.yaml.

Guard 4 differs by path. On a Helm install the server never runs in the release's own namespace,
whose editors are Studio's. Under the operator the server runs only in the operator's own namespace,
which is the cluster Studio namespace (operator.clusterStudioNamespace, the release's namespace once
guard 2 passed): only cluster admins write it, and whoever writes it already controls the operator.
Studio's ServiceAccount there holds no right on the server's objects and, guard 9 keeping Studio's
name off the server's, the server's selector labels match none of Studio's, so sharing the namespace
gives Studio nothing.

Guard 6 looks up the plugin namespace and the release's namespace, on both paths (the operator holds
get on namespaces). A project made through a project request (oc new-project, the console's Create
Project), which any OAuth user may make, carries openshift.io/requester and is administered by its
requester. With the plugin on, the release's namespace falls under the cluster Studio namespace rule
(docs/OPENSHIFT.md), so it may not be a requested project either; under the operator the two are one
namespace, the operator's own. lookup returns nothing under helm template and a client-side dry run,
and for a namespace that does not exist yet, so the guard is skipped there.
*/}}
{{- define "libredb-studio.consolePluginGuards" -}}
{{- $operator := include "libredb-studio.operatorManaged" . }}
{{- $plugin := dig "consolePlugin" dict (.Values.openshift | default dict) }}
{{- if not (include "libredb-studio.openshiftApiServed" (dict "ctx" . "api" "console.openshift.io/v1")) }}
{{- fail "openshift.consolePlugin.enabled is true but this cluster does not serve console.openshift.io/v1: the console plugin needs OpenShift 4.19 or later; install on OpenShift, or set global.compatibility.openshift.apis=force to render the ConsolePlugin without API detection (GitOps, offline helm template)" }}
{{- end }}
{{- include "libredb-studio.clusterStudioNamespaceGuard" (dict "ctx" . "what" "openshift.consolePlugin.enabled renders a cluster-scoped ConsolePlugin and its server in another namespace") }}
{{- $namespace := get $plugin "namespace" | default "" | toString | trim }}
{{- if not $namespace }}
{{- fail (printf "openshift.consolePlugin.namespace is empty: name the namespace the console plugin's server runs in, one a cluster admin creates with oc create namespace and only cluster admins write%s" (ternary "; under the operator it is the operator's own namespace, WATCH_NAMESPACE in the operator's Deployment" "" (eq $operator "true"))) }}
{{- end }}
{{- if eq $operator "true" }}
{{- $own := dig "clusterStudioNamespace" "" (.Values.operator | default dict) | toString | trim }}
{{- if ne $namespace $own }}
{{- fail (printf "openshift.consolePlugin.namespace is %s, not the operator's own namespace %s: under the operator the console plugin's server runs only in the namespace the operator is installed in (WATCH_NAMESPACE in the operator's Deployment), which only cluster admins write" $namespace $own) }}
{{- end }}
{{- else if eq $namespace .Release.Namespace }}
{{- fail (printf "openshift.consolePlugin.namespace is %s, this release's own namespace: whoever can change that Deployment runs code in every console session and receives every console user's token, so name a namespace only cluster admins write" $namespace) }}
{{- end }}
{{- $discovered := dig "kubernetes" "namespaces" list (.Values.discovery | default dict) | default list }}
{{- if has $namespace $discovered }}
{{- fail (printf "openshift.consolePlugin.namespace is %s, which discovery.kubernetes.namespaces lists: a discovered namespace has editors by design, and whoever can change that Deployment runs code in every console session and receives every console user's token, so name a namespace only cluster admins write" $namespace) }}
{{- end }}
{{- range $checked := uniq (list $namespace .Release.Namespace) }}
{{- $object := lookup "v1" "Namespace" "" $checked }}
{{- $annotations := dig "metadata" "annotations" dict ($object | default dict) }}
{{- if hasKey $annotations "openshift.io/requester" }}
{{- $requester := get $annotations "openshift.io/requester" | toString }}
{{- if eq $checked $namespace }}
{{- fail (printf "openshift.consolePlugin.namespace %s is a project %s requested, so that user administers it and could run code in every console session and receive every console user's token; delete it, create the namespace with oc create namespace %s and check that only cluster admins may change its Deployments (oc adm policy who-can update deployments.apps -n %s)" $checked $requester $checked $checked) }}
{{- end }}
{{- fail (printf "openshift.consolePlugin.enabled is true and this release's namespace %s is a project %s requested, so that user administers it; with the console plugin on, the release's namespace falls under the cluster Studio namespace rule, and only cluster admins may hold RoleBindings there (docs/OPENSHIFT.md, \"The cluster Studio namespace\"): install the release into a namespace a cluster admin created with oc create namespace, or turn the plugin off" $checked $requester) }}
{{- end }}
{{- end }}
{{- if not (include "libredb-studio.discoveryEnabled" .) }}
{{- fail "openshift.consolePlugin.enabled needs discovery.kubernetes.enabled: the console plugin finds Studio only through the console link named libredb-studio, which a release renders only with discovery on, and Studio opens only discovered databases" }}
{{- end }}
{{- $link := dig "consoleLink" dict (.Values.openshift | default dict) }}
{{- if or (not (get $link "enabled")) (ne (get $link "location" | default "ApplicationMenu" | toString) "ApplicationMenu") }}
{{- fail "openshift.consolePlugin.enabled needs openshift.consoleLink.enabled with openshift.consoleLink.location=ApplicationMenu: the console plugin finds Studio only through the console link named libredb-studio, which only that link is" }}
{{- end }}
{{- if not (get $plugin "image" | default "" | toString | trim) }}
{{- fail (printf "openshift.consolePlugin.image is empty: set the plugin image as a reference pinned by digest%s" (ternary "; under the operator it comes from RELATED_IMAGE_PLUGIN in the operator's Deployment" "; an upgrade with --reuse-values from chart 0.1.117 or earlier keeps that release's values, which have no plugin image, so upgrade with --reset-then-reuse-values or set it" (eq $operator "true"))) }}
{{- end }}
{{- $server := include "libredb-studio.consolePluginName" . }}
{{- if eq (include "libredb-studio.name" .) $server }}
{{- fail (printf "nameOverride makes Studio's name %s, the console plugin server's name: Studio's selector labels would then match the server's pods, so choose another nameOverride" $server) }}
{{- end }}
{{- if eq (include "libredb-studio.fullname" .) $server }}
{{- fail (printf "fullnameOverride or the release name makes Studio's objects %s, the console plugin server's name, so choose another fullnameOverride or release name" $server) }}
{{- end }}
{{- end }}

{{- /*
config.enabledEngines as given, or "" when it names nothing: unset, blank, or commas and spaces alone. The server
reads the list and names an id it does not know, so nothing here checks one. Read through `get`, so a values set that
predates the key, as an upgrade with --reuse-values carries, renders as before.
*/}}
{{- define "libredb-studio.enabledEngines" -}}
{{- $engines := get .Values.config "enabledEngines" | default "" | toString }}
{{- if regexReplaceAll "[,\\s]" $engines "" }}{{ $engines }}{{ end }}
{{- end }}

{{- /*
An extraEnv entry of the variable config.enabledEngines writes wins over the ConfigMap, so the two together would leave
the value without effect and say nothing. The entry alone is the operator's own and is left alone; an extraEnvFrom
source carrying the name is a blind spot, as in effectiveBindAddress.
*/}}
{{- define "libredb-studio.enabledEnginesGuard" -}}
{{- if include "libredb-studio.enabledEngines" . }}
{{- range .Values.extraEnv }}
{{- if eq (.name | default "" | toString) "LIBREDB_ENABLED_PROVIDERS" }}
{{- fail "config.enabledEngines sets LIBREDB_ENABLED_PROVIDERS, and extraEnv sets it too: remove the extraEnv entry, or leave config.enabledEngines empty" }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{- /*
providers.install (#3538): "true" when the init container installs a provider set, "" otherwise. Read
through `default dict`, so a values set that predates the block, as an upgrade with --reuse-values
carries, renders as before.
*/}}
{{- define "libredb-studio.providersInstallEnabled" -}}
{{- if dig "install" "enabled" false (.Values.providers | default dict) }}true{{- end }}
{{- end }}

{{- /*
The directory the installer writes and the server reads: /providers/set-<digest>, the digest being
the installer's own, sha256 over the set's JSON with its keys sorted at every level and no
whitespace, which `toJson` writes (Go sorts map keys). A set change is a new directory, and the
set's ConfigMap checksum rolls the pods into it.
*/}}
{{- define "libredb-studio.providerSetDir" -}}
{{- printf "/providers/set-%s" (dig "install" "set" dict (.Values.providers | default dict) | toJson | sha256sum) }}
{{- end }}

{{- /*
The values providers.install cannot work with, each named: a set that names no package, which the
installer has nothing to install from; an extraEnv LIBREDB_PROVIDERS_DIR, which would point the
server away from the directory the init container wrote (an extraEnvFrom source carrying the name
is a blind spot, as in effectiveBindAddress); and an image whose `libredb-studio` wrapper has no
`providers install`, release 2.0.0 and earlier, by the same tag rule as the openshift guard: a tag
that is not a semver (latest, a branch, a digest) cannot be compared and is accepted.
*/}}
{{- define "libredb-studio.providersInstallGuards" -}}
{{- if include "libredb-studio.providersInstallEnabled" . }}
{{- $set := dig "install" "set" dict .Values.providers }}
{{- if not $set.packages }}
{{- fail "providers.install.enabled is true but providers.install.set names no package: set it to a libredb.provider-set/1 document (docs/PROVIDER_HOST.md, \"Installing a package\"), or turn providers.install.enabled off" }}
{{- end }}
{{- range .Values.extraEnv }}
{{- if eq (.name | default "" | toString) "LIBREDB_PROVIDERS_DIR" }}
{{- fail "providers.install.enabled sets LIBREDB_PROVIDERS_DIR to the directory its init container writes, and extraEnv sets it too: remove the extraEnv entry, or turn providers.install.enabled off to name a providers directory of your own" }}
{{- end }}
{{- end }}
{{- $tag := default .Chart.AppVersion .Values.image.tag | toString }}
{{- if regexMatch `^v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]*)?$` $tag }}
{{- if semverCompare "<=2.0.0" (regexReplaceAll "[-+].*$" (trimPrefix "v" $tag) "") }}
{{- fail (printf "providers.install.enabled needs an application image after 2.0.0, and image.tag is %s: release 2.0.0 and earlier have no libredb-studio providers install, so the init container would exit 2; set image.tag to a later release" $tag) }}
{{- end }}
{{- end }}
{{- end }}
{{- end }}

{{- /*
providers.screen (#3539): "true" when the admin screen's store mode is on, "" otherwise. Read through `default dict`,
so a values set that predates the block, as an upgrade with --reuse-values carries, renders as before.
*/}}
{{- define "libredb-studio.providersScreenEnabled" -}}
{{- if dig "screen" "enabled" false (.Values.providers | default dict) }}true{{- end }}
{{- end }}

{{- /*
The grant rows of providers.screen, an empty list when there are none.
*/}}
{{- define "libredb-studio.providersScreenGrants" -}}
{{- dig "screen" "grants" list (.Values.providers | default dict) | toJson }}
{{- end }}

{{- /*
The measured floors of providers.screen (docs/HELM_CHART.md, "17. Provider install screen"): the memory limit, in MiB,
1.5 times 706 MiB, the highest memory.peak of the server booting with a 38-package install and then running two
trials in one cgroup, rounded up to 64Mi; and the startup budget, in seconds, 180, the installer's 120 s deadline plus
the 60 s the chart's default probe gives a boot, above 1.5 times the longest measured boot with a 38-package install,
22.6 s.
*/}}
{{- define "libredb-studio.providersScreenMemoryFloorMiB" -}}1088{{- end }}
{{- define "libredb-studio.providersScreenStartupFloorSeconds" -}}180{{- end }}

{{- /*
A memory quantity in bytes, or "" for a form this chart does not parse: an integer, alone or with one of the binary
suffixes Ki, Mi, Gi, Ti or the decimal ones K, M, G, T. A fraction or an exponent is not parsed.
*/}}
{{- define "libredb-studio.memoryBytes" -}}
{{- $raw := . | toString | trim }}
{{- if regexMatch `^[0-9]+(Ki|Mi|Gi|Ti|K|M|G|T)?$` $raw }}
{{- $number := regexFind `^[0-9]+` $raw | int64 }}
{{- $unit := regexReplaceAll `^[0-9]+` $raw "" }}
{{- $factors := dict "" 1 "Ki" 1024 "Mi" 1048576 "Gi" 1073741824 "Ti" 1099511627776 "K" 1000 "M" 1000000 "G" 1000000000 "T" 1000000000000 }}
{{- mul $number (get $factors $unit | int64) }}
{{- end }}
{{- end }}

{{- /*
The heap has to be smaller than the container, and the two are separate values with a default each, so setting one of
them alone can leave a heap the container has no room for. No check without a limit or for one memoryBytes does not
parse.
*/}}
{{- define "libredb-studio.heapLimitGuard" -}}
{{- $limit := dig "limits" "memory" "" (.Values.resources | default dict) | toString }}
{{- $bytes := include "libredb-studio.memoryBytes" $limit }}
{{- if and $bytes (ge (mul (.Values.maxOldSpaceSizeMiB | int64) 1048576) ($bytes | int64)) }}
{{- fail (printf "maxOldSpaceSizeMiB (%d) must be below resources.limits.memory (%s), since the server needs memory beside its heap: set both from the table in docs/HELM_CHART.md, \"15. Heap limit\"" (.Values.maxOldSpaceSizeMiB | int64) $limit) }}
{{- end }}
{{- end }}

{{- /*
The variables providers.screen writes, which no extraEnv entry may set in any render, so store mode has one source:
LIBREDB_PROVIDER_INSTALL, its directory and its grants file; and the image's own LIBREDB_PROVIDER_INSTALLER, which
names the installer the image ships. With the screen on, also LIBREDB_PROVIDERS_DIR, the values form of the operator
directory, which the boot refuses beside store mode, and LIBREDB_DATA_PERSISTENCE, which the chart writes. An
extraEnvFrom source carrying a name is a blind spot, as in effectiveBindAddress.
*/}}
{{- define "libredb-studio.providersScreenEnvGuards" -}}
{{- $screen := include "libredb-studio.providersScreenEnabled" . }}
{{- range .Values.extraEnv }}
{{- $name := .name | default "" | toString }}
{{- if has $name (list "LIBREDB_PROVIDER_INSTALL" "LIBREDB_PROVIDER_INSTALL_DIR" "LIBREDB_PROVIDER_GRANTS_FILE") }}
{{- fail (printf "extraEnv entry %s is written by providers.screen: set providers.screen.enabled (and providers.screen.grants) instead, and remove the extraEnv entry" $name) }}
{{- end }}
{{- if eq $name "LIBREDB_PROVIDER_INSTALLER" }}
{{- fail "extraEnv entry LIBREDB_PROVIDER_INSTALLER is the image's own: it names the installer the image ships, and Studio's launchers refuse it from anyone else; remove the entry" }}
{{- end }}
{{- if and $screen (eq $name "LIBREDB_PROVIDERS_DIR") }}
{{- fail "providers.screen.enabled refuses extraEnv entry LIBREDB_PROVIDERS_DIR: the operator providers directory comes from the admin screen or from values, never both; remove the entry, or turn providers.screen.enabled off" }}
{{- end }}
{{- if and $screen (eq $name "LIBREDB_DATA_PERSISTENCE") }}
{{- fail "providers.screen.enabled writes LIBREDB_DATA_PERSISTENCE from the persistence values, and extraEnv sets it too: remove the extraEnv entry" }}
{{- end }}
{{- end }}
{{- end }}

{{- /*
The values providers.screen cannot work with, each named, so a values set the boot's preflight would refuse, or a pod
the installer cannot fit in, fails the render instead: a storage provider that keeps no server store; providers.install,
the values form of the set; governance, under which the set comes from values; an image that does not read
LIBREDB_PROVIDER_INSTALL, release 2.0.0 and earlier, by the tag rule of providersInstallGuards; a memory limit this chart
parses that is below the measured floor (a form it cannot parse, and no limit, are accepted); and a startup budget,
failureThreshold times periodSeconds with Kubernetes' defaults of 3 and 10, below its floor, or no startup probe. The
chart raises neither value itself: the operator chooses the pod's size.
*/}}
{{- define "libredb-studio.providersScreenGuards" -}}
{{- include "libredb-studio.providersScreenEnvGuards" . }}
{{- if include "libredb-studio.providersScreenEnabled" . }}
{{- $storage := include "libredb-studio.storageProvider" . }}
{{- if not (has $storage (list "sqlite" "libredb" "postgres")) }}
{{- fail (printf "providers.screen.enabled keeps the provider set in Studio's server store, and the effective config.storageProvider is %q, which keeps none: set config.storageProvider to sqlite, libredb or postgres, or postgresql.enabled=true, or turn providers.screen.enabled off" $storage) }}
{{- end }}
{{- if include "libredb-studio.providersInstallEnabled" . }}
{{- fail "providers.screen.enabled refuses providers.install.enabled: the screen keeps the provider set in the server store and providers.install keeps it in values, and the server takes its set from one place; turn one of the two off" }}
{{- end }}
{{- if include "libredb-studio.governanceEnabled" . }}
{{- fail "providers.screen.enabled refuses governance.enabled: under governance the provider set comes from values, never from the admin screen; use providers.install, or turn one of the two off" }}
{{- end }}
{{- $tag := default .Chart.AppVersion .Values.image.tag | toString }}
{{- if regexMatch `^v?[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]*)?$` $tag }}
{{- if semverCompare "<=2.0.0" (regexReplaceAll "[-+].*$" (trimPrefix "v" $tag) "") }}
{{- fail (printf "providers.screen.enabled needs an application image after 2.0.0, and image.tag is %s: release 2.0.0 and earlier do not read LIBREDB_PROVIDER_INSTALL, so the screen would stay read-only; set image.tag to a later release" $tag) }}
{{- end }}
{{- end }}
{{- $floorMiB := include "libredb-studio.providersScreenMemoryFloorMiB" . | int64 }}
{{- $limit := dig "limits" "memory" "" (.Values.resources | default dict) | toString }}
{{- $bytes := include "libredb-studio.memoryBytes" $limit }}
{{- if and $bytes (lt ($bytes | int64) (mul $floorMiB 1048576)) }}
{{- fail (printf "providers.screen.enabled runs the provider installer inside Studio's container at every pod start and at every plan, so resources.limits.memory must be at least %dMi, not %s (docs/HELM_CHART.md, \"17. Provider install screen\")" $floorMiB $limit) }}
{{- end }}
{{- $startupFloor := include "libredb-studio.providersScreenStartupFloorSeconds" . | int64 }}
{{- if not .Values.startupProbe }}
{{- fail (printf "providers.screen.enabled needs a startupProbe: the boot installs the provider set before the server answers, for up to 120 s, and without one the liveness probe restarts a slow boot; set startupProbe with failureThreshold times periodSeconds of at least %d" $startupFloor) }}
{{- end }}
{{- $budget := mul (.Values.startupProbe.failureThreshold | default 3 | int64) (.Values.startupProbe.periodSeconds | default 10 | int64) }}
{{- if lt $budget $startupFloor }}
{{- fail (printf "providers.screen.enabled installs the provider set before the server answers, for up to 120 s, so startupProbe.failureThreshold times startupProbe.periodSeconds must be at least %d, not %d" $startupFloor $budget) }}
{{- end }}
{{- end }}
{{- end }}
