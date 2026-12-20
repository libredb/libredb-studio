# LibreDB Studio operator

`operator/` packages the Helm chart as a codeless helm-operator (the operator-sdk helm plugin).
A `LibreDBStudio` custom resource's spec mirrors the chart's values, and the operator applies the chart for it.
Installing and running it is [docs/OPENSHIFT.md](../docs/OPENSHIFT.md); this page is for whoever maintains and releases it.

## Files

- `helm-charts/libredb-studio/` is a copy of `charts/libredb-studio/`: `bun run chart:bump` refreshes it, `bun run chart:check` holds it in the required CI gate, and nobody edits it by hand.
  `operator-release.yml` vendors its declared dependencies with `helm dependency build` right before the image build, so `charts/*.tgz` is never committed.
- `watches.yaml` binds the kind to the chart and holds `overrideValues`.
- `config/` is the source of the bundle, and `bundle/` is generated from it by `make -C operator bundle`; the Helm Chart Lint job checks that the two agree on every pull request that touches `operator/`.
- The Makefile reads `VERSION` from the root `package.json`, so the operator has no version string of its own.

## Release

On every app release, `.github/workflows/operator-release.yml` builds and pushes `ghcr.io/libredb/libredb-studio-operator:<version>` for amd64 and arm64.
A chart tag (`libredb-studio-x.y.z`) is not an app version, and the workflow skips it.

`make -C operator bundle` writes `bundle/` and validates it with `--select-optional suite=operatorframework`, the suite the community pipelines run.
It also stamps what no validator checks, and greps each stamp back so a reformatted base fails the build:

- the versioned `containerImage` annotation;
- `olm.skipRange: '>=0.0.0 <$(VERSION)'` ([The update graph](#the-update-graph));
- `WATCH_NAMESPACE` from `metadata.namespace`, exactly once, since `generate bundle` rewrites it to the `olm.targetNamespaces` annotation;
- `com.redhat.openshift.versions: "v4.16"` in `bundle/metadata/annotations.yaml`, the floor the bundle records;
- `RELATED_IMAGE_PLUGIN` in `spec.relatedImages`.

The bundle is the submission source for two community catalogs: `k8s-operatorhub/community-operators` (operatorhub.io) and `redhat-openshift-ecosystem/community-operators-prod` (the OpenShift console's Community catalog).
Neither is the Red Hat certified catalog, which is a separate partner programme.
The `operatorhub-community` row of [`distribution/channels.yaml`](../distribution/channels.yaml) tracks both.

## How the operator is scoped

A ConsoleLink and a ConsolePlugin are cluster-scoped, Kubernetes discovery renders a Role in each namespace it discovers, and any user who may edit a namespace may create a `LibreDBStudio` there.
So the operator manages only its own namespace:

- The CSV supports the OwnNamespace install mode only, and suggests the namespace `libredb-studio`.
- `config/manager/manager.yaml` sets `WATCH_NAMESPACE` from the downward API field `metadata.namespace`, so the controller watches only the namespace its pod runs in.
  A `LibreDBStudio` in another namespace never enters its cache and gets no status, no finalizer and no objects.
- `overrideValues` sets `operator.managed` and `operator.clusterStudioNamespace` (from `$WATCH_NAMESPACE`), and wins over the resource's spec, so the chart renders the ConsoleLink, the ConsolePlugin and discovery of other namespaces only for the resource in the operator's namespace.
- The console plugin's server receives every console user's token, so `overrideValues` also pins `openshift.consolePlugin.namespace` to `$WATCH_NAMESPACE` and `openshift.consolePlugin.image` to `$RELATED_IMAGE_PLUGIN`, the plugin image by digest.
  With either variable unset, a resource that enables the plugin fails to reconcile, naming it.
- helm-operator applies `overrideValues` like `helm --set-string`, so every value reaches the chart as a string.
  Never pin a boolean that way: the string `"false"` is truthy in a template.
  `tests/unit/operator-openshift-watches.test.ts` checks that the chart's `values.schema.json` accepts a string for every pinned key.

The manager's rights are split in two:

- The Role `manager-namespace-role` (`config/rbac/namespace_role.yaml`) holds what a release renders in the operator's namespace and becomes the CSV's `permissions`, which OLM grants in the install namespace only.
- The ClusterRole `manager-role` (`config/rbac/role.yaml`) becomes the CSV's `clusterPermissions` and holds only what must reach other namespaces or cluster-scoped kinds.
  It holds no rule on `libredbstudios` and no `list` or `watch` on Secrets, so a controller whose watch is widened past its namespace cannot fill its cache and exits.
  The `consoleplugins` rules that a name can limit are limited to `resourceNames: [libredb-studio]`.

`tests/unit/operator-openshift-rbac.test.ts` pins both to reviewed lists.
[docs/OPENSHIFT.md, "What the operator may do"](../docs/OPENSHIFT.md#what-the-operator-may-do) lists the rights for a cluster admin.

The CSV declares the seven `features.operators.openshift.io` annotations OperatorHub reads, all `"false"`: Studio's image is a tag (only the plugin's is in `relatedImages` by digest), and there is no FIPS build, no cluster proxy support, no cluster TLS profile and no cloud token authentication.

## Catalog submission

A community-operators-prod release in FBC mode takes two merges:

1. The bundle PR adds `operators/libredb-studio-operator/<version>/` (a copy of `operator/bundle`).
   Its merge publishes the bundle image, but the version is in no catalog yet.
2. The catalog PR adds the rendered `catalogs/v4.x/libredb-studio-operator/catalog.yaml` files, one per OpenShift version in the `ci.yaml` `catalog_mapping`.
   `rh-operator-bundle-bot` opens it by itself only when the version directory carries a `release-config.yaml`.
   By hand, from a fork's checkout: `cd operators/libredb-studio-operator && make catalogs && make validate-catalogs`.

The submission writes that file:

```yaml
---
catalog_templates:
  - template_name: basic.yaml
    channels: [alpha]
    replaces: libredb-studio-operator.v<previous version in this catalog>
```

Use `replaces`, never `skipRange`: a skipRange adds no edge to the FBC graph, so the channel keeps two heads and `opm validate` refuses it with `multiple channel heads found in graph`.
A merged version directory becomes a node of the channel only when the bot's catalog update PR adds it to `catalog-templates/basic.yaml`; until then a submission that replaces it fails the same way.

The `catalog_mapping`, not the CSV annotation, decides which OpenShift versions list the bundle, so the v4.16 floor holds only once the mapping starts at v4.16.
The operatorhub.io catalog has no second step: its bundle-directory PR is the whole listing.

### Automated submission

The `submit-catalogs` job of `operator-release.yml` opens both submissions after `build-and-push`, since the catalog pipelines pull the controller image and it has to be public first.
It is a matrix over the two catalogs with `fail-fast: false`, and `update.ci_enabled` of `operatorhub-community` in `distribution/channels.yaml` switches it.
`scripts/operator-catalog-submission.mjs` holds its decisions as pure functions, tested in `tests/unit/operator-catalog-submission.test.ts`, and `node scripts/operator-catalog-submission.mjs decide` runs them against a clone.

Each of these skips with a line naming the condition, as a `::warning::` when a release did not reach a catalog:

- `update.ci_enabled` is not `true`, or `OPERATOR_CATALOG_TOKEN` is absent;
- the operator has no directory in that catalog yet (a first listing is a human step);
- the catalog already carries this version;
- an open submission exists for any other version: the predecessor is read from the catalog's `main`, so submitting past a pending version would leave that bundle dangling, and the skip names the blocking pull request;
- FBC only: the predecessor is a bundle directory but not yet an entry of the channel template;
- the release is a prerelease.

It fails instead when the controller image is not anonymously pullable, when a fork's `parent` is not the upstream, or when a GitHub API read fails, since each would otherwise open a wrong pull request.
It finds open submissions by the paths they change (`operators/<operator>/<version>/`), never by title, because the hub rewrites titles.

Upstream authorizes a pull request by the account that opened it, against the `reviewers` of the operator's `ci.yaml`.
So `OPERATOR_CATALOG_TOKEN` is a classic PAT with `public_repo` on one of those accounts; a fine-grained token cannot write pull requests on a repository the org does not own.
Commits are signed off (DCO) with `committer` and `author` set to that identity, and `sign-commits` stays off, since it would rewrite them.
The forks are `libredb/community-operators` and `libredb/community-operators-prod`, whose `parent` must stay the upstream; the job checks it, calls `merge-upstream` directly and then requires the fork to be `identical` or `behind`.

What stays manual: a first listing in a catalog, a `catalog_mapping` change, and any upstream pull request opened by hand.
operatorhub.io serves a merged version only after its own index build, hours later; `https://operatorhub.io/api/operator?packageName=libredb-studio-operator` shows when.

## The update graph

A catalog has to know which bundle a new one supersedes, or the older one dangles and the catalog build fails.

- `olm.skipRange`, owned by this repository: `make -C operator bundle` stamps `>=0.0.0 <$(VERSION)`.
  The upper bound is exclusive, or the bundle would skip itself.
  Upstream ignores an unparseable range with a warning, which is why the Makefile greps the stamp back.
- `spec.replaces`, absent here on purpose: its only correct value is the previous version in the catalog being submitted to, which this repository cannot know.
  The submission derives it from that catalog and patches it into its copy of the bundle.

So the committed bundle alone does not pass `opm index add --mode replaces`, which the operatorhub.io deploy jobs run as the mode the submission's `ci.yaml` names; with `spec.replaces` injected it does.
`tests/unit/operator-bundle-update-graph.test.ts` holds that absence, so nobody declares a value that would be stale by default.
A green `check_dangling_bundles` proves nothing here: it seeds its graph from the skipRange.

Keep `updateGraph: replaces-mode` written out in each submission's `ci.yaml`.
`semver-mode` would avoid the pointer, but upstream treats the switch as one-way and forbids `spec.replaces` under it.
