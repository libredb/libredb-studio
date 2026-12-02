/**
 * The gRPC channel and its option set, for the legacy gRPC engines. The code is the SDK's gRPC entry
 * (`@libredb/provider-sdk/grpc`, packages/provider-sdk/src/grpc/channel.ts), re-exported here under the names each
 * engine imports until it moves into its package, except `openGrpcChannel` and its config, which this binding gives
 * Studio's egress rule: the SDK's channel takes its caller's lookup source, and here that source is core's socket rule
 * (`socketEgress`) under the process's egress decision, with link-local and metadata addresses always refused, as for
 * every package dial. A blocked literal is refused when the channel opens, and every address a name resolves to is
 * checked by the lookup before the channel dials it. Every refusal is core's `DatabaseConfigError` in core's sentence,
 * marked not-sent where it is raised, both the one the source throws and the one the lookup calls back with. The
 * decision is read at each open, so no engine threads it and none can open a channel outside the rule. This binding,
 * and its place among the egress decision's importers, leave with the last legacy gRPC engine. Server-only.
 */
import type { LookupFunction } from "node:net";
import {
  type GrpcChannel,
  openGrpcChannel as openSdkGrpcChannel,
  type GrpcChannelConfig as SdkGrpcChannelConfig,
} from "@libredb/provider-sdk/grpc";
import { egressDecision } from "@/lib/db/egress-decision";
import { markNotSent } from "@/lib/db/errors";
import { socketEgress } from "@/lib/db/http/egress-policy";

export {
  type GrpcBidiStream,
  type GrpcCall,
  type GrpcChannel,
  type GrpcServerStream,
  type GrpcServerStreamLimits,
  grpcChannelOptions,
} from "@libredb/provider-sdk/grpc";

/** The SDK's channel config without its lookup source, which this binding states. */
export type GrpcChannelConfig = Omit<SdkGrpcChannelConfig, "lookup">;

/** The SDK's channel, its every dial under Studio's egress rule. */
export function openGrpcChannel(config: GrpcChannelConfig): GrpcChannel {
  return openSdkGrpcChannel({ ...config, lookup: coreLookup });
}

/**
 * Core's lookup source for one channel, asked once when it opens with the target's bare host: the process's decision
 * and the socket rule with link-local refusal on, which throws for a literal it refuses and otherwise answers the
 * lookup that checks every DNS answer. Each refusal is marked not-sent where it is raised.
 */
function coreLookup(host: string): LookupFunction {
  let lookup: LookupFunction | undefined;
  try {
    lookup = socketEgress(host, { refusesLinkLocal: true }, egressDecision());
  } catch (error) {
    markNotSent(error);
    throw error;
  }
  if (lookup === undefined) {
    throw new Error("Core's socket rule answered no lookup with link-local refusal on, a host defect.");
  }
  const checked = lookup;
  return (hostname, options, callback) => {
    checked(hostname, options, (error, ...answer) => {
      if (error !== null) markNotSent(error);
      (callback as (...args: unknown[]) => void)(error, ...answer);
    });
  };
}
