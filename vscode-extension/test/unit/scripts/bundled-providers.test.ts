import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLED_STEP, writeBundledProviders } from "../../../scripts/bundled-providers.mjs";

/** One call of the injected spawn: its command, its arguments and its working directory. */
interface Spawned {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string | undefined;
}

describe("writeBundledProviders", () => {
  let root: string;
  let extension: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "libredb-bundled-step-"));
    extension = join(root, "vscode-extension");
    mkdirSync(join(extension, "dist"), { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** A spawn that records its call and answers `answer`, after `write` ran on the directory it was handed in --out. */
  function spawn(answer: Partial<SpawnSyncReturns<Buffer>>, write: (out: string) => void = () => {}) {
    const calls: Spawned[] = [];
    const run = (command: string, args: string[], options: { cwd: string }) => {
      calls.push({ command, args, cwd: options.cwd });
      write(args[args.indexOf("--out") + 1] as string);
      return { status: 0, signal: null, ...answer } as SpawnSyncReturns<Buffer>;
    };
    return { run, calls };
  }

  it("the build writes the listed packages and their lock into dist/providers, replacing what was there", () => {
    // What a previous build left, which the new one replaces whole.
    mkdirSync(join(extension, "dist", "providers", "stale"), { recursive: true });
    writeFileSync(join(extension, "dist", "providers", "stale", "left.txt"), "old");
    let out = "";
    const { run, calls } = spawn({ status: 0 }, (directory) => {
      out = directory;
      mkdirSync(join(directory, "acme-pack", "1.0.0"), { recursive: true });
      writeFileSync(join(directory, "acme-pack", "1.0.0", "package.json"), "{}");
      writeFileSync(join(directory, "providers.lock.json"), '{"packages":[]}');
    });
    writeBundledProviders(extension, run);

    assert.deepEqual(calls, [
      {
        command: "bun",
        // The VSIX carries no native addon (scripts/check-vsix.mjs), so the step keeps none.
        args: [join(extension, "..", "scripts", "bundled-providers.ts"), "--out", out, "--no-native-files"],
        cwd: join(extension, ".."),
      },
    ]);
    // The step's own output directory is a fresh temporary one outside the repository, removed once copied.
    assert.ok(out.startsWith(tmpdir()), out);
    assert.equal(existsSync(out), false);
    const providers = join(extension, "dist", "providers");
    assert.deepEqual(readdirSync(providers).sort(), ["acme-pack", "providers.lock.json"]);
    assert.equal(readFileSync(join(providers, "providers.lock.json"), "utf8"), '{"packages":[]}');
    assert.equal(readFileSync(join(providers, "acme-pack", "1.0.0", "package.json"), "utf8"), "{}");
  });

  it("a bundled step that fails stops the build, naming it, and leaves no dist/providers", () => {
    const cases: [string, Partial<SpawnSyncReturns<Buffer>>, string][] = [
      ["a non-zero exit", { status: 1 }, `${BUNDLED_STEP} exited with 1, so the build wrote no dist/providers.`],
      [
        "a signal",
        { status: null, signal: "SIGKILL" },
        `${BUNDLED_STEP} exited with SIGKILL, so the build wrote no dist/providers.`,
      ],
      [
        "a spawn that could not start",
        { status: null, error: new Error("spawnSync bun ENOENT") },
        `${BUNDLED_STEP} could not start (spawnSync bun ENOENT), so the build wrote no dist/providers; the extension's build needs Bun on PATH.`,
      ],
    ];
    for (const [label, answer, sentence] of cases) {
      mkdirSync(join(extension, "dist", "providers"), { recursive: true });
      writeFileSync(join(extension, "dist", "providers", "providers.lock.json"), "{}");
      let out = "";
      const { run } = spawn(answer, (directory) => {
        out = directory;
        writeFileSync(join(directory, "providers.lock.json"), "{}");
      });
      assert.throws(() => writeBundledProviders(extension, run), { message: sentence }, label);
      assert.equal(existsSync(join(extension, "dist", "providers")), false, label);
      assert.equal(existsSync(out), false, label);
    }
    assert.equal(BUNDLED_STEP, "The bundled providers step (bun scripts/bundled-providers.ts)");
  });
});
