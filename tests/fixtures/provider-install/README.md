# Recorded npm registry responses for the provider installer's verifier

The verifier's unit tests (`tests/unit/lib/provider-install/verify.test.ts`) read these files offline.
The strict tar reader's tests (`tests/unit/lib/provider-install/tarball.test.ts`) read `provider-redis-0.1.4.tgz` as a real published tarball.
Every file except the two `tampered-` files, the three packuments and the catalog and set documents is a registry response recorded byte for byte with a read-only GET, on 2026-12-14 where the table names no other day.
The packuments are recorded the same way, then cut down to what the verifier reads (below).

| File | What it is |
|---|---|
| `packument-provider-<engine>.json` | The packument of `@libredb/provider-redis`, `-opcua` and `-db2`, cut down to its `name`, each version's `time`, and each version's `name`, `version`, `dist` and `_npmUser` without its `email` |
| `provider-<engine>-<version>.tgz` | The tarball of redis 0.1.4, 0.1.1, 0.1.0 and 0.0.0-stage, opcua 0.1.4 and db2 0.1.4 |
| `attestations-provider-<engine>-<version>.json` | The attestations document of each of those versions but 0.0.0-stage, for which the registry answers 404 |
| `attestations-sigstore-verify-4.1.5.json` | The attestations document of `@sigstore/verify` 4.1.5: a valid provenance whose signer is another repository's release workflow |
| `provider-catalog-1.1.0.tgz`, `attestations-provider-catalog-1.1.0.json` | The tarball and the attestations document of `@libredb/provider-catalog` 1.1.0, its first published version, recorded on 2027-01-02: a catalog whose own provenance verifies, with rows for redis 0.1.1 to 0.1.4 |
| `tampered-provider-redis-0.1.4.tgz` | The redis 0.1.4 tarball with byte 100 flipped by XOR 1 |
| `tampered-attestations-provider-redis-0.1.4.json` | The redis 0.1.4 attestations document with byte 10 of the SLSA statement's decoded payload flipped by XOR 1 |
| `catalog-1.3.0.json`, `catalog-1.3.1.json` | Two versions of a provider catalog, `catalog.json` of `@libredb/provider-catalog`, written by hand, not recorded: they hold the recorded versions alone |

A served packument also holds each package's readme and each publisher's email; neither is read by the verifier, so neither is kept.

## How they were fetched

Each command ran from an empty scratch directory.

```sh
R=https://registry.npmjs.org
for p in redis opcua db2; do curl -sSf -o packument-provider-$p.json "$R/@libredb%2fprovider-$p"; done
python3 -I -c '
import json, sys
for path in sys.argv[1:]:
    d = json.load(open(path))
    versions = {v: {"name": m["name"], "version": m["version"], "dist": m["dist"],
                    "_npmUser": {k: m["_npmUser"][k] for k in ("name", "trustedPublisher") if k in m["_npmUser"]}}
                for v, m in d["versions"].items()}
    out = {"name": d["name"], "time": {v: d["time"][v] for v in versions}, "versions": versions}
    open(path, "w").write(json.dumps(out, separators=(",", ":")))
' packument-provider-*.json
for pv in redis:0.1.4 redis:0.1.1 redis:0.1.0 redis:0.0.0-stage opcua:0.1.4 db2:0.1.4; do
  p=${pv%%:*}; v=${pv#*:}
  curl -sSf -o provider-$p-$v.tgz "$R/@libredb/provider-$p/-/provider-$p-$v.tgz"
  curl -sS -o attestations-provider-$p-$v.json "$R/-/npm/v1/attestations/@libredb%2fprovider-$p@$v"
done
curl -sSf -o provider-catalog-1.1.0.tgz "$R/@libredb/provider-catalog/-/provider-catalog-1.1.0.tgz"
curl -sSf -o attestations-provider-catalog-1.1.0.json "$R/-/npm/v1/attestations/@libredb%2fprovider-catalog@1.1.0"
curl -sSf -o attestations-sigstore-verify-4.1.5.json "$R/-/npm/v1/attestations/@sigstore%2fverify@4.1.5"
```

The 404 body recorded for `attestations-provider-redis-0.0.0-stage.json` was deleted, since the packument lists no attestations for that version.

The two tampered files were written from the recorded ones with Node.js:

```sh
node -e '
const fs = require("fs");
const t = fs.readFileSync("provider-redis-0.1.4.tgz"); t[100] ^= 1; fs.writeFileSync("tampered-provider-redis-0.1.4.tgz", t);
const a = JSON.parse(fs.readFileSync("attestations-provider-redis-0.1.4.json", "utf8"));
const p = a.attestations.find((x) => x.predicateType === "https://slsa.dev/provenance/v1");
const b = Buffer.from(p.bundle.dsseEnvelope.payload, "base64"); b[10] ^= 1; p.bundle.dsseEnvelope.payload = b.toString("base64");
fs.writeFileSync("tampered-attestations-provider-redis-0.1.4.json", JSON.stringify(a));'
```

## The pins the tests use

The tests verify with the pins in `src/lib/provider-install/`, not with a copy here.
`npm-keys.json` is `curl -sSf -o npm-keys.json https://registry.npmjs.org/-/npm/v1/keys`, recorded the same day.
`sigstore-trusted-root.json` is Sigstore's TUF target `trusted_root.json`, sha256 `6494e21ea73fa7ee769f85f57d5a3e6a08725eae1e38c755fc3517c9e6bc0b66`, 6,787 bytes.
Its hash was read from TUF metadata that `@sigstore/tuf` 5.0.2 verified from its embedded root (`getTrustedRoot({ cachePath })`, targets version 14), and its bytes were fetched with `curl -sSf -o sigstore-trusted-root.json https://tuf-repo-cdn.sigstore.dev/targets/6494e21ea73fa7ee769f85f57d5a3e6a08725eae1e38c755fc3517c9e6bc0b66.trusted_root.json`.
`tests/live/provider-install-pins-live.ts` compares both pins with what the registry and the TUF repository serve today, and fails on drift.

## The catalog documents

The installer's tests (`tests/unit/scripts/providers-install.test.ts`) pack each catalog document into a catalog package with `tests/helpers/provider-install-registry.ts`, which signs its packument with a key it generates.
Both hold a row for redis 0.1.4, 0.1.1 and 0.1.0, opcua 0.1.4 and db2 0.1.4, each with the integrity and `unpackedSize` its recorded packument states and the engines, `native` and `stateDirectory` its tarball's own files state.
`catalog-1.3.0.json` is sequence 14 and withdraws nothing; `catalog-1.3.1.json` is sequence 15 and withdraws redis 0.1.1.
The redis 0.0.0-stage placeholder has no row in either.
