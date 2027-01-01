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
- `publish-open-vsx` sends the same file to Open VSX with `npm run publish:open-vsx` ([`scripts/publish-open-vsx.mjs`](scripts/publish-open-vsx.mjs)): `ovsx publish --packagePath <file> --trusted-publishing`, plus `--pre-release` on the same minors, so a version is a pre-release in both registries or in neither.
  It needs `publish`, so the Marketplace upload is finished before Open VSX is tried.

`publish` runs in the `vscode-marketplace` environment, which only `vscode-extension-*` tags can deploy to and which has no required reviewers.
Its only credential is the job's GitHub OIDC token, which vsce (4.1.0 or later) trades for a short-lived Marketplace token; no Marketplace token is stored.
`publish-open-vsx` runs the same way in the `open-vsx` environment, and ovsx trades the same OIDC token for a short-lived Open VSX token; no Open VSX token is stored either.
`tests/unit/vscode-extension-workflow.test.ts` holds the workflow to that shape.

No GitHub Release is created: `npm-publish.yml`, `docker-build-push.yml` and `aws-ami-build.yml` run on every published release and would start a product publish for it.

`publish-open-vsx` carries `continue-on-error: true` while the namespace ownership request is open ([#4103](https://github.com/libredb/libredb-studio/issues/4103)).
Until the Eclipse Foundation grants it, the upload fails, and that must not colour a release that already reached the Marketplace.
Drop the line once the first upload there succeeds.

Four settings live outside the repository, and a rename of any side breaks a token exchange:

- the `vscode-marketplace` environment under the repository's Settings > Environments, limited to `vscode-extension-*` tags;
- the trusted publishing policy on the `libredb` publisher's management page, naming the owner `libredb`, the repository `libredb-studio`, the workflow `vscode-extension-release.yml` and the environment `vscode-marketplace`.
  The Marketplace binds the owner and repository by their numeric ids, so a repository recreated under the same name does not match;
- the `open-vsx` environment, limited the same way;
- the trusted publisher registered at <https://open-vsx.org/user-settings/trusted-publishers>, naming the same workflow and the `open-vsx` environment.

The publisher is owned by named members' Microsoft accounts, added on the publisher's Members page.

## Publishing by hand

When the publish job cannot run, the owner uploads the VSIX the gates tested:

1. Download the `vscode-extension-vsix` artifact of the tag's run, and check that its manifest names `Publisher="libredb"`, the version and, on an odd minor, `PreRelease`.
2. Install it into a fresh profile (`code --user-data-dir <dir> --extensions-dir <dir> --install-extension <file>`) and run a query on a few engines.
3. Upload it as a new version at https://marketplace.visualstudio.com/manage/publishers/libredb.
4. Once verified, check that `code --install-extension libredb.libredb-studio` installs it in another fresh profile, with `--pre-release` on an odd minor.

## Open VSX

VSCodium, Cursor, Windsurf and other editors read [Open VSX](https://open-vsx.org) rather than the Marketplace, so an extension that is only on the Marketplace cannot be installed from their extension view.

The namespace is opened once, by hand, before the job above can upload anything ([#4103](https://github.com/libredb/libredb-studio/issues/4103)):

1. Create an Eclipse account that names the same GitHub username, sign in to open-vsx.org and sign the Publisher Agreement.
2. Create the `libredb` namespace and publish the current VSIX to it by hand, with the VSIX the gates tested.
3. Open the namespace ownership issue in [EclipseFdn/open-vsx.org](https://github.com/EclipseFdn/open-vsx.org/issues).
   An extension whose identifier matches a Marketplace one stays under review until the publisher has owner rights, and the GitHub account that asks needs at least a year of history.
4. Register the workflow at <https://open-vsx.org/user-settings/trusted-publishers>, so the job needs no stored token.

## Its channel rows

The extension is the `vscode-marketplace` and `open-vsx` rows of [`distribution/channels.yaml`](../distribution/channels.yaml).
`scripts/distribution-check.mjs` compares a pinned row with the root `package.json` version, which is not the extension's, so the row has `strategy: none` and the listed version is checked by hand.
