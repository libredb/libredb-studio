# SUSE Partner Certification & Solutions Catalog — Listing Content

Canonical listing content for LibreDB Studio in the SUSE Partner Certification &
Solutions Catalog (PCSC), requested by SUSE as part of the SUSE Ready for Rancher
certification (see rancher/partner-charts#1158 and tracking issue #166). This file is
the single source for the catalog text.
The overlay Rancher renders is cut from it into `app-readme.md` beside this file, which is
what a partner-charts submission copies; the refresh submitted on 2026-09-09 as
rancher/partner-charts#1168 merged on 2026-09-23 (see the delivery note at the end).
`E2E_VALIDATION_TASK.md` covers the validation side.

The listing went live on 2026-08-05 from an earlier revision of this file.
SUSE imports new chart versions from rancher/partner-charts about once a week, and each import creates a new version page with a new `versionID`, so link the partner search rather than one page: https://www.suse.com/pcsc/home#search?productName=&sortOrder.sortOrder=1&partnerName=Sekoya&platforms=1027
The import takes the page title from `appVersion` and the chart version from `version`; the description is pasted by hand.
Edits here do not propagate automatically — SUSE owns the page, so any change has to be mailed to the partner contact.
What gets mailed is `pcsc-listing.html` beside this file, not the sections below: the page template holds at most 1494 characters including the list markup, and `tests/unit/pcsc-listing.test.ts` keeps that file under it.

> **Accuracy gate: engines.** The copy below names a few well-known engines and links the generated provider list, [docs/DATABASE_PROVIDERS.md](https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md).
> It states no number of engines and no complete list, so a new engine changes nothing in this file, `app-readme.md` or `pcsc-listing.html`.
> The engines a release serves are the provider packages it bundles, listed in `distribution/bundled/package.json`.
>
> **Editing data follows the engine.** Browsing and querying reach every engine; inline row editing and table creation are offered only where the engine's provider declares them in its SQL writing `forms` (`inlineRowEdit`, `createTable`), and every other engine reports those controls as unsupported.
> So "manage data across" is never written over all engines.
>
> **Accuracy gate: AI wording.** Natural-language-to-SQL was removed from the product, so no listing may say the assistant writes SQL from a plain-English question.
> What ships is AI query *explanation*, and it is **not** available on every connection: the write-up is derived from the engine's own `EXPLAIN` plan, and `src/components/studio/BottomPanel.tsx` drops the Explain tab unless the provider declares `explainFormat`.
> So the copy says "on every engine that returns one", never "on any connection".
> The read-only agent executes statements only on an engine whose provider grants agent execution, under that engine's read-only boundary (`docs/AGENT.md`, "Reading data and only suggesting queries").
> Do NOT write that the database itself refuses the write: on some engines Studio's request allowlist, the identity's permissions or the connection's user proven at open are the boundary.
> Do NOT write "in a read-only session": not every engine has one.
> "Never writes" is engine-independent and is the sentence to use.
> "Executes nothing it recommends" is an overclaim this product already rejected: an agent that may read data can run the rewrite it recommends, as a read, before it recommends it (`recommendedQuery` in `src/components/agent/turn-queries.ts`).
> A listing may say that with "Only suggests queries" the agent "executes nothing it **drafts**" (`src/components/agent/permission-labels.ts`), and that a query reaches the editor only when the person opens it in a new tab or puts it in the place of their own, and never runs by itself.
>
> **The chart's own `description`.** `charts/libredb-studio/` is a packaged path, so editing its description or README costs a `Chart.yaml` version bump (#167's required check), the README `--version` examples and the `operator/helm-charts` mirror.
> Run `bun run chart:bump` rather than editing `operator/helm-charts/libredb-studio/` by hand, or the sync guard fails the required check.

## Listing facts

| Field | Value |
|-------|-------|
| Product name | LibreDB Studio |
| Vendor (public listing) | LibreDB — as published, the page heads the partner as **Sekoya** with the product as LibreDB Studio |
| Partner of record (legal entity) | Sekoya Grup Bilisim ve Teknoloji Ltd. Sti., Istanbul, Turkiye |
| Category | Data Management & Analysis (assigned by SUSE; we had proposed Database / Developer Tools) |
| License | MIT (open source) |
| Specialization | SUSE One — INNOVATE |
| Certification | SUSE Ready, Platform: SUSE Rancher — granted, live since 2026-08-05 |
| Catalog listing | https://www.suse.com/pcsc/viewVersionPage?versionID=27107 (0.16.2 / chart 0.1.67, imported 2026-09-23; the ID changes with every import) |
| Website | https://libredb.org |
| Source | https://github.com/libredb/libredb-studio |
| Helm repository | https://libredb.org/libredb-studio/ (also OCI: `oci://ghcr.io/libredb/charts/libredb-studio`) |
| Container image | `ghcr.io/libredb/libredb-studio` (GHCR, linux/amd64 + linux/arm64) |
| Rancher support documentation | https://github.com/libredb/libredb-studio/blob/main/docs/RANCHER.md |
| Support | Commercial support by the vendor on the documented Rancher / RKE2 / K3s / Kubernetes versions |

## Short description (one sentence)

LibreDB Studio is an MIT-licensed, AI-assisted open source SQL IDE that connects to PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, ClickHouse and many more database engines directly from the browser.

## Long description

LibreDB Studio brings a full SQL IDE to Rancher-managed Kubernetes clusters: browse schemas and run queries across PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, ClickHouse and many more engines from a single web interface, with no desktop client to install.
Every engine the image bundles is listed at https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md.
Editing data follows the engine rather than the IDE: inline row editing and table creation are offered where the engine's provider declares them, and everywhere else the controls are reported as unsupported rather than offered and then failed.
An optional AI assistant (bring your own key: Gemini, OpenAI, or a local model) writes up a query in plain English from the engine's own EXPLAIN plan, on every engine that returns one.
It also runs a read-only investigation agent that shows the queries it ran and their rows beside its answer, and that never writes, on the engines whose provider grants it, under the read-only boundary documented for each engine.
It stays off unless configured.

The Helm chart installs from the Rancher Apps catalog with default values: first-run admin credentials are generated automatically and printed to the pod log, so a working instance is one click away, while production installs can supply their own secrets, an existing Kubernetes Secret, or strict fail-closed mode.
LibreDB Studio runs entirely on your own infrastructure, supports linux/amd64 and linux/arm64, and is developed and commercially supported by the LibreDB team.
Supported Rancher, RKE2/K3s and Kubernetes versions are documented and validated for every release.

## Key features (bullet form, if the catalog template asks for them)

- PostgreSQL, MySQL, SQL Server, Oracle, MongoDB, Redis, ClickHouse and many more database engines in one browser-based IDE, listed at https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md
- One-click install from the Rancher Apps catalog: deployable with default values, zero configuration required
- Optional AI assistance (Gemini, OpenAI, or a self-hosted model; off by default): plain-English query explanation on the engines that return an EXPLAIN plan, plus a read-only investigation agent that never writes, on the engines whose provider grants it, under the read-only boundary documented for each engine
- Hardened chart defaults: non-root, read-only root filesystem, NetworkPolicy, PDB, HPA, Ingress/TLS
- Self-hosted and air-gap friendly: no external services required to operate the IDE
- Multi-arch images (amd64/arm64), documented supported-version matrix, fully automated and self-verifying release pipeline

## Outstanding corrections to the published page

Re-checked against the live page on 2026-08-18. Nothing has been applied since the page
went live on 2026-08-05, so all of these are still open; batch them into one mail to the
partner contact rather than sending them one at a time.

| Field on the page | Published value | Should be |
|---|---|---|
| Version | LibreDB Studio 0.9.44 | 0.13.5 when this row was written, with the release link pointing at <https://github.com/libredb/libredb-studio/releases/tag/0.13.5>; resolved by the weekly import, which carries 0.16.2 as of 2026-09-23 (the note of that date below) |
| Key features | "Seven database engines" | the engines bullet of `pcsc-listing.html` as it stands, which names a few engines and links the generated provider list instead of a count |
| Short and long description | the pre-0.11.0 revision, which names seven engines and an AI that writes SQL from natural language | `pcsc-listing.html` as it stands. No natural-language-to-SQL claim either way: that feature was removed from the product |
| Hardware Architecture | x86-64 | x86-64 and Arm64 (`ghcr.io/libredb/libredb-studio` is linux/amd64 + linux/arm64) |

Two open questions for the same mail: whether the version field can track the latest
release or whether certification is bound to a specific version, and which exact
certification wording and imagery we may reuse in our own README, docs and website.
Until that is answered, our public copy states only what the listing itself states and
links to it — no badge, no logo.

## Delivery note

The content above was delivered to Troy Topnik (SUSE) and published on 2026-08-05; he
fitted as much of the long description as the page template allows. This file stays the
canonical wording: any future edit happens here first, then goes to SUSE by mail and to
the partner-charts `app-readme.md` overlay.

**2026-08-18.** rancher/partner-charts#1158 was rebased onto the current `main-source`
and regenerated against chart 0.1.36 / appVersion 0.11.0. The original 0.1.3 submission
was dropped rather than carried alongside: it pinned appVersion 0.9.44 and the
pre-Couchbase app-readme, so merging it would have offered a months-old version in the
Rancher catalog. The overlay in that PR now carries the ten-engine wording from this
file. The corrections above have **not** been mailed to SUSE yet.

**2026-09-09.** rancher/partner-charts#1168 was submitted from `libredb/partner-charts`
to refresh the overlay to the sixteen-engine wording, and merged on 2026-09-23; the overlay
reaches the catalog with the next chart version partner-charts CI integrates, as the note below says.
It had stayed on the ten-engine text from 2026-08-18 while the chart's own description moved
to sixteen, because the file Rancher renders lives in that repository and nothing here could
read it.
So the submitted text now lives in `app-readme.md` beside this file and is scoped by `tests/unit/marketplace-copy.test.ts`, the gate the copy above answers to.

Review of that submission found two claims those gates did not cover.
The overlay had stated an engine count, which the rule above forbids by name.
It had also called SQLite the default storage, where `charts/libredb-studio/values.yaml` sets `config.storageProvider` to `local`; a storage default named in the overlay is now read back from the chart by `tests/unit/marketplace-copy.test.ts`.

Chart versions need no submission of their own: partner-charts runs
`partner-charts-ci update` nightly against <https://libredb.org/libredb-studio/> and has
carried our releases since the 0.1.36 listing without a pull request, taking the newest
chart version at each run rather than every version in between.
An overlay edit reaches the catalog with the next version that CI integrates, because the
overlay is copied in only when a new chart version is built.

**2026-09-23.** SUSE imported every release since 0.9.44 up to 0.16.2 / chart 0.1.67, so the Version row in the corrections table is resolved by the weekly import and needs no mail.
The description is still the pre-0.11.0 text: the long description above did not fit the page template, which holds at most 1494 characters including the markup for the bullet list.
`pcsc-listing.html` is the body cut to fit, and it is what goes to SUSE from now on.
It answers to the same accuracy gates as this file, plus the size gate in `tests/unit/pcsc-listing.test.ts`, which counts line breaks as CRLF because we do not know how the form counts them.
The open question to SUSE is whether their import can read the listing from a chart field; if it can, the paste step goes away.
Until the documents pass of #3320, `app-readme.md` and `pcsc-listing.html` named a count of engines, so each new engine held them back until a release that carried it reached the catalog.
They now name a few engines and link the generated provider list, so no engine holds them back.

Vendor naming, as settled: the page heads the partner as **Sekoya** (the legal entity,
Sekoya Grup Bilisim ve Teknoloji Ltd. Sti.) with the product named **LibreDB Studio**.
We had asked for the vendor line to read LibreDB; the split SUSE applied achieves the
same thing — brand on the product, certification on the company — so it is accepted and
not worth re-litigating.
