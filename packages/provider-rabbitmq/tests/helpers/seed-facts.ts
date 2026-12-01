/**
 * The facts of Studio's RabbitMQ fixture seed the replays read: each seeded queue's and stream's virtual host, name and
 * type, and each seeded exchange's, copied from Studio's live seed (tests/live/rabbitmq-seed.ts) at the parent of the
 * move. The captures under tests/fixtures were recorded from a broker that seed filled; the bodies it published are
 * the captures' own bytes, so only the names travel here.
 */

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

export const RABBITMQ_SEED_TABLE: readonly SeedQueue[] = [
  {
    vhost: "/",
    name: "st-orders",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-events",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-routes",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-amqp10",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-spoof",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-uuid-key",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-hostile-headers",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-buffer-shape",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-g2-poison-mid",
    type: "stream",
  },
  {
    vhost: "/",
    name: "g9-poison",
    type: "stream",
  },
  {
    vhost: "/",
    name: "h1-props",
    type: "stream",
  },
  {
    vhost: "/",
    name: "h3-solo",
    type: "stream",
  },
  {
    vhost: "/",
    name: "h3-wide",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-restricted",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-invoices-0",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-invoices-1",
    type: "stream",
  },
  {
    vhost: "/",
    name: "st-invoices-2",
    type: "stream",
  },
  {
    vhost: "billing",
    name: "st-billing-audit",
    type: "stream",
  },
  {
    vhost: "/",
    name: "q-classic-orders",
    type: "classic",
  },
  {
    vhost: "/",
    name: "q-classic-empty",
    type: "classic",
  },
  {
    vhost: "/",
    name: "q-classic-dead",
    type: "classic",
  },
  {
    vhost: "/",
    name: "q-quorum-payments",
    type: "quorum",
  },
  {
    vhost: "/",
    name: "q-quorum-nodlx",
    type: "quorum",
  },
  {
    vhost: "/",
    name: "q-canary",
    type: "classic",
  },
  {
    vhost: "billing",
    name: "q-billing-invoices",
    type: "classic",
  },
  {
    vhost: "billing",
    name: "q-billing-ledger",
    type: "quorum",
  },
];

export const RABBITMQ_SEED_EXCHANGES: readonly SeedExchange[] = [
  {
    vhost: "/",
    name: "dlx",
    type: "fanout",
  },
  {
    vhost: "/",
    name: "ex-direct",
    type: "direct",
  },
  {
    vhost: "/",
    name: "ex-fanout",
    type: "fanout",
  },
  {
    vhost: "/",
    name: "ex-topic",
    type: "topic",
  },
  {
    vhost: "/",
    name: "ex-headers",
    type: "headers",
  },
  {
    vhost: "/",
    name: "ex-internal",
    type: "direct",
  },
  {
    vhost: "/",
    name: "ex-with-ae",
    type: "direct",
  },
  {
    vhost: "/",
    name: "ex-routes-direct",
    type: "direct",
  },
  {
    vhost: "/",
    name: "ex-routes-topic",
    type: "topic",
  },
  {
    vhost: "/",
    name: "st-invoices",
    type: "direct",
  },
];
