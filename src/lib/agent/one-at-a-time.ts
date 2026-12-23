/**
 * One step at a time for each key, in this process (#3890).
 *
 * The chains stand on the module, because `getAgentRunService` builds a service for each request and a queue of one
 * instance would hold nobody. A chain is dropped once its last step has settled, so a key costs nothing afterwards.
 */
const chains = new Map<string, Promise<unknown>>();

/** Runs `step` after every step given earlier for `about` has settled, and answers what it answers. */
export async function oneAtATime<Answer>(about: readonly string[], step: () => Promise<Answer>): Promise<Answer> {
  const key = JSON.stringify(about);
  const earlier = chains.get(key) ?? Promise.resolve();
  const mine = earlier.then(step, step);
  chains.set(key, mine);
  try {
    return await mine;
  } finally {
    if (chains.get(key) === mine) chains.delete(key);
  }
}
