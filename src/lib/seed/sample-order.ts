/**
 * The order the built-in samples are listed in: product data, not engine knowledge. distribution/sample-order.json lists
 * engine ids, and the samples are listed in that order; a sample whose engine it does not list follows the listed ones,
 * in the order the sample service meets it (src/lib/seed/samples.ts). The order matters: a client with no saved active
 * connection opens the first connection listed, so the first sample is what a new administrator lands on. No provider
 * package orders its own sample.
 *
 * Imports nothing; the sample service reads the committed file through `readSampleOrder` once, when it loads.
 * tests/unit/seed/sample-order.test.ts holds the rule and the committed file.
 */

/** The distribution file stating the sample order, relative to the repository root. */
export const SAMPLE_ORDER_FILE = "distribution/sample-order.json";

/** An engine id's form, the manifest schema's `engineId`: a lower-case letter, then up to 31 letters or digits. */
const ENGINE_ID = /^[a-z][a-z0-9]{0,31}$/;

/** A sample order that is not an object holding exactly a list of distinct engine ids. */
export class SampleOrderError extends Error {
  constructor(why: string) {
    super(
      `${SAMPLE_ORDER_FILE} is not a sample order: ${why}. It holds one member, engines, a list of distinct engine ids.`,
    );
    this.name = "SampleOrderError";
  }
}

/**
 * The engine ids of the sample order `value`, the parsed text of {@link SAMPLE_ORDER_FILE}, in its order.
 *
 * @throws {SampleOrderError} For anything but an object whose only member, `engines`, is a list of distinct strings
 *   each of the engine id form, naming the first fault.
 */
export function readSampleOrder(value: unknown): readonly string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SampleOrderError("it is not an object");
  }
  const engines = (value as { engines?: unknown }).engines;
  if (!Array.isArray(engines)) throw new SampleOrderError("it holds no engines list");
  for (const key of Object.keys(value)) {
    if (key !== "engines") {
      throw new SampleOrderError(`it holds the member ${JSON.stringify(key)}, which a sample order has not`);
    }
  }
  const seen = new Map<string, number>();
  engines.forEach((id: unknown, index) => {
    if (typeof id !== "string" || !ENGINE_ID.test(id)) {
      throw new SampleOrderError(`the entry at ${index} is not an engine id`);
    }
    const earlier = seen.get(id);
    if (earlier !== undefined) {
      throw new SampleOrderError(`the engine ${JSON.stringify(id)} is listed twice, at ${earlier} and at ${index}`);
    }
    seen.set(id, index);
  });
  return Object.freeze([...(engines as string[])]);
}
