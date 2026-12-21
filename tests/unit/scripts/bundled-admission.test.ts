/**
 * The bundled step's admission (scripts/bundled-admission.ts): the server's own boot admission over a bundled providers
 * directory, answering one sentence per refusal. Each case writes its directory under a scratch root with the lock
 * command, every package the session fixture's (tests/helpers/package-session-fixture.ts) under its own name and engine
 * id, since the loader's registry keeps every package this process admits.
 */
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { LOCK_FILE_NAME } from "@/lib/provider-host/providers-lock-format";
import { type SessionPackage, sessionPackageFiles } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { admitBundledDirectory, main } from "../../../scripts/bundled-admission";
import { main as lockMain } from "../../../scripts/providers-lock";

const PREFIX = "bundled-providers";
const USAGE = "Usage: bun scripts/bundled-admission.ts <absolute directory>";
const scratch = fs.realpathSync.native(scratchDirectory("libredb-bundled-admission-test-"));
let counter = 0;

afterAll(() => {
  removeScratch(scratch);
});

/** A bundled providers directory holding `packages` at 1.0.0, each with `extra` files where given, locked. */
function directory(packages: readonly (SessionPackage & { readonly extra?: Record<string, string> })[]): string {
  counter += 1;
  const providers = path.join(scratch, `providers-${counter}`);
  fs.mkdirSync(providers);
  for (const pkg of packages) {
    const files = {
      "package.json": `${JSON.stringify({ name: pkg.name, version: "1.0.0", type: "module" })}\n`,
      ...sessionPackageFiles(pkg),
      ...pkg.extra,
    };
    for (const [file, text] of Object.entries(files)) {
      const into = path.join(providers, ...pkg.name.split("/"), "1.0.0", ...file.split("/"));
      fs.mkdirSync(path.dirname(into), { recursive: true });
      fs.writeFileSync(into, text);
    }
  }
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(lockMain(["--dir", providers])).toBe(0);
  } finally {
    log.mockRestore();
  }
  return providers;
}

/** What `run` answered, with the console's lines on standard output and on standard error, the admission's log set aside. */
async function captured<T>(run: () => Promise<T>): Promise<{ answer: T; output: string[]; errors: string[] }> {
  const output: string[] = [];
  const errors: string[] = [];
  const spies = [
    spyOn(console, "log").mockImplementation((line: unknown) => {
      output.push(String(line));
    }),
    spyOn(console, "error").mockImplementation((line: unknown) => {
      errors.push(String(line));
    }),
    spyOn(console, "info").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
  ];
  try {
    return { answer: await run(), output, errors };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe("the bundled step's admission", () => {
  test("a directory boot admits answers no refusal, and the command exits 0", async () => {
    const admitted = directory([{ name: "@libredb/provider-admitted", engine: "acmeadmitted" }]);
    expect((await captured(() => admitBundledDirectory(admitted))).answer).toEqual([]);
    const other = directory([{ name: "@libredb/provider-other", engine: "acmeother" }]);
    expect(await captured(() => main([other]))).toEqual({ answer: 0, output: [], errors: [] });
  });

  test("each package boot refuses is one sentence naming it, printed by the command, which exits 1", async () => {
    const refused = directory([
      { name: "@libredb/provider-kept", engine: "acmekept" },
      { name: "@libredb/provider-typed", engine: "acmetyped", extra: { "dist/types.d.ts": "export {};\n" } },
    ]);
    const sentence = `${PREFIX}: the listed package @libredb/provider-typed 1.0.0 is refused by the server's admission with PROVIDER_MODULE_FORMAT, as logged above`;
    expect(await captured(() => main([refused]))).toEqual({ answer: 1, output: [sentence], errors: [] });
  });

  test("a lock boot refuses as a whole is one sentence, and any command line but one absolute directory exits 2", async () => {
    const unlocked = path.join(scratch, "unlocked");
    fs.mkdirSync(unlocked);
    const { answer } = await captured(() => admitBundledDirectory(unlocked));
    expect(answer).toHaveLength(1);
    expect(answer[0]).toStartWith(`${PREFIX}: `);
    expect(answer[0]).toContain(LOCK_FILE_NAME);
    for (const argv of [[], ["relative/providers"], [unlocked, unlocked]]) {
      expect([argv, await captured(() => main(argv))]).toEqual([argv, { answer: 2, output: [], errors: [USAGE] }]);
    }
  });
});
