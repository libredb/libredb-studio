/**
 * The package's entry: the provider record over RabbitMQ's manifest and its implementation, which reads the management
 * API over the SDK's text transport and a stream over AMQP 0-9-1, every socket through the egress service each call
 * hands it, and its function table (`functions.ts`): the reader of rabbitread's requests. Built once, so the
 * implementation's three limiter tables serve every session of the process.
 */
import { defineProvider } from "@libredb/provider-sdk/calls";
import manifest from "../libredb-provider.json" with { type: "json" };
import { RABBITMQ_FUNCTIONS } from "./functions";
import { rabbitmqProviderImpl } from "./provider";

export default defineProvider(manifest, rabbitmqProviderImpl(), RABBITMQ_FUNCTIONS);
