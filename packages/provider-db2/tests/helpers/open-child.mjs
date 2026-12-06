/**
 * The child tests/integration/trust-material.test.ts runs under Node.js over the package as its build writes it, so
 * db2-node's real native addon is loaded in this child and never in the test's own process: it imports the built
 * entry, opens one session through the record's `open` with the open's context it is handed, closes it when it opened,
 * and prints how the open ended as one line of JSON: the failure's contract kind and words, or `opened`.
 *
 * Usage: node open-child.mjs <absolute path of the built dist/index.mjs> '<JSON of the open's context>'
 */
import { pathToFileURL } from "node:url";

const [entry, context] = process.argv.slice(2);
const record = (await import(pathToFileURL(entry).href)).default;
const ctx = {
  deadline: Date.now() + 30_000,
  signal: AbortSignal.timeout(30_000),
  env: { get: () => undefined },
  egress: { blocksPrivateHosts: false, source: "default" },
  policy: {
    readOnly: false,
    sendsStatements: true,
    allowExternalFileAccess: false,
    refuseWrites: false,
    managed: false,
    literalSeedFile: false,
  },
  engine: "db2",
  connectionId: "db2-trust-material",
  ...JSON.parse(context),
};
let ended;
try {
  const answer = await record.impl.open(ctx);
  await record.impl.close(answer.handle);
  ended = { outcome: "opened", message: "" };
} catch (error) {
  // The record throws the SDK's provider error, whose `cause` is the package's own error carrying its kind.
  ended = { outcome: error?.cause?.kind ?? "thrown", message: String(error?.message ?? error) };
}
console.log(JSON.stringify(ended));
