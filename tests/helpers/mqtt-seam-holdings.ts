/**
 * Which files the Sparkplug B seam guard holds, in one place.
 *
 * Sparkplug B reaches a broker through a session of its own, and its guard proves that session writes only the packets
 * its encoder produces, an encoder with no function that writes a PUBLISH (SP-S1).
 * The shape is `tests/helpers/grpc-seam-holdings.ts`: a guard reads its own row from here, so "the files one guard
 * holds" and "the files another guard skips" are the same list by construction, and a new provider adds its row here
 * and edits no other provider's guard.
 *
 * A provider whose outbound guard sweeps its own directory in its own suite, and reads nothing from this record, has
 * no row here: its guard moves with it, and this record names no file of it.
 *
 * One thing worth keeping from such a guard rather than reinventing: it strips comments before counting `.write(`, so
 * a doc comment naming the rule is not mistaken for a call site. Three separate scans in this project have produced
 * wrong numbers by counting prose as code, so the stripping is a load-bearing detail, not a nicety.
 */

/** One seam guard's share of the repository. */
export interface MqttSeamHolding {
  /** Files this row's own guard holds, which a default guard skips, exactly as the gRPC rows do. */
  readonly held: readonly RegExp[];
  /**
   * The directories whose top-level `.ts` files the outbound sweep reads for `.write(`.
   *
   * A list rather than a single path, so a row whose guarded write lives in one directory and its provider's own
   * modules in another sweeps both. Relative to the repository root.
   */
  readonly sweptDirectories: readonly string[];
  /** How many `.write(` call sites the swept directories may hold in total, comments stripped. */
  readonly allowedWriteSites: number;
  /**
   * Each permitted write site as `<path>`, so the count above cannot be satisfied by a write
   * somewhere else. The sweep checks the count AND that every site sits in one of these files.
   */
  readonly guardedWriteSites: readonly string[];
  /** The source files of this row that import a shared transport, held exactly. */
  readonly transportImporters: readonly string[];
  /** The provider directory this row's own checks read. */
  readonly providerDirectory?: string;
}

/**
 * The rows. A row's `sweptDirectories` names only directories that EXIST. The first draft of this record had
 * `sparkplug` naming its directory before the family was created, and the test below caught it: a sweep over a
 * directory that is not there throws rather than guarding anything.
 */
export const MQTT_SEAM_HOLDINGS: Readonly<Record<string, MqttSeamHolding>> = Object.freeze({
  /**
   * The Sparkplug row. It once declared no write site at all, while the provider was to reach a broker only through a
   * shared transport, so a `.write(` anywhere under its directory was the thing the guard existed to catch (SP-S1).
   */
  sparkplug: {
    held: [
      /^src\/lib\/db\/providers\/industrial\/sparkplug\//,
      /^tests\/unit\/db\/sparkplug\//,
      /^tests\/helpers\/sparkplug-/,
      /^tests\/live\/sparkplug-/,
    ],
    // Filled in once the family directory existed. The invariant its test holds runs both ways: a
    // row may not name a directory that is not there, AND a directory that appears may not stay
    // unswept. This row sat empty while the family was pending and the test required it to; the
    // directory arrived with the OPC UA merge and the same test then required this line.
    sweptDirectories: ["src/lib/db/providers/industrial/sparkplug"],
    /*
     * FIVE WRITES, AND THE GUARANTEE CHANGED SHAPE RATHER THAN WEAKENING.
     *
     * This row said zero for as long as the provider was going to reach a broker through a shared
     * transport. A coordination decision then had it write its own session, after this session
     * measured that the shipped read returns one row per topic while a Sparkplug read needs the
     * order of successive messages on one topic. So writes live here now, and the record says so
     * rather than being quietly satisfied: its own test turned red the moment `session.ts` landed,
     * which is the invariant working.
     *
     * The five are the whole of what a bounded read sends: connect, subscribe, ping, unsubscribe,
     * disconnect. What makes this at least as strong as zero is not the count but what the bytes
     * are: every one of the five is handed a value produced by `encoder.ts`, which has no function
     * that writes a PUBLISH. A sixth write, or a write passed bytes from anywhere else, fails the
     * guard. So the claim moved from "this directory cannot write" to "this directory can only
     * write what a module that cannot produce a publish produced", which is the claim the product
     * actually needs.
     */
    allowedWriteSites: 5,
    guardedWriteSites: ["src/lib/db/providers/industrial/sparkplug/session.ts"],
    transportImporters: [],
    providerDirectory: "src/lib/db/providers/industrial/sparkplug",
  },
});

/** Whether a repository path is held by a guard other than the default: any row's `held` matches. */
export function heldByAnotherMqttGuard(path: string): boolean {
  return Object.values(MQTT_SEAM_HOLDINGS).some((holding) => holding.held.some((pattern) => pattern.test(path)));
}

/** Every directory the outbound sweep must read, across all rows, with no duplicates. */
export function allSweptDirectories(): readonly string[] {
  const seen = new Set<string>();
  for (const holding of Object.values(MQTT_SEAM_HOLDINGS)) {
    for (const dir of holding.sweptDirectories) seen.add(dir);
  }
  return Object.freeze([...seen].sort());
}

/** Every `.write(` site the repository permits behind the seam, across all rows. */
export function allGuardedWriteSites(): readonly string[] {
  const seen = new Set<string>();
  for (const holding of Object.values(MQTT_SEAM_HOLDINGS)) {
    for (const site of holding.guardedWriteSites) seen.add(site);
  }
  return Object.freeze([...seen].sort());
}
