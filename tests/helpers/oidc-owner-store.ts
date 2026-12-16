/**
 * OIDC sign-in over a real SQLite store, for the tests of who a user's storage rows are filed under: the real callback,
 * session, storage routes, encryption and store, with only the provider's discovery and code exchange and the cookie
 * jar replaced. Import it before any module that imports `next/headers` or `@/lib/oidc`, since its module mocks are
 * process-wide, and call `openOidcOwnerStore` once per test file.
 */
import { afterAll, beforeEach, expect, mock, spyOn } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { NextRequest } from "next/server";
import { getServerAuditBuffer } from "@/lib/audit";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import type { DatabaseConnection } from "@/lib/types";
import { cookieJar, installNextHeadersMock, requestHeaders, resetCookieJar } from "./next-cookie-jar";
import { BEARER_ISSUER, restoreBearerEnv, useBearerEnv } from "./oidc-bearer-provider";

export const ISSUER = BEARER_ISSUER;
export type Claims = Record<string, unknown>;

let nextClaims: Claims = {};
const realOidc = { ...(await import("@/lib/oidc")) };
mock.module("@/lib/oidc", () => ({
  ...realOidc,
  discoverProvider: async () => ({}),
  exchangeCode: async () => ({ claims: { iss: ISSUER, ...nextClaims }, idToken: "header.payload.signature" }),
}));
installNextHeadersMock();

const callbackRoute = await import("@/app/api/auth/oidc/callback/route");
const storageRoute = await import("@/app/api/storage/route");
const collectionRoute = await import("@/app/api/storage/[collection]/route");
const migrateRoute = await import("@/app/api/storage/migrate/route");
const { closeStorageProvider, getStorageProvider } = await import("@/lib/storage/factory");
const { resetStorageEncryptionKey } = await import("@/lib/storage/encryption");

const KEYS = [
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_ENCRYPTION_KEY",
  "STORAGE_LEGACY_OWNER_PROOF",
  "JWT_SECRET",
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "OIDC_AUTO_REDIRECT",
  "ADMIN_EMAIL",
  "ADMIN_PASSWORD",
  "USER_PASSWORD",
] as const;

/** The cookies of one browser, so a test can go back to a session after someone else signed in. */
export type Browser = Map<string, { value: string; options?: Record<string, unknown> }>;

const dir = mkdtempSync(join(tmpdir(), "libredb-oidc-owner-"));
const path = join(dir, "store.db");

/** Sets the environment for the whole file and empties the store, the jar and the audit buffer before each test. */
export function openOidcOwnerStore(): void {
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const jwtSecret = randomBytes(32).toString("base64url");
  // The store's one-time start-up lines and the audit channel are not what these tests read.
  const quiet = [
    spyOn(logger, "warn").mockImplementation(() => {}),
    spyOn(console, "log").mockImplementation(() => {}),
  ];

  beforeEach(async () => {
    restoreBearerEnv();
    useBearerEnv();
    for (const key of KEYS) delete process.env[key];
    process.env.STORAGE_PROVIDER = "sqlite";
    process.env.STORAGE_SQLITE_PATH = path;
    process.env.JWT_SECRET = jwtSecret;
    resetStorageEncryptionKey();
    clearRateLimitState();
    resetCookieJar();
    getServerAuditBuffer().clear();
    await store();
    sql("DELETE FROM user_storage");
    sql("DELETE FROM storage_owner_claims");
  });

  afterAll(async () => {
    await closeStorageProvider();
    restoreBearerEnv();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetStorageEncryptionKey();
    for (const spy of quiet) spy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });
}

export async function store() {
  const provider = await getStorageProvider();
  if (provider === null) throw new Error("the test's server store is off");
  return provider;
}

/** Run one statement past the provider, as a writer outside Studio would. */
export function sql(statement: string, ...values: string[]): void {
  const db = new Database(path);
  try {
    db.prepare(statement).run(...values);
  } finally {
    db.close();
  }
}

export function owners(): string[] {
  const db = new Database(path, { readonly: true });
  try {
    const rows = db.prepare("SELECT DISTINCT user_id FROM user_storage ORDER BY user_id").all();
    return (rows as { user_id: string }[]).map((row) => row.user_id);
  } finally {
    db.close();
  }
}

export function connection(id: string, password: string): DatabaseConnection {
  return {
    id,
    name: "Orders",
    type: "postgres",
    host: "db.internal",
    user: "app",
    password,
  } as unknown as DatabaseConnection;
}

/** One connection filed under `key` and sealed for it, as a release before the subject keys left it. */
export async function fileUnder(key: string, password: string, id = "c1"): Promise<void> {
  await (await store()).setCollection(key, "connections", [connection(id, password)]);
}

export function adminClaims(sub = "sub-admin"): Claims {
  return { sub, preferred_username: "kitchen-admin", realm_access: { roles: ["admin"] } };
}

/** The callback's redirect for a token with `claims`, in a fresh browser whose cookies then hold what it set. */
export async function callback(claims: Claims): Promise<string> {
  resetCookieJar();
  nextClaims = claims;
  const state = await realOidc.encryptState({ code_verifier: "verifier", state: "state", nonce: "nonce" });
  cookieJar.set("oidc-state", { value: state });
  const response = await callbackRoute.GET(
    new Request("http://localhost:3000/api/auth/oidc/callback?code=code&state=state"),
  );
  return response.headers.get("location") ?? "";
}

export async function signIn(claims: Claims): Promise<Browser> {
  expect(await callback(claims)).not.toContain("error=");
  return new Map(cookieJar);
}

export function openBrowser(browser: Browser): void {
  resetCookieJar();
  for (const [name, cookie] of browser) cookieJar.set(name, cookie);
}

/** A native client's request: its access token, and no cookie. */
export function useBearer(token: string): void {
  resetCookieJar();
  requestHeaders.set("authorization", `Bearer ${token}`);
}

export interface Answer {
  status: number;
  text: string;
  // oxlint-disable-next-line typescript/no-explicit-any -- a route's JSON, read by the assertions.
  body: any;
}

export async function answerOf(response: Response): Promise<Answer> {
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) };
}

export async function readStorage(): Promise<Answer> {
  return answerOf(await storageRoute.GET(new NextRequest("http://localhost/api/storage")));
}

function jsonRequest(url: string, method: string, body: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function saveConnections(list: unknown[]): Promise<Answer> {
  return answerOf(
    await collectionRoute.PUT(jsonRequest("http://localhost/api/storage/connections", "PUT", { data: list }), {
      params: Promise.resolve({ collection: "connections" }),
    }),
  );
}

export async function migrate(data: Record<string, unknown>): Promise<Answer> {
  return answerOf(await migrateRoute.POST(jsonRequest("http://localhost/api/storage/migrate", "POST", data)));
}

/** `POST /api/admin/storage-owners` from the browser of an administrator who just signed in. */
export async function decide(body: unknown, claims: Claims = adminClaims()): Promise<Answer> {
  await signIn(claims);
  const route = await import("@/app/api/admin/storage-owners/route");
  return answerOf(await route.POST(jsonRequest("http://localhost/api/admin/storage-owners", "POST", body)));
}

export async function ownerKeys(claims: Claims = adminClaims()): Promise<Answer> {
  await signIn(claims);
  const route = await import("@/app/api/admin/storage-owners/route");
  return answerOf(await route.GET(new Request("http://localhost/api/admin/storage-owners")));
}

/** `GET /api/storage/owner` for the session in the jar. */
export async function ownState(): Promise<Answer> {
  const route = await import("@/app/api/storage/owner/route");
  return answerOf(await route.GET(new Request("http://localhost/api/storage/owner")));
}

/** The audit events of owner decisions, oldest first, without the fields every event carries. */
export function ownerEvents(): Record<string, unknown>[] {
  return getServerAuditBuffer()
    .getAll()
    .filter((event) => (event.type as string) === "storage_owner_claim")
    .map(({ id: _id, timestamp: _timestamp, type: _type, ...event }) => event);
}
