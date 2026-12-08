# Third-Party Licenses

LibreDB Studio itself is distributed under the MIT License (see [`LICENSE`](../LICENSE)).
One direct production dependency carries terms beyond the MIT notice its package ships:

| Package | License | Used at |
| --- | --- | --- |
| [`elkjs`](https://github.com/kieler/elkjs) | [EPL-2.0](https://www.eclipse.org/legal/epl-2.0/) (offered as `EPL-2.0 OR GPL-3.0-or-later`; this project takes it under EPL-2.0) | `src/components/schema-diagram/elk.worker.ts`, unmodified, for the schema diagram's layered orthogonal layout |

EPL-2.0 is a file-level reciprocal license with a patent-retaliation clause.
elkjs is used unmodified, and the distributed bundle is therefore MIT plus EPL-2.0, not pure MIT.
The Next.js build bundles `lib/elk-api.js`, `lib/elk-worker.min.js` and `lib/elk.bundled.js` into the web client's chunks, and upstream's files carry no license header, so nothing inside the chunks names EPL-2.0.
The EPL-2.0 text and the source location therefore travel at the end of [`THIRD_PARTY_NOTICES.txt`](../THIRD_PARTY_NOTICES.txt), which every Docker image copies into `/app` and the standalone payload carries at its root, so every tarball, package and desktop bundle built from the payload carries it too, with the source pointed at the upstream tag of the installed version and at the Eclipse Layout Kernel it is transpiled from.
`scripts/generate-elkjs-notice.mjs` writes that section from `node_modules/elkjs`, and `tests/unit/elkjs-notice.test.ts` fails when the committed section no longer matches the installed package (#1292).
The published `@libredb/studio` package lists elkjs as a regular dependency and leaves it out of its bundle (`tsup.config.ts`), so npm installs it beside the package with its own `LICENSE.md`.
The decision to keep elkjs rather than replace the schema diagram's layout engine is recorded on #1292.

The Graph tab's canvas library and its layout carry only the MIT notice each package ships, and are recorded here because fcose arrives with two transitive packages that `package.json` does not name:

| Package | Version | License | Reached as |
| --- | --- | --- | --- |
| [`cytoscape`](https://github.com/cytoscape/cytoscape.js) | 3.34.4 | MIT | direct dependency, no runtime dependencies of its own |
| [`cytoscape-fcose`](https://github.com/iVis-at-Bilkent/cytoscape.js-fcose) | 2.2.0 | MIT | direct dependency |
| [`cose-base`](https://github.com/iVis-at-Bilkent/cose-base) | 2.2.0 | MIT | dependency of `cytoscape-fcose` |
| [`layout-base`](https://github.com/iVis-at-Bilkent/layout-base) | 2.0.1 | MIT | dependency of `cose-base` |

Each ships its LICENSE file in the package; all four were read on 2026-10-03.
Only `src/components/results-graph/cytoscape-host.ts` loads them, and only through a dynamic import, so importing that module loads neither package.

## Provider packages

Each provider package carries its own third-party notices.
Its build writes `THIRD_PARTY_NOTICES.txt` at the root of its artifact (the package's `notices.mjs`): every package its bundle took from `node_modules`, each with its licence and notice files, and a build fails on a licence outside the package's allow-list or a package with no licence file.
A package that copies a driver beside its bundle, links a native addon or vendors files from another project states their terms in that file and in its own document.
The bundled providers directory carries each artifact whole, so every channel that ships a package ships its notices with it.
