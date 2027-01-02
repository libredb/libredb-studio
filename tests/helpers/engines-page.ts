/**
 * Stand-ins for the tests of Admin, Engines: three packages of Studio's and one of the operator's, the dependencies of
 * its route over them and the in-memory store of ./provider-install-screen.ts, and a route harness over both.
 */
import { mock } from "bun:test";
import * as realAuth from "@/lib/auth";
import type { ProviderPackageState } from "@/lib/provider-host/package-states";
import type { EnginesDependencies } from "@/lib/provider-install/engines-screen";
import type { EngineEntry } from "@/lib/provider-install/set";
import { FakeProviderSetStore } from "./provider-install-screen";

/** A package on the server, admitted and Studio's unless `extra` says otherwise. */
export function packageOnServer(
  name: string,
  engines: string[],
  extra: Partial<ProviderPackageState> = {},
): ProviderPackageState {
  return {
    directory: "bundled",
    name,
    version: "1.0.0",
    engines,
    digest: null,
    state: "admitted",
    refusal: null,
    source: "local",
    grantSource: "manifest",
    loosenedClaims: [],
    reservedWithoutLine: [],
    nativeAddon: false,
    ...extra,
  };
}

export const PAIR = packageOnServer("@x/pair", ["left", "right"]);
export const ALONE = packageOnServer("@x/alone", ["alone"]);
export const OTHER = packageOnServer("@x/other", ["other"]);
export const OWN = packageOnServer("@acme/own", ["own"], { directory: "operator" });
/** Five engines in four packages. */
export const PACKAGES = [PAIR, ALONE, OTHER, OWN];

/** An entry for each of {@link PACKAGES}, in use where `names` holds it. */
export function entries(...names: string[]): EngineEntry[] {
  return PACKAGES.map(({ name }) => ({ package: name, inUse: names.includes(name) }));
}

/** The names and products of `ids`, each name its id with a capital letter. */
export function engineNames(ids: readonly string[]) {
  return new Map(
    ids.map((id) => [id, { name: `${id.charAt(0).toUpperCase()}${id.slice(1)}`, products: [`${id}wire`] }] as const),
  );
}

export const ENGINES_NOW = new Date("2027-01-02T10:00:00.000Z");

/** The dependencies over `store` of a server whose every engine is in use and where nobody chose, less `overrides`. */
export function enginesDependencies(
  store: FakeProviderSetStore | null,
  overrides: Partial<EnginesDependencies> = {},
): EnginesDependencies {
  return {
    store: async () => store,
    choice: () => ({ source: "none" }),
    packageStates: () => PACKAGES,
    installFailed: () => false,
    served: () => engineNames(PACKAGES.flatMap(({ engines }) => engines)),
    unused: () => new Map(),
    seeded: async () => ({ engines: [], unreadable: [] }),
    sampled: () => [],
    generatedSecrets: () => null,
    now: () => ENGINES_NOW,
    replica: () => "studio-0",
    ...overrides,
  };
}

export interface EnginesRouteHarness {
  session: realAuth.UserPayload | null;
  deps: EnginesDependencies;
}

/** Replaces getSession and the route's dependencies with the harness's. Call it before the route's dynamic import. */
export function mockEnginesRoute(): EnginesRouteHarness {
  const harness: EnginesRouteHarness = {
    session: { role: "admin", username: "admin" },
    deps: enginesDependencies(new FakeProviderSetStore()),
  };
  mock.module("@/lib/auth", () => ({
    ...realAuth,
    getSession: async () => harness.session,
    readSession: async () =>
      harness.session === null ? { kind: "anonymous" } : { kind: "authenticated", session: harness.session },
  }));
  mock.module("@/lib/provider-install/engines-dependencies", () => ({
    ENGINES_DEPENDENCIES: new Proxy({} as EnginesDependencies, {
      get: (_target, key) => harness.deps[key as keyof EnginesDependencies],
    }),
  }));
  return harness;
}
