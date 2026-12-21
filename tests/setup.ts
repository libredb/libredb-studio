/**
 * Global test setup — preloaded before every test file via bunfig.toml
 */
import { afterEach } from "bun:test";

// ─── Environment Variables ──────────────────────────────────────────────────
process.env.JWT_SECRET = "test-jwt-secret-for-unit-tests-32ch";
process.env.ADMIN_EMAIL = "admin@libredb.org";
process.env.ADMIN_PASSWORD = "LibreDB.2026";
process.env.USER_EMAIL = "user@libredb.org";
process.env.USER_PASSWORD = "LibreDB.2026";
process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
(process.env as Record<string, string>).NODE_ENV = "test";
/*
  Deleted rather than set, because there is no value that means "the shipped measurements" —
  the variable's own absence is what means it.

  The lines above pin a developer's `.env` out of the way so a local credential cannot decide a
  test's outcome. This one is the same rule for the agent's model tuning, and it is here because
  the consequence is worse than a wrong assertion: a mounted document adds its models to the
  merged register, two pinned tables in `model-resolution-table.test.ts` stop covering it, and
  the suite goes red on a machine whose code is fine. The pre-commit hook runs that suite, so
  the operator feature Studio ships would block committing to Studio.
*/
delete process.env.AGENT_MODEL_TUNING_PATH;
/*
  The same rule for literal seed values. A developer's `.env` that sets SEED_LITERAL_VALUES would stop
  every `${ENV}` and `${vault:...}` reference in the seed suites from resolving, and those suites would
  fail on a machine whose code is fine. The tests that need the mode set it themselves.
*/
delete process.env.SEED_LITERAL_VALUES;
/*
  And for the LLM provider and key. A developer's `.env` that sets LLM_API_KEY, or LLM_PROVIDER to a provider
  that needs no key, configures a model, so the agent runtime counts as available and the provider install
  screen's restart cost gains the agent's local ledger case; its suites fail on a machine whose code is fine.
  The tests that need a model set it themselves.
*/
delete process.env.LLM_PROVIDER;
delete process.env.LLM_API_KEY;
/*
  And for the seed file. A developer's `.env` that names SEED_CONFIG_PATH makes the governance boot refuse
  to start, because governance reads connections from its own source only. The tests that need a seed file
  set it themselves.
*/
delete process.env.SEED_CONFIG_PATH;
/*
  And for the Kubernetes access review, its switch and every setting beside it. A developer's `.env` that switches it on
  would refuse every OIDC session without a groups record, hide reviewed connections and hold MCP and the agent off, and
  one that only names its sign-in review or cache lifetime would change what the review suites ask; either way suites
  would fail on a machine whose code is fine. The tests that need the review set it themselves.
*/
for (const name of Object.keys(process.env)) {
  if (name.startsWith("KUBERNETES_ACCESS_REVIEW")) delete process.env[name];
}
/*
  And for the Kubernetes discovery source. A developer's `.env` that names an export file would add its databases to
  every managed list a seed suite compares. The tests that need the source set it themselves.
*/
for (const name of Object.keys(process.env)) {
  if (name.startsWith("SEED_KUBERNETES_DISCOVERY")) delete process.env[name];
}

// ─── In-memory localStorage mock (SSR/test environment) ────────────────────
if (typeof globalThis.localStorage === "undefined") {
  const store = new Map<string, string>();
  const localStorageMock: Storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    get length() {
      return store.size;
    },
    key: (index: number) => {
      const keys = Array.from(store.keys());
      return keys[index] ?? null;
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, writable: true });
}

// ─── window mock (many source files check typeof window) ────────────────────
if (typeof globalThis.window === "undefined") {
  Object.defineProperty(globalThis, "window", { value: globalThis, writable: true });
}

// ─── Cleanup between tests ─────────────────────────────────────────────────
afterEach(() => {
  globalThis.localStorage.clear();
});
