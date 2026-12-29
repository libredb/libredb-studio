/**
 * Live check that the provider installer's two pins still match what they were pinned from (#3538).
 *
 * The verifier (src/lib/provider-install/verify.ts) checks registry signatures with the npm registry keys pinned in
 * `src/lib/provider-install/npm-keys.json` and Sigstore bundles with the trusted root pinned in
 * `src/lib/provider-install/sigstore-trusted-root.json`. Both are read offline, so a rotation upstream passes every unit
 * test while the installer refuses every new version; this check is what notices the drift.
 *
 * - P1: `GET https://registry.npmjs.org/-/npm/v1/keys` answers the pinned keys document, compared as parsed JSON.
 * - P2: the `trusted_root.json` target of Sigstore's TUF repository has the pin's sha256 and length, and the target
 *   file of that hash holds the pin's bytes. The target is found the way a TUF client walks the repository: the
 *   snapshot version from `timestamp.json`, the targets version from `<n>.snapshot.json`, the target's hash from
 *   `<n>.targets.json`, the bytes from `targets/<sha256>.trusted_root.json`. The metadata signatures are not verified
 *   here: this is a drift check, and any answer other than the pin's fails it, so a forged answer cannot pass it.
 *
 * Every request is a read-only GET. It prints one line per case, `ok   <case>` or `FAIL <case>` with the reason, and
 * exits non-zero when any case failed. A request that fails is raised with its URL.
 *
 * It is NOT in `bun run test`: the runner excludes `tests/live/` by name (`EXCLUDED` in `tests/runner/discover.ts`).
 *
 *   bun tests/live/provider-install-pins-live.ts
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import pinnedKeys from "@/lib/provider-install/npm-keys.json";
import pinnedRoot from "@/lib/provider-install/sigstore-trusted-root.json";

const NPM_KEYS_URL = "https://registry.npmjs.org/-/npm/v1/keys";
const TUF_REPOSITORY = "https://tuf-repo-cdn.sigstore.dev";
const PINNED_ROOT_PATH = new URL("../../src/lib/provider-install/sigstore-trusted-root.json", import.meta.url);

async function get(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} answered ${response.status} ${response.statusText}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function getJson(url: string): Promise<any> {
  return JSON.parse(new TextDecoder().decode(await get(url)));
}

const failures: string[] = [];

function report(name: string, problem: string | null): void {
  if (problem === null) {
    console.log(`ok   ${name}`);
    return;
  }
  failures.push(name);
  console.log(`FAIL ${name}: ${problem}`);
}

const liveKeys = await getJson(NPM_KEYS_URL);
report(
  "P1 the npm registry keys are the pinned keys",
  isDeepStrictEqual(liveKeys, pinnedKeys)
    ? null
    : `${NPM_KEYS_URL} answered ${JSON.stringify(liveKeys)}; update src/lib/provider-install/npm-keys.json from it after review`,
);

const pinnedBytes = new Uint8Array(await Bun.file(PINNED_ROOT_PATH).arrayBuffer());
const pinnedSha256 = createHash("sha256").update(pinnedBytes).digest("hex");
const timestamp = await getJson(`${TUF_REPOSITORY}/timestamp.json`);
const snapshot = await getJson(`${TUF_REPOSITORY}/${timestamp.signed.meta["snapshot.json"].version}.snapshot.json`);
const targets = await getJson(`${TUF_REPOSITORY}/${snapshot.signed.meta["targets.json"].version}.targets.json`);
const target = targets.signed.targets["trusted_root.json"];
const liveBytes = await get(`${TUF_REPOSITORY}/targets/${target.hashes.sha256}.trusted_root.json`);
report(
  "P2 Sigstore's TUF trusted_root.json target is the pinned trusted root",
  target.hashes.sha256 === pinnedSha256 &&
    target.length === pinnedBytes.length &&
    Buffer.from(liveBytes).equals(Buffer.from(pinnedBytes)) &&
    isDeepStrictEqual(JSON.parse(new TextDecoder().decode(liveBytes)), pinnedRoot)
    ? null
    : `the target is sha256 ${target.hashes.sha256}, ${target.length} bytes; the pin is sha256 ${pinnedSha256}, ${pinnedBytes.length} bytes; update src/lib/provider-install/sigstore-trusted-root.json from the target after review`,
);

if (failures.length > 0) process.exit(1);
