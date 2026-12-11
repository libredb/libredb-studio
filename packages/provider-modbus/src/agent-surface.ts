/**
 * What a Modbus session opened under a read-only policy, an agent-mode session, answers outside the read-only execute.
 *
 * The tree is the connection's own register map on every session: it sends nothing, its point names reach the run as
 * object names, and with no map a count answers `unavailable` rather than a zero, since an absent map is not an empty
 * device. The dial the open makes and health's one-point read reach the device, so on an agent-mode session they take
 * their turn on the device's lane like an agent read (`agent-pacing.ts`). The console's plain execute is refused on
 * such a session, and so is the overview panel, whose figures are Studio's own; the other panels are not offered by the
 * manifest at all. The editor's sessions keep every surface.
 */

/**
 * How long the open's dial and health's read on an agent-mode session may wait for their turn on the device and run,
 * in milliseconds. Neither carries a statement budget of its own; this is the request timer's 3000 ms three times over,
 * room for one agent read ahead of it, the gap after it and the reading itself.
 */
export const MODBUS_AGENT_SURFACE_WAIT_MS = 9000;

const AGENT_READS =
  "Agent mode on Modbus reads the device through queryReadOnly, one paced read at a time, and the object tree from the connection's register map, which sends nothing.";

/** Each refusal of an agent-mode session outside its reads, with its reason. No sentence names a value the device holds. */
export const MODBUS_AGENT_WITHHELD = {
  query: `${AGENT_READS} The console is not paced against other agent reads of the device and not counted against a run, so it is refused on an agent-mode handle; agent reads go through queryReadOnly.`,
  /** The overview panel, whose figures are Studio's own and not the device's (1.3's `MODBUS_AGENT_WITHHELD.overview`). */
  overview: `${AGENT_READS} A Modbus device reports no version, uptime, connection limit or size, and the overview's figures would be Studio's own (one connection, the map's point count), so no overview is taken; this is not a reading of none.`,
  /** The dial or the health read could not take its turn on the device in time. */
  waited: `${AGENT_READS} This reading waited for its turn on the device, behind another agent read of it and the gap Studio keeps after one, longer than ${MODBUS_AGENT_SURFACE_WAIT_MS}ms, so it was refused before anything was sent. This is Studio's refusal, not the device's answer.`,
} as const;
