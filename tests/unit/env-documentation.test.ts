/**
 * Drift guard: every environment variable `src/` reads is documented (#566).
 *
 * `AGENTS.md` states that every environment variable is documented in
 * `.env.example` with an example. Nothing enforced it, and `LOG_LEVEL` drifted:
 * `src/lib/logger.ts` read it, the Helm chart wrote it into the ConfigMap from
 * `config.logLevel`, and `docs/HELM_CHART.md` listed it, but the file operators
 * are told to copy never mentioned it.
 *
 * This turns the *next* one into a failing test rather than a discovery.
 *
 * The allowlist is deliberately hostile to growth: each entry carries a reason,
 * and a test asserts the reasons are non-empty, so adding a name here is a
 * visible decision in review rather than a one-word diff. Anything an operator
 * could reasonably want to set belongs in `.env.example`, not here.
 *
 * Coverage boundary (#609). `process.env.NAME` is the minority shape in this
 * repository, so the extractor also resolves the two static bracket shapes that
 * make up most of the rest, both of which are string literals in the same file
 * as the read:
 *
 *   1. `const X = "NAME"` (exported or not), then `process.env[X]`, or `source(X)`
 *      for a setting that is also read from the stored ones -- the per-name aliases
 *      in `src/lib/agent/config.ts`;
 *   2. an object field whose value is a bare uppercase string literal, then
 *      `process.env[<identifier>.field]` -- exactly one bare identifier before
 *      the `.field`, as in the rate-limit bucket table's `process.env[spec.maxVar]`
 *      (`src/lib/api/rate-limit.ts`). A deeper receiver -- `process.env[a.b.field]`
 *      or `process.env[arr[0].field]` -- is not matched; nothing in `src/` is in
 *      that shape today.
 *
 * A setting that can also be stored is read by its name through `src/lib/settings/values.ts`, so a third shape counts:
 *
 *   3. a literal name handed to one of its readers -- `readSetting("NAME")`, `source("NAME")` or
 *      `settingText(source, "NAME")`.
 *
 * What stays out of scope: a name that reaches `process.env[...]` as a function
 * argument or parameter, because resolving it needs a call graph and a regex
 * that faked one would report a name that is not a name. The only remaining
 * read in that position is `process.env[envVar]` in
 * `src/lib/seed/credential-resolver.ts`, leaving `HOSTNAME` and `MY_DB_PASSWORD`
 * undiscovered.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..");
const ENV_EXAMPLE = readFileSync(path.join(ROOT, ".env.example"), "utf8");

/**
 * Names that are read but deliberately absent from `.env.example`, each with
 * the reason it is not operator-facing. Platform- or build-time only.
 */
const ALLOWLIST: Record<string, string> = {
  NEXT_PUBLIC_BASE_PATH:
    "Derived from BASE_PATH by next.config.ts and baked into routes/bundles; not an independent operator setting",
  NEXT_PUBLIC_BUILT_MONACO_VS_PATH:
    "Written by next.config.ts from NEXT_PUBLIC_MONACO_VS_PATH at build time; not an independent operator setting",
  NODE_ENV: "Set by the runtime and by `next build`, never by an operator.",
  NEXT_RUNTIME: "Injected by Next.js to distinguish the edge and Node runtimes.",
  PORT: "Supplied by the platform (Docker, systemd, the chart), not by `.env`.",
  NEXT_PUBLIC_APP_VERSION:
    "Injected by next.config.ts from package.json at build time; setting it by hand would misreport the version.",
  NEXT_PUBLIC_MANAGED_POLL_MS:
    "Inlined at build time, so a runtime value has no effect. Documented in docs/SEED_CONNECTIONS.md.",
  NEXT_PUBLIC_MANAGED_REFRESH_FLOOR_MS:
    "Inlined at build time, so a runtime value has no effect. Documented in docs/SEED_CONNECTIONS.md.",
  NEXT_MANUAL_SIG_HANDLE:
    "Read by Next.js's start-up before it loads .env files, so it must be set in the environment that starts the server, never in .env. Documented in docs/DISTRIBUTION.md, Stopping the server.",
  VERCEL_DEPLOYMENT_ID:
    "Injected by the Vercel platform; read only to refuse an implicit hosted workflow backend, never set by an operator.",
  LIBREDB_BUNDLED_PROVIDERS_DIR:
    "Studio's own: each launcher sets it to its payload's providers/ (docs/DISTRIBUTION.md, \"Bundled providers directory\"); not an operator setting.",
  LIBREDB_PROVIDER_INSTALLER:
    'Studio\'s own: the images and the npx and checkout launchers name the installer module the boot install runs (docs/DISTRIBUTION.md, "Provider installer"); not an operator setting.',
  LIBREDB_LAUNCH_DIRECTORY:
    "Studio's own: the npx launcher sets it to the directory it was run from, so a provider variable its manifest declares as a path resolves a relative value there (src/lib/provider-host/launch-directory.ts); not an operator setting.",
  LIBREDB_MCP_DEFAULT_URL:
    "Studio's own: the npx launcher sets it to the MCP address of this start, which the server uses while LIBREDB_MCP_URL is not set; not an operator setting.",
};

/** Every `.ts`/`.tsx` file under `src/`. */
const sourceFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
};

/** An env-var-shaped string literal: a letter, then uppercase, digits or `_`. */
const ENV_NAME = "[A-Z][A-Z0-9_]*";
/** A JavaScript identifier. */
const IDENT = "[A-Za-z_][A-Za-z0-9_]*";

/**
 * Environment variable names read under `src/`, deduplicated and sorted. Covers
 * literal `process.env.NAME`, the two static bracket shapes from #609 and the readers
 * of the settings (see the header comment); a name reached through a function argument stays out.
 */
const readNames = (): string[] => {
  const names = new Set<string>();
  // `process.env.NAME` and the optional-chained `process.env?.NAME` logger.ts uses.
  const literalPattern = new RegExp(`process[.]env[?]?[.](${IDENT})`, "g");
  // Shape 1: `const X = "NAME"` / `export const X = "NAME"`, then `process.env[X]` or `source(X)`.
  const constDeclPattern = new RegExp(`(?:export\\s+)?const\\s+(${IDENT})\\s*=\\s*"(${ENV_NAME})"`, "g");
  const constReadPattern = new RegExp(`(?:process[.]env[?]?\\[|\\bsource\\()(${IDENT})[\\])]`, "g");
  // Shape 2: `field: "NAME"`, then `process.env[<identifier>.field]` -- one bare
  // identifier before `.field` (the bucket table); a deeper receiver is not matched.
  const fieldDeclPattern = new RegExp(`(${IDENT})\\s*:\\s*"(${ENV_NAME})"`, "g");
  const fieldReadPattern = new RegExp(`process[.]env[?]?\\[${IDENT}[.](${IDENT})\\]`, "g");
  // Shape 3: `readSetting("NAME")`, `source("NAME")` and `settingText(source, "NAME")`.
  const settingReadPattern = new RegExp(`\\b(?:readSetting|source|settingText)\\((?:source,\\s*)?"(${ENV_NAME})"`, "g");

  for (const file of sourceFiles(path.join(ROOT, "src"))) {
    const source = readFileSync(file, "utf8");

    for (const match of source.matchAll(literalPattern)) {
      names.add(match[1]);
    }
    for (const match of source.matchAll(settingReadPattern)) {
      names.add(match[1]);
    }

    // Resolve bracket reads against literals declared in the same file only:
    // an alias defined elsewhere would need a module graph this guard does not have.
    const constByAlias = new Map<string, string>();
    for (const match of source.matchAll(constDeclPattern)) {
      constByAlias.set(match[1], match[2]);
    }
    for (const match of source.matchAll(constReadPattern)) {
      const resolved = constByAlias.get(match[1]);
      if (resolved !== undefined) names.add(resolved);
    }

    const namesByField = new Map<string, Set<string>>();
    for (const match of source.matchAll(fieldDeclPattern)) {
      const bucket = namesByField.get(match[1]) ?? new Set<string>();
      bucket.add(match[2]);
      namesByField.set(match[1], bucket);
    }
    for (const match of source.matchAll(fieldReadPattern)) {
      for (const name of namesByField.get(match[1]) ?? []) names.add(name);
    }
  }
  return [...names].sort();
};

/**
 * `.env.example` documents a name when a line assigns it, commented or not.
 * Matching on the whole line rather than a substring is what keeps this honest:
 * a mention inside prose must not count, or the guard goes quietly vacuous.
 */
const isDocumented = (name: string): boolean =>
  ENV_EXAMPLE.split(/\r?\n/).some((line) => {
    const bare = line.trim().replace(/^#+/, "").trim();
    return bare.startsWith(name + "=");
  });

describe("environment variable documentation", () => {
  test("the extractor finds the variables it is meant to check", () => {
    // Without this the two assertions below would pass on an empty list.
    const names = readNames();
    expect(names.length).toBeGreaterThan(20);
    expect(names).toContain("LOG_LEVEL");
    expect(names).toContain("JWT_SECRET");
  });

  test('shape 1 (#609): a same-file `const X = "NAME"` alias read as `process.env[X]` or `source(X)`', () => {
    // The six aliases in src/lib/agent/config.ts. Pinned by name, not by a count:
    // a count says nothing about which alias regressed.
    const names = readNames();
    for (const name of [
      "LIBREDB_AGENT_ENABLED",
      "LIBREDB_AGENT_THREAD_CONTEXT",
      "AGENT_MODEL_TUNING_PATH",
      "AGENT_MODEL_TURN_TIMEOUT_MS",
      "WORKFLOW_LOCAL_DATA_DIR",
      "WORKFLOW_TARGET_WORLD",
    ]) {
      expect(names).toContain(name);
    }
    // Those of src/lib/mcp/config.ts, each read as `source(X)`.
    for (const name of ["ENABLED", "URL", "TOKEN_LABEL", "TOKEN_TTL_DAYS"]) {
      expect(names).toContain(`LIBREDB_MCP_${name}`);
    }
  });

  test("shape 2 (#609): an object-field literal read as `process.env[spec.field]`", () => {
    // The ten RATE_LIMIT_* names in the src/lib/api/rate-limit.ts bucket table,
    // read as process.env[spec.maxVar] / process.env[spec.windowVar].
    const names = readNames();
    for (const scope of ["LOGIN", "LOGIN_ACCOUNT", "AI", "QUERY", "ANON"]) {
      expect(names).toContain(`RATE_LIMIT_${scope}_MAX`);
      expect(names).toContain(`RATE_LIMIT_${scope}_WINDOW_SEC`);
    }
  });

  test("#609 boundary: a name reached through a function argument stays undiscovered", () => {
    // process.env[envVar] in src/lib/seed/credential-resolver.ts needs a call
    // graph. When that stops being true, this test is the reminder to widen the
    // extractor rather than a silent gain.
    const names = new Set(readNames());
    // Control: a negative-only test passes on an empty set, so anchor it to a
    // name the extractor must always find before trusting the absences below.
    expect(names.has("JWT_SECRET")).toBe(true);
    expect(names.has("MY_DB_PASSWORD")).toBe(false);
  });

  test("shape 3: a literal name handed to a reader of the settings", () => {
    const names = new Set(readNames());
    for (const name of [
      "LLM_PROVIDER",
      "LLM_API_KEY",
      "LLM_MODEL",
      "LLM_API_URL",
      "LLM_MODEL_EFFORT",
      "LLM_CONTEXT_WINDOW",
      "OBJECT_DOWNLOAD_MAX_BYTES",
      "OBJECT_UPLOAD_MAX_BYTES",
    ]) {
      expect(names.has(name), name).toBe(true);
    }
  });

  test("every variable read under src/ is documented or allowlisted", () => {
    const undocumented = readNames().filter((name) => !isDocumented(name) && !(name in ALLOWLIST));
    expect(undocumented).toEqual([]);
  });

  test("LOG_LEVEL is documented with its accepted values and both defaults", () => {
    // The variable this guard was written for. Naming the values and the two
    // NODE_ENV-dependent defaults is the part that makes the entry useful
    // rather than merely present.
    expect(isDocumented("LOG_LEVEL")).toBe(true);
    const block = ENV_EXAMPLE.slice(ENV_EXAMPLE.indexOf("─── Logging"), ENV_EXAMPLE.indexOf("# LOG_LEVEL="));
    for (const level of ["debug", "info", "warn", "error"]) {
      expect(block).toContain(level);
    }
    expect(block).toContain("production");
  });

  test("every allowlisted name is still read, and still carries a reason", () => {
    // An allowlist that outlives the code it excuses is how the next variable
    // slips through: the entry stays, the read moves, and nobody notices.
    const names = new Set(readNames());
    for (const [name, reason] of Object.entries(ALLOWLIST)) {
      expect(names.has(name), `${name} is allowlisted but no longer read`).toBe(true);
      expect(reason.length, `${name} needs a reason`).toBeGreaterThan(20);
    }
  });

  test("the shipped files set no model, so a copy of them asks no provider", () => {
    // `.env` is a copy of the example, and a set variable wins over whatever is set up elsewhere.
    expect(ENV_EXAMPLE.split("\n").filter((line) => line.startsWith("LLM_"))).toEqual([]);

    const compose = readFileSync(path.join(ROOT, "docker-compose.yml"), "utf8");
    const passed = [...compose.matchAll(/^ +- (LLM_[A-Z_]+)=(.*)$/gm)].map(([, name, value]) => ({ name, value }));
    expect(passed.map(({ name }) => name)).toContain("LLM_API_KEY");
    expect(passed.filter(({ name, value }) => value !== `\${${name}:-}`)).toEqual([]);

    // The lines of the example are comments, and removing the sign must not choose a model either.
    const example = readFileSync(path.join(ROOT, "docker-compose.example.yml"), "utf8");
    const offered = [...example.matchAll(/^ +# (LLM_[A-Z_]+): \$\{\1(?::-([^}]*))?\}/gm)];
    expect(offered.map(([, name]) => name)).toContain("LLM_PROVIDER");
    expect(offered.filter(([, , byDefault]) => byDefault).map(([line]) => line.trim())).toEqual([]);
  });

  test("the compose files keep the data in SQLite on a volume, and a copy of the example changes neither", () => {
    // `.env` is a copy of the example and Compose reads it, so a line that is set there wins over the file's default.
    expect(ENV_EXAMPLE.split("\n").filter((line) => line.startsWith("STORAGE_"))).toEqual([]);

    for (const [file, line, volume] of [
      ["docker-compose.yml", /^ +- STORAGE_PROVIDER=\$\{STORAGE_PROVIDER:-sqlite\}$/m, "storage-data"],
      ["docker-compose.example.yml", /^ +STORAGE_PROVIDER: \$\{STORAGE_PROVIDER:-sqlite\}$/m, "libredb-data"],
    ] as const) {
      const compose = readFileSync(path.join(ROOT, file), "utf8");
      expect(compose, file).toMatch(line);
      expect(compose, file).toMatch(new RegExp(`^ {4}volumes:\\n(?: +#.*\\n)* +- ${volume}:/app/data$`, "m"));
      expect(compose, file).toMatch(new RegExp(`^volumes:\\n {2}${volume}:`, "m"));
    }
  });

  test("no allowlisted name is also documented", () => {
    // Both would mean the reason is wrong: it is operator-facing after all.
    for (const name of Object.keys(ALLOWLIST)) {
      expect(isDocumented(name), `${name} is documented, so it does not belong on the allowlist`).toBe(false);
    }
  });
});
