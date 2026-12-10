/**
 * The package's confirmation reader under the SDK's confirmation reader check, as a package author runs it before
 * shipping: Studio calls `etcdConfirmation` synchronously on its server for every statement a run reads, on a text of at
 * most the SDK's `CONFIRMATION_TEXT_MAX_BYTES` (1 MiB, since etcd's language bounds no text), so it must not throw,
 * answer outside its form, name an operation the language does not declare, answer one statement two ways, or take
 * longer than the SDK's budget for its text.
 *
 * The corpus's seeds are the Gate rows of Studio's legacy etcd parity test with a refused text and a long txn, and its
 * tokens the pieces a command is built from, which the SDK's generator pumps to the bound and joins; the declared
 * operations and the text bound are the reader's own language facts (`ETCD_CONFIRMATION`). The check runs in a Node
 * child under `HEAP_LIMIT_MIB` and a 240 s time limit (`runConfirmationReaderCheck`), since every text pumped to the
 * bound is read forward and in reverse and one reading of a 1 MiB text takes the parser about half a second under Node.
 * The child's module is bundled here with Bun.build for Node from a temporary entry that imports
 * the reader by its path, so Node loads no TypeScript source, and a reader that never returns or allocates without
 * bound ends the child, never this process. The SDK reads the child's last line of standard output with a trailing
 * carriage return removed, as Node on Windows ends lines with CRLF.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { confirmationReaderCorpus, runConfirmationReaderCheck } from "@libredb/provider-sdk/testing";
import { ETCD_CONFIRMATION } from "../../src/confirmation";

/** The Gate rows of Studio's legacy etcd parity test, a refused text and a long txn. */
const SEEDS: readonly string[] = Object.freeze([
  "get /app/ --prefix",
  "watch /app/ --prefix",
  "lease grant 60",
  "lease keep-alive --once 694d8147df1dc4c8",
  'txn\nmod("/app/cfg") > "0"\n\nget /app/cfg\n\n',
  "compaction 5",
  "put /app/cfg value",
  "put /app/cfg --ignore-value",
  "del /app/cfg",
  'txn\nmod("/app/cfg") > "0"\n\nput /app/cfg v\n\n',
  "txn\n\ndel /app/a\ndel /app/b\n\n",
  "del /App/ --prefix",
  "del /app/a --from-key",
  "del --range /a /b",
  "del ' a' --prefix",
  'del "it\'s/" --prefix',
  "del --prefix -- -dash/",
  "lease revoke 694d8147df1dc4c8",
  "del '' --prefix",
  "del '' --from-key",
  "txn\n\ndel /app/ --prefix\ndel /cfg/ --prefix\n\n",
  'txn\n\ndel "/a b/" --prefix\ndel "/c d" "/c e"\n\ndel "/f g" --from-key',
  "member list",
  "user get reader --detail",
  "put /a 'open",
]);

/** The pieces a command is built from. */
const TOKENS: readonly string[] = Object.freeze([
  "del",
  "put",
  "lease revoke",
  "txn\n",
  "\n",
  " ",
  "/a",
  "--prefix",
  "--from-key",
  "'",
  '"',
  "\\",
  'mod("/a") > "0"\n',
  "#",
]);

const CORPUS = { seeds: SEEDS, tokens: TOKENS, seed: 1, maxTextBytes: ETCD_CONFIRMATION.maxTextBytes };

/**
 * The child's old space bound. Measured on Node 24.22.1 under Linux over this corpus (6,103 texts): the check passes at
 * 160 MiB and runs out of heap at 144 MiB, and the largest heap left live after a full collection under this bound was
 * 135 MB. So 512 MiB is about three times the smallest bound that passes. The child's resident size, about 500 MB under
 * this bound and 820 MB under 2 GiB, is not held to it: V8 keeps collected space as long as the bound lets it, and the
 * bound limits the old space only, not Node's own memory.
 */
const HEAP_LIMIT_MIB = 512;
const BOUND_MS = 300_000;
let dir = "";
let childModule = "";

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "etcd-confirmation-reader-check-"));
  const at = (relative: string) => JSON.stringify(path.resolve(import.meta.dir, relative));
  const entry = path.join(dir, "confirmation-reader-check.ts");
  writeFileSync(
    entry,
    [
      // The SDK as this package resolves it: the temporary directory has no node_modules of its own.
      `import { checkConfirmationReader } from ${JSON.stringify(Bun.resolveSync("@libredb/provider-sdk/testing", import.meta.dir))};`,
      `import { ETCD_CONFIRMATION, etcdConfirmation } from ${at("../../src/confirmation.ts")};`,
      `const report = checkConfirmationReader(etcdConfirmation, { ...${JSON.stringify({ seeds: SEEDS, tokens: TOKENS, seed: 1 })}, maxTextBytes: ETCD_CONFIRMATION.maxTextBytes, operations: [...ETCD_CONFIRMATION.operations] });`,
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "",
    ].join("\n"),
  );
  const build = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the check's child: ${build.logs.join("\n")}`);
  childModule = path.join(dir, "confirmation-reader-check.js");
}, BOUND_MS);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("the confirmation reader check", () => {
  test(
    "the SDK's confirmation reader check finds nothing in etcd's reader at Studio's 1 MiB ceiling",
    () => {
      expect(ETCD_CONFIRMATION.maxTextBytes).toBeNull();
      const node = Bun.which("node");
      if (node === null) throw new Error("No node on PATH: the confirmation reader check runs under Node");
      const run = runConfirmationReaderCheck({
        node,
        module: childModule,
        heapLimitMiB: HEAP_LIMIT_MIB,
        timeoutMs: 240_000,
      });
      if (run.kind !== "checked") throw new Error(`the check's child ended: ${JSON.stringify(run)}`);
      expect(run.report.findings).toEqual([]);
      expect(run.report.inputs).toBe(confirmationReaderCorpus(CORPUS).length);
    },
    BOUND_MS,
  );
});
