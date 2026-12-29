# Releasing the VS Code extension

The extension is published to the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=libredb.libredb-studio) as `libredb.libredb-studio`, under the publisher `libredb`.
Its version line is its own and nothing in the product release publishes it.
How it works is [ARCHITECTURE.md](ARCHITECTURE.md).

## The version line

The version is the `version` of [`package.json`](package.json), independent of the product's version.
The Marketplace takes `major.minor.patch` only, with a pre-release as a flag, so an odd minor is a pre-release and an even minor a release.
A plain `code --install-extension libredb.libredb-studio` refuses a listing that has pre-releases only.
`test/unit/manifest.test.ts` holds the version to its current line, so a version that leaves it changes that test in the same pull request, and `test/unit/readme.test.ts` holds the README to calling itself a pre-release exactly on an odd minor and to a "What is new in <major>.<minor>" heading for the version.
A version number can be uploaded once, so a fix to a published version is the next patch.

## Cutting a version

1. Open a pull request to `main` that runs `npm version <version> --no-git-tag-version` here, which writes `package.json` and `package-lock.json` together.
   Its body is the release notes: no `CHANGELOG.md` ships, and `scripts/check-vsix.mjs` refuses a packed one.
   The listing's text and images come from the packed `README.md`.
2. Once it has merged, dispatch `vscode-extension-insiders.yml` on `main` and read its `upgrade` job, which installs the new version over the published one [`test/upgrade-from.json`](test/upgrade-from.json) names and reads every stored item back.
3. When that job passes, the owner tags the merge commit `vscode-extension-<version>` and pushes the tag, which publishes.
4. Once the version is on the Marketplace, a pull request moves `test/upgrade-from.json` to it: its `version` and the SHA-256 of the Marketplace's package.
   Until then the upgrade job's last step (`node scripts/upgrade-check.mjs --published`) fails.

## The release workflow

[`vscode-extension-release.yml`](../.github/workflows/vscode-extension-release.yml) runs on a pushed `vscode-extension-*` tag:

- `verify` runs `scripts/release-tag.mjs`, which refuses a tag that is not `vscode-extension-` plus the manifest's version, or whose commit is not on `main`.
- `gates` calls [`vscode-extension.yml`](../.github/workflows/vscode-extension.yml), the workflow every push to `main` runs, which uploads the tested VSIX as the `vscode-extension-vsix` artifact.
- `publish` uploads that same VSIX with `npm run publish:marketplace` ([`scripts/publish.mjs`](scripts/publish.mjs)): `vsce publish --oidc --packagePath <file>`, plus `--pre-release` on an odd minor.
  Nothing is rebuilt.

`publish` runs in the `vscode-marketplace` environment, which only `vscode-extension-*` tags can deploy to and which has no required reviewers.
Its only credential is the job's GitHub OIDC token, which vsce (4.1.0 or later) trades for a short-lived Marketplace token; no Marketplace token is stored.
`tests/unit/vscode-extension-workflow.test.ts` holds the workflow to that shape.

No GitHub Release is created: `npm-publish.yml`, `docker-build-push.yml` and `aws-ami-build.yml` run on every published release and would start a product publish for it.

Two settings live outside the repository, and a rename of either side breaks the token exchange:

- the `vscode-marketplace` environment under the repository's Settings > Environments, limited to `vscode-extension-*` tags;
- the trusted publishing policy on the `libredb` publisher's management page, naming the owner `libredb`, the repository `libredb-studio`, the workflow `vscode-extension-release.yml` and the environment `vscode-marketplace`.
  The Marketplace binds the owner and repository by their numeric ids, so a repository recreated under the same name does not match.

The publisher is owned by named members' Microsoft accounts, added on the publisher's Members page.

## Publishing by hand

When the publish job cannot run, the owner uploads the VSIX the gates tested:

1. Download the `vscode-extension-vsix` artifact of the tag's run, and check that its manifest names `Publisher="libredb"`, the version and, on an odd minor, `PreRelease`.
2. Install it into a fresh profile (`code --user-data-dir <dir> --extensions-dir <dir> --install-extension <file>`) and run a query on a few engines.
3. Upload it as a new version at https://marketplace.visualstudio.com/manage/publishers/libredb.
4. Once verified, check that `code --install-extension libredb.libredb-studio` installs it in another fresh profile, with `--pre-release` on an odd minor.

## Its channel row

The extension is the `vscode-marketplace` row of [`distribution/channels.yaml`](../distribution/channels.yaml).
`scripts/distribution-check.mjs` compares a pinned row with the root `package.json` version, which is not the extension's, so the row has `strategy: none` and the listed version is checked by hand.
