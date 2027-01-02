import "../setup-dom";
import React from "react";
import { loginCatalogFacts } from "@/lib/catalog/served-client-catalog";
import ReactDOMServer from "react-dom/server";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import {
  mockRouterPush,
  mockRouterRefresh,
  resetMockSearchParams,
  setMockSearchParams,
} from "../helpers/mock-navigation";
import { mockToastSuccess, mockToastError } from "../helpers/mock-sonner";
import { mock } from "bun:test";
import { LIVE_CHANNELS, LIVE_PLATFORMS } from "@/lib/distribution/channels.generated";
import { DEPLOY_GROUP_LABELS, DEPLOY_GROUP_ORDER } from "@/lib/distribution/deploy-groups";
import { parsePaste } from "@/lib/connection-string-parser";
import { servedPasteRows } from "@/lib/db/connection-string";
import { forgetServerCatalog, installServerCatalog, servedEngines } from "@/lib/db/server-catalog";
import { publishedServerCatalog } from "../helpers/planted-client-catalog";
import { nonEmptySubjects } from "../helpers/served-subjects";
import { signatureUris } from "@/components/login/connection-signature";

// sonner and next/navigation are mocked via preload
// lucide-react resolves fine natively — no mock needed

// happy-dom has no WebAuthn, so the route test decides here whether this page could use a passkey.
// The page counts as open at PAGE_ORIGIN, so only an offer for that origin can show the button.
const PAGE_ORIGIN = "https://studio.example.com";
let passkeysUsable = false;
mock.module("@/lib/passkey/client", () => ({
  passkeysUsableHere: (origin: string) => passkeysUsable && origin === PAGE_ORIGIN,
  signInWithPasskey: () => Promise.resolve({ ok: false, message: null }),
}));

const { default: LoginForm } = await import("@/app/login/login-form");

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, render, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { withCatalog } from "../helpers/package-catalog";

function renderLogin() {
  const user = userEvent.setup();
  const result = render(<LoginForm authProvider="local" passkey={null} catalog={loginCatalogFacts()} />);
  const form = result.container.querySelector("form")!;
  const emailInput = result.container.querySelector('input[type="email"]')! as HTMLInputElement;
  const passwordInput = result.container.querySelector('input[type="password"]')! as HTMLInputElement;
  return { ...result, form, emailInput, passwordInput, user };
}

describe("LoginPage", () => {
  beforeEach(() => {
    mockRouterPush.mockClear();
    mockRouterRefresh.mockClear();
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
    globalThis.fetch = mock(() => Promise.resolve(new Response("{}"))) as never;
  });

  afterEach(() => {
    cleanup();
  });

  test("renders login form with email and password inputs", () => {
    const { emailInput, passwordInput } = renderLogin();
    expect(emailInput).not.toBeNull();
    expect(emailInput.type).toBe("email");
    expect(passwordInput).not.toBeNull();
    expect(passwordInput.type).toBe("password");
  });

  test("email and password inputs carry autoComplete hints for password managers", () => {
    const { emailInput, passwordInput } = renderLogin();
    expect(emailInput.autocomplete).toBe("username");
    expect(passwordInput.autocomplete).toBe("current-password");
  });

  test("renders Sign in button", () => {
    const { getByRole } = renderLogin();
    expect(getByRole("button", { name: "Sign in" })).not.toBeNull();
  });

  test("renders LibreDB Studio title", () => {
    const { getAllByText } = renderLogin();
    expect(getAllByText("LibreDB Studio").length).toBeGreaterThanOrEqual(1);
  });

  test("shows error toast when submitting empty form", () => {
    const { form } = renderLogin();
    fireEvent.submit(form);
    expect(mockToastError).toHaveBeenCalledWith("Please enter email and password");
  });

  test("calls fetch with correct payload on form submit", async () => {
    const mockFetch = mock(() => Promise.resolve(new Response(JSON.stringify({ success: true, role: "admin" }))));
    globalThis.fetch = mockFetch as never;

    const { form, emailInput, passwordInput, user } = renderLogin();
    await user.type(emailInput, "admin@libredb.org");
    await user.type(passwordInput, "LibreDB.2026");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    const [url, options] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/login");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body as string)).toEqual({ email: "admin@libredb.org", password: "LibreDB.2026" });
  });

  test("redirects admin to /admin on success", async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ success: true, role: "admin" }))),
    ) as never;

    const { form, emailInput, passwordInput, user } = renderLogin();
    await user.type(emailInput, "admin@libredb.org");
    await user.type(passwordInput, "LibreDB.2026");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith("/admin");
    });
    expect(mockRouterRefresh).toHaveBeenCalled();
    expect(mockToastSuccess).toHaveBeenCalledWith("Welcome back, admin!");
  });

  // A browser keeps a Secure cookie only on a secure context (HTTPS, or a loopback host over HTTP), so the
  // session is checked only on a page that is not one.
  test.each([
    { isSecureContext: false, status: 401, checksSession: true, signsIn: false },
    { isSecureContext: false, status: 200, checksSession: true, signsIn: true },
    { isSecureContext: false, status: 503, checksSession: true, signsIn: false },
    { isSecureContext: true, status: 401, checksSession: false, signsIn: true },
  ])("handles password sign-in with isSecureContext $isSecureContext and session status $status", async (scenario) => {
    const previous = Object.getOwnPropertyDescriptor(window, "isSecureContext");
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: scenario.isSecureContext });
    const mockFetch = mock<(path: string, options?: RequestInit) => Promise<Response>>(async (path) =>
      path === "/api/auth/me"
        ? Response.json({ authenticated: scenario.status === 200 }, { status: scenario.status })
        : Response.json({ success: true, role: "admin" }),
    );
    globalThis.fetch = mockFetch as never;

    try {
      const { form, emailInput, passwordInput } = renderLogin();
      fireEvent.change(emailInput, { target: { value: "admin@example.test" } });
      fireEvent.change(passwordInput, { target: { value: "test-password" } });
      fireEvent.submit(form);

      if (scenario.signsIn) {
        await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith("/admin"));
        expect(mockToastSuccess).toHaveBeenCalledWith("Welcome back, admin!");
      } else {
        const message =
          scenario.status === 401 ? /Use HTTPS.*AUTH_COOKIE_SECURE=false/ : /Could not verify your session/;
        await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(expect.stringMatching(message)));
        expect(mockRouterPush).not.toHaveBeenCalled();
        expect(mockToastSuccess).not.toHaveBeenCalled();
      }
      if (scenario.checksSession) {
        expect(mockFetch).toHaveBeenCalledWith("/api/auth/me", { cache: "no-store" });
      } else {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      }
    } finally {
      if (previous) Object.defineProperty(window, "isSecureContext", previous);
      else delete (window as { isSecureContext?: boolean }).isSecureContext;
    }
  });

  test("redirects user to / on success", async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ success: true, role: "user" }))),
    ) as never;

    const { form, emailInput, passwordInput, user } = renderLogin();
    await user.type(emailInput, "user@libredb.org");
    await user.type(passwordInput, "LibreDB.2026");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(mockRouterPush).toHaveBeenCalledWith("/");
    });
    expect(mockToastSuccess).toHaveBeenCalledWith("Welcome back, user!");
  });

  // The session-ended redirect sends the user here with ?next= (#1420): signing in returns them to
  // the page they were on rather than the role's default.
  test("returns to the page the session ended on", async () => {
    setMockSearchParams(new URLSearchParams({ next: "/settings/authenticator?x=1" }));
    try {
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ success: true, role: "admin" }))),
      ) as never;
      const { form, emailInput, passwordInput, user } = renderLogin();
      await user.type(emailInput, "admin@libredb.org");
      await user.type(passwordInput, "LibreDB.2026");
      fireEvent.submit(form);

      await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith("/settings/authenticator?x=1"));
    } finally {
      resetMockSearchParams();
    }
  });

  test("ignores a return path that would leave the application", async () => {
    setMockSearchParams(new URLSearchParams({ next: "//evil.example/" }));
    try {
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ success: true, role: "user" }))),
      ) as never;
      const { form, emailInput, passwordInput, user } = renderLogin();
      await user.type(emailInput, "user@libredb.org");
      await user.type(passwordInput, "LibreDB.2026");
      fireEvent.submit(form);

      await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith("/"));
    } finally {
      resetMockSearchParams();
    }
  });

  test("shows error toast on failed login", async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ success: false, message: "Invalid email or password" }))),
    ) as never;

    const { form, emailInput, passwordInput, user } = renderLogin();
    await user.type(emailInput, "wrong@example.com");
    await user.type(passwordInput, "wrong");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith("Invalid email or password");
    });
  });

  test("falls back to the response's error field when message is absent (origin-mismatch/rate-limit shape)", async () => {
    // The proxy's Origin-mismatch 403 and the shared 429 envelope both carry `error`, not
    // `message` - unlike the login route's own body. Without the fallback this reads as
    // `data.message || "Invalid email or password"`, so a rate-limited or origin-refused caller
    // would incorrectly be told their password is wrong.
    globalThis.fetch = mock(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: "Request origin is not allowed for this deployment. Set ALLOWED_ORIGINS.",
            code: "ORIGIN_MISMATCH",
          }),
        ),
      ),
    ) as never;

    const { form, emailInput, passwordInput, user } = renderLogin();
    await user.type(emailInput, "admin@libredb.org");
    await user.type(passwordInput, "correct-password");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith(
        "Request origin is not allowed for this deployment. Set ALLOWED_ORIGINS.",
      );
    });
  });

  test("shows generic error toast on network failure", async () => {
    globalThis.fetch = mock(() => Promise.reject(new Error("Network error"))) as never;

    const { form, emailInput, passwordInput, user } = renderLogin();
    await user.type(emailInput, "test@example.com");
    await user.type(passwordInput, "test");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith("An error occurred. Please try again.");
    });
  });

  test("shows Authenticating... text while loading", async () => {
    let resolveFetch!: (v: Response) => void;
    globalThis.fetch = mock(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    ) as never;

    const { form, emailInput, passwordInput, user, queryByText } = renderLogin();
    await user.type(emailInput, "test@example.com");
    await user.type(passwordInput, "test");
    fireEvent.submit(form);

    await waitFor(() => {
      expect(queryByText("Authenticating...")).not.toBeNull();
    });

    resolveFetch(new Response(JSON.stringify({ success: false })));
    await waitFor(() => {
      expect(queryByText("Sign in")).not.toBeNull();
    });
  });
});

describe("LoginPage before the page's scripts run", () => {
  const loginForm = () => <LoginForm authProvider="local" passkey={null} catalog={loginCatalogFacts()} />;

  /** The page as the server draws it, which stands on screen until the scripts have arrived. */
  function serverDrawn() {
    const container = document.createElement("div");
    container.innerHTML = ReactDOMServer.renderToString(loginForm());
    document.body.append(container);
    const field = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;
    return { container, email: field("email"), password: field("password") };
  }

  afterEach(() => {
    cleanup();
    // `cleanup` knows no container that was never hydrated.
    document.body.replaceChildren();
  });

  test("the sign-in button is off in the server's drawing and on once the page is live", () => {
    const { container } = serverDrawn();
    const button = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(button.textContent).toBe("Sign in");
    expect(button.disabled).toBe(true);

    render(loginForm(), { container, hydrate: true });
    expect(button.isConnected).toBe(true);
    expect(button.disabled).toBe(false);
  });

  test("signs in with what was typed before the page was live", async () => {
    const mockFetch = mock(() => Promise.resolve(new Response(JSON.stringify({ success: true, role: "admin" }))));
    globalThis.fetch = mockFetch as never;
    const { container, email, password } = serverDrawn();
    email.value = "admin@libredb.org";
    password.value = "LibreDB.2026";

    const { getByRole } = render(loginForm(), { container, hydrate: true });
    expect(email.value).toBe("admin@libredb.org");
    expect(password.value).toBe("LibreDB.2026");
    fireEvent.click(getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const [, options] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(options.body as string)).toEqual({ email: "admin@libredb.org", password: "LibreDB.2026" });
  });
});

describe("LoginPage route (app/login/page)", () => {
  const savedAuthProvider = process.env.NEXT_PUBLIC_AUTH_PROVIDER;

  afterEach(() => {
    if (savedAuthProvider === undefined) {
      delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
    } else {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = savedAuthProvider;
    }
    cleanup();
  });

  test("forces dynamic rendering so the auth provider is read at runtime", async () => {
    const { dynamic } = await import("@/app/login/page");
    expect(dynamic).toBe("force-dynamic");
  });

  test("renders the OpenShift sign-in action in openshift mode, read when the page renders", async () => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
    const { default: LoginPageRoute } = await import("@/app/login/page");

    const { container, getByText } = render(<LoginPageRoute />);
    expect(getByText("Sign in with OpenShift")).not.toBeNull();
    expect(container.querySelector("form")).toBeNull();
  });

  test("defaults to the local login form when no auth provider is set", async () => {
    delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
    const { default: LoginPageRoute } = await import("@/app/login/page");

    const { container } = render(<LoginPageRoute />);
    expect(container.querySelector("form")).not.toBeNull();
  });

  async function passkeyButtonFor(origin: string | undefined): Promise<HTMLElement | null> {
    const savedStorage = process.env.STORAGE_PROVIDER;
    const savedOrigin = process.env.PASSKEY_ORIGIN;
    delete process.env.NEXT_PUBLIC_AUTH_PROVIDER;
    process.env.STORAGE_PROVIDER = "sqlite";
    if (origin === undefined) delete process.env.PASSKEY_ORIGIN;
    else process.env.PASSKEY_ORIGIN = origin;
    passkeysUsable = true;
    try {
      const { default: LoginPageRoute } = await import("@/app/login/page");
      const { findByRole, queryByRole } = render(<LoginPageRoute />);
      // The email field renders on the same pass as the button, so the form has settled once it exists.
      await findByRole("textbox", { name: /email/i });
      return queryByRole("button", { name: "Use a passkey" });
    } finally {
      passkeysUsable = false;
      if (savedStorage === undefined) delete process.env.STORAGE_PROVIDER;
      else process.env.STORAGE_PROVIDER = savedStorage;
      if (savedOrigin === undefined) delete process.env.PASSKEY_ORIGIN;
      else process.env.PASSKEY_ORIGIN = savedOrigin;
    }
  }

  test("the page passes the passkey offer from the server configuration", async () => {
    expect(await passkeyButtonFor(PAGE_ORIGIN)).not.toBeNull();
  });

  test("the page shows no passkey button without an offer, or with an offer for another origin", async () => {
    expect(await passkeyButtonFor(undefined)).toBeNull();
    cleanup();
    expect(await passkeyButtonFor("https://other.example.com")).toBeNull();
  });

  test("renders the SSO login when NEXT_PUBLIC_AUTH_PROVIDER is oidc", async () => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    const { default: LoginPageRoute } = await import("@/app/login/page");

    const { queryByText, container } = render(<LoginPageRoute />);
    expect(queryByText("Login with SSO")).not.toBeNull();
    expect(container.querySelector("form")).toBeNull();
  });
});

/** Runs `body` with the published catalog installed as the server's, as a distribution boots it, then forgets it. */
function withPublishedCatalog(body: () => void): void {
  installServerCatalog(publishedServerCatalog());
  try {
    body();
  } finally {
    forgetServerCatalog();
  }
}

describe("LoginPage showcase (issue #425)", () => {
  afterEach(() => {
    cleanup();
  });

  function renderShowcase() {
    return render(<LoginForm authProvider="local" passkey={null} catalog={loginCatalogFacts()} />);
  }

  test("renders every served engine label on both surfaces", () => {
    // Driven by the served records through the showcase the server composes, never by a literal
    // list: the defect this issue closes was two hand-written five-item arrays that stopped
    // tracking the engine list. Each label must appear twice - once in the desktop hero, once in the
    // mobile block - so neither surface can quietly drop an engine.
    const { getAllByText } = renderShowcase();
    for (const db of loginCatalogFacts().showcase) {
      expect(getAllByText(db.label).length).toBeGreaterThanOrEqual(2);
    }
  });

  test("names no engine the server does not serve", () => {
    // Reads the label node rather than the whole item: the embedded provider's pill also
    // carries an "embedded" marker, so comparing the item's full text would either fail
    // here or force the marker out of the pill it belongs in.
    const { getByTestId } = renderShowcase();
    const known = new Set(loginCatalogFacts().showcase.map((db) => db.label));
    for (const item of getByTestId("database-showcase-desktop").querySelectorAll("li")) {
      const label = item.querySelector("[data-engine-label]")?.textContent?.trim() ?? "";
      expect(known.has(label)).toBe(true);
    }
  });

  test("marks the embedded provider in the pill list instead of dropping it", async () => {
    // The hero's engine count is one short of its pill list, and this marker is what
    // reconciles the two for a reader. Hiding the pill was the alternative and it is worse:
    // libredb is a provider the connection picker offers, so a login page that never names
    // it contradicts the app - the reasoning issue #425 records. The published catalog serves
    // it from its provider package, as a default deployment does, since its move (#3182).
    await withCatalog(publishedServerCatalog(), () => {
      const { getByTestId } = renderShowcase();
      const embedded = loginCatalogFacts().showcase.filter((db) => db.embedded);
      expect(embedded.length).toBe(1);
      for (const testId of ["database-showcase-desktop", "database-showcase-mobile"]) {
        const marked = [...getByTestId(testId).querySelectorAll("li")].filter((item) =>
          /embedded/i.test(item.textContent ?? ""),
        );
        expect(marked.length).toBe(embedded.length);
        expect(marked[0]?.textContent).toContain(embedded[0].label);
      }
    });
  });

  test("names every verified relative on both surfaces, with the registry's own count", () => {
    // The gap this closes: the page claimed its engine count while the product also connects
    // to every wire-compatible relative, and those relatives were published in README.md and
    // the docs compatibility table but nowhere a visitor to the login page could see them.
    // The relatives are each served package's declared ones, so the page is rendered over the
    // published catalog, as a distribution serves it.
    withPublishedCatalog(() => {
      const names = loginCatalogFacts().wireCompatibleNames;
      const { getByTestId } = renderShowcase();
      expect(names.length).toBeGreaterThan(0);
      for (const testId of ["wire-compatible-desktop", "wire-compatible-mobile"]) {
        const text = getByTestId(testId).textContent ?? "";
        expect(text).toContain(`${names.length}`);
        for (const name of names) {
          expect(text).toContain(name);
        }
      }
    });
  });

  test("names no relative the registry does not carry", () => {
    // The same guard the engine pills have. A name typed into the JSX would be a claim no
    // gate-4 probe stands behind, which is the overclaim issue #424 exists to forbid.
    withPublishedCatalog(() => {
      const names = loginCatalogFacts().wireCompatibleNames;
      const { getByTestId } = renderShowcase();
      const known = new Set(names);
      for (const testId of ["wire-compatible-desktop", "wire-compatible-mobile"]) {
        const named = getByTestId(testId).querySelectorAll("[data-relative-name]");
        expect(named.length).toBe(names.length);
        for (const node of named) {
          expect(known.has(node.textContent?.trim() ?? "")).toBe(true);
        }
      }
    });
  });

  test("claims no parity for a relative: no tier word reaches the login page", () => {
    // WireCompatibilityHint carries each relative's notes because the connection dialog has
    // room to qualify it. This line does not, so it may not imply the relatives behave like
    // their driver's own engine: it says what was measured and nothing more.
    withPublishedCatalog(() => {
      const { getByTestId } = renderShowcase();
      const text = getByTestId("wire-compatible-desktop").textContent ?? "";
      expect(/partial|query-only|fully supported/i.test(text)).toBe(false);
      expect(/measured/i.test(text)).toBe(true);
    });
  });

  test("states the live channel count and every group name, without printing channel names", () => {
    // The hero used to print all two dozen channel names, which is what made the panel
    // unreadable. What survives is the claim - a derived count plus the four group names -
    // so the count still cannot go stale while the ink is a single line.
    const { getByTestId } = renderShowcase();
    const proof = getByTestId("hero-proof");
    expect(proof.textContent).toContain(`${LIVE_CHANNELS.length}`);
    for (const group of DEPLOY_GROUP_ORDER) {
      expect(proof.textContent).toContain(DEPLOY_GROUP_LABELS[group]);
    }
  });

  test("names the operating systems a workstation reader is looking for", () => {
    const { getByTestId } = renderShowcase();
    const line = (getByTestId("platform-line").textContent ?? "").toLowerCase();
    const expected = LIVE_PLATFORMS.filter((platform) => ["linux", "macos", "windows"].includes(platform));
    expect(expected.length).toBeGreaterThan(0);
    for (const platform of expected) {
      expect(line).toContain(platform);
    }
  });

  test("cycles only schemes parseConnectionString actually accepts", () => {
    // The signature is the evidence behind the engine count, so it may only show URIs the
    // product honours. SQLite is a file, LibreDB is embedded and Druid is plain HTTP -
    // inventing a scheme for any of them would put a false claim on the front door. The schemes
    // are the served packages' since PostgreSQL's move, so the page is rendered over the published
    // catalog and each URI read by the dialog's paste rows over it.
    withPublishedCatalog(() => {
      const { getByTestId } = renderShowcase();
      const uris = signatureUris(loginCatalogFacts().showcase);
      expect(uris.length).toBeGreaterThan(0);
      const scheme = (getByTestId("connection-signature").textContent ?? "").split("://")[0];
      expect(uris.map((uri) => uri.scheme)).toContain(`${scheme}://`);
      const rows = servedPasteRows(servedEngines().values());
      // An engine whose package reads its paste on Studio's server is chosen by its declared claims before the server
      // is asked, so the server's answer here only stands in for a reading of the fields.
      const readOnServer = () => ({ outcome: "read" as const, fields: {}, notices: [], cautions: [] });
      for (const uri of uris) {
        expect<string | undefined>(parsePaste(`${uri.scheme}${uri.rest}`, rows, readOnServer)?.type).toBe(uri.type);
      }
    });
  });

  test("shows no pending or deprecated channel anywhere on the page", () => {
    // channels.yaml is the inventory; anything not `live` is a listing that does not exist
    // yet (or no longer does), and distribution/channels.yaml is explicit that a deprecated channel
    // renders nothing at all. Parsed from the YAML rather than listed here, so a newly
    // promoted or newly retired row is covered without touching this test.
    // Resolved against this file rather than against the cwd, the way the test "shares a branded static image with matching Open Graph and Twitter metadata" in RootLayout.test.tsx
    // reads its screenshot. A bare "distribution/channels.yaml" is only found when the process
    // happens to start in the repo root, and one bun process per test file is exactly the setup
    // in which that stops being something a test may assume.
    const { container } = renderShowcase();
    const inventory = parseYaml(readFileSync(new URL("../../distribution/channels.yaml", import.meta.url), "utf8")) as {
      channels: { status: string; name: string; short_name?: string }[];
    };
    const unlisted = inventory.channels.filter((channel) => channel.status !== "live");
    expect(unlisted.length).toBeGreaterThan(0);
    for (const channel of unlisted) {
      expect(container.textContent).not.toContain(channel.short_name ?? channel.name);
    }
  });

  test("derives the engine and channel counts instead of typing them", () => {
    // The engines are the published catalog's external records, counted from the records themselves.
    withPublishedCatalog(() => {
      const external = nonEmptySubjects(
        "the published catalog's external engines",
        [...servedEngines().values()].filter(({ client }) => client.location === "external"),
      );
      const { container } = renderShowcase();
      expect(container.textContent).toContain(`${external.length} database engines`);
      expect(container.textContent).toContain(`${LIVE_CHANNELS.length} install channels`);
    });
  });

  test("counts external engines in the claim, never the embedded provider", async () => {
    // The number this page publishes is the one README.md publishes - the external drivers
    // and the named engines they reach - and the embedded store is in neither half of that
    // arithmetic. Both counts are interpolated from the registry, so reverting the claim to
    // the showcase length (which includes libredb) fails the second assertion.
    // Matched with a tolerant regex rather than a substring: the desktop figure puts the
    // number and the unit in adjacent spans with no whitespace between them, so a
    // "<count> database engines" substring check would pass only on the mobile line and silently
    // stop covering the surface it was written for.
    // The published catalog serves the embedded store from its provider package, as a default deployment does.
    await withCatalog(publishedServerCatalog(), () => {
      const facts = loginCatalogFacts();
      const { container, getByTestId } = renderShowcase();
      const external = new RegExp(`${facts.databaseEngines}\\s*database engines`);
      const shipped = new RegExp(`${facts.showcase.length}\\s*database engines`);
      // The desktop figure specifically, then the page as a whole, so neither surface can
      // carry the claim alone.
      expect(external.test(getByTestId("hero-proof").textContent ?? "")).toBe(true);
      expect(external.test(container.textContent ?? "")).toBe(true);
      expect(shipped.test(container.textContent ?? "")).toBe(false);
      expect(facts.showcase.length).toBe(facts.databaseEngines + 1);
    });
  });

  test("no longer claims a stale engine count or a Docker-only install", () => {
    const { container } = renderShowcase();
    expect(container.textContent).not.toContain("7+");
    expect(container.textContent).not.toContain("deploy with Docker in seconds");
    expect(container.textContent).not.toContain("deploy anywhere with Docker in seconds");
  });

  test("pins the agent claim: two permissions, and reads only where the agent may read", () => {
    // This pins the CLAIM, not the wording, so a future copy edit is free to rewrite the
    // sentence but not free to overclaim. docs/AGENT.md: with "Only suggests queries" the agent
    // executes nothing on any engine, and with "Can read data" only where the provider implements `queryReadOnly`.
    // The engines are the published catalog's records Studio grants agent execution: the legacy register rows stood
    // here before LibreDB, the last legacy engine, moved into its provider package (#3182).
    withPublishedCatalog(() => {
      const granted = [...servedEngines().values()].filter(({ grants }) => grants.agentExecution);
      const { getAllByTestId } = renderShowcase();
      const claims = getAllByTestId("agent-claim");
      expect(claims.length).toBeGreaterThanOrEqual(2);

      const allowed = new Set(granted.map(({ displayName }) => displayName));
      expect(allowed.size).toBeGreaterThan(0);

      for (const claim of claims) {
        const sentences = (claim.textContent ?? "").split(/(?<=\.)\s+/);

        const suggestSentence = sentences.find((sentence) => sentence.includes("Only suggests queries"));
        expect(suggestSentence).toBeDefined();
        expect(/(executes|runs) nothing/i.test(suggestSentence!)).toBe(true);

        const readSentence = sentences.find((sentence) => sentence.includes("Can read data"));
        expect(readSentence).toBeDefined();
        for (const db of loginCatalogFacts().showcase) {
          if (allowed.has(db.label)) continue;
          expect(readSentence).not.toContain(db.label);
        }
        // A count, not the names: every engine the agent comes to read would otherwise add a word
        // to the hero, and the hero must fit a 1280x800 screen without scrolling.
        expect(readSentence).toContain(`runs read-only on ${granted.length} engines`);
      }
    });
  });

  test("gives the mobile surface the same claims and the full engine list", () => {
    const { getAllByTestId, getByTestId } = renderShowcase();
    const summary = getAllByTestId("agent-claim").map((node) => node.textContent ?? "");
    expect(summary.some((text) => text.includes(`${LIVE_CHANNELS.length} install channels`))).toBe(true);

    const engines = getByTestId("database-showcase-mobile");
    expect(engines.querySelectorAll("li").length).toBe(loginCatalogFacts().showcase.length);
  });

  test("keeps the showcase decorative - no channel or engine is a link", () => {
    // The login page is unauthenticated; the maintainer's rule is that decorative showcase
    // content adds no outbound navigation there. The community section's own anchors are
    // the only links this half of the page is allowed to grow.
    withPublishedCatalog(() => {
      const { getByTestId } = renderShowcase();
      for (const testId of [
        "database-showcase-desktop",
        "database-showcase-mobile",
        "wire-compatible-desktop",
        "wire-compatible-mobile",
        "hero-proof",
      ]) {
        expect(getByTestId(testId).querySelectorAll("a").length).toBe(0);
      }
    });
  });
});

/**
 * The second-factor step of the local login flow. The form is deliberately ignorant of whether
 * an account is MFA-protected until the server says so, so every case here drives that state the
 * only way the real app can: through a response body.
 */
describe("LoginPage TOTP step", () => {
  const MFA_PROMPT = "Enter the 6-digit code from your authenticator app";
  const MFA_INVALID = "Invalid authentication code";

  function respondWith(...bodies: object[]) {
    let call = 0;
    const mockFetch = mock(() => {
      const body = bodies[Math.min(call, bodies.length - 1)];
      call += 1;
      return Promise.resolve(new Response(JSON.stringify(body)));
    });
    globalThis.fetch = mockFetch as never;
    return mockFetch;
  }

  function codeInput(container: HTMLElement) {
    return container.querySelector("#totp") as HTMLInputElement | null;
  }

  /** Fills in the credentials and submits once, leaving the form on whatever step it reached. */
  async function submitCredentials(result: ReturnType<typeof renderLogin>) {
    await result.user.type(result.emailInput, "admin@libredb.org");
    await result.user.type(result.passwordInput, "LibreDB.2026");
    fireEvent.submit(result.form);
  }

  beforeEach(() => {
    mockRouterPush.mockClear();
    mockRouterRefresh.mockClear();
    mockToastSuccess.mockClear();
    mockToastError.mockClear();
    globalThis.fetch = mock(() => Promise.resolve(new Response("{}"))) as never;
  });

  afterEach(() => {
    cleanup();
  });

  test("hides the code field until the server asks for one", () => {
    const { container } = renderLogin();
    expect(codeInput(container)).toBeNull();
  });

  test("reveals the code field when the server answers mfaRequired", async () => {
    respondWith({ success: false, mfaRequired: true, message: MFA_PROMPT });

    const result = renderLogin();
    await submitCredentials(result);

    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());
    expect(result.getByText("Verify code")).not.toBeNull();
  });

  test("does not frame the first prompt as an error", async () => {
    respondWith({ success: false, mfaRequired: true, message: MFA_PROMPT });

    const result = renderLogin();
    await submitCredentials(result);

    // The field appearing is the message. A toast here would read as a failure to a user who
    // has done nothing wrong yet.
    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());
    expect(mockToastError).not.toHaveBeenCalled();
  });

  test("offers the code field to the platform autofill rather than a bare text box", async () => {
    respondWith({ success: false, mfaRequired: true, message: MFA_PROMPT });

    const result = renderLogin();
    await submitCredentials(result);

    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());
    const field = codeInput(result.container)!;
    expect(field.autocomplete).toBe("one-time-code");
    expect(field.inputMode).toBe("numeric");
    // `number` would strip the leading zero that one code in six starts with.
    expect(field.type).toBe("text");
  });

  test("sends the code alongside the credentials on the second request", async () => {
    const mockFetch = respondWith(
      { success: false, mfaRequired: true, message: MFA_PROMPT },
      { success: true, role: "admin" },
    );

    const result = renderLogin();
    await submitCredentials(result);
    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());

    await result.user.type(codeInput(result.container)!, "287082");
    fireEvent.submit(result.form);

    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    const [, options] = mockFetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(JSON.parse(options.body as string)).toEqual({
      email: "admin@libredb.org",
      password: "LibreDB.2026",
      totp: "287082",
    });
    await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith("/admin"));
  });

  test("surfaces the server's wording when a code is rejected, and clears the field", async () => {
    respondWith(
      { success: false, mfaRequired: true, message: MFA_PROMPT },
      { success: false, mfaRequired: true, message: MFA_INVALID },
    );

    const result = renderLogin();
    await submitCredentials(result);
    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());

    await result.user.type(codeInput(result.container)!, "000000");
    fireEvent.submit(result.form);

    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(MFA_INVALID));
    expect(codeInput(result.container)!.value).toBe("");
  });

  test("refuses to submit an empty code rather than spending a rate-limit slot on it", async () => {
    const mockFetch = respondWith({ success: false, mfaRequired: true, message: MFA_PROMPT });

    const result = renderLogin();
    await submitCredentials(result);
    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());

    fireEvent.submit(result.form);

    expect(mockToastError).toHaveBeenCalledWith("Please enter your authentication code");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  test("drops back to the password step when the email is edited", async () => {
    respondWith({ success: false, mfaRequired: true, message: MFA_PROMPT });

    const result = renderLogin();
    await submitCredentials(result);
    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());

    await result.user.type(result.emailInput, "x");

    // A code minted for the previous account would fail and cost that account a slot in the
    // per-account limiter, so the step resets with the credentials it was issued against.
    //
    // `=== null` and not `toBeNull()` on the input, here and in the test below. On a FAILING poll
    // bun pretty-prints the received value, and for a happy-dom node that means walking its whole
    // object graph: 301 ms for a 260-node subtree, measured. waitFor's 5 s budget goes in a few
    // polls, so a machine that is briefly busy reds a healthy test. The boolean costs 0 ms.
    await waitFor(() => expect(codeInput(result.container) === null).toBe(true));
    expect(result.getByRole("button", { name: "Sign in" })).not.toBeNull();
  });

  test("drops back to the password step when the password is edited", async () => {
    respondWith({ success: false, mfaRequired: true, message: MFA_PROMPT });

    const result = renderLogin();
    await submitCredentials(result);
    await waitFor(() => expect(codeInput(result.container)).not.toBeNull());

    await result.user.type(result.passwordInput, "x");

    await waitFor(() => expect(codeInput(result.container) === null).toBe(true));
  });
});
