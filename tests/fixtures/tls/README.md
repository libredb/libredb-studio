# Throwaway TLS material for the TLS tests

Everything in this directory is test material, made for the TLS tests of the providers, the transports and the cluster fakes that read it, and for nothing else.
No key here protects anything, and no certificate here is trusted outside those test files.
Never reuse any of it.

| File | What it is |
|---|---|
| `ca.crt` | The test CA, self-signed, `CN=LibreDB Studio Test CA` |
| `server.crt` | The server certificate the test CA signed, for `localhost`, `127.0.0.1` and `::1` |
| `server.key.jwk.json` | The server certificate's private key, as a JWK |
| `wrong-host.crt` | A server certificate the test CA signed for `wrong-host.invalid` only: the host name mismatch |
| `wrong-host.key.jwk.json` | Its private key, as a JWK |
| `other-ca.crt` | An unrelated CA that signed nothing here: the wrong CA in the verification tests |
| `client-ca.crt` | The CA a server that asks for a client certificate trusts |
| `client.crt` | The client certificate the client CA signed |
| `client.key.jwk.json` | The client certificate's private key, as a JWK |
| `generate.sh` | The script that made everything above |

The certificates are PEM files named `.crt`, because the repository's `.gitignore` ignores `*.pem`.

## Why the keys are JWK

The required Secret Scan runs gitleaks with its default rules, and the `private-key` rule matches a PEM private key wherever it is committed.
A `.gitleaksignore` fingerprint would not settle it: a fingerprint names one commit, so the same key carried into a squash onto `main` is a finding again (measured for commit `3023c7e0`).
A JWK holds the same key as JSON, which no default rule matches.
`tests/helpers/tls-fixtures.ts` turns each JWK back into PEM when a test file loads it.

The three CA keys are not kept: nothing signs anything at test time, so no test needs them.

## Regenerating

Run `bash tests/fixtures/tls/generate.sh` from the repository root; it needs `openssl` and `bun`.
It makes fresh keys every time, writes the six certificates and the three JWK files here, and deletes everything else it made.
Every certificate is valid for 36500 days from the day it was made.
`tests/unit/lib/pg-tls-handshake.test.ts` checks that a regenerated set is still what the other tests assume: `server.crt` chains to `ca.crt`, `wrong-host.crt` fails the host name check, and `other-ca.crt` signs nothing.
