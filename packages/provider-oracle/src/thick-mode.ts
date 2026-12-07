/**
 * Thick mode: node-oracledb's client mode that loads Oracle Instant Client, for a server older than Oracle Database
 * 12.1 (NJS-138) and for a 12.1+ server that needs what Thin mode does not implement. Thin mode is the default. Thick
 * mode is the operator's opt-in, ORACLE_CLIENT_LIB_DIR, which the manifest declares under `runtime.env`, read as the
 * legacy provider read it (src/lib/db/providers/sql/oracle/index.ts at 06446c4c0, `OracleProvider`'s constructor).
 *
 * node-oracledb's mode is a process-wide singleton: `initOracleClient()` throws if it is called after a Thin mode
 * connection exists, or again with other arguments. So it runs at most once per process, before the first connection
 * of a session opened with the variable naming a directory, and a session opened with it unset leaves the process in
 * Thin mode. A load that failed leaves Thick mode not entered, so the next open tries again and is refused again with
 * its cause.
 *
 * The driver loads its Thick mode addon from the package's own files: the build copies the addon of each target the
 * manifest's `runtime.native` declares beside the bundle and has the driver load it through the package's loader
 * (build-steps.mjs).
 *
 * Thick mode has no musl build, since Oracle Instant Client has none, so the manifest declares the Linux addons for
 * glibc alone. A musl channel (Studio's -alpine and -alpine-slim images) keeps no addon of this package: it connects in
 * Thin mode and refuses ORACLE_CLIENT_LIB_DIR as the missing addon (NJS-045), where a glibc channel loads Thick mode
 * from an Instant Client the operator installs. Every connection Thin mode reaches is the same on both.
 */
import type { EnvReader } from "@libredb/provider-sdk/calls";
import oracledb from "oracledb";
import { describeOracleClientLoadFailure } from "./driver-errors";
import { DatabaseConfigError } from "./errors";

/** The variable that names the Oracle Instant Client directory Thick mode is loaded from. */
const ORACLE_CLIENT_LIB_DIR = "ORACLE_CLIENT_LIB_DIR";

/** Whether this process entered Thick mode: once true, it stays true for the life of the process. */
let thickClientInitialized = false;

/**
 * Enters Thick mode, once per process, when `env` names an Oracle Instant Client directory in ORACLE_CLIENT_LIB_DIR;
 * does nothing when the variable is unset or empty, or when Thick mode was entered already.
 *
 * @throws {DatabaseConfigError} When `initOracleClient` refuses, carrying the diagnosis of its cause
 *   (`describeOracleClientLoadFailure`): NJS-045, no addon to load in this build; DPI-1047, the client libraries not
 *   loadable from the directory; any other, the generic sentence naming the variable.
 */
export function enterThickModeWhenNamed(env: EnvReader): void {
  const libDir = env.get(ORACLE_CLIENT_LIB_DIR);
  if (!libDir || thickClientInitialized) return;
  try {
    oracledb.initOracleClient({ libDir });
  } catch (error) {
    // node-oracledb throws a raw driver error here, and the two that actually happen mean opposite things: NJS-045 is
    // a missing Thick-mode addon in THIS build (nothing the operator configured), DPI-1047 is the client libraries
    // failing to load from a directory that is very likely correct but not on the loader path. Either is raised as a
    // non-retryable configuration error carrying the diagnosis, not one generic sentence.
    throw new DatabaseConfigError(describeOracleClientLoadFailure(libDir, String(error)));
  }
  thickClientInitialized = true;
}
