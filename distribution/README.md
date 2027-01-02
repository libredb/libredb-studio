# Distribution channels and the bundled provider set

This directory holds what decides where Studio is published and what every server payload bundles.
How a user installs Studio through each channel is [docs/DISTRIBUTION.md](../docs/DISTRIBUTION.md).

| File | What it is |
| --- | --- |
| [`channels.yaml`](channels.yaml) | The inventory of every channel, its schema documented in its header |
| [`CHANNELS.md`](CHANNELS.md) | The coverage matrix generated from it |
| [`bundled/package.json`](bundled/package.json) | The provider packages every payload bundles, each at an exact version ([Bundled provider set](#bundled-provider-set)) |
| [`bundled-providers.json`](bundled-providers.json) | The packages an image variant ships without their native files |
| [`bundled-review.json`](bundled-review.json) | Every bundled engine's composed grants and confirmation records, written by `bun run bundled:review` and held by [tests/unit/write-confirmation-set.test.ts](../tests/unit/write-confirmation-set.test.ts) |
| [`reserved-engines.json`](reserved-engines.json) | The engine ids each LibreDB provider package had in the published catalog, by the package's name after `prefix`, written by `bun run engines:reserved` from the pinned `@libredb/provider-catalog` and held by [tests/unit/reserved-engines.test.ts](../tests/unit/reserved-engines.test.ts) |
| [`first-engines.json`](first-engines.json) | The provider packages in use on a new server, by the package's name after `prefix` ([docs/PROVIDER_HOST.md, "The engines a new server begins with"](../docs/PROVIDER_HOST.md#the-engines-a-new-server-begins-with)) |
| [`sample-order.json`](sample-order.json) | The order of the built-in sample connections ([docs/SEED_CONNECTIONS.md, "Built-in Sample Connections"](../docs/SEED_CONNECTIONS.md#built-in-sample-connections)) |
| [`showcase-order.json`](showcase-order.json) | The order of the login page's engine showcase ([docs/ui/login-page.md, "Changing the engine and channel lists"](../docs/ui/login-page.md#changing-the-engine-and-channel-lists)) |

## Channel inventory and drift check

```bash
bun run distribution:check           # drift table: each live channel's pin against package.json
bun run distribution:check --strict  # fails only on a drifted local_file pin with sla every_release
bun run distribution:check --json    # the rows, for scripts
bun run distribution:matrix          # regenerate the marked regions of CHANNELS.md
bun run distribution:matrix --check  # fail when they are stale
```

[`scripts/distribution-check.mjs`](../scripts/distribution-check.mjs) only reads the inventory; a version bump or a channel edit is always a human commit.
The weekly [`distribution-check.yml`](../.github/workflows/distribution-check.yml) writes the drift table to its job summary, and on a pull request it checks only that `CHANNELS.md` is fresh.
For the Helm chart the gate is the required `chart:check`, so its row is visibility only.

The tier says who controls publication:

| Tier | Meaning |
| --- | --- |
| 0 | Core registries, published by release CI |
| 1 | Packaged formats this repository owns, published by release CI |
| 2 | LibreDB-owned copies and listings, bumped by hand |
| 3 | Upstream community catalogs, bumped by pull request |
| 4 | Partner or curated catalogs |

`category` is the bucket `CHANNELS.md` groups by and `kind` the technical shape; neither decides the other.
`paas-catalogs` means the platform lists Studio in its own catalog, `deploy-recipes` that the only listing is ours.
A channel with a submission or first listing in progress, or a listing waiting to come back, is `status: pending`.
A declined or retired channel is `status: deprecated` with its category unchanged.

A pin is `local_file` (a file in this repository), `remote_file` (an upstream URL), `probe` or `none` (with a `note`).
A regex pin has one capture group, and disagreeing matches in a source are reported, never resolved to the first.
A probe measures what one document cannot: `ghcr-tag-digest` and `dockerhub-tag-digest` compare the `latest` digest with the version tag's, `snap-store-channel` reads `stable` per architecture, and `github-dir-max-version` takes the highest version a catalog directory lists (winget, both operator catalogs).
A failed fetch reads UNKNOWN; a tag that is absent reads DRIFT, so a publish step that skipped silently shows.

`fly.toml` and `render.yaml` sit at the repository root because their tools read them from the working directory.
A catalog channel keeps its notes in `deploy/<provider>/README.md` when it has a folder, and otherwise `links.docs` names its page.
CapRover's two in-repo templates are held to `package.json` by `chart:check` and moved by `chart:bump`.

### The inventory drives the login page

`bun run channels:showcase` writes [`src/lib/distribution/channels.generated.ts`](../src/lib/distribution/channels.generated.ts) from the live channels, and the login page renders it; `bun run channels:showcase:check` holds it in the required lint job.
So setting a channel `live` publishes it on the login page with no component edit, under its `short_name` or `name`.
A category with no row of the page throws instead of dropping the channel.

### Adding a channel

Add one entry, copied from a neighbour of the same tier; every run validates the schema.
Set `links.first_pr` to the pull request that landed the listing, and `links.last_bump_pr` whenever a bump merges.
When the listing lands, set `status: live` (and `ci_enabled: true` where it has one) in the same edit.

## Turning a channel's automation off

A channel that cannot publish for a reason outside this repository, such as a package waiting in moderation, would make a published release report failure.
`update.ci_enabled` in `channels.yaml` is the switch: the release workflow reads it (`distribution-check.mjs --ci-outputs`), and publishes a channel only when the flag is `true`, its `status` is `live` and its secret is present.

- Only the channels `SWITCHABLE_CHANNEL_IDS` names may carry the flag, and each of them must.
  The core release path (`github-release`, `docker-ghcr`, `npm`, `helm`) and the assets `publish-release` requires have none, so a mistyped `false` cannot ship a release without them.
- The `channels` job is `continue-on-error`: if it cannot run, every optional channel skips and the release still publishes.

## Staging an upstream catalog change on a fork

A catalog that takes a bump only as a pull request someone tested carries `update.fork`, allowed only on the channels `FORK_STAGED_CHANNEL_IDS` names:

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
[`caprover-fork.yml`](../.github/workflows/caprover-fork.yml), dispatched by `docker-build-push.yml` after the images pass their channel E2E, stages the tag's templates on `libredb/caprover-one-click-apps`, and a member opens the pull request after testing them ([deploy/caprover/README.md, "Releasing to the official catalog"](../deploy/caprover/README.md#releasing-to-the-official-catalog)).
It pushes only for a `live` channel with `CAPROVER_CATALOG_TOKEN` set, and never stages a prerelease.

## CI secrets that gate publishing

A channel step whose secret is absent skips, so a fork still publishes the rest:

| Secret | Gates | Without it |
|---|---|---|
| `TAP_GITHUB_TOKEN` | Pushing the Homebrew formula to `libredb/homebrew-tap` (write access to it) | Tap update skipped |
| `SNAPCRAFT_STORE_CREDENTIALS` | The snap job (`snapcraft export-login`) | Snap job skipped |
| `DOCKER_HUB_TOKEN`, with the variables `DOCKER_HUB_USERNAME` (the user who signs in) and `DOCKER_HUB_ORGANIZATION` (the namespace) | The Docker Hub mirror push | GHCR only |
| `CHOCO_API_KEY` | `choco push` of the chocolatey job | Chocolatey skipped |
| `WINGETCREATE_GITHUB_TOKEN` | `wingetcreate update --submit` to `microsoft/winget-pkgs`; a classic PAT with `public_repo`, since wingetcreate refuses fine-grained ones | winget skipped |
| `AUR_SSH_PRIVATE_KEY` | Pushing `libredb-studio-bin` to the AUR, with the key of the project's AUR account; only while the `aur` channel is `live` | AUR skipped |
| `OPERATOR_CATALOG_TOKEN` | The operator's catalog submissions ([operator/README.md, "Automated submission"](../operator/README.md#automated-submission)) | Submission skipped |
| `CAPROVER_CATALOG_TOKEN` | `caprover-fork.yml`: a fine-grained PAT with Contents write on `libredb/caprover-one-click-apps`; `create_or_update` also needs Administration write to fork | Validates, pushes nothing |
| `PLUGIN_MIRROR_TOKEN` | `claude-plugin-mirror.yml`: pushing `plugins/libredb-studio` and `LICENSE` to `libredb/libredb-studio-claude-plugin`. A fine-grained PAT, owner `libredb`, access to `libredb/libredb-studio-claude-plugin` only, Contents read and write, with an expiry, stored in the `claude-plugin-mirror` environment that only `main` deploys to; after replacing it, run the workflow on `main` | The run fails naming the secret |

A switchable channel also needs `update.ci_enabled: true`: the secret says CI can publish, the flag that it should.
`PLUGIN_MIRROR_TOKEN` is the exception that fails, because the plugin copy is no channel and a copy that stopped following `main` would be submitted stale.

The chocolatey and winget jobs run after `publish-release`, since both download the published zip; their failure never unpublishes a release.
The `windows-package` job that builds the zip is a required release asset, like the POSIX builds.

## Bundled provider set

[`bundled/package.json`](bundled/package.json) names each provider package every payload bundles by its npm name at an exact version, and [`bundled/bun.lock`](bundled/bun.lock) is written by `bun install` there, never by hand.
A new version arrives as a pin bump ([docs/TOOLCHAIN.md, "The provider SDK and the bundled set"](../docs/TOOLCHAIN.md#the-provider-sdk-and-the-bundled-set)).

`scripts/bundled-providers.ts --out <absolute directory>` installs that lockfile frozen, with scripts off, for the native targets it is given, and refuses an installed tree with a listed package at another version, an unlisted provider package, or a package no listed manifest declares as native.
It copies each package and its declared native files into the directory, writes the lock with Studio's lock command and admits the directory with the server's own boot admission.
CI's `Engine Smoke - Build Payload` job runs `scripts/bundled-provenance.ts`, which refuses a package whose registry signature `npm audit signatures` does not verify, or a provider package whose SLSA provenance does not name the release workflow of `libredb/libredb-studio-plugins`.
The bundled lock carries no grant: a bundled package's grants are in its own manifest.

How a running server reads the set is [docs/DISTRIBUTION.md, "Bundled providers directory"](../docs/DISTRIBUTION.md#bundled-providers-directory).
