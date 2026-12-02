import "../setup-dom";
import React from "react";
import { ConnectionSignature, signatureUris } from "@/components/login/connection-signature";
import { loginCatalogFacts } from "@/lib/catalog/served-client-catalog";
import { ENGINE_URI_SCHEMES, parsePaste } from "@/lib/connection-string-parser";
import { servedPasteRows } from "@/lib/db/connection-string";
import { getDBConfig } from "@/lib/db-ui-config";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { withUrlForm } from "../helpers/package-catalog";
import { plantedClientCatalog, publishedServerCatalog } from "../helpers/planted-client-catalog";

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";

/** The showcase the login page's server component hands the form: the published catalog's, packages included. */
const PUBLISHED = publishedServerCatalog();
installServerCatalog(PUBLISHED);
const SHOWCASE = loginCatalogFacts().showcase;
forgetServerCatalog();
const SIGNATURE_URIS = signatureUris(SHOWCASE);
/** The paste rows the dialog walks over the published catalog. */
const PUBLISHED_PASTE_ROWS = servedPasteRows(PUBLISHED.engines.values());

/** The real `matchMedia` happy-dom installed, kept so the stub below can be handed back. */
const realMatchMedia = window.matchMedia;

/**
 * Stand in for `prefers-reduced-motion`. The component reads the preference inside an
 * effect rather than during render, so the stub only has to answer the one query - but it
 * must answer it before the effect runs, hence the assignment before `render`.
 *
 * The returned object is a whole `MediaQueryList` shape, not just `{ matches }`, and the
 * real implementation goes back on in `afterAll`. Both halves matter because `window` is
 * shared by every test in this file: a subscriber that reaches for the legacy `addListener`
 * gets `undefined is not a function` from a `{ matches }`-only stub, and a stub left standing
 * decides the outcome of whatever runs after it. The blast radius stops at the file, and only
 * because of how the suite runs: the runner gives every test file its own bun process, so a
 * file states an assumption like this one in its own docblock and needs no directory and no
 * registration anywhere.
 */
function stubReducedMotion(reduce: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: reduce && query.includes("reduce"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

/**
 * Records what the component hands `setInterval`, and keeps each handler so a test can fire it
 * instead of waiting for it. The swap follows the one in tests/components/admin/OverviewTab.test.tsx.
 *
 * The real interval is still started, so nothing about the component's lifetime changes and the
 * unmount still clears it. Restoring is the caller's job, in a `finally`: `globalThis` is shared
 * by every test in this file.
 */
function captureIntervals() {
  const realSetInterval = globalThis.setInterval;
  const scheduled: { delay: number | undefined; handler: () => void }[] = [];
  globalThis.setInterval = ((handler: () => void, delay?: number) => {
    scheduled.push({ delay, handler });
    return realSetInterval(handler, delay);
  }) as unknown as typeof setInterval;
  return {
    scheduled,
    restore: () => {
      globalThis.setInterval = realSetInterval;
    },
  };
}

describe("ConnectionSignature", () => {
  afterEach(() => {
    cleanup();
  });

  afterAll(() => {
    Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: realMatchMedia });
  });

  test("the signature cycles the showcase engines that state a scheme, each with its catalog form's default port", () => {
    // The engines in the showcase's order that state a scheme in the parser's own table, each URI as the bundled tables
    // wrote it before the showcase was composed from the served records: the scheme and the default port of each
    // bundled engine. An engine whose scheme comes from its package's entry is the planted case below.
    const bundled = SHOWCASE.filter(
      ({ id }) => ENGINE_URI_SCHEMES[id as keyof typeof ENGINE_URI_SCHEMES] !== undefined,
    );
    expect(bundled.length).toBeGreaterThan(0);
    const tabled = SIGNATURE_URIS.filter(
      ({ type }) => ENGINE_URI_SCHEMES[type as keyof typeof ENGINE_URI_SCHEMES] !== undefined,
    );
    expect(tabled).toEqual(
      bundled.map(({ id }) => ({
        type: id,
        scheme: `${ENGINE_URI_SCHEMES[id as keyof typeof ENGINE_URI_SCHEMES]}://`,
        rest: `user@db.internal:${getDBConfig(id as Parameters<typeof getDBConfig>[0]).defaultPort}/app`,
      })),
    );
    // A planted entry that states a scheme joins the rotation in its place, its port read from its own entry.
    const planted = { ...SHOWCASE[0], id: "acmesig", scheme: "acmesig", port: 7001 };
    expect(signatureUris([planted, ...SHOWCASE])[0]).toEqual({
      type: "acmesig",
      scheme: "acmesig://",
      rest: "user@db.internal:7001/app",
    });
  });

  test("leaves out an engine that states a scheme but no default port", () => {
    // The line reads as a real connection string, so an engine that states no default port has no address to show:
    // it is left out of the rotation rather than drawn with an empty port.
    const portless = { ...SHOWCASE[0], id: "acmenoport", scheme: "acmenoport", port: null };
    const ported = { ...SHOWCASE[0], id: "acmeport", scheme: "acmeport", port: 7002 };
    expect(signatureUris([portless, ported])).toEqual([
      { type: "acmeport", scheme: "acmeport://", rest: "user@db.internal:7002/app" },
    ]);
  });

  test("renders no signature line and starts no cycle for a showcase with no engine that states a scheme", () => {
    const schemeless = SHOWCASE.map((entry) => ({ ...entry, scheme: null }));
    expect(signatureUris(schemeless)).toEqual([]);
    const cycle = captureIntervals();
    try {
      stubReducedMotion(false);
      const { container, queryByTestId } = render(<ConnectionSignature showcase={schemeless} />);
      expect(queryByTestId("connection-signature")).toBeNull();
      expect(container.querySelector("ul.sr-only")).toBeNull();
      expect(container.innerHTML).toBe("");
      expect(cycle.scheduled).toHaveLength(0);
    } finally {
      cycle.restore();
    }
  });

  test("shows one scheme per engine that has one", () => {
    // The line is the evidence behind the engine count on the login hero, so it may only
    // show URIs the product honours, and the next test reads each through the dialog's paste
    // reader. SQLite is a file, LibreDB is embedded and Druid is plain HTTP - a scheme
    // invented for any of them would be a claim the parser rejects.
    // Every engine the parser's own scheme table names is shown once; an engine whose scheme comes from its package's
    // catalog entry joins the rotation beside them.
    const tabled = SIGNATURE_URIS.filter(
      ({ type }) => ENGINE_URI_SCHEMES[type as keyof typeof ENGINE_URI_SCHEMES] !== undefined,
    );
    expect(tabled.map(({ type }) => type).sort()).toEqual(Object.keys(ENGINE_URI_SCHEMES).sort());
  });

  test("every signature URI is read by the dialog's paste reader as its own engine, a package engine's declared URL form included", () => {
    for (const uri of SIGNATURE_URIS) {
      expect<string | undefined>(parsePaste(`${uri.scheme}${uri.rest}`, PUBLISHED_PASTE_ROWS)?.type).toBe(uri.type);
    }
    // A planted engine stating a scheme, a default port and a URL form joins the rotation, and the dialog reads its URI.
    const planted = "acmesigform";
    const { server } = plantedClientCatalog([planted], [], {
      [planted]: withUrlForm({ schemes: [[planted, 7001, null]], user: true, database: true }),
    });
    installServerCatalog(server);
    const showcase = loginCatalogFacts().showcase;
    forgetServerCatalog();
    const uris = signatureUris(showcase);
    const own = uris.find(({ type }) => type === planted);
    expect(own).toEqual({ type: planted, scheme: `${planted}://`, rest: "user@db.internal:7000/app" });
    const rows = servedPasteRows(server.engines.values());
    for (const uri of uris) {
      expect<string | undefined>(parsePaste(`${uri.scheme}${uri.rest}`, rows)?.type).toBe(uri.type);
    }
  });

  test("names every scheme at once for assistive technology", () => {
    // The visible line rewrites itself, so it is aria-hidden; the static list is what a
    // screen reader gets, and it has to carry the whole set rather than the current frame.
    stubReducedMotion(true);
    const { container, getByTestId } = render(<ConnectionSignature showcase={SHOWCASE} />);

    expect(getByTestId("connection-signature").getAttribute("aria-hidden")).toBe("true");
    const announced = Array.from(container.querySelectorAll("ul.sr-only li")).map((li) => li.textContent);
    expect(announced).toEqual(SIGNATURE_URIS.map((uri) => uri.scheme));
  });

  test("does not start the cycle when the viewer asked for reduced motion", () => {
    /*
     * Watched at the component's own timer rather than on the wall clock, because the wall clock
     * cannot see this. The cycle's first change is CYCLE_MS away, 2.6s, so the 200ms sleep this
     * test used to take proved nothing: it passed just as well with the `prefers-reduced-motion`
     * guard deleted, since nothing had moved yet either way. What the guard decides is whether
     * the interval is scheduled at all, so that is what is read.
     *
     * The second half is the control, and it is what stops the first from being vacuous: a
     * capture watching a surface the component does not use would record an empty list under
     * both preferences and the negative would pass for the wrong reason. Motion off must record
     * NO interval, motion on must record one, and firing that one must advance the line, which
     * is what proves the thing recorded is the cycle and not some other timer.
     */
    const cycle = captureIntervals();
    try {
      stubReducedMotion(true);
      const reduced = render(<ConnectionSignature showcase={SHOWCASE} />);
      expect(reduced.getByTestId("connection-signature").textContent).toContain(SIGNATURE_URIS[0].scheme);
      expect(cycle.scheduled).toHaveLength(0);
      cleanup();

      stubReducedMotion(false);
      const moving = render(<ConnectionSignature showcase={SHOWCASE} />);
      expect(cycle.scheduled).toHaveLength(1);
      act(() => {
        cycle.scheduled[0].handler();
      });
      expect(moving.getByTestId("connection-signature").textContent).toContain(SIGNATURE_URIS[1].scheme);
    } finally {
      cycle.restore();
    }
  });

  test("advances to the next URI on its own", async () => {
    /*
     * The wait asks for the URI it wants. It used to end on "the text changed at all" and
     * then demand index 1 on the line after, which is a component-bug report waiting for a
     * busy machine: the 6000ms window spans more than two 2600ms cycles, so a process that
     * stalls long enough to miss the index-1 plateau satisfies "not the first text" with
     * index 2 already on screen, and even a wait that ended on index 1 can have the interval
     * fire again before the next statement reads the node. Asked for index 1 by name, a poll
     * that finds index 2 is a failing poll rather than the end of the wait.
     *
     * The read before the wait is the control: it fixes the opening frame at index 0, so a
     * component that painted index 1 from the start could not pass this. Both reads compare
     * the whole URI rather than the scheme alone, because one scheme can be a prefix of
     * another and `toContain` would then answer for the wrong frame.
     */
    stubReducedMotion(false);
    const { getByTestId } = render(<ConnectionSignature showcase={SHOWCASE} />);
    const uriText = (uri: (typeof SIGNATURE_URIS)[number]) => `${uri.scheme}${uri.rest}`;
    expect(getByTestId("connection-signature").textContent).toBe(uriText(SIGNATURE_URIS[0]));

    await waitFor(() => expect(getByTestId("connection-signature").textContent).toBe(uriText(SIGNATURE_URIS[1])), {
      timeout: 6000,
    });
  });
});
