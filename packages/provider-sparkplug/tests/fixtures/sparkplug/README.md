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

The capture is frozen: the recorder was Studio's and left with Studio's legacy provider when the
provider moved into this package, and nothing here retakes it. It refused to write an empty capture, and the
integration test holds the capture to its broker digest and to the eight topics it names, so a
fixture with no packets cannot let an assertion pass on no evidence at all.

## The reference payload

`tahu-datatypes.json` is one payload that Eclipse Tahu `sparkplug-payload` 1.0.3 encoded, with
every datatype the provider reads. `tests/unit/reference-encoder.test.ts` reads it
through the production path and imports Tahu nowhere, so the test cannot drift with the package.

It carries its own `regenerateWith`, and the recorder those lines run is below, kept as text
rather than as a module of this package: it loads Tahu from the directory it runs in, and Tahu is
installed in a scratch directory, never here, so the reference encoder never becomes a dependency
of this package. A recording no one can re-make is a recording the package owns without
understanding.

Save it as `record.mjs` in the scratch directory and run it there. It prints the payload hex as
one field, `hex`, not the file: paste it into the file's `payloadHex`, since the file carries six
more fields that redirecting the output over it would destroy.

```js
import { createRequire } from "node:module";
const require = createRequire(`${process.cwd()}/`);
const payload = require("sparkplug-payload").get("spBv1.0");
const TS = 1700000000000;
const metrics = [
  { name: "Int8Min", alias: 1, timestamp: TS, type: "Int8", value: -1 },
  { name: "Int16Min", alias: 2, timestamp: TS, type: "Int16", value: -32768 },
  { name: "Int32Neg", alias: 3, timestamp: TS, type: "Int32", value: -1 },
  { name: "UInt8Max", alias: 4, timestamp: TS, type: "UInt8", value: 255 },
  { name: "UInt32Max", alias: 5, timestamp: TS, type: "UInt32", value: 4294967295 },
  { name: "Int64Neg", alias: 6, timestamp: TS, type: "Int64", value: -5 },
  { name: "UInt64Max", alias: 7, timestamp: TS, type: "UInt64", value: "18446744073709551615" },
  { name: "DoubleOne", alias: 8, timestamp: TS, type: "Double", value: 42.5 },
  { name: "FloatOne", alias: 9, timestamp: TS, type: "Float", value: 1.5 },
  { name: "BoolTrue", alias: 10, timestamp: TS, type: "Boolean", value: true },
  { name: "TextOne", alias: 11, timestamp: TS, type: "String", value: "NIGHT-SHIFT" },
];
console.log(
  JSON.stringify({ hex: Buffer.from(payload.encodePayload({ timestamp: TS, seq: 0, metrics })).toString("hex") }),
);
```

Three facts measured against that package on 2026-10-13 and checked again on 2026-10-15, with
the bytes read by a parser that is not Tahu's: Int8 -1 arrives as `int_value` 4294967295,
Int16 -32768 as 4294934528, and UInt32 travels in `long_value` rather than `int_value`. Each of
them produces a wrong NUMBER rather than an error if a decoder reads the field that is set.
