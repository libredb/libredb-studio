#!/usr/bin/env node
/**
 * Decide a version's release track: a release (x.y.z) or a release candidate (x.y.z-rc.N).
 *
 * The release chain publishes exactly these two shapes, lower case, with N from 1, and refuses
 * every other one before anything is published. Each publishing workflow asks this module
 * instead of testing the version itself, so one rule says what every channel does:
 *
 * - prerelease: whether the GitHub release is a prerelease that is never marked Latest.
 * - npm_dist_tag: the npm dist-tag the package is published under; a candidate goes to `next`
 *   so `npx @libredb/studio` keeps serving the last release.
 * - snap_channels: the Snap Store channels; a candidate goes to `candidate` only, and a release
 *   to `stable,candidate` so a person who installed a candidate moves on to the release.
 * - debian_version: the Version field of a Debian package; `~rc.N` sorts below the release it
 *   precedes, where `-rc.N` would sort above it.
 *
 * Usage: node scripts/release-track.mjs <version>
 * Prints the four values as `name=value` lines, the form $GITHUB_OUTPUT reads, and exits 2 with
 * the reason on stderr for a refused version or a wrong argument count. It imports nothing, so it
 * runs under a runner's own node before any install.
 *
 * Unit tested in tests/unit/scripts/release-track.test.ts.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

/** x.y.z without leading zeros, optionally followed by -rc.N with N from 1. */
const VERSION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-rc\.([1-9][0-9]*))?$/;

/**
 * The release track of one version.
 *
 * @param {string} version a version with no v prefix, such as "2.0.0" or "2.0.0-rc.1"
 * @returns {{prerelease: boolean, npm_dist_tag: string, snap_channels: string, debian_version: string}}
 * @throws {Error} when the version is neither a release nor a release candidate
 */
export function releaseTrack(version) {
  const match = VERSION_PATTERN.exec(version);
  if (!match) {
    throw new Error(
      `Version ${JSON.stringify(version)} is neither a release (x.y.z) nor a release candidate (x.y.z-rc.N, lower case, N from 1), the only two shapes the release chain publishes`,
    );
  }
  const [, major, minor, patch, candidate] = match;
  const release = `${major}.${minor}.${patch}`;
  if (candidate === undefined) {
    return { prerelease: false, npm_dist_tag: "latest", snap_channels: "stable,candidate", debian_version: release };
  }
  return {
    prerelease: true,
    npm_dist_tag: "next",
    snap_channels: "candidate",
    debian_version: `${release}~rc.${candidate}`,
  };
}

function main(args) {
  if (args.length !== 1) {
    process.stderr.write("Usage: node scripts/release-track.mjs <version>\n");
    process.exit(2);
  }
  let track;
  try {
    track = releaseTrack(args[0]);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  for (const [name, value] of Object.entries(track)) {
    process.stdout.write(`${name}=${value}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
