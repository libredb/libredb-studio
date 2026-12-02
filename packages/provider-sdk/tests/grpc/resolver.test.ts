/**
 * The resolver of the SDK's lookup scheme (packages/provider-sdk/src/grpc/resolver.ts), built through grpc-js's own
 * `experimental.createResolver` with a recording listener: no socket and no channel. The channel's cases with real
 * sockets are in channel.test.ts.
 */
import { describe, expect, test } from "bun:test";
import type { LookupFunction } from "node:net";
import { experimental } from "@grpc/grpc-js";
import { DIAL_RECORD_KEY, DialRecord, LOOKUP_SCHEME, registerLookupResolver } from "../../src/grpc/resolver";

/** One turn of the event loop: the resolver handles every answer in a later turn. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

type Published = Parameters<experimental.ResolverListener>[0];

/** A resolver for `host`, its record holding `lookup`, and every result it published. */
function resolverOf(
  host: string,
  lookup: LookupFunction,
  onPublish: (resolver: experimental.Resolver) => void = () => undefined,
) {
  registerLookupResolver();
  const published: Published[] = [];
  const record = new DialRecord(lookup, host, 1);
  const holder: { resolver?: experimental.Resolver } = {};
  const resolver = experimental.createResolver(
    { scheme: LOOKUP_SCHEME, path: `${host}:1` },
    (result) => {
      published.push(result);
      onPublish(holder.resolver as experimental.Resolver);
      return true;
    },
    { [DIAL_RECORD_KEY]: record },
  );
  holder.resolver = resolver;
  return { resolver, published, record };
}

/** The addresses of a published value. */
const addressesOf = (result: Published): unknown =>
  result.ok
    ? result.value.map((endpoint) => endpoint.addresses.map((address) => address))
    : `error ${result.error.code}`;

describe("the lookup scheme's resolver", () => {
  test("a request while an answer is published is not a new lookup", async () => {
    let lookups = 0;
    const lookup: LookupFunction = (_hostname, _options, callback) => {
      lookups++;
      (callback as (...args: unknown[]) => void)(null, [{ address: "127.0.0.1", family: 4 }]);
    };
    // The listener asks again inside the publication, as grpc-js's pick_first does when every address failed.
    const { resolver, published } = resolverOf("db.invalid", lookup, (inside) => inside.updateResolution());
    resolver.updateResolution();
    // A lookup that answers at once is handled in a later turn, never inside updateResolution().
    expect(published).toHaveLength(0);
    await turn();
    await turn();
    expect({ lookups, published: published.map(addressesOf) }).toEqual({
      lookups: 1,
      published: [[[{ host: "127.0.0.1", port: 1 }]]],
    });
    // Once the publication is over, a request is a new question.
    resolver.updateResolution();
    await turn();
    expect(lookups).toBe(2);
  });

  test("destroy() forgets the answer in flight and the resolver asks again", async () => {
    const callbacks: Array<(...args: unknown[]) => void> = [];
    const lookup: LookupFunction = (_hostname, _options, callback) => {
      callbacks.push(callback as (...args: unknown[]) => void);
    };
    const { resolver, published, record } = resolverOf("db.invalid", lookup);
    resolver.updateResolution();
    // A second request while the first lookup is in flight is not a new question.
    resolver.updateResolution();
    expect(callbacks).toHaveLength(1);
    resolver.destroy();
    callbacks[0]?.(null, [{ address: "127.0.0.1", family: 4 }]);
    await turn();
    expect(published).toHaveLength(0);
    resolver.updateResolution();
    expect(callbacks).toHaveLength(2);
    callbacks[1]?.(null, [{ address: "127.0.0.2", family: 4 }]);
    await turn();
    expect(published.map(addressesOf)).toEqual([[[{ host: "127.0.0.2", port: 1 }]]]);
    expect(record.refusal()).toBeNull();
  });

  test("a literal is published once per life", async () => {
    const lookup: LookupFunction = () => {
      throw new Error("a literal reached the lookup");
    };
    const { resolver, published } = resolverOf("127.0.0.1", lookup);
    resolver.updateResolution();
    await turn();
    resolver.updateResolution();
    await turn();
    expect(published.map(addressesOf)).toEqual([[[{ host: "127.0.0.1", port: 1 }]]]);
    // grpc-js reuses the instance after its idle timeout: a destroy() starts a new life.
    resolver.destroy();
    resolver.updateResolution();
    await turn();
    expect(published).toHaveLength(2);
  });

  test("a resolver built without its channel's record throws", () => {
    registerLookupResolver();
    expect(() => experimental.createResolver({ scheme: LOOKUP_SCHEME, path: "db.invalid:1" }, () => true, {})).toThrow(
      "The gRPC resolver was built without its channel's dial record, so it resolves nothing: the installed grpc-js no longer hands a resolver its channel's options",
    );
  });
});
