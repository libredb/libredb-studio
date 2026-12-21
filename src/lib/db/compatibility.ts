/**
 * Wire compatibility (issue #424, Phase 0) and the read roots refusal.
 *
 * Some engines speak the wire protocol of an engine Studio serves, so they work through that engine's provider package
 * with no code of their own. Which ones is each package's to state: a provider package's engine's relatives are the
 * ones its manifest's `compatibility` declares, each with the versions a live probe tested, which the connection dialog
 * and the login line read from its record (`EngineRecord.relatives` in ./server-catalog). Studio holds no relative of
 * its own.
 */

/**
 * The refusal of an agent-mode Start whose workflow sends statements, on a connection of an engine granted
 * `policy.readRootsRequired` that declares no read roots, and of a provider package's read-only statement session on
 * such a connection (`handedReadRoots` in ./read-roots). Worded without naming an engine, since the runs route and the
 * open answer it for every engine so granted.
 */
export const READ_ROOTS_REQUIRED_SENTENCE =
  "This connection declares no read roots: agent mode reads its engine only beneath read roots an operator declares on its seed entry (agentReadRoots). Nothing was sent.";
