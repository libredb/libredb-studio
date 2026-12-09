/**
 * The SEED_CONFIG_PATH source: one seed file, read on every load. The operator loader's cache is the only cache
 * (Spec A, section 5.2 step 6), so this source keeps none of its own.
 */
import { createHash } from "crypto";
import { readFile } from "fs/promises";
import { logger } from "@/lib/logger";
import { entriesFromConfig, parseSeedConfigText, seedConfigFormatOf, unavailableFromConfig } from "./config-text";
import { OperatorSourceError, type OperatorLoadContext, type OperatorSource, type OperatorSourceResult } from "./types";

export const DEFAULT_SEED_CONFIG_PATH = "/app/config/seed-connections.yaml";

const ROUTE = "seed/sources/file";

/**
 * Paths already reported missing. A deployment that ships no seed file reads it again on every fill, so the
 * warning is logged once per path, and again only after the file has appeared and gone.
 */
const missingPathsLogged = new Set<string>();

interface LoadedSeedSummary {
  path: string;
  contentHash: string;
  connectionCount: number;
  unavailableCount: number;
}

/**
 * Last loaded file summary emitted to INFO logs. Repeated loads on the same unchanged file skip the INFO line so
 * periodic refreshes do not flood logs.
 */
let lastLoaded: LoadedSeedSummary | null = null;

/** `SEED_CONFIG_PATH` when non-empty (explicit), else the default path (not explicit). */
export function seedConfigPath(): { path: string; explicit: boolean } {
  const configured = process.env.SEED_CONFIG_PATH;
  return configured ? { path: configured, explicit: true } : { path: DEFAULT_SEED_CONFIG_PATH, explicit: false };
}

/** Clears the once-per-path "not found" log set and the last-loaded INFO log tracking state. */
export function resetFileSourceState(): void {
  missingPathsLogged.clear();
  lastLoaded = null;
}

async function loadFile(context: OperatorLoadContext): Promise<OperatorSourceResult> {
  const { path, explicit } = seedConfigPath();
  let raw: string;
  try {
    raw = await readFile(path, "utf-8");
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      // An error without a code is named by its name, so the message never reads "undefined".
      const reason = code ?? (err as Error).name;
      throw new OperatorSourceError("unreadable", `Cannot read seed config at ${path}: ${reason}`, { cause: err });
    }
    if (!missingPathsLogged.has(path)) {
      missingPathsLogged.add(path);
      logger.warn("Seed config file not found, seed connections disabled", { route: ROUTE, path });
    }
    if (lastLoaded?.path === path) {
      lastLoaded = null;
    }
    // An explicit path the operator named is shown as not found; the absent default file is a zero-config install.
    return { entries: [], unavailable: [], skips: [], notes: [], status: { state: explicit ? "missing" : "empty" } };
  }
  missingPathsLogged.delete(path);

  const config = parseSeedConfigText(raw, path, seedConfigFormatOf(path), context.literalValues);
  const contentHash = createHash("sha256").update(raw).digest("hex");
  const connectionCount = config.connections.length;
  const unavailableCount = config.unavailable.length;
  if (
    lastLoaded?.path !== path ||
    lastLoaded.contentHash !== contentHash ||
    lastLoaded.connectionCount !== connectionCount ||
    lastLoaded.unavailableCount !== unavailableCount
  ) {
    lastLoaded = { path, contentHash, connectionCount, unavailableCount };
    logger.info("Seed config loaded", {
      route: ROUTE,
      connectionCount,
      unavailableCount,
    });
  }
  const entries = entriesFromConfig(config, path, context.literalValues);
  return { entries, unavailable: unavailableFromConfig(config, path), skips: [], notes: [], status: { state: "ok" } };
}

export function createFileSource(): OperatorSource {
  return { name: "SEED_CONFIG_PATH", load: loadFile };
}
