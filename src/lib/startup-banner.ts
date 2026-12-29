/**
 * Standalone boot banner: one short human-readable block naming the version,
 * the local URL and the repository. Printed from instrumentation.register(),
 * which only runs when this app boots its own Next.js server - so the banner
 * is standalone-only by construction and needs no extra gate.
 *
 * console.log on purpose, not the app logger (which emits structured JSON):
 * this block is for a human reading `docker logs`, same idiom as the first-run
 * credentials banner in auth-bootstrap.ts. Nothing here touches the network -
 * the star invitation is a static line, never a live count.
 *
 * With PASSKEY_ORIGIN set, one more line names the origin to open for passkeys,
 * or why they are unavailable: the URL above is often 127.0.0.1, where browsers
 * never offer passkeys, and the reason never quotes the value.
 *
 * The memory line says what the server may take, since a container without a
 * limit sizes its heap by the whole machine.
 *
 * Set LIBREDB_NO_BANNER=1 (or true) to silence it.
 */

import { getAppVersion } from "@/lib/app-version";
import { REPO_URL } from "@/lib/community/repo";
import { passkeyAvailability, passkeyOriginIsSet } from "@/lib/passkey/config";
import { memoryLines, readServerMemory } from "@/lib/server-memory";

const DEFAULT_PORT = "3000";
const DEFAULT_HOST = "127.0.0.1";

function isSuppressed(): boolean {
  const value = (process.env.LIBREDB_NO_BANNER ?? "").trim().toLowerCase();
  return value === "1" || value === "true";
}

/**
 * The URL the server actually answers on. The bind address comes from
 * HOSTNAME — the same variable bin/studio.js forwards to the standalone
 * server — so a non-loopback bind prints a usable URL instead of a
 * hardcoded localhost that only works on loopback. Wildcards print a
 * loopback URL (the same convention as bin/lib/launcher-utils.mjs).
 */
function resolveUrl(): string {
  const port = (process.env.PORT ?? "").trim();
  let host = (process.env.HOSTNAME ?? "").trim();
  if (!host) host = DEFAULT_HOST;
  if (host === "0.0.0.0") host = DEFAULT_HOST;
  else if (host === "::" || host === "[::]") host = "[::1]";
  else if (host.includes(":") && !host.startsWith("[")) host = `[${host}]`;
  return `http://${host}:${port || DEFAULT_PORT}`;
}

/** The passkey line, or none when the operator has not asked for passkeys. */
function passkeyLines(): string[] {
  if (!passkeyOriginIsSet()) return [];
  const availability = passkeyAvailability();
  if (availability.state === "ready") return [`Passkeys  ->  ${availability.origin}`];
  return [`Passkeys are unavailable: ${availability.reason}`];
}

/**
 * Print the boot banner. Never throws: a failure here must not break boot.
 */
export function printStartupBanner(): void {
  try {
    if (isSuppressed()) return;

    // Absent in unbuilt contexts; drop the token rather than print "undefined".
    const version = getAppVersion();
    const title = version ? `LibreDB Studio ${version}` : "LibreDB Studio";

    console.log(
      [
        "",
        `${title}  ->  ${resolveUrl()}`,
        ...passkeyLines(),
        ...memoryLines(readServerMemory()),
        "",
        "  Star the project if it helps you:",
        `  ${REPO_URL}`,
        "",
      ].join("\n"),
    );
  } catch {
    // A banner is never worth a failed boot - stay silent and carry on.
  }
}
