import { describe, test, expect } from "bun:test";
import * as fs from "fs";
import * as path from "path";

/**
 * The SSH tunnel boundary, made mechanical (#457).
 *
 * The factory's one-shot open of any record (`openEngineOnce`) does NOT open the connection's SSH tunnel, and it
 * connects: a provider package's open signs in. Only the factory's cached session openers open the tunnel themselves,
 * so anything that opens a session through the one-shot open must run it inside `withEngineOneShotTunnel`, or
 * `withOneShotTunnel`, or it silently dials the raw database host. The rule read the provider factory's
 * `createDatabaseProvider` and a `connect()` of what it built until the legacy entry points went in M18a (#3204).
 *
 * That is not a hypothetical. Two routes followed this pattern and both were written
 * without the tunnel: `/api/db/test-connection` (reported as #457) and
 * `/api/db/schema-snapshot` (found while fixing it). Two for two. The unit and route
 * tests added with the fix pin those two files; nothing pinned the RULE, so a third
 * route would have repeated it - and fifteen green tunnel tests would not have noticed,
 * because they all exercised the two paths that already had the code.
 *
 * Deliberately a source scan rather than a live probe. A live probe asserts against
 * named endpoints, so a NEW route that forgets the tunnel is invisible to it - it would
 * need the same awareness the author was missing. This rule needs none: the violation is
 * the shape of the file.
 *
 * Its limit, stated so nobody over-trusts it: it reads text. A session opened through
 * a helper that imports the one-shot open passes wherever that helper is held to the rule. It catches the careless
 * repeat, which is the case that actually happened, not a determined one.
 */

// Anchored to this file rather than to process.cwd(), so the scan is correct whoever launches it.
const ROOT = path.resolve(import.meta.dir, "../..");
const SRC = path.join(ROOT, "src");

/**
 * The one place an absolute path becomes a rule key. path.relative hands back the platform
 * separator, so on Windows this would be "src\\lib\\db\\index.ts": the EXEMPT table is keyed
 * with forward slashes and would stop matching, reporting exempt files as violations.
 */
const repoRelative = (full: string): string => path.relative(ROOT, full).split(path.sep).join("/");

/** Import specifiers that resolve to the factory. */
const FACTORY_SPECIFIERS = ["@/lib/db/factory"] as const;

/**
 * Files exempt from the rule, each with the reason it cannot apply. An entry here is a
 * reviewed decision, not a silencer: adding one has to survive the question "why does
 * this connect without a tunnel?".
 */
const EXEMPT: Readonly<Record<string, string>> = {
  // Defines both sides of the rule.
  "src/lib/db/factory.ts": "the factory itself - it defines openEngineOnce and withEngineOneShotTunnel",
  // Re-export surfaces: they name the symbols, they call nothing.
  "src/exports/providers.ts": "published package surface, no call sites",
  // The library's uncached provider: the published createDatabaseProvider answers it, and the
  // published withOneShotTunnel is the scope a library host connects it in, as the legacy
  // provider's build was (src/lib/provider-host/library-admission.ts).
  "src/lib/provider-host/session-backed-provider.ts":
    "the library's uncached provider, connected inside the host's own withOneShotTunnel scope",
};

interface Violation {
  file: string;
  reason: string;
}

/**
 * The rule, over one file's text. Returns null when the file is compliant or the rule
 * does not apply to it.
 */
function analyseTunnelDiscipline(relPath: string, source: string): Violation | null {
  if (EXEMPT[relPath]) return null;

  const importsFactory = FACTORY_SPECIFIERS.some((specifier) =>
    new RegExp(`import\\s+\\{[^}]*\\bopenEngineOnce\\b[^}]*\\}\\s+from\\s+["']${specifier}["']`, "s").test(source),
  );
  if (!importsFactory) return null;

  if (/\bwith(?:Engine)?OneShotTunnel\b/.test(source)) return null;

  return {
    file: relPath,
    reason:
      "opens a session with openEngineOnce, which connects, without withOneShotTunnel or withEngineOneShotTunnel - " +
      "so a connection with an SSH tunnel would dial the raw database host (#457)",
  };
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, acc);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      acc.push(full);
    }
  }
  return acc;
}

describe("SSH tunnel discipline (#457)", () => {
  // ── The rule's own teeth ───────────────────────────────────────────────────
  // Without these, the tree scan below is a negative assertion that would keep
  // passing even if the rule stopped detecting anything at all.

  test("flags a file that opens a session through the one-shot open without the scope", () => {
    const offender = `
      import { openEngineOnce } from "@/lib/db/factory";
      const held = await openEngineOnce(connection, engine, execution, within, 60_000);
    `;
    expect(analyseTunnelDiscipline("src/app/api/db/once/route.ts", offender)).not.toBeNull();
  });

  test("accepts a file that wraps the open in the scope", () => {
    const compliant = `
      import { openEngineOnce, withEngineOneShotTunnel } from "@/lib/db/factory";
      export async function POST() {
        return await withEngineOneShotTunnel(connection, engine, scrub, async (effective) => {
          await openEngineOnce(effective, engine, execution, within, 60_000);
        });
      }
    `;
    expect(analyseTunnelDiscipline("src/app/api/db/wrapped/route.ts", compliant)).toBeNull();
  });

  test("ignores a file that opens a session through a cached opener, which opens the tunnel itself", () => {
    const pooled = `
      import { getOrCreateEditorSession } from "@/lib/db/factory";
      const entry = await getOrCreateEditorSession(connection, engine, execution);
    `;
    expect(analyseTunnelDiscipline("src/app/api/db/pooled/route.ts", pooled)).toBeNull();
  });

  test("respects the exemption list", () => {
    const factory = `
      import { openEngineOnce } from "@/lib/db/factory";
      await openEngineOnce(connection, engine, execution, within, 60_000);
    `;
    expect(analyseTunnelDiscipline("src/lib/db/factory.ts", factory)).toBeNull();
  });

  // ── The tree ──────────────────────────────────────────────────────────────

  test("every caller of openEngineOnce tunnels", () => {
    const violations = walk(SRC)
      .map((full) => {
        const relPath = repoRelative(full);
        return analyseTunnelDiscipline(relPath, fs.readFileSync(full, "utf8"));
      })
      .filter((v): v is Violation => v !== null);

    expect(violations.map((v) => `${v.file}: ${v.reason}`)).toEqual([]);
  });

  test("the rule actually reaches the route it exists for", () => {
    // Guards against the scan silently covering nothing - a rename, a moved route or a
    // changed import specifier would otherwise leave this suite green and blind.
    //
    // ONE route, where there were two: `/api/db/schema-snapshot` built its own provider
    // outside both caches and so had to open its own tunnel, and it is deleted with the
    // flat schema reading it read (#789). Its consumer reads `/api/db/objects/inventory`,
    // which opens the cached metadata session, tunnelled by the factory.
    //
    // The remaining one builds through `testConnection`, which `/api/db/test-connection` and the VS
    // Code extension's `connection/test` share, inside `withOneShotSession`
    // (`src/lib/api/one-shot-session.ts`), so the scan reads that module, where the one-shot open and
    // its tunnel are.
    const scanned = walk(SRC).map(repoRelative);
    expect(scanned).toContain("src/lib/api/one-shot-session.ts");

    for (const route of ["src/lib/api/one-shot-session.ts"]) {
      const source = fs.readFileSync(path.join(ROOT, route), "utf8");
      // Compliant today, and provably in scope: strip the scope and the rule bites.
      expect(analyseTunnelDiscipline(route, source)).toBeNull();
      expect(
        analyseTunnelDiscipline(route, source.replace(/with(?:Engine)?OneShotTunnel/g, "somethingElse")),
      ).not.toBeNull();
    }
  });

  test("every exemption names a file that exists", () => {
    // A stale exemption is a hole nobody can see. If a file moves, the entry must move
    // with it or be deleted.
    for (const file of Object.keys(EXEMPT)) {
      expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
    }
  });
});
