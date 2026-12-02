/**
 * The facts of the RabbitMQ fixture seed the replays read: each seeded queue's and stream's virtual host, name and
 * type, and each seeded exchange's, projected from the seed itself (tests/live/rabbitmq-seed.ts), so the names have
 * one source. The captures under tests/fixtures were recorded from a broker that seed filled; the bodies it published
 * are the captures' own bytes, so only the names are read here.
 *
 * Importing the seed runs nothing: its run is guarded by `import.meta.main`.
 */
import {
  RABBITMQ_SEED_EXCHANGES as SEEDED_EXCHANGES,
  RABBITMQ_SEED_TABLE as SEEDED_QUEUES,
} from "../live/rabbitmq-seed";

export interface SeedQueue {
  readonly vhost: string;
  readonly name: string;
  readonly type: string;
}

export interface SeedExchange {
  readonly vhost: string;
  readonly name: string;
  readonly type: string;
}

export const RABBITMQ_SEED_TABLE: readonly SeedQueue[] = SEEDED_QUEUES.map(({ vhost, name, type }) => ({
  vhost,
  name,
  type,
}));

export const RABBITMQ_SEED_EXCHANGES: readonly SeedExchange[] = SEEDED_EXCHANGES.map(({ vhost, name, type }) => ({
  vhost,
  name,
  type,
}));
