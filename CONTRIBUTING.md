# Contributing to LibreDB Studio

Thank you for helping.
Everyone taking part is held to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Who we take issues and pull requests from

Every issue and pull request is read by a volunteer, so we take them from people who use LibreDB Studio: a bug you hit, a feature you need, a fix for a problem you ran into.
We close without review the ones opened by a bot or an autonomous agent, the ones found by scanning the source for edge cases rather than by using the product, and batches opened minutes apart from one template.
An account that keeps doing this after being told is blocked from the libredb organization.
A pull request that only reformats, renames, fixes a typo without an issue or bumps a version is closed as well.
Using an AI tool to help write a report or a patch is fine, as long as you used the product, reproduced the problem yourself and stand behind what you submit.

## Language

Open an issue or a pull request in Chinese (中文) or Japanese (日本語) if that is easier for you; maintainers usually reply in English, so say so if that does not work for you.
Everything that lands in the tree is English: code, comments, commit messages, documentation and the pull request title.
The translated READMEs under [docs/i18n/](docs/i18n/) are the exception, and `bun run readme:check` holds their install commands word for word to [README.md](README.md).

## Where a change goes

- A provider package, its driver, its connection fields or the provider SDK: [libredb/libredb-studio-plugins](https://github.com/libredb/libredb-studio-plugins), where their code and tests live.
  A release there reaches Studio as a pin bump ([docs/TOOLCHAIN.md, "The provider SDK and the bundled set"](docs/TOOLCHAIN.md#the-provider-sdk-and-the-bundled-set)).
- A security vulnerability: never a public issue; report it as [SECURITY.md](SECURITY.md) says.
- Anything else about Studio: an issue or a pull request here.

## Pull requests

Issues vetted for outside pickup carry the [`good first issue`](https://github.com/libredb/libredb-studio/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or [`help wanted`](https://github.com/libredb/libredb-studio/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) label, and each says what is wrong, where to look and how to check that it is done.
Comment on the issue to claim it before you start; a claim with no activity for two weeks lapses.
A claim is a courtesy, not a lock: work already in flight when it was posted is not queue-jumping, a pull request already delivered is reviewed on its merits, and whoever does not land the change is offered the nearest open issue, with a review of the other pull request credited like code.
Maintainers paste the footer of a curated issue from [`.github/curated-issue-footer.md`](.github/curated-issue-footer.md) rather than retyping it.

1. **Start from an issue.**
   Open one or comment on an existing one before you write code, and reference it from the pull request (`Closes #123`).
2. **Fork the repository** and branch from `main`.
3. **Write the failing test first, then the change.**
   Every change to executable lines lands with its tests in the same pull request: the required `Unit & Integration Tests` check fails on any line of `src/` that does not run, unless `scripts/coverage-accepted-lines.json` names it ([docs/TOOLCHAIN.md, "Coverage measurement"](docs/TOOLCHAIN.md#coverage-measurement)).
   Run the tests with `bun run test`, or one file with `bun tests/run-tests.ts tests/unit/x.test.ts`, never with bare `bun test` over a directory ([docs/TOOLCHAIN.md, "Tests"](docs/TOOLCHAIN.md#tests)).
4. **Run the local gate** that [AGENTS.md, "Before you finish"](AGENTS.md#before-you-finish) gives, as far as your environment supports it.

   **CI is the merge gate.**
   If you cannot run a command locally, list that command and the reason under a `Testing` heading in your PR body; submit the PR, and a maintainer will approve the fork's workflow run so CI can verify it.
   You do not need to withdraw correct work because a local tool is unavailable.

5. **Rebase on `main` before review**, then run the gate again:

   ```bash
   git remote add upstream https://github.com/libredb/libredb-studio.git   # once
   git fetch upstream && git rebase upstream/main
   git push --force-with-lease                                              # never plain --force
   ```

   Required checks are not strict, so a green run can be against an older `main`.
   The secret scan reads every commit your branch adds, so a credential removed in a later commit is still found until you rewrite the commit that added it on your unmerged branch.
   Once a maintainer has started reviewing, add commits instead of rebasing unless they ask, so the review keeps its line anchors.
6. **Update the documentation** the change makes untrue, in the same pull request.

## Setup

### Prerequisites

| Tool | Version | Needed for |
| --- | --- | --- |
| [Bun](https://bun.sh/) | 1.4.5, the `packageManager` pin | Installing, the dev server, the build and the test runner |
| [Node.js](https://nodejs.org/) | 24 or later, the `engines` floor | The `scripts/*.mjs` checks |
| Git | any | Cloning; on Windows it also provides the shell, `tar` and `unzip` the packaging tests use |
| [Helm](https://helm.sh/) | 4.1.3, the version CI runs | Only the chart tests: without it `bun run test` lists them as not run, and CI runs them |
| A POSIX shell, `tar`, `zip`, `unzip` and `7z` | any | The packaging tests: a missing tool turns the tests that need it into skips that name it |

[docs/TOOLCHAIN.md, "Tests"](docs/TOOLCHAIN.md#tests) says how the chart tests are selected and what each platform lacks.

```bash
git clone https://github.com/YOUR_USERNAME/libredb-studio.git && cd libredb-studio
bun install && bun run bundled:install
(cd vscode-extension && npm ci --ignore-scripts)   # bun run knip reads it
bun dev                                            # http://localhost:3000
```

No `.env.local` is needed: the first run generates the admin credentials and the JWT secret and prints the password once in the dev-server output.
[.env.example](.env.example) documents every variable.
`docker compose -f docker/postgres.yml up -d` starts a PostgreSQL database with sample data, and [database-compose.yml](database-compose.yml) runs the databases the repository tests against; each file names its ports and credentials.

GitHub Codespaces, or **Dev Containers: Reopen in Container** in VS Code, builds [`.devcontainer/`](.devcontainer/devcontainer.json) with Node.js 24, Bun 1.4.5, Helm 4.1.3 and 7-Zip, and on first creation installs the locked dependencies, the VS Code extension's packages and the chart's PostgreSQL dependency.
Run `bun run bundled:install` in it before the tests; the container forwards port 3000.

## Rules only a contributor hits

### Path variables

A variable you add to `.env.example` whose name ends in `_PATH`, `_DIR` or `_FILE` is classified in one of three lists in [`bin/lib/launcher-utils.mjs`](bin/lib/launcher-utils.mjs), or [`tests/unit/launcher-utils.test.ts`](tests/unit/launcher-utils.test.ts) fails:

- `PATH_VARIABLES`: the value is a filesystem path, and the `npx @libredb/studio` launcher resolves a relative value against the directory it was started from.
- `URL_PATH_VARIABLES`: the value is not a file or directory (a URL prefix or a mount name); the entry gives a one-line reason, and the launcher leaves the value alone.
- `OTHER_PROGRAM_PATH_VARIABLES`: the server never reads the variable; another program in the image does, and the entry names it.

A variable only a provider package reads needs no entry, because its manifest declares it as a path, and neither does a sample's `<ENGINE>_EMBEDDED_SAMPLE_PATH`, which the launcher classifies by its name.

### Secret scan

The required `Secret Scan` check runs gitleaks over the commits your branch adds; this runs it locally, from a clone or a worktree:

```bash
GIT_COMMON_DIR="$(git rev-parse --path-format=absolute --git-common-dir)"
docker run --rm \
  -v "${PWD}:${PWD}:ro" -v "${GIT_COMMON_DIR}:${GIT_COMMON_DIR}:ro" -w "${PWD}" \
  ghcr.io/gitleaks/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f \
  git --no-banner --redact --config "${PWD}/.gitleaks.toml" \
      --log-opts="--diff-merges=first-parent origin/main..HEAD"
```

`0 commits scanned.` is not a pass: a mount is missing or `origin/main..HEAD` is empty.
A real credential is rotated first, since every clone already holds it.
A fixture or placeholder finding goes into `.gitleaksignore` as its own `Fingerprint` (`commit:file:rule:startline`, which adding `--verbose` to the command prints with each finding) with a comment saying why, which suppresses exactly that finding and no later one.

## Helm Chart Changes

A change to a packaged file under `charts/libredb-studio/` takes these steps, and `bun run chart:check`, part of the gate, fails until the first two are done:

1. When the current `version:` in `charts/libredb-studio/Chart.yaml` already has a `libredb-studio-<version>` tag, raise it by hand.
   A released chart version is never published again, and `chart:bump` raises `version:` only when `appVersion` changes.
2. Run `bun run chart:bump`.
   It keeps `appVersion` equal to the `package.json` version, sets the `--version` examples in `charts/libredb-studio/README.md` to the chart version and regenerates `operator/helm-charts/libredb-studio/`, the copy the operator embeds; never edit that copy by hand.
3. Lint the chart with `helm dependency build charts/libredb-studio && helm lint charts/libredb-studio --strict`, after `helm repo add bitnami https://charts.bitnami.com/bitnami` once.

A `package.json` version bump also commits the output of `bun run chart:bump` and `make -C operator bundle`.

## The contributor ladder

[CONTRIBUTORS.md](CONTRIBUTORS.md) records who landed what, with a link to the change.
The rungs are judgements made by the maintainers and written down where you can disagree with them; nothing is counted, and nobody falls off a rung.

- **Contributor**: you landed a change, and you are listed with a link to it.
- **Trusted contributor**: someone we would hand an issue to without a conversation first.
  You may assign yourself any open labeled issue, and your review on another pull request counts as a review.
  We put you here and write the reason beside your name.
- **Area owner**: you own one area, a provider package in libredb/libredb-studio-plugins or a subsystem such as the Helm chart or the SQL editor, and a change to it is reviewed with you.
  Offered to people who already answer questions about that area.
- **Maintainer**: carries the releases, the review and the decisions nobody else can make.
  Not a rung climbed from the others, so it is listed apart.

Bots and coding agents are not listed.
Maintainers add the contributor to CONTRIBUTORS.md as part of merging an external pull request; `tests/unit/contributors-doc.test.ts` checks the page's shape and its rungs against this list, but not that it is complete.

## Further reading

- [docs/TOOLCHAIN.md](docs/TOOLCHAIN.md): each tool, the test runner, coverage and packaging.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the map of the code.
- [AGENTS.md](AGENTS.md): the rules a coding agent works under, and the local gate.
- [CONTRIBUTORS.md](CONTRIBUTORS.md): everyone who has landed a change.
