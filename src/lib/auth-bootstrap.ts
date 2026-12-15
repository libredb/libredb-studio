/**
 * Zero-config first run (#109): when auth env vars are absent, generate
 * credentials once, persist them in the data directory, and inject them into
 * process.env BEFORE any secret reader runs (auth.ts, proxy.ts, oidc.ts,
 * local-auth.ts all read process.env lazily). Called from instrumentation.ts.
 * Explicitly set env vars always win; only missing fields are generated.
 */
import { randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { BOOTSTRAP_FILE_NAME, getDataDir } from "@/lib/data-dir";
import { JWT_SECRET_MIN_LENGTH } from "@/lib/config/auth-env";
import { authProviderSetting } from "@/lib/config/auth-provider";

export const BOOTSTRAP_JWT_SECRET_INVALID_MESSAGE = `bootstrap file jwtSecret is not a string of at least ${JWT_SECRET_MIN_LENGTH} chars`;

interface BootstrapFile {
  jwtSecret?: string;
  adminPassword?: string;
  createdAt?: string;
}

/**
 * Zero-config bootstrap is on unless AUTH_BOOTSTRAP opts out: "off", "false",
 * or "0", case-insensitive ("false"/"0" match the LIBREDB_EMBEDDED_SAMPLE
 * convention). Any other non-empty, non-affirmative value is treated as a
 * misconfiguration: warn and stay on, so a typo never silently flips the
 * security posture in either direction.
 */
export function isBootstrapEnabled(): boolean {
  const raw = process.env.AUTH_BOOTSTRAP;
  if (!raw) return true;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "off" || normalized === "false" || normalized === "0") return false;
  if (normalized !== "on" && normalized !== "true" && normalized !== "1") {
    console.warn(
      `LibreDB Studio: unrecognized AUTH_BOOTSTRAP value "${raw}"; bootstrap stays on (use "off" to disable)`,
    );
  }
  return true;
}

export function resolveBootstrapPath(): string {
  // Resolve to an absolute path so the banner and log lines name a location
  // the operator can copy verbatim (the data dir default is CWD-relative).
  return path.resolve(getDataDir(), BOOTSTRAP_FILE_NAME);
}

function readBootstrapFile(filePath: string): BootstrapFile {
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    // Wrong-shape JSON (null, an array, a primitive) must be rejected here, in
    // the same try block as JSON.parse, so the catch below treats it exactly
    // like a corrupt file: rename to .bak and regenerate. Without this check,
    // `null` throws later on property access (permanent fail-open) and `[]`
    // silently drops assigned fields on write (new credentials every boot).
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("bootstrap file does not contain a JSON object");
    }
    const { jwtSecret, adminPassword } = parsed as BootstrapFile;
    // Mirror the minimum enforced by getJwtSecret() and the boot preflight: a
    // hand-edited short secret must regenerate here instead of being injected
    // and wedging every login on a misleading "JWT_SECRET too short" 503.
    if (jwtSecret !== undefined && (typeof jwtSecret !== "string" || jwtSecret.length < JWT_SECRET_MIN_LENGTH)) {
      throw new Error(BOOTSTRAP_JWT_SECRET_INVALID_MESSAGE);
    }
    if (adminPassword !== undefined && typeof adminPassword !== "string") {
      throw new Error("bootstrap file adminPassword is not a string");
    }
    return parsed as BootstrapFile;
  } catch {
    // Unreadable state: keep the evidence, regenerate. Sessions signed with a
    // lost secret become invalid; that is logged by the caller's banner path.
    // Windows rename throws if the destination exists (see copySampleAsset in
    // src/lib/seed/sample-copy.ts), so clear any older .bak first: the newest
    // evidence wins.
    fs.rmSync(`${filePath}.bak`, { force: true });
    fs.renameSync(filePath, `${filePath}.bak`);
    console.warn(`LibreDB Studio: corrupt ${filePath} moved to .bak; regenerating credentials`);
    return {};
  }
}

/**
 * Fresh-create path (issue #116): `wx` (O_CREAT|O_EXCL) makes the first write
 * atomic across processes. When two fresh boots race against one data dir,
 * exactly one create succeeds; the loser gets EEXIST and adopts the winner's
 * credentials in bootstrapAuth instead of injecting divergent ones.
 */
function createBootstrapFile(filePath: string, data: BootstrapFile): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 });
}

function isEEXIST(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === "EEXIST";
}

/**
 * Update path only (the file already existed with partial fields). Temp +
 * rename is last-writer-wins across processes by design: unlike the
 * fresh-create race, concurrent updaters start from the same persisted fields,
 * so the surviving file stays consistent with what each process injected.
 */
function writeBootstrapFile(filePath: string, data: BootstrapFile): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Temp + atomic rename so a crash never leaves a partial credentials file
  // (same pattern as copySampleAsset in src/lib/seed/sample-copy.ts).
  const tempPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  try {
    fs.renameSync(tempPath, filePath);
  } catch {
    // POSIX rename overwrites, but Windows throws if the destination exists
    // (see copySampleAsset). Fall back to copy-over instead of delete-and-retry
    // so a failure here can never destroy the only copy of the credentials
    // file; a torn copy is repaired by the corrupt-file recovery on next boot.
    try {
      fs.copyFileSync(tempPath, filePath);
      try {
        fs.chmodSync(filePath, 0o600); // copyFileSync does not carry the temp's mode
      } catch {
        // Best-effort hardening: the credentials were written successfully, so
        // an unsupported/failed chmod must not abort bootstrap. Warn instead.
        console.warn(`LibreDB Studio: could not restrict permissions on ${filePath}`);
      }
    } finally {
      fs.rmSync(tempPath, { force: true });
    }
  }
}

function printFirstRunBanner(filePath: string, adminPassword: string): void {
  const adminEmail = process.env.ADMIN_EMAIL || "admin@libredb.org"; // mirrors local-auth.ts default
  console.log(
    [
      "",
      "============================================================",
      " LibreDB Studio first run: generated admin credentials",
      ` Email:    ${adminEmail}`,
      ` Password: ${adminPassword}`,
      ` Stored in ${filePath} (delete the file to regenerate)`,
      "============================================================",
      "",
    ].join("\n"),
  );
}

/** Where a secret the server holds after the bootstrap came from: the environment, the bootstrap file, or nowhere. */
export type AuthSecretOrigin = "environment" | "bootstrap-file" | "absent";

/** The origins of `JWT_SECRET` and `ADMIN_PASSWORD` once the bootstrap ran. */
export interface AuthSecretOrigins {
  readonly jwtSecret: AuthSecretOrigin;
  readonly adminPassword: AuthSecretOrigin;
}

const ORIGINS_KEY = Symbol.for("libredb-studio.auth-secret-origins");

type OriginsHolder = { [ORIGINS_KEY]?: AuthSecretOrigins };

/**
 * Where `JWT_SECRET` and `ADMIN_PASSWORD` came from at boot, or null before `bootstrapAuth` ran: the provider install
 * screen's restart cost names a secret the bootstrap file holds, which a new pod without that file generates anew
 * (#3539). Kept on `globalThis`, since Next.js bundles the instrumentation apart from the route handlers.
 */
export function authSecretOrigins(): AuthSecretOrigins | null {
  return (globalThis as OriginsHolder)[ORIGINS_KEY] ?? null;
}

/** Test seam: forgets the recorded origins. */
export function forgetAuthSecretOrigins(): void {
  delete (globalThis as OriginsHolder)[ORIGINS_KEY];
}

/** The origin of a variable the environment held before the bootstrap (`before`) and holds after it (`after`). */
function originOf(before: string | undefined, after: string | undefined): AuthSecretOrigin {
  if (before) return "environment";
  return after ? "bootstrap-file" : "absent";
}

/**
 * Fills a missing `JWT_SECRET` and, for local sign-in, `ADMIN_PASSWORD` from the bootstrap file, generating them once,
 * then records where each came from (`authSecretOrigins`).
 */
export function bootstrapAuth(): void {
  const before = { jwtSecret: process.env.JWT_SECRET, adminPassword: process.env.ADMIN_PASSWORD };
  fillMissingAuthEnv();
  (globalThis as OriginsHolder)[ORIGINS_KEY] = Object.freeze({
    jwtSecret: originOf(before.jwtSecret, process.env.JWT_SECRET),
    adminPassword: originOf(before.adminPassword, process.env.ADMIN_PASSWORD),
  });
}

function fillMissingAuthEnv(): void {
  if (!isBootstrapEnabled()) return;

  const needSecret = !process.env.JWT_SECRET;
  // Only local sign-in compares a password: oidc, openshift and an unknown mode value (refused at boot) never get one.
  const needPassword = !process.env.ADMIN_PASSWORD && authProviderSetting() === "local";
  if (!needSecret && !needPassword) return;

  try {
    const filePath = resolveBootstrapPath();
    const stored = readBootstrapFile(filePath);
    // Fresh create when no valid file survived the read (absent, or corrupt
    // and moved to .bak): that case must take the exclusive-create path below
    // so concurrent boots cannot inject divergent credentials (issue #116).
    const isFreshCreate = !fs.existsSync(filePath);
    let secretGenerated = false;
    let passwordGenerated = false;

    if (needSecret && !stored.jwtSecret) {
      stored.jwtSecret = randomBytes(48).toString("base64");
      secretGenerated = true;
    }
    if (needPassword && !stored.adminPassword) {
      stored.adminPassword = randomBytes(12).toString("base64url");
      passwordGenerated = true;
    }

    if (secretGenerated || passwordGenerated) {
      stored.createdAt = stored.createdAt || new Date().toISOString();
      if (!isFreshCreate) {
        writeBootstrapFile(filePath, stored); // throws on read-only fs -> fail open below
      } else {
        try {
          createBootstrapFile(filePath, stored); // throws on read-only fs -> fail open below
        } catch (error) {
          if (!isEEXIST(error)) throw error;
          // A concurrent boot created the file between our read and write: it
          // won the race. Adopt its values and discard the locally generated
          // ones so every process injects identical credentials. Only fields
          // the winner is missing keep the local values and are persisted via
          // a follow-up update write.
          const winner = readBootstrapFile(filePath);
          if (winner.jwtSecret) stored.jwtSecret = winner.jwtSecret;
          if (winner.adminPassword) stored.adminPassword = winner.adminPassword;
          if (winner.createdAt) stored.createdAt = winner.createdAt;
          secretGenerated = needSecret && !winner.jwtSecret;
          passwordGenerated = needPassword && !winner.adminPassword;
          if (secretGenerated || passwordGenerated) writeBootstrapFile(filePath, stored);
        }
      }
    }

    if (needSecret && stored.jwtSecret) process.env.JWT_SECRET = stored.jwtSecret;
    if (needPassword && stored.adminPassword) {
      process.env.ADMIN_PASSWORD = stored.adminPassword;
      if (passwordGenerated) printFirstRunBanner(filePath, stored.adminPassword);
      else console.log(`LibreDB Studio: using generated admin credentials from ${filePath}`);
    }
  } catch (error) {
    // Fail open: leave env untouched so login surfaces the clear 503 (PR #106).
    console.warn(`LibreDB Studio: auth bootstrap skipped (${error instanceof Error ? error.message : String(error)})`);
  }
}
