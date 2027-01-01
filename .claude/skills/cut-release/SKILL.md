---
name: cut-release
description: Use when releasing libredb-studio - bumping the version for a release, tagging, publishing to npm/Docker/Helm/Snap/winget/OperatorHub, monitoring a release chain, or recovering a release run that failed or published partially.
disable-model-invocation: true
---

# Cut a libredb-studio release

## Overview

A release is one tag push that fans out into a chain of workflows. Two properties drive every rule
below:

1. **GitHub releases in this repo are immutable.** Assets are frozen at publish time, so the release
   is built as a **draft**, verified complete, and **published LAST**. A published release can never
   receive a missing asset.
2. **Events created with `GITHUB_TOKEN` never trigger workflows.** Every edge in the chain is an
   explicit ref-pinned `gh workflow run`, not a `release: published` trigger.
3. **A green chain is not a working release.** The chain builds and ships the image, so it can never
   be the thing that catches an image that does not run. Phase 7 pulls the published tag and drives
   it in a browser against real engines; it is part of the release, not an optional extra.

```
bump commit on main -> all main workflows green -> package and upgrade rehearsals green -> draft release (hand-written notes)
  -> push bare tag -> release-artifacts: build assets -> verify asset set -> PUBLISH (last)
     -> dispatch npm-publish (--ref tag, NO version input)
     -> dispatch docker-build-push (--ref tag, publish_latest=true; false for a release candidate) -> dispatch helm-release (tag ref)
     -> dispatch operator-release (--ref tag)
     -> npm-publish dispatches npx-engine-smoke with the published version
  -> verify the registry rows moved (Phase 6)
  -> pull `latest`, run it, drive it in a browser on two engines, read the logs (Phase 7)
  -> catalog PRs, Rancher extension lockstep release, owner-approved (Phase 8)
```

Tags carry **no `v` prefix**: `0.9.65`, not `v0.9.65`.

## Phase 1 - Version bump commit on main

Direct pushes to `main` need the user's explicit authorization; otherwise open a PR.

**Order matters here.** Hand-edit the chart FIRST, run `chart:bump` LAST. `chart:bump` is what
refreshes `operator/helm-charts/libredb-studio/` from `charts/libredb-studio/`; a hand edit made
afterwards leaves that vendored copy stale, `chart:check` fails on the mismatch, and `chart:bump`
will not re-bump a version that is already in sync to repair it.

```bash
# 1. package.json "version" -> the new version, by hand
# 2. charts/libredb-studio/Chart.yaml artifacthub.io/changes -> rewrite by hand, see below
# 3. charts/libredb-studio/Chart.yaml description -> check the engine list, see below
bun run chart:bump            # Chart.yaml version+appVersion, image tag, chart README, operator chart copy, both deploy/caprover templates
make -C operator bundle       # CSV version + controller image tag (reads package.json)
```

**Before the version bump, bring the reserved engine ids up to date.** They are fixed at each release, so a
provider package published since the last one is reserved only when this step runs: set
`@libredb/provider-catalog` in the root `package.json` to its newest version on npm, run `bun install` and
`bun run engines:reserved`, and commit `package.json`, `bun.lock` and `distribution/reserved-engines.json`.

**Check `Chart.yaml`'s `description` against the engines that ship.** It is the string Rancher renders
on its Apps catalog card and ArtifactHub shows beside the chart, `chart:bump` never touches it, and it
has been left behind before: it still named seven engines after Couchbase, ClickHouse and Druid had
shipped, and was corrected only in chart 0.1.38, whose entire content is that sentence. Correcting it
on its own costs a whole chart version, because the #167 gate requires a `version:` bump for any
packaged-file edit once the current version is released - so **here** is where it is free, since this
step moves `version:` anyway. The chart `keywords` are the same check: ArtifactHub search matches on
them, and an engine missing there is an engine nobody finds. Read the engine count from the engines of the packages `distribution/bundled/package.json` lists whose
`libredb-provider.json` states `location: "external"` (the served engines minus the embedded `libredb`) rather than from any prose, and check the same list in `README.md`, `DOCKERHUB.md` and
`deploy/rancher/CATALOG_LISTING.md` while you are here. `DOCKERHUB.md` is the one of the three that
publishes itself: the tag's `sync-dockerhub-description` job pushes it onto the Docker Hub listing, so
what lands there is whatever this step left on `main`. Confirm that job went green after the tag - a
red one means the public page still shows the previous release.

**Rewrite `artifacthub.io/changes` by hand, every release.** `chart:bump` *does* rewrite it, but only
to the single generic line `Track app release <version> (appVersion bump; default image tag follows)`
- its regex matches that wording and replaces it in place. So the failure mode is not a stale
changelog, it is a **meaningless** one: for a release carrying
`artifacthub.io/containsSecurityUpdates: "true"`, that one line is the entire changelog an operator
reads when deciding whether to upgrade. Write real entries, and keep one `Track app release` line
**last** so the next `chart:bump` can still find and update it. Each entry must be a single-line
**double-quoted** string - `scripts/sync-chart-version.mjs` enforces it, because ArtifactHub
permanently skips a chart version over unquoted `{}:[],&*#?|-<>=!%@`.

There is no second chance: once the chart version publishes, #167 blocks republishing it, so that
version's changelog is frozen as shipped.

Validate before committing:

```bash
bun run format && bun run lint && bun run typecheck && bun run knip && bun run test && bun run build
bun run test:coverage && bun run coverage:check     # hard gate: every line of src/ runs, except the accepted list's
bun run chart:check                                 # appVersion == package.json, changes-annotation quoting
bun run readme:check                                # localized READMEs match README.md
bun run providers:docs:check                        # provider list and README engine blocks match the manifests
bun run models:docs:check                           # model roster block of docs/llms/README.md matches measured-profiles.json
bun run security:check                              # docs/SECURITY_CONTROLS.md vs the repository, both directions
helm lint charts/libredb-studio --strict
make -C operator bundle && git diff --exit-code operator/   # only AFTER committing, see below
```

Commit as `chore(release): <version> - <headline>`, then verify the operator bundle is fresh:

```bash
git add -A && git commit -m "chore(release): <version> - <headline>"
make -C operator bundle
git diff -I '^ *createdAt:' --exit-code operator/ && echo FRESH
git checkout -- operator/    # discard the createdAt-only rewrite
git push origin main
```

The freshness check is meaningless before the commit: it compares the working tree against `HEAD`, so
uncommitted bump edits always read as drift. CI runs it against the committed state.

**The OpenShift pieces of the bump.**
They are hand edits too, so they go before `chart:bump`, and the bundle is regenerated after it.

- **Console plugin pin.** The plugin, `libredb/libredb-studio-openshift-plugin`, releases from its own repository and its own `RELEASING.md`; no catalog offers a plugin image until a Studio release pins it.
  When the release ships a new plugin version, take the digest from the `Image:` line of that plugin release's notes, confirm it with `crane digest ghcr.io/libredb/libredb-studio-openshift-plugin:<plugin-version>`, and write the whole `<plugin-version>@sha256:<digest>` reference into both `openshift.consolePlugin.image` in `charts/libredb-studio/values.yaml` and `RELATED_IMAGE_PLUGIN` in `operator/config/manager/manager.yaml`.
  `make -C operator bundle` then lists it in the CSV's `spec.relatedImages`; check that it is there.
- **The chart's image floor.** An openshift-mode render fails for an `image.tag` that is a semver at or below 1.1.0, the last release with no openshift sign-in (`tests/unit/helm-chart-openshift-mode.test.ts`, "the image floor").
  `appVersion` has been past it since 1.2.0, so a bump changes nothing here.
- **Bundle metadata.** After `make -C operator bundle`, the bundle must still carry the OpenShift floor and the seven feature annotations, all `"false"`:

```bash
grep -c '^  com.redhat.openshift.versions: "v4.16"$' operator/bundle/metadata/annotations.yaml   # 1
grep -c 'features.operators.openshift.io/' operator/bundle/manifests/libredb-studio-operator.clusterserviceversion.yaml   # 7
grep -A1 'supported: true' operator/bundle/manifests/libredb-studio-operator.clusterserviceversion.yaml   # OwnNamespace only
```

The install mode is OwnNamespace and no other (`operator/README.md`, "How the operator is scoped"), so a CSV that offers AllNamespaces again is a regression, not a refresh.

## Phase 2 - Verify main before tagging

All six workflows must be green **on the bump commit**, because the tag will point at it:

```bash
gh run list --limit 6 --json name,status,conclusion,headSha \
  --jq '.[] | select(.headSha=="<bump-sha>") | "\(.name)\t\(.status)\t\(.conclusion // "-")"'
```

Expected: `CI`, `Docker Build and Push`, `Platform Integration Check`, `CodeQL Advanced` and
`Security Scan` all success, and `Helm Chart Release` success with its publish jobs **skipped** - the
image gate refuses to publish a chart whose `appVersion` image does not exist yet. For a release
candidate the skip is for good: the candidate gate in front of the image gate publishes no chart for
a candidate `appVersion`, and the chain dispatches no chart release for it. A skipped publish
here is correct, not a failure; confirm it rather than assuming, because a chart published before the
app leaves the chain nothing to publish and #167 then blocks the retry. `Security Scan` joined this
list in 0.10.0 and is not a required check, so a red one does not block a merge - but on a release
commit, treat it as blocking anyway.
(Run this same query after tagging and `Release Artifacts` joins the list: the tag points at the bump
commit, so it shares the SHA.)

**`Docker Build and Push` success is not one answer any more.** Since #840 it fans out over three
image variants, six jobs: `Build and Push (debian|alpine|alpine-slim)` and
`Channel E2E (docker, debian|alpine|alpine-slim)`. `fail-fast` is off on purpose, so an
`-alpine-slim` that will not build does not cancel the image every user pulls - which also means a
red leg can sit beside two that pushed their tags. Count the legs rather than reading the run's
conclusion:

```bash
gh run view <docker-run-id> --json jobs --jq '.jobs[] | "\(.name)\t\(.conclusion)"'
```

`helm repo add bitnami` (nine workflow sites: `ci.yml` x3, `helm-release.yml` x3, `npm-publish.yml`,
`operator-release.yml`, `package-rehearsal.yml`) fetches a 27 MB index with no retry and flakes with
`connection reset by peer`. Verify the repo really is reachable, then re-run only the failed job:

```bash
curl -sSL -o /dev/null -w '%{http_code}\n' https://charts.bitnami.com/bitnami/index.yaml   # 200 via repo.broadcom.com
gh run rerun <run-id> --failed
```

Those nine sites do **not** all pin the same Helm CLI. Seven run Helm 4.1.3; `helm-release.yml`'s
`lint-test` job stays on Helm 3.16 on purpose, because its two `ct install` runs are where a Helm 3
client installs the chart into a cluster and our users install with Helm 3, and `package-rehearsal.yml`'s
`chart` job, its copy installing a chosen image tag, stays with it. The split is enforced by
`tests/unit/helm-pin-matrix.test.ts` in the required test lane - do not unify the odd one out.

**Rehearse the packages and the upgrade on the bump commit.**
`release-artifacts.yml` refuses every commit but its tag, and the snap job publishes before the release does, so these runs are the only place a package leg or an upgrade fails before it costs a patch version; none of them publishes anything.
Dispatch them once the six workflows above are green, while `main` still points at the bump commit, and check that each run's `headSha` is `<bump-sha>`:

```bash
short=$(git rev-parse --short=7 <bump-sha>)     # the image docker-build-push pushed for the bump commit is sha-$short
gh workflow run package-rehearsal.yml --ref main -f image_tag="sha-$short"
gh workflow run payload-rehearsal.yml --ref main
gh workflow run flatpak-smoke.yml --ref main
gh workflow run npm-publish.yml --ref main -f dry_run=true     # NO version input
gh workflow run azure-marketplace-package.yml --ref main -f version="sha-$short" \
  -f packageVersion="$(cat deploy/azure/package-version.txt)"
```

Then rehearse the upgrade from the previous release's data directory with `tests/live/upgrade-from-release-live.ts` (its docblock lists every variable and what it checks).
Download the previous release's payload into a new empty directory and check it, build the candidate payload in a checkout of `<bump-sha>` that holds the release tags, and run the harness once per key source:

```bash
prev=<previous release, e.g. 2.0.0>
s=<a new scratch directory>; mkdir -p "$s/dl" "$s/base" "$s/candidate"
(cd "$s/dl" && gh release download "$prev" -R libredb/libredb-studio \
  -p "libredb-studio-standalone-$prev-linux-x64.tar.gz" -p SHA256SUMS \
  && sha256sum -c --ignore-missing SHA256SUMS)
tar -xzf "$s/dl/libredb-studio-standalone-$prev-linux-x64.tar.gz" --strip-components=1 -C "$s/base"

bun install --frozen-lockfile && bun run bundled:install
heavy bash scripts/build-standalone-payload.sh dist --smoke
tar -xzf "dist/libredb-studio-standalone-<version>-linux-x64.tar.gz" --strip-components=1 -C "$s/candidate"

for key in jwt-secret bootstrap storage-key; do
  UPGRADE_BASE_DIR="$s/base" UPGRADE_CANDIDATE_DIR="$s/candidate" UPGRADE_DATA_DIR="$s/sqlite-$key" \
    UPGRADE_PORT=3310 UPGRADE_KEY_SOURCE="$key" heavy timeout 540 bun tests/live/upgrade-from-release-live.ts
done
```

That is the SQLite store.
Run the same loop again with `STORAGE_PROVIDER=postgres` and `STORAGE_POSTGRES_URL` naming an empty database on a throwaway PostgreSQL server, a new database for each run.
Each case prints `ok` or `FAIL`, and the script exits non-zero when any case failed.

The rest of the rehearsal is by hand: the candidate image started under each distinct deploy template contract (environment, port, volume, health path, command), one container at a time, and the catalog decision of `operator-release.yml`'s `submit-catalogs` job against a clone of each catalog it names (`k8s-operatorhub/community-operators` and `redhat-openshift-ecosystem/community-operators-prod`, forks under `libredb/`):

```bash
GITHUB_TOKEN=$(gh auth token) node scripts/operator-catalog-submission.mjs decide --version <version> \
  --operator-dir <catalog clone>/operators/libredb-studio-operator --repo <upstream> --fork <fork>
```

What each rehearsal covers before the tag:

| Rehearsal | Covers |
|---|---|
| `package-rehearsal.yml` | The release's package jobs: both Linux tarballs, `.deb` and `.rpm`, the desktop AppImage and `.deb`, the snap, the Windows zip and the SBOM; its `chart` job installs the chart with the `image_tag` image |
| `payload-rehearsal.yml` | The payload on all four tarball targets and the Windows zip, with the release's native file load checks |
| `flatpak-smoke.yml` | The desktop AppImage and the Flatpak repacked from it |
| `npm-publish.yml` with `dry_run=true` | The npm package's validation and `npm publish --dry-run` under the release track's dist-tag |
| `azure-marketplace-package.yml` | The Azure Marketplace package pinned to the candidate image |
| `tests/live/upgrade-from-release-live.ts` | The upgrade from the previous release's data directory: nothing dropped, every secret reads back, accounts keep their roles and factors |
| By hand | The bump in an unpushed worktree with the packed npm launcher started from a scratch prefix; the candidate image under each deploy template contract; the catalog decision |

A red rehearsal blocks the tag: fix it on `main` and rehearse the new bump commit, or the owner accepts that result in writing.
Keep each run id or log with its result, since the release notes' `Action required:` lines come from what the upgrade legs found.

## Phase 3 - Draft release with hand-written notes

Create the draft BEFORE pushing the tag. `release-artifacts` reuses an existing draft for the tag and
only generates notes when none exists.

```bash
gh release create <version> --draft --target main --title "<version>" --notes-file <notes.md>
gh release view <version> --json isDraft,tagName,body --jq '{isDraft, tagName, bodyStart: .body[0:80]}'
```

For a release candidate (`x.y.z-rc.N`), add `--prerelease` to the create.
The draft's checkboxes do not decide the published state: the workflow's publish step sets it for both tracks, a candidate as a prerelease that is never Latest and a release as Latest and not a prerelease.

`gh release create --draft` prints an `untagged-<hash>` URL - that is normal for a draft with no tag
yet, and the release is still addressable as `<version>`.

Notes conventions: English, no emoji, `##` sections that explain the change and why it matters, a
`## Helm chart: <chart-version>` section, and the **last line must be a clickable compare URL**:

```
**Full changelog:** https://github.com/libredb/libredb-studio/compare/<prev>...<new>
```

A change that makes users act gets an `Action required:` line near the top, one per change, saying what to do.
1.2.0's release notes are an example.

Security fixes are described as hardening, never as the attack they close: the details live in private notes, not in public release notes, the chart's `artifacthub.io/changes` or a commit body.

## Phase 4 - Push the tag

```bash
git tag <version> <bump-sha> && git push origin <version>
```

## Phase 5 - Monitor the chain

```bash
gh run list --limit 4 --json databaseId,name,status,headBranch
gh run view <run-id> --json status,jobs \
  --jq '{status, running: [.jobs[] | select(.status!="completed") | .name], failed: [.jobs[] | select(.conclusion=="failure") | .name]}'
```

`release-artifacts` runs ~15-25 min (Snap amd64+arm64, Windows zip, deb/rpm, desktop AppImage/deb).
Never watch with `gh run watch` immediately after a push without confirming the run exists first, and
never use `gh pr checks --watch --required` right after a push: with no runs registered yet it exits
**0** with "no required checks reported", which reads as success.

The publish step verifies a fixed list of 24 **required** assets and refuses to publish an incomplete
release, so `Verify assets and publish release` is the single step that tells you whether the release
went public. Read that job's conclusion and the release's own `isDraft` - never infer publication from
the run's overall conclusion, in either direction.

The published release carries more than 24 assets: the two `.snap` files and the snap's own
`.sha256` are outside the required list
because the snap jobs are credential-gated, but the store credentials are live, so they publish rather
than skip. 0.10.0 landed 20 jobs green with **nothing** skipped and 25 assets. If you ever see snap
skipping, that is an expired credential rather than the designed path.

## Phase 6 - Verify the published state

```bash
gh release view <version> --json isDraft,assets --jq '{isDraft, count: (.assets | length)}'
gh release list --limit 3        # <version> must hold the "Latest" marker, never a chart release; a candidate is "Pre-release" and Latest stays on the last release
npm view @libredb/studio dist-tags   # latest is <version>, and next too (tag-next moves it); for a candidate, next is <version> and latest has not moved
# Three image variants ship per release (#840), and each needs its own check:
# `latest<suffix>` must resolve to the digest `<version><suffix>` resolves to, or
# that variant's users sit on an older image while the release reads as complete.
for s in "" "-alpine" "-alpine-slim"; do
  v=$(docker buildx imagetools inspect "ghcr.io/libredb/libredb-studio:<version>$s" --format '{{json .Manifest.Digest}}')
  l=$(docker buildx imagetools inspect "ghcr.io/libredb/libredb-studio:latest$s" --format '{{json .Manifest.Digest}}')
  [ "$v" = "$l" ] && echo "OK    latest$s" || echo "DRIFT latest$s=$l vs <version>$s=$v"
done
curl -s https://libredb.org/libredb-studio/index.yaml | grep -c "version: <chart-version>"
bun run distribution:check      # served-state drift table across channels
```

For a release candidate, `latest<suffix>` must NOT resolve to the candidate: the loop above prints DRIFT for all three by design, and each `latest<suffix>` digest must equal the one it had before the tag.
`distribution:check` measures every row against `package.json`, so while `main` carries a candidate every row of a channel that takes releases only reads DRIFT; compare its `observed` column with a run saved before the tag instead, and no value may have changed.

Then check what no registry row shows:

- `npx Engine Smoke` (`npx-engine-smoke.yml`) runs after a successful NPM Publish: bare `npx @libredb/studio` on Node 24 and 26 must resolve exactly this release, and on Node 22 the `engines.node` floor must pin an older release that still runs.
  Dispatch it by hand to re-run.
- Provenance on one downloaded asset and the image, since a green job proves only that the attestation step ran: `gh attestation verify <asset> --repo libredb/libredb-studio`, `gh attestation verify oci://ghcr.io/libredb/libredb-studio:<version> --repo libredb/libredb-studio`, and `npm audit signatures` after installing the package.
- The arm64 `.deb` on an arm64 machine, since the CI smoke boots amd64 only.
- Only when the release raises `engines.node`: `npm deprecate '@libredb/studio@<=<last version below the floor>' '<message naming the new Node requirement and the container image as the alternative>'`, so the users npm silently pins there are told why.
  It hides and unpublishes nothing, and `npm deprecate '<range>' ''` undoes it.
- For a release candidate: the release is `isPrerelease` and `releases/latest` still names the last release, `latest` on npm and the three `latest<suffix>` image digests have not moved, `snap info libredb-studio` shows the candidate on `candidate` only, there is no chart release, no operator catalog submission and no tap push, winget, Chocolatey and AUR skipped, and a day later `node scripts/distribution-check.mjs --json` shows no `observed` value changed against the run saved before the tag, apart from the `helm` row.

The embedded-sample channel E2E (`scripts/channel-embedded-sample-e2e.sh <channel>`, the shared spec `e2e/embedded-samples.spec.ts`) runs in `ci.yml` for the tarball and npx, in `docker-build-push.yml` for the images, and in `release-artifacts.yml` for `.deb`, `.rpm` and the snap; Homebrew runs only by hand on macOS.

Reading `distribution:check` after a release - what "clean" looks like:

| Rows | Expected |
|---|---|
| `every_release` tier 0/1: github-release, docker-ghcr, docker-hub-mirror, npm, helm, homebrew, snap | **all OK at the new version.** Anything else here is a real chain failure |
| `winget` | DRIFT at the previous version until the auto-submitted manifest PR merges upstream (see Phase 8) |
| `aur` | SKIP while the channel is `pending`. Once `live`: OK at the new version a few minutes after the `aur` job ends. DRIFT means that job skipped or failed (see Phase 8) |
| tier 2/3 PaaS: caprover-official, caprover-autoconnect, railway, dokploy, cosmos, kubero, fly-io | DRIFT is normal - `on_demand` SLA |
| linux-deb-rpm, appimage, flatpark, chocolatey, render, koyeb | SKIP by design, not a gap |

## Phase 7 - Smoke the published image

Phase 6 proves the registry rows moved. It does not prove the thing they point at runs, and every
check before this one is satisfied by an image that boots to a stack trace. Run the published
artifact, drive it in a real browser against two engines, and read its logs. Do this on every
release, and do not skip it because the chain was green: the chain builds the image, so it cannot be
the thing that catches an image that does not work.

Use `latest`, not `<version>`, and assert it resolves to the version's digest. That is the tag
almost every user pulls, and pulling it is also the last check that `latest` really moved.
For a release candidate, `latest` does not move: pull and run `ghcr.io/libredb/libredb-studio:<version>` instead, everywhere below.

```bash
docker rmi -f ghcr.io/libredb/libredb-studio:latest 2>/dev/null   # a stale local copy passes every test below
docker pull ghcr.io/libredb/libredb-studio:latest
docker image inspect ghcr.io/libredb/libredb-studio:latest --format '{{index .RepoDigests 0}}'
# ^ must equal the <version> digest Phase 6 printed. If it does not, latest did not move and
#   everything below measures the PREVIOUS release.

docker network create libredb-verify
docker run -d --name lv-pg --network libredb-verify \
  -e POSTGRES_PASSWORD=verifypass -e POSTGRES_USER=verifier -e POSTGRES_DB=shopdb postgres:18-alpine
# seed two tables, a view and a handful of rows, so counts and values are known in advance

docker run -d --name lv-studio --network libredb-verify -p 3399:3000 \
  -e JWT_SECRET="$(openssl rand -base64 32)" \
  -e ADMIN_PASSWORD='VerifyAdmin123!' -e USER_PASSWORD='VerifyUser123!' \
  -e AUTH_COOKIE_SECURE=false \
  -v "$PWD/verify-data:/data" \
  ghcr.io/libredb/libredb-studio:latest
```

`JWT_SECRET` is generated rather than written out: a credential-shaped literal in this file is a
`generic-api-key` hit in `Secret Scan`, which scans all of history, so pasting a fixed one here
costs a `.gitleaksignore` fingerprint that can never be removed. Nothing in this phase needs to know
it. The two passwords are literals because the browser step has to log in with them.

`AUTH_COOKIE_SECURE=false` is required, not optional: over plain HTTP the cookie is dropped and
login fails in a way that looks like bad credentials. Port 3399 rather than 3000 because another
agent's dev server or Playwright run may already hold 3000, and testing someone else's app is the
one failure this phase cannot detect. The default `ADMIN_EMAIL` is `admin@libredb.org`
(`.env.example`), not the password variable's name.

What to assert, in order, stopping at the first failure:

| Check | What passing looks like |
|---|---|
| Container state | `status=running restarts=0 oom=false`. A restart count above 0 is a crash loop that a later `curl` would still answer |
| Startup banner | `LibreDB Studio <version>` in `docker logs`. This is the only place the running code states its own version; the tag can lie, the banner cannot |
| `/health`, `/api/health`, `/api/db/health` | all 200. Three paths since 0.16.1, and a platform with a fixed probe path depends on the first two |
| Login through the browser | lands on `/admin/overview`, and the login page footer shows `v<version>` |
| PostgreSQL connection | Test Connection reports connected; the object tree counts the tables and views you seeded, exactly |
| SQLite connection | same, against a file mounted into `/data`, which also proves the volume path works |
| A query on each | row count, values and column types match what the engine itself returns. Run the same SQL through `psql` and compare, rather than eyeballing the grid |
| **A row-identity edit on each** | see below. This is the check worth the most |
| Container logs | no `[ERROR`, no stack trace, no unhandled rejection |
| Browser console | zero errors |

**The row-identity edit is the probe that earns this phase.** Everything above passes on an app that
renders correctly and writes to the wrong place, which is exactly the defect 0.16.1 shipped to fix
(#969) and the kind of defect a released IDE must never have. Drive it as a user does:

1. Query a table so the grid shows a column you can sort on, and note which id sits at which position.
2. Sort by a column so that the visual order differs from the row order. Confirm it differs: with
   ids 1..4 sorted descending by a text column, position 0 must now hold something other than id 1.
3. Click `EDIT`, change a cell in a row whose position no longer matches its id, and apply
   (`Apply changes`, an icon-only button - find it by accessible name, not by its glyph).
4. Read the table back **from the engine**, not from the grid. The edited row must be the one you
   edited, and every other row must be byte-identical to before.

A grid that repaints correctly while writing elsewhere passes step 3 and fails step 4, which is why
step 4 is not optional and why the comparison is against the engine.

Driving the browser, the three traps that cost the most time:

- Monaco intercepts clicks on its own hidden textarea. Click `.monaco-editor .view-line` and then
  type with the keyboard; clicking the textarea times out against a `view-line` pointer interception.
- A click that opens a dialog often returns a snapshot taken before the dialog mounts. Take a fresh
  snapshot rather than concluding the click did nothing, and see
  `playwright-react-click-and-monaco-typing` for the case where the React handler really did not fire.
- Grepping logs for `error|fatal|stack` matches the startup line `dual-stack verified`. Read the
  matches rather than counting them.

When a release introduces a NEW image variant, smoke every variant, not just the default. The
variants share no base layers and the Channel E2E job proves each one browses, but only a local run
proves the tag a user types resolves and boots:

```bash
for v in alpine alpine-slim; do
  docker run -d --name lv-$v --network libredb-verify -p 0:3000 \
    -e JWT_SECRET="$(openssl rand -base64 32)" \
    -e ADMIN_PASSWORD='VerifyAdmin123!' -e AUTH_COOKIE_SECURE=false \
    ghcr.io/libredb/libredb-studio:<version>-$v
done
# then per variant: the startup banner's version, /health, and `docker image inspect --format '{{.Size}}'`
```

Sizes are a claim the docs make, so they are a claim to check: 0.16.1 measured 651 MB debian,
372 MB alpine, 182 MB alpine-slim.

**Clean up when you are done**, always, including after a failure:

```bash
docker rm -f lv-studio lv-pg lv-alpine lv-alpine-slim; docker network rm libredb-verify
```

A failure here does not unpublish anything - see Recovery below, and remember the release is already
immutable. What it buys is knowing before the users do, and a next-patch decision made on measured
behaviour rather than on a guess.

## Phase 8 - Post-release follow-ups

None of these belong in the bump commit or the chain; each needs the release to exist first.
A release candidate has none of them: winget, Chocolatey and the AUR skip it, the operator opens no catalog submission, the CapRover fork is not dispatched, and there is no Rancher extension release for it.

| Follow-up | Why it waits |
|---|---|
| **winget manifest PR - watch only, do not run `wingetcreate`** | winget has no floating "latest", so every version needs its own manifests in `microsoft/winget-pkgs` - but the `winget` job in `release-artifacts.yml` now submits that PR itself, from `needs: [guard, publish-release, channels]` so it runs strictly after publish (the validation pipeline downloads `InstallerUrl`, which is only public once published). Confirm it: `gh search prs --repo microsoft/winget-pkgs "LibreDB.Studio" --state open`. The job skips cleanly when winget's `update.ci_enabled` is false, when `WINGETCREATE_GITHUB_TOKEN` is missing (classic PAT with `public_repo`; wingetcreate rejects fine-grained PATs), when the package has no listing yet, or when the version is already upstream - so a green job is not by itself proof a PR was opened. Only a genuinely missing PR calls for a manual `wingetcreate` |
| **CapRover catalog PR - a member opens it, after a test** | `caprover-fork.yml`, dispatched by `docker-build-push.yml` once the images passed their channel E2E, stages both templates on `libredb/caprover-one-click-apps` as `libredb-studio-<version>`, and never opens the PR: the catalog's maintainer takes a version bump only as a PR from someone who tested it (caprover/one-click-apps#1334). Install both templates from the branch on a CapRover, then open the PR from the link in that run's summary. With `update.fork.push: manual` the release run only validates: run the workflow by hand on the tag to push. Without `CAPROVER_CATALOG_TOKEN` no run pushes, by hand or not: add the secret first (deploy/caprover/README.md, "Releasing to the official catalog") |
| **PaaS template bumps** (railway, dokploy, cosmos, kubero, fly) | `on_demand` channels, several in upstream repos; batch them rather than blocking a release |
| **OperatorHub / community-operators catalogs - watch the bundle PRs, the owner approves any PR opened by hand** | The `submit-catalogs` job in `operator-release.yml` opens the bundle PR on both catalogs after the tag's controller image is public, and writes the `release-config.yaml` that makes `rh-operator-bundle-bot` open the community-operators-prod catalog PR after the bundle PR merges; a skip is a `::warning::` naming its reason (`operator/README.md`, "Automated submission"). Confirm both: `gh search prs --repo redhat-openshift-ecosystem/community-operators-prod "libredb-studio-operator" --state open`, and the same on `k8s-operatorhub/community-operators`. The `ci.yaml` `catalog_mapping` decides which OpenShift versions list the bundle, not the CSV's `v4.16` annotation, and today it maps v4.15 to v4.22: moving it to a v4.16 floor without the end-of-life v4.15 and v4.17 rows is a PR on the `libredb/community-operators-prod` fork, then `make catalogs` and `make validate-catalogs` for the mapped versions. That PR, a catalog PR the bot did not open, and any other upstream PR opened by hand are outward steps: draft them and open them only once the owner approves |
| **Rancher extension - lockstep PR, released the same day by the owner** | `libredb/libredb-studio-rancher-extension` keeps a byte copy of `tests/fixtures/kubernetes-discovery-golden.json`, and its `Golden Fixture Matches Studio` CI job compares it with the file at the Studio tag named in its own `tests/unit/fixtures/kubernetes-discovery-golden.source.json`, at 1.2.0 since that release. On every release whose fixture differs from the copy, open the extension PR (its Part E): set `tag` there to the new bare Studio tag, copy the file from that tag (`git show <version>:tests/fixtures/kubernetes-discovery-golden.json`), and adapt the extension's id and host code and tests until they agree. The extension's own `RELEASING.md` publishes it; that release and this Studio release are the owner's actions, proposed together and made the same day |
| **OpenShift console plugin - separate release** | The plugin repository cuts its own releases, before the Studio release that pins one (Phase 1). Nothing in the Studio chain publishes it, and a plugin bump with no new pinned digest in the chart and `RELATED_IMAGE_PLUGIN` reaches no user |
| **VS Code extension - separate release** | The extension has its own version line and `vscode-extension-<version>` tag, and `vscode-extension/RELEASING.md` is its runbook: a version step PR, the `upgrade` job of `vscode-extension-insiders.yml` on `main`, then the owner's tag, which publishes to the Marketplace. Nothing in the Studio chain publishes it, and it bundles Studio's server at the commit it is tagged on, so cut it after this release only when the extension should carry the release's changes; once it is on the Marketplace, move `vscode-extension/test/upgrade-from.json` to it |
| **AUR - watch only while `live`, do not push by hand** | The `aur` job in `release-artifacts.yml` renders `packaging/aur/PKGBUILD` for the tag, builds and `namcap`s it in an Arch container and pushes it to `ssh://aur@aur.archlinux.org/libredb-studio-bin.git`, after `publish-release` because makepkg downloads the tarballs from the release URL. Confirm it: `curl -s https://aur.archlinux.org/rpc/v5/info/libredb-studio-bin` shows `"Version":"<version>-1"`. The job skips cleanly while the `aur` channel is `pending`, when `AUR_SSH_PRIVATE_KEY` is missing, and for a prerelease tag, so a green job is not by itself proof it pushed; read its log. A red build or `namcap` step is a packaging bug: fix `packaging/aur/` in a PR, then push that fix as a `pkgrel` bump by hand (`packaging/aur/README.md`, Releases). Going live (the manual first push from the `channels@libredb.org` account, `status: live`, the secret) is a one-time step, not a release step |
| **Chocolatey - watch only** | The `chocolatey` job in `release-artifacts.yml` pushes the package after publish, for a release only and never a candidate, while `update.ci_enabled` is true in `distribution/channels.yaml` (it is since 2026-08-24). Its push step is non-blocking, so read the step's log for a 403 rather than trusting the job's green |

## Recovery - what a failure costs

| Where it failed | Recovery | New version needed? |
|---|---|---|
| Any job BEFORE publish | Draft still exists: `gh release delete <version> --yes`, `git push --delete origin <version>`, `git tag -d <version>`, fix, re-tag | No |
| A downstream job AFTER publish (npm, docker, helm, operator, choco) | Re-dispatch that workflow pinned to the tag ref | No |
| ONE image variant's leg, beside two that pushed their tags | Re-dispatch docker with `-f variant=<debian\|alpine\|alpine-slim>`, which rebuilds that leg alone. Never re-dispatch all three here: the two that succeeded already published `<version>` and `<version>-alpine`, the Docker Hub mirror's immutability rule is semver-scoped and matches both, and buildx exports every tag in one step - so the rejected mirror tag fails the whole job with GHCR already written. A single-variant dispatch also skips the chart dispatch by design | No |
| Snap already pushed to the store, or npm already published | That artifact is immutable at that version | Yes - next patch |

**A published release is never withdrawn.** Every artifact in the chain is immutable at its version -
the GitHub release, the npm version, snap revisions, the chart tarball's index digest. A bad release is
fixed forward with the next patch, the way the ArtifactHub incident was closed; do not delete releases
or unpublish npm versions to "clean up".

Re-dispatch commands, exactly as the chain issues them:

```bash
gh workflow run npm-publish.yml --ref "refs/tags/<version>"                      # NO version input
gh workflow run docker-build-push.yml --ref "refs/tags/<version>" -f version=<version> -f publish_latest=true   # publish_latest=false for a release candidate
# ...or one variant alone, when the other legs already published (see Recovery):
gh workflow run docker-build-push.yml --ref "refs/tags/<version>" -f version=<version> -f publish_latest=true -f variant=alpine
gh workflow run helm-release.yml --ref "refs/tags/<version>"                     # never for a release candidate: it publishes no chart, and the run fails
gh workflow run operator-release.yml --ref "refs/tags/<version>" -f version=<version>
```

`npm-publish` must be dispatched with an **empty** version input: its `npm version <input>` step fails
with "Version not changed" whenever `package.json` already carries the tag version, which is always
true on a tag ref.

## Traps

| Trap | What happens |
|---|---|
| `artifacthub.io/changes` left to `chart:bump` | ArtifactHub shows one generic `Track app release` line as the whole changelog - and on a release flagged `containsSecurityUpdates`, that is the text an operator upgrades or does not upgrade on. Frozen once the chart publishes (#167) |
| `Chart.yaml`'s `description` left as it was | It names the engines and `chart:bump` never touches it, so it goes stale silently - and it is what Rancher's Apps card and ArtifactHub display. Fixing it later needs a chart version of its own (#167); this release is the free moment. Read the count from the external engines of the packages `distribution/bundled/package.json` lists, the served engines minus `libredb` |
| Chart hand-edited AFTER `chart:bump` | `operator/helm-charts/` keeps the pre-edit copy, `chart:check` fails on the mismatch, and `chart:bump` will not re-bump an already-in-sync version to fix it. Edit first, bump last |
| Chart version already released | Republishing rewrites the released chart's gh-pages index digest and OCI content (#167). `chart:check` blocks it; `force_republish` is the only escape hatch, for an asset-uploaded-but-index-failed run, dispatched on the released version's ref and only while `charts/**` is byte-identical to what that version shipped |
| Unquoted `{}:[],&*#?\|-<>=!%@` in a changes entry | ArtifactHub hard-skips that chart version, permanently |
| `packaging/flatpark/` bumped as part of a release | Do not touch it. FlatPark's bot has owned the pin since the 0.9.62 submission merged - it re-runs `resolve-update.sh` after each of our releases and rewrites its own copy, so this directory drifts by design (it still reads 0.9.62) and must stay out of release work. Bumping half of it fails `tests/unit/flatpark-descriptor.test.ts`, which requires the metainfo's newest `<release>` to equal the version the manifest pins as extra-data |
| `gh release create --target <short-sha>` | Rejected ("target_commitish is invalid") - use `--target main` |
| A `release-artifacts` run reporting `failure` | The release may still have published fine; check `Verify assets and publish release` before assuming otherwise |
| Reusing a failed release's version after Snap published | Snap store revisions are immutable per version; bump the patch instead |
| A release candidate (`x.y.z-rc.N`) treated as a release | Only this shape, lower case with N from 1, is a candidate; the tag's guard (`scripts/release-track.mjs`) refuses every other suffix before anything is published. A candidate is a GitHub prerelease, npm `next`, the snap's `candidate` channel and the three version image tags; `latest`, the chart, Homebrew, winget, Chocolatey, the AUR and every catalog stay on the last release. Smoke and verify it by its version, never by `latest` |
| Renaming or removing the `test` script | `npm-publish.yml` validates with `bun run test`, which is `bun tests/run-tests.ts` (one bun process per test file). Losing that script breaks every release and every re-dispatch |
| Recreating a draft after a failed run | The hand-written notes are gone with it. Keep the notes file in the scratchpad and re-apply with `gh release edit <version> --notes-file <f>` |
| Calling the release verified because `distribution:check` is clean | Every row there reads a registry or a catalog. They all go green for an image that boots to a stack trace, because nothing in the chain ever runs the artifact it publishes. Phase 7 is what closes that, and it is the only phase whose failure the users would otherwise find first |
| Smoke-testing `<version>` instead of `latest` | `<version>` can be correct while `latest` still points at the previous release, which is what almost every user pulls. Pull `latest` and assert its digest equals the version's. A stale LOCAL copy does the same damage, so `docker rmi -f` before the pull |
| Reading the grid to confirm an edit landed | A grid that repaints correctly while writing to another row passes every on-screen check. Read the table back from the engine, and compare the rows you did NOT edit as well as the one you did |
| A release that touches `packaging/`, the Dockerfile or the payload scripts | The chain builds channels you cannot see locally. Validate them locally first (tarball/npx/docker build+run, deb/rpm with the CI-pinned nfpm) - that local pass is what separated the clean one-attempt releases from the four-attempt one |

## Red flags - stop and re-read this skill

- About to publish a release before its assets exist
- About to add a `v` prefix to a tag
- About to pass a version input to `npm-publish`
- About to dispatch a chain workflow without `--ref refs/tags/<version>`
- About to merge or push `charts/**` without bumping the chart version
- About to declare the release done because no check is red - count the runs by name instead
- About to close out a release without ever having RUN the published image (Phase 7)
- About to report an edit as correct from the grid rather than from the engine
- About to open an upstream catalog PR or release the Rancher extension without the owner's approval
