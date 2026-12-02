/**
 * The package's function table: by engine id, then by the name the manifest states at a function slot. RabbitMQ's one
 * engine exports the reader of rabbitread's request form (`language.ts`). Studio's host calls a function of the table
 * on its server, never through the record.
 */
import { readRabbitMQAgentRequest } from "./language";

export const RABBITMQ_FUNCTIONS = Object.freeze({
  rabbitmq: Object.freeze({ rabbitmqAgentRequest: readRabbitMQAgentRequest }),
});
