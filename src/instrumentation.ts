/**
 * Next.js boot hook. register() runs once per server worker, ONLY when this app
 * boots its own Next.js server (never when @libredb/studio is imported as a
 * library). On standalone boot, first install the uncaught-exception
 * exit (docs/DISTRIBUTION.md#uncaught-errors-and-restarts) and the listener for
 * requests whose client left (src/lib/cut-request.ts), then the shutdown
 * handler (docs/DISTRIBUTION.md#stopping-the-server), then take Studio's
 * storage location (src/lib/data-dir.ts) and its providers directory
 * (src/lib/provider-host/providers-dir.ts), then bootstrap missing auth env
 * (#109), run the boot preflights, then install the process's one provider
 * host core (src/lib/provider-host/instance.ts), so a boot a check refuses
 * installs none, then, where the installer or the choice of engines needs it, read the
 * newest version of the provider set from the server store
 * (src/lib/provider-install/newest-set.ts), then, in provider install store mode, install
 * the stored provider set (src/lib/provider-install/boot-install.ts), then admit the provider packages
 * of the providers directories and install the server's engine catalog
 * (src/lib/provider-host/boot.ts), then, where the store was asked, start this replica's report
 * (src/lib/provider-install/replica-report.ts),
 * then, under governance, check the environment against the admitted packages
 * (src/lib/governance/preflight.ts, verifyGovernanceCatalogAtBoot),
 * then run the credential re-seal and check when STORAGE_ENCRYPTION_RESEAL or
 * STORAGE_ENCRYPTION_REQUIRE_V2 asks for them, then start
 * the stored settings (src/lib/settings/stored.ts), whose first read boot never waits for, and
 * start copying the built-in samples (src/lib/seed/samples.ts), the samples
 * the bundled provider packages declare, read from the installed catalog
 * (src/lib/provider-host/declared-samples.ts), which boot never waits for: a
 * sample whose copy fails is logged once and listed unavailable.
 */
import type { NewestSet } from "@/lib/provider-install/stored-set";

export async function register(): Promise<void> {
  // Node.js server runtime only (skip the edge runtime).
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // First, so that an exception thrown by any step below, or later in this process, ends it with a named code
  // instead of leaving it running in an unknown state (docs/DISTRIBUTION.md#uncaught-errors-and-restarts).
  const { installUncaughtExceptionExit } = await import("@/lib/uncaught-exception");
  installUncaughtExceptionExit(process);

  // Beside it, before any request: a client that left is no exception.
  const { guardCutRequests } = await import("@/lib/cut-request");
  guardCutRequests();

  // Second, so that a signal at any later point of the boot or of the life of the process runs the shutdown hooks
  // (docs/DISTRIBUTION.md#stopping-the-server). NEXT_MANUAL_SIG_HANDLE decides who ends the process on SIGTERM and
  // SIGINT: Studio's handler for `true`, Next.js's own when unset or empty; any other value refuses the boot, and so
  // does `true` on a Bun before the drain's minimum (src/lib/shutdown-drain.ts).
  const { exitOwnerAtBoot, installShutdownHandler } = await import("@/lib/shutdown-handler");
  const exitOwner = exitOwnerAtBoot();
  if (exitOwner === undefined) return;
  installShutdownHandler(process, exitOwner);

  // Third, Studio's storage location: STORAGE_SQLITE_PATH resolved against the working directory now, kept for the life
  // of the process and logged once, so the files a connection may never open are the ones this boot writes, whatever
  // the working directory is later (FND-2 slice 3, docs/SECURITY_CONTROLS.md 3.45). Before the auth bootstrap, which writes its
  // credentials file into that directory.
  const { storageLocation } = await import("@/lib/data-dir");
  storageLocation();

  // Fourth, the providers directories: LIBREDB_BUNDLED_PROVIDERS_DIR (Studio's bundled one, set by the launcher) and
  // LIBREDB_PROVIDERS_DIR (the operator's), each resolved against the working directory now, kept for the life of the
  // process and logged once, so the directories and locks no connection may name are fixed before any request.
  // Nothing is read from them yet.
  const { bundledProvidersDirectory, providersDirectory } = await import("@/lib/provider-host/providers-dir");
  bundledProvidersDirectory();
  providersDirectory();

  // Zero-config first run (#109): fill missing auth env from the persisted
  // bootstrap file BEFORE anything reads process.env secrets. Fail-open inside.
  const { bootstrapAuth } = await import("@/lib/auth-bootstrap");
  bootstrapAuth();

  // Auth-config preflight (#227): a set-but-too-short JWT_SECRET makes every
  // login 503 while the health check stays green, so refuse to boot instead of
  // serving a deployment that only looks healthy. Runs AFTER bootstrap so a
  // generated secret is validated too.
  const { verifyAuthEnvAtBoot } = await import("@/lib/config/auth-preflight");
  if (!verifyAuthEnvAtBoot()) return;

  // Private CA preflight: Node only warns when NODE_EXTRA_CA_CERTS names a missing or
  // empty file, so refuse to boot instead; on OpenShift the cluster fills the chart's
  // trusted-CA ConfigMap after start, and the restart picks the bundle up. Its read is the
  // one core keeps for the providers whose TLS does not read Node's store.
  const { verifyExtraCaCertsAtBoot } = await import("@/lib/config/ca-bundle-preflight");
  if (!verifyExtraCaCertsAtBoot()) return;

  // Masking policy preflight (#2573): when MASKING_POLICY_PATH is set, refuse to boot
  // on a missing, unreadable or invalid policy file instead of silently falling back to defaults.
  const { verifyMaskingPolicyAtBoot } = await import("@/lib/config/masking-policy-preflight");
  if (!verifyMaskingPolicyAtBoot()) return;

  // Egress preflight: DB_HTTP_BLOCK_PRIVATE_HOSTS is read once per process, and
  // this is the first read, so the decision is taken and logged at boot, and a
  // value outside the accepted spellings refuses the boot by name instead of
  // failing at the first guarded connection.
  const { verifyEgressDecisionAtBoot } = await import("@/lib/config/egress-preflight");
  if (!verifyEgressDecisionAtBoot()) return;

  // Run confirmation preflight: LIBREDB_RUN_CONFIRMATION decides which runs the
  // run routes refuse without a confirmation, and a value outside its spellings
  // would refuse every such run by name, so it refuses the boot instead.
  const { verifyRunConfirmationAtBoot } = await import("@/lib/config/run-confirmation-preflight");
  if (!verifyRunConfirmationAtBoot()) return;

  // Administrator file access preflight: LIBREDB_ADMIN_FILE_ACCESS decides which files an administrator's statements
  // reach, and a value outside its spellings would refuse every database request by name, so it refuses the boot.
  const { verifyAdminFileAccessAtBoot } = await import("@/lib/config/admin-file-access-preflight");
  if (!verifyAdminFileAccessAtBoot()) return;

  // Stored settings preflight: LIBREDB_STORED_SETTINGS decides whether the settings saved in the server store are used,
  // and a value outside its spellings would leave that open, so it refuses the boot by name.
  const { verifyStoredSettingsSwitchAtBoot } = await import("@/lib/settings/preflight");
  if (!verifyStoredSettingsSwitchAtBoot()) return;

  // Governance preflight (docs/GOVERNANCE.md#boot-checks): with
  // GOVERNANCE_SOURCE set, refuse an environment that contradicts governance
  // mode, such as a password, a seed file or a missing governance URL, before
  // anything acts on it. It checks nothing while governance is off.
  const { verifyGovernanceEnvAtBoot } = await import("@/lib/governance/preflight");
  if (!verifyGovernanceEnvAtBoot()) return;

  // Kubernetes access review preflight (docs/SEED_CONNECTIONS.md): with
  // KUBERNETES_ACCESS_REVIEW on, refuse an environment that contradicts the
  // review, such as a role claim, MCP or a session longer than 900 seconds,
  // before anything acts on it. It checks nothing while the review is off.
  const { verifyAccessReviewEnvAtBoot } = await import("@/lib/kubernetes-access/preflight");
  if (!verifyAccessReviewEnvAtBoot()) return;

  // Earlier storage keys preflight (docs/STORAGE.md, Rows filed under an earlier key):
  // STORAGE_LEGACY_OWNER_PROOF states which claim of an ID token proves whose saved work is
  // whose, so a value that is none of its own, or one set where no sign-in reads it, refuses
  // the boot by name. It checks nothing while the variable is unset.
  const { verifyLegacyOwnerProofAtBoot } = await import("@/lib/storage/legacy-owner-preflight");
  if (!verifyLegacyOwnerProofAtBoot()) return;

  // Provider install preflight (docs/PROVIDER_HOST.md, "Installing from the admin screen"), the last, so governance's
  // own refusals print first: an unknown LIBREDB_PROVIDER_INSTALL refuses the boot by name, and store mode refuses
  // local storage, governance, LIBREDB_PROVIDERS_DIR, an install directory it cannot write and an installer or grants
  // file that is no file. It answers null while the switch is off, and in store mode what it checked.
  const { verifyProviderInstallEnvAtBoot } = await import("@/lib/provider-install/install-preflight");
  const providerInstall = verifyProviderInstallEnvAtBoot();
  if (providerInstall === false) return;

  // The provider host core: this
  // server's composition root installs it once, after the boot checks, so a
  // boot they refuse installs none, and before any request is served, since
  // register() completes before the server is ready. Every route bundle reads
  // this one core; none creates its own.
  const { createHostCore } = await import("@/lib/provider-host/core/host-core");
  const { installHostCore } = await import("@/lib/provider-host/instance");
  installHostCore(createHostCore(), "server");

  // The engines a store created from nothing begins with (src/lib/provider-install/first-choice.ts), made ready before
  // anything below opens the store. A providers lock that cannot be read stops the start here, so that no store is
  // created without that list.
  const { prepareFirstChoiceAtBoot } = await import("@/lib/provider-install/first-choice");
  if (!prepareFirstChoiceAtBoot()) return;

  // Boot admission: read the providers lock, admit each package it verified,
  // run the catalog's set rules, register the packages they keep and install the server's engine catalog, once per
  // process, before governance, the banner and the samples, so no request is served before it. A lock that cannot be
  // read stops the boot with exit 1, and so does a boot with neither providers directory set, which would serve no
  // engine: its banner names LIBREDB_BUNDLED_PROVIDERS_DIR. A refused package leaves Studio running without its
  // engines. The set rules read the module languages' MCP statement tools, which only the agent holds, so this
  // composition root hands them (the set rule `mcp-tool`).
  // Store mode's boot install (src/lib/provider-install/boot-install.ts), right before admission, which reads the set
  // it adopts as the operator providers directory: the stored set installed afresh by the installer as a child into
  // this replica's own directory, never one an earlier boot left. A failed install is the explicit install-failed
  // state, logged at error, and the replica serves the bundled packages alone; it never stops the boot.
  // First the newest version of the provider set (src/lib/provider-install/newest-set.ts), read once for the installer
  // and for the choice of the engines in use, null where neither needs it. It waits for the store 35 seconds in all.
  // After it only the re-seal below, where it is asked for, waits for that store: admission asks it nothing, and the
  // report runs behind the start.
  const { newestSetAtBoot } = await import("@/lib/provider-install/newest-set");
  let newest: NewestSet | null;
  if (providerInstall === null) {
    newest = await newestSetAtBoot(false);
  } else {
    newest = await newestSetAtBoot(true);
    const { installStoredProviderSetAtBoot } = await import("@/lib/provider-install/boot-install");
    await installStoredProviderSetAtBoot(providerInstall, newest);
  }

  const { admitProvidersAtBoot } = await import("@/lib/provider-host/boot");
  const { MODULE_MCP_TOOLS } = await import("@/lib/agent/languages/mcp");
  if (!(await admitProvidersAtBoot(MODULE_MCP_TOOLS, newest))) return;

  // The replica report (src/lib/provider-install/replica-report.ts), where the start asked the store, and after
  // admission, which decides the engines in use and may refuse an adopted set: this replica's row in the server store,
  // written behind the start and rewritten every 60 s until shutdown.
  if (newest !== null) {
    const { startProviderReplicaReports } = await import("@/lib/provider-install/replica-report");
    startProviderReplicaReports();
  }

  // Governance catalog check (docs/GOVERNANCE.md#boot-checks): with GOVERNANCE_SOURCE set, refuse an allowed engine the
  // installed catalog does not know, and a served package's metadata endpoint opt-in set to true, which would hand a
  // governed row's session the server's own identity. Right after admission, the first point the catalog can be read,
  // and before the re-seal and governance, so a boot it refuses never touches the store. It checks nothing while
  // governance is off.
  const { verifyGovernanceCatalogAtBoot } = await import("@/lib/governance/preflight");
  if (!verifyGovernanceCatalogAtBoot()) return;

  // Credential re-seal (docs/STORAGE.md, "Re-sealing the store"): with
  // STORAGE_ENCRYPTION_REQUIRE_V2 set, check that the store records version 1
  // as retired, before any re-seal step, and run no re-seal; without it, with
  // STORAGE_ENCRYPTION_RESEAL set, back the server store up, re-seal every
  // stored credential and retire version 1 before the server serves. A value
  // of either variable it cannot read, local mode, a re-seal that does not
  // complete, or a check that does not pass refuses the boot. It does nothing while both are unset. It runs after
  // bootstrapAuth (the storage key may come from the JWT_SECRET that fills in)
  // and after the preflights, so a boot they refuse never touches the store, and after boot admission, which reads no
  // stored data, so each stored connection is classified by the record of its engine, a provider package's included
  // (src/lib/storage/reseal.ts).
  const { resealStoreAtBoot } = await import("@/lib/storage/reseal-at-boot");
  if (!(await resealStoreAtBoot())) return;

  // Stored settings (docs/STORAGE.md, "The settings tables"): install the service that holds what an administrator saved
  // and begin its first read, after the re-seal, which may rewrite the store. Not awaited, so a store on another server
  // that hangs delays the boot no further here. A locked store file does: its driver waits up to 5 seconds for the
  // lock, and the process stands still meanwhile. The first request that needs a setting joins the read. Where settings
  // are read-only, governance, local storage and the switch off, none is installed, and the environment is all there is.
  const { settingsReadOnly } = await import("@/lib/settings/screen-guard");
  let settingsRead: Promise<void> | null = null;
  if (settingsReadOnly() === null) {
    const { startStoredSettings } = await import("@/lib/settings/stored");
    settingsRead = startStoredSettings();
  }

  // Governance snapshot (docs/GOVERNANCE.md#operating-notes): load the
  // governance source in the background and keep it current. Not awaited, so
  // the server serves at once and data routes answer 503 until the first load
  // succeeds; a database outage never stops it. Imported only under governance,
  // so a Studio without GOVERNANCE_SOURCE never loads the governance pool.
  const { governanceEnabled } = await import("@/lib/governance/config");
  if (governanceEnabled()) {
    const { startGovernance } = await import("@/lib/governance/start");
    startGovernance();
  }

  // Boot banner: version, URL, and the invitation to star the repo. Printed
  // after the preflight above so a server that refuses to boot never prints a
  // welcome. Never throws.
  const { printStartupBanner } = await import("@/lib/startup-banner");
  printStartupBanner();

  // Agent resume sweep (#329 B9): pick up runs a dead process left `running`.
  // The sweep itself checks whether the agent runtime is enabled, so wiring it
  // here costs nothing when AI is off. Never throws, and never blocks boot.
  // Its first pass runs at once, so over stored settings it starts when their first read has ended, or after the 2
  // seconds that read is waited for: a connection that hangs for minutes must not hold up a run a dead process left.
  const { startAgentResumeSweep } = await import("@/lib/agent/resume-sweep");
  if (settingsRead === null) startAgentResumeSweep();
  else void settingsRead.then(() => startAgentResumeSweep());

  // Deployment-wide masking policy (#2573): in server storage mode, adopt a single legacy
  // admin masking_config row or seed from MASKING_POLICY_PATH on first boot. Runs after
  // stored settings' first read when enabled, never blocking boot.
  const { startMaskingPolicyInit } = await import("@/lib/masking-policy-service");
  if (settingsRead === null) void startMaskingPolicyInit();
  else void settingsRead.then(() => startMaskingPolicyInit());

  // Built-in samples: which samples are enabled and admitted is decided here,
  // once, for the life of the process, and every enabled sample is marked
  // seeding before this returns, so GET /api/connections/managed lists it in
  // pendingSeeds and the client polls until it appears. The copies are not
  // awaited: a failed copy is logged once and listed unavailable. Their promise
  // rejects only for a defect, an error a copy throws that is not a
  // SampleCopyError; that sample is listed unavailable as copy-defect, and the
  // rejection, which nothing here catches, is the process's unhandled
  // rejection: Next.js logs it and goes on serving, and under
  // --unhandled-rejections=strict the uncaught-exception exit stops the server
  // with code 70.
  // The samples the bundled provider packages declare are read from the catalog admission installed above and handed
  // to the sample service as data, with the engines of the refused packages, so the service itself loads no engine
  // code (tests/unit/seed/no-engine-imports.test.ts).
  const { bundledPackageSamples } = await import("@/lib/provider-host/declared-samples");
  const { startSampleSeeding } = await import("@/lib/seed/samples");
  void startSampleSeeding(bundledPackageSamples());
}
