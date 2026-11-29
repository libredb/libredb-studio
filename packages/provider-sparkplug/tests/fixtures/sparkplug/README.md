# The Sparkplug B capture

`plant.json` holds what Eclipse Mosquitto sent, byte for byte, while the fixture of
`tests/fixtures/docker/` was running. `tests/integration/sparkplug-provider.test.ts` replays those
packets over a loopback socket, so the provider's own parser, fold and row builder run against
the bytes a real broker produced rather than against bytes a test wrote.

| field | what it is |
|---|---|
| `broker` | the image digest the packets came from; a test holds the capture to it |
| `publisher` | the edge node that produced them, `tests/fixtures/docker/publisher.py` |
| `capturedAt` | the day it was taken |
| `topics` | every topic in the capture, sorted; a test names the eight that must be there |
| `packets` | each PUBLISH as `{ topic, hex }`, the whole packet and not only its payload |

## Why the capture decodes nothing

The recorder that took it subscribed as MQTT 5, which is the version the provider connects with,
and wrote the raw bytes down. It read no payload and knew no Sparkplug field number. Together
with the publisher's own declaration (`tests/fixtures/docker/README.md`), that means neither end
of this fixture shares code with the provider that reads it.

## Frozen evidence

The capture is frozen: the recorder stayed in Studio's repository when the provider moved into
this package, and nothing here retakes it. It refused to write an empty capture, and the
integration test holds the capture to its broker digest and to the eight topics it names, so a
fixture with no packets cannot let an assertion pass on no evidence at all.

## The reference payload

`tahu-datatypes.json` is one payload that Eclipse Tahu `sparkplug-payload` 1.0.3 encoded, with
every datatype the provider reads. `tests/unit/reference-encoder.test.ts` reads it
through the production path and imports Tahu nowhere, so the test cannot drift with the package.

It carries its own `regenerateWith`, and `record-tahu-datatypes.mjs` beside it is the script
those lines run: Tahu is installed in a scratch directory, never here, so the reference encoder
never becomes a dependency of this repository. A recording no one can re-make is a recording
the repository owns without understanding.

Three facts measured against that package on 2026-10-13 and checked again on 2026-10-15, with
the bytes read by a parser that is not Tahu's: Int8 -1 arrives as `int_value` 4294967295,
Int16 -32768 as 4294934528, and UInt32 travels in `long_value` rather than `int_value`. Each of
them produces a wrong NUMBER rather than an error if a decoder reads the field that is set.
