/**
 * Every refusal's KIND, not its message.
 *
 * A message can be rewritten without breaking anything. A kind cannot: Studio answers a connection failure as one that
 * may be retried, a query failure as a request that was wrong, and a configuration failure as a setting to change, so a
 * refusal raised in the wrong kind sends a user to the wrong place, and one raised as no kind at all reaches Studio as
 * an unexpected failure. These assertions read the kind as Studio's core reads it, off the record each refusal crosses
 * the contract with.
 */
import { describe, expect, test } from "bun:test";
import { decodePayload, PayloadRefused } from "../../src/decode";
import { encodeSubscribe, mqttString, varint } from "../../src/encoder";
import { SparkplugQueryError } from "../../src/errors";
import { parseReadQuery } from "../../src/request";
import { ReadState } from "../../src/state";
import { callContext, openContext, opened, recordOf, rejection, served } from "../helpers/served";

const reader = async () => ({ state: new ReadState(), endReason: "budget", messagesSeen: 0, bytesSeen: 0 });

function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown, but a refusal was expected");
}

/** A payload that declares a two-gigabyte field in sixteen bytes. */
const hostile = new Uint8Array([0x12, 0xff, 0xff, 0xff, 0xff, 0x07, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

describe("a read request's refusals are query errors, so their sentence can reach a user", () => {
  test.each([['{"seconds":0}'], ['{"rebirth":true}'], ["[1]"], ['{"edgenode":"E1"}']])("%s", (text) => {
    expect(thrown(() => parseReadQuery(text))).toBeInstanceOf(SparkplugQueryError);
  });
});

describe("the KIND of an open's refusal decides what the panel tells a user to do", () => {
  const kindFor = async (endReason: string) => {
    const refusing = async () => ({ state: new ReadState(), endReason, messagesSeen: 0, bytesSeen: 0 });
    return recordOf(await rejection(served(refusing).open(openContext())));
  };

  test.each([["dial-failed"], ["connect-refused"]])(
    "%s is a connection failure, because no session was ever open",
    async (endReason) => {
      expect(await kindFor(endReason)).toEqual({ kind: "connection" });
    },
  );

  test.each([["subscription-refused"], ["wildcards-unavailable"]])(
    "%s stays a query failure, because the connection opened and it is this READ that was refused",
    async (endReason) => {
      expect(await kindFor(endReason)).toEqual({ kind: "query" });
    },
  );
});

describe("a connection's own refusals are configuration errors, which is a different thing", () => {
  test.each([
    [{ host: "" }, "an empty broker address"],
    [{ port: 0 }, "a port outside 1 to 65,535"],
    [{ database: "plant/line1" }, "a group name that cannot be a filter"],
  ])("%o is refused as a configuration error (%s)", async (connection) => {
    expect(recordOf(await rejection(served(reader).open(openContext({ connection }))))).toEqual({ kind: "config" });
  });

  test("a build with no transport dials for itself, and a name no resolver answers is a connection failure", async () => {
    // The helper's egress answers `broker.invalid` as the resolver answers a name it does not know (RFC 6761 reserves
    // .invalid so that none does), so this is the product's own dial ending in `dial-failed`.
    const error = await rejection(served().open(openContext()));
    expect(recordOf(error)).toEqual({ kind: "connection" });
    expect((error as Error).message).toContain("broker.invalid:1883");
  });
});

describe("a payload refusal is a query error AND an instance of itself", () => {
  test("it is a query error, an instance of itself, and carries the bound it hit as a field", () => {
    const error = thrown(() => decodePayload(hostile));
    expect(error).toBeInstanceOf(SparkplugQueryError);
    expect(error).toBeInstanceOf(PayloadRefused);
    expect((error as Error).constructor.name).toBe("PayloadRefused");
    expect((error as Error).name).toBe("PayloadRefused");
    expect((error as PayloadRefused).reason).toBe("field-too-large");
    expect(new SparkplugQueryError("something else")).not.toBeInstanceOf(PayloadRefused);
  });

  test("a payload refusal from the reader survives the open as the query kind, in its own words", async () => {
    const refusing = async () => {
      throw new PayloadRefused("depth-cap", "nesting deeper than 32 messages");
    };
    const error = await rejection(served(refusing).open(openContext()));
    expect(recordOf(error)).toEqual({ kind: "query" });
    expect((error as Error).message).toBe("nesting deeper than 32 messages");
  });

  test("a payload refusal from the reader survives a console read as the query kind", async () => {
    let reads = 0;
    const second = async () => {
      reads++;
      if (reads === 1) return reader();
      throw new PayloadRefused("depth-cap", "nesting deeper than 32 messages");
    };
    const { provider, handle } = await opened(second);
    const error = await rejection(
      provider.console.execute(handle, { statement: "{}", page: { limit: 10, offset: 0 } }, callContext()),
    );
    expect(recordOf(error)).toEqual({ kind: "query" });
  });

  test("THE BOUNDARY IS SELECTIVE: an unrelated error passes through unchanged", async () => {
    // A TypeError from a programming mistake is not a query that failed, and dressing it as one sends a developer
    // looking at the broker.
    const mistake = new TypeError("this is a programming mistake, not a refusal");
    const broken = async () => {
      throw mistake;
    };
    const error = await rejection(served(broken).open(openContext()));
    expect(error).toBe(mistake);
    expect(recordOf(error)).toBeUndefined();
  });
});

describe("THE FOURTH SCOPE: our own defect has none, and is not dressed as a failure", () => {
  /*
   * A value OUR OWN CODE could not legitimately produce, reaching our own function: a variable byte integer outside 0
   * to 268,435,455, a string past 65,535 bytes, or a subscribe with no filters. They are this provider building a
   * packet wrongly, so they keep their own clothes.
   */
  test.each([
    ["a variable byte integer below zero", () => varint(-1)],
    ["a variable byte integer past the maximum", () => varint(268_435_456)],
    ["a variable byte integer that is not whole", () => varint(1.5)],
    ["a string past 65,535 bytes", () => mqttString("a".repeat(65_536))],
    ["a subscribe with no filters", () => encodeSubscribe(1, [])],
  ])("%s is a RangeError and is NOT converted", (_name, call) => {
    const error = thrown(call);
    expect(error).toBeInstanceOf(RangeError);
    expect(error).not.toBeInstanceOf(SparkplugQueryError);
  });

  test("and the contrast: a bound the WIRE tripped IS a query failure", () => {
    expect(thrown(() => decodePayload(hostile))).toBeInstanceOf(SparkplugQueryError);
    expect(thrown(() => varint(-1))).not.toBeInstanceOf(SparkplugQueryError);
  });
});
