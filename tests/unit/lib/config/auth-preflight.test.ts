import { describe, test, expect, afterEach, spyOn } from "bun:test";
import { verifyAuthEnvAtBoot } from "@/lib/config/auth-preflight";

/**
 * Issue #227: a set-but-too-short JWT_SECRET used to pass every startup path
 * untouched (zero-config bootstrap only fills a MISSING secret) and only
 * surfaced as a 503 when a user tried to log in, while GET /api/db/health kept
 * reporting "healthy". The preflight turns that into a boot-time hard exit.
 */
describe("config/auth-preflight verifyAuthEnvAtBoot", () => {
  const origSecret = process.env.JWT_SECRET;

  afterEach(() => {
    setSecret(origSecret);
  });

  function setSecret(value: string | undefined): void {
    if (value === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = value;
  }

  /** Stub process.exit so a fatal preflight cannot take the test runner down. */
  function stubProcessExit(): { exitCalls: Array<number | undefined>; restore: () => void } {
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    return {
      exitCalls,
      restore: () => {
        process.exit = originalExit;
      },
    };
  }

  test("allows boot to continue when JWT_SECRET meets the 32-character minimum", () => {
    setSecret("a-valid-secret-that-is-32-chars!");
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("stops boot when OIDC_ALLOWED_EMAIL_DOMAINS is set but names no bare hostname", () => {
    setSecret("a-valid-secret-that-is-32-chars!");
    process.env.OIDC_ALLOWED_EMAIL_DOMAINS = "https://example.com";
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(false);
      expect(exitCalls).toEqual([1]);
      expect(errorSpy.mock.calls[0]?.[0]).toContain("OIDC_ALLOWED_EMAIL_DOMAINS is invalid");
    } finally {
      restore();
      errorSpy.mockRestore();
      delete process.env.OIDC_ALLOWED_EMAIL_DOMAINS;
    }
  });

  test("allows boot to continue when JWT_SECRET is unset (zero-config bootstrap owns that case)", () => {
    setSecret(undefined);
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
    } finally {
      restore();
    }
  });

  test("treats an empty JWT_SECRET as unset, not as too short", () => {
    setSecret("");
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
    } finally {
      restore();
    }
  });

  test("exits 1 with an actionable banner when JWT_SECRET is shorter than 32 characters", () => {
    setSecret("x".repeat(24)); // Cosmos randomString(24), issue #227
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(false);
      expect(exitCalls).toEqual([1]);
      const banner = errorSpy.mock.calls.flat().join("\n");
      expect(banner).toContain("JWT_SECRET is too short");
      expect(banner).toContain("24 characters");
      expect(banner).toContain("32");
      expect(banner).toContain("openssl rand -base64 32");
      // The secret value itself must never reach the logs.
      expect(banner).not.toContain("x".repeat(24));
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("fails a one-character-under secret (boundary)", () => {
    setSecret("y".repeat(31));
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(false);
      expect(exitCalls).toEqual([1]);
      expect(errorSpy.mock.calls.flat().join("\n")).toContain("31 characters");
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("accepts an exactly-32-character secret (boundary)", () => {
    setSecret("z".repeat(32));
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
    } finally {
      restore();
    }
  });

  describe("when nothing will produce a secret", () => {
    const origBootstrap = process.env.AUTH_BOOTSTRAP;
    const origNodeEnv = process.env.NODE_ENV;

    function setEnv(name: "AUTH_BOOTSTRAP" | "NODE_ENV", value: string | undefined): void {
      if (value === undefined) delete process.env[name];
      else Object.defineProperty(process.env, name, { value, configurable: true, writable: true, enumerable: true });
    }

    afterEach(() => {
      setEnv("AUTH_BOOTSTRAP", origBootstrap);
      setEnv("NODE_ENV", origNodeEnv);
    });

    test("refuses to boot in production with bootstrap off and no secret", () => {
      setSecret(undefined);
      setEnv("AUTH_BOOTSTRAP", "off");
      setEnv("NODE_ENV", "production");
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      const { exitCalls, restore } = stubProcessExit();

      const result = verifyAuthEnvAtBoot();

      expect(result).toBe(false);
      expect(exitCalls).toEqual([1]);
      const banner = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(banner).toContain("JWT_SECRET is not set");
      expect(banner).toContain("AUTH_BOOTSTRAP is off");
      restore();
      errorSpy.mockRestore();
    });

    test("leaves bootstrap-on deployments alone: the first run generates one", () => {
      setSecret(undefined);
      setEnv("AUTH_BOOTSTRAP", undefined);
      setEnv("NODE_ENV", "production");
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      const { exitCalls, restore } = stubProcessExit();

      verifyAuthEnvAtBoot();

      expect(exitCalls).toEqual([]);
      restore();
      errorSpy.mockRestore();
    });

    test("leaves development alone: getJwtSecret still has its fallback there", () => {
      setSecret(undefined);
      setEnv("AUTH_BOOTSTRAP", "off");
      setEnv("NODE_ENV", "development");
      const errorSpy = spyOn(console, "error").mockImplementation(() => {});
      const { exitCalls, restore } = stubProcessExit();

      verifyAuthEnvAtBoot();

      expect(exitCalls).toEqual([]);
      restore();
      errorSpy.mockRestore();
    });
  });
});

/**
 * Backlog K3: STORAGE_ENCRYPTION_KEY had no boot check, so a too-short key threw only at the first
 * storage write - after login, after the migration attempt - and surfaced as a syncError in the UI.
 */
describe("config/auth-preflight STORAGE_ENCRYPTION_KEY", () => {
  const origSecret = process.env.JWT_SECRET;
  const origKey = process.env.STORAGE_ENCRYPTION_KEY;
  const origProvider = process.env.STORAGE_PROVIDER;

  afterEach(() => {
    setEnv("JWT_SECRET", origSecret);
    setEnv("STORAGE_ENCRYPTION_KEY", origKey);
    setEnv("STORAGE_PROVIDER", origProvider);
  });

  function setEnv(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  function stubProcessExit(): { exitCalls: Array<number | undefined>; restore: () => void } {
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    return {
      exitCalls,
      restore: () => {
        process.exit = originalExit;
      },
    };
  }

  test("exits 1 with an actionable banner when a server storage provider has a too-short key", () => {
    setEnv("JWT_SECRET", "a-valid-secret-that-is-32-chars!");
    setEnv("STORAGE_PROVIDER", "postgres");
    setEnv("STORAGE_ENCRYPTION_KEY", "k".repeat(24));
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(false);
      expect(exitCalls).toEqual([1]);
      const banner = errorSpy.mock.calls.flat().join("\n");
      expect(banner).toContain("STORAGE_ENCRYPTION_KEY is too short");
      expect(banner).toContain("24 characters");
      expect(banner).toContain("32");
      // The key value itself must never reach the logs.
      expect(banner).not.toContain("k".repeat(24));
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("stays silent about the same too-short key when STORAGE_PROVIDER is local", () => {
    setEnv("JWT_SECRET", "a-valid-secret-that-is-32-chars!");
    setEnv("STORAGE_PROVIDER", "local");
    setEnv("STORAGE_ENCRYPTION_KEY", "k".repeat(24));
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("stays silent when STORAGE_PROVIDER is unset (the default is local)", () => {
    setEnv("JWT_SECRET", "a-valid-secret-that-is-32-chars!");
    setEnv("STORAGE_PROVIDER", undefined);
    setEnv("STORAGE_ENCRYPTION_KEY", "k".repeat(8));
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("accepts an exactly-32-character key with a server storage provider (boundary)", () => {
    setEnv("JWT_SECRET", "a-valid-secret-that-is-32-chars!");
    setEnv("STORAGE_PROVIDER", "sqlite");
    setEnv("STORAGE_ENCRYPTION_KEY", "m".repeat(32));
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("stays silent when the key is absent under a server provider: encryption falls back to JWT_SECRET", () => {
    setEnv("JWT_SECRET", "a-valid-secret-that-is-32-chars!");
    setEnv("STORAGE_PROVIDER", "sqlite");
    setEnv("STORAGE_ENCRYPTION_KEY", undefined);
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  test("treats an empty key as absent, not as too short", () => {
    setEnv("JWT_SECRET", "a-valid-secret-that-is-32-chars!");
    setEnv("STORAGE_PROVIDER", "postgres");
    setEnv("STORAGE_ENCRYPTION_KEY", "");
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { exitCalls, restore } = stubProcessExit();

    try {
      expect(verifyAuthEnvAtBoot()).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      restore();
      errorSpy.mockRestore();
    }
  });

  // ── AUTH_BOOTSTRAP=off with no secret (#908) ───────────────────────────────
  //
  // The setting is documented as turning off credential generation so an operator supplies
  // their own. It also turns off SECRET generation, which was documented nowhere, and the
  // failure was silent: the server started, the health probe answered "healthy", and every
  // login returned 503. A monitor stayed green through all of it and the first report came
  // from a user who could not sign in.
});

describe("config/auth-preflight AUTH_SESSION_TTL_SECONDS", () => {
  const origTtl = process.env.AUTH_SESSION_TTL_SECONDS;
  const origSecret = process.env.JWT_SECRET;

  afterEach(() => {
    if (origTtl === undefined) delete process.env.AUTH_SESSION_TTL_SECONDS;
    else process.env.AUTH_SESSION_TTL_SECONDS = origTtl;
    if (origSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origSecret;
  });

  function runPreflight(): { result: boolean; exitCalls: Array<number | undefined>; banner: string } {
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = verifyAuthEnvAtBoot();
      return { result, exitCalls, banner: errorSpy.mock.calls.flat().join("\n") };
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }
  }

  test("AUTH_SESSION_TTL_SECONDS of 299, 86401 or abc stops the boot naming the variable", () => {
    process.env.JWT_SECRET = "a-valid-secret-that-is-32-chars!";
    for (const value of ["299", "86401", "abc"]) {
      process.env.AUTH_SESSION_TTL_SECONDS = value;
      const { result, exitCalls, banner } = runPreflight();
      expect(result).toBe(false);
      expect(exitCalls).toEqual([1]);
      expect(banner).toContain("LibreDB Studio cannot start");
      expect(banner).toContain("AUTH_SESSION_TTL_SECONDS");
      expect(banner).toContain("300");
      expect(banner).toContain("86400");
    }
  });

  test("allows boot to continue when AUTH_SESSION_TTL_SECONDS is unset or inside the range", () => {
    process.env.JWT_SECRET = "a-valid-secret-that-is-32-chars!";
    for (const value of [undefined, "300", "28800", "86400"]) {
      if (value === undefined) delete process.env.AUTH_SESSION_TTL_SECONDS;
      else process.env.AUTH_SESSION_TTL_SECONDS = value;
      const { result, exitCalls, banner } = runPreflight();
      expect(result).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(banner).toBe("");
    }
  });
});

/**
 * STORAGE_POSTGRES_SCHEMA names the schema the PostgreSQL storage tables live in. A value that is
 * not a plain lowercase identifier would otherwise surface only at the first storage request, after
 * sign-in, as a failed sync, so the boot refuses it while that provider is selected.
 */
describe("config/auth-preflight STORAGE_POSTGRES_SCHEMA", () => {
  const original = {
    JWT_SECRET: process.env.JWT_SECRET,
    STORAGE_PROVIDER: process.env.STORAGE_PROVIDER,
    STORAGE_POSTGRES_SCHEMA: process.env.STORAGE_POSTGRES_SCHEMA,
    STORAGE_POSTGRES_URL: process.env.STORAGE_POSTGRES_URL,
    STORAGE_ENCRYPTION_KEY: process.env.STORAGE_ENCRYPTION_KEY,
  };

  afterEach(() => {
    for (const [name, value] of Object.entries(original)) setEnv(name, value);
  });

  function setEnv(name: string, value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }

  function run(provider: string | undefined, schema: string | undefined, url?: string) {
    setEnv("JWT_SECRET", "a-valid-secret-that-is-32-chars!");
    setEnv("STORAGE_ENCRYPTION_KEY", undefined);
    setEnv("STORAGE_PROVIDER", provider);
    setEnv("STORAGE_POSTGRES_SCHEMA", schema);
    setEnv("STORAGE_POSTGRES_URL", url);
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    try {
      const result = verifyAuthEnvAtBoot();
      return { result, exitCalls, banner: errorSpy.mock.calls.flat().join("\n") };
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }
  }

  test("an invalid STORAGE_POSTGRES_SCHEMA stops the boot when STORAGE_PROVIDER=postgres", () => {
    const { result, exitCalls, banner } = run("postgres", "Studio-Schema");
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LibreDB Studio cannot start: STORAGE_POSTGRES_SCHEMA is invalid");
    expect(banner).toContain(
      'STORAGE_POSTGRES_SCHEMA must be a lowercase PostgreSQL schema name matching ^[a-z_][a-z0-9_]{0,62}$, got "Studio-Schema"',
    );
  });

  test("a valid or unset STORAGE_POSTGRES_SCHEMA lets the postgres provider boot", () => {
    for (const schema of ["studio", undefined]) {
      const { result, exitCalls, banner } = run("postgres", schema);
      expect(result).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(banner).toBe("");
    }
  });

  test("the variable is inert, and not checked, under any other storage provider", () => {
    for (const provider of ["local", "sqlite", undefined]) {
      const { result, exitCalls } = run(provider, "Studio-Schema");
      expect(result).toBe(true);
      expect(exitCalls).toEqual([]);
    }
  });

  // Studio alone decides the storage pool's TLS from STORAGE_POSTGRES_URL (src/lib/pg-ssl.ts), so a TLS setting it does
  // not take stops the boot by name, without the URL, instead of failing at the first storage request.
  const REFUSED_URL = "postgresql://studio:s3cr3t-pw@db.example.com:5432/app?sslmode=prefer";

  test("a STORAGE_POSTGRES_URL TLS setting Studio does not take stops the boot when STORAGE_PROVIDER=postgres", () => {
    const { result, exitCalls, banner } = run("postgres", "studio", REFUSED_URL);
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LibreDB Studio cannot start: STORAGE_POSTGRES_URL cannot be used");
    expect(banner).toContain("STORAGE_POSTGRES_URL sets sslmode=prefer, which Studio does not take");
    expect(banner).not.toContain("s3cr3t-pw");
  });

  test("the schema is checked before the URL, so an invalid schema is the one banner", () => {
    const { exitCalls, banner } = run("postgres", "Studio-Schema", REFUSED_URL);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("STORAGE_POSTGRES_SCHEMA is invalid");
    expect(banner).not.toContain("STORAGE_POSTGRES_URL");
  });

  test("STORAGE_POSTGRES_URL is not checked under any other storage provider", () => {
    for (const provider of ["local", "sqlite", undefined]) {
      const { result, exitCalls } = run(provider, undefined, REFUSED_URL);
      expect({ provider, result, exitCalls }).toEqual({ provider, result: true, exitCalls: [] });
    }
  });
});

describe("control 1.11: config/auth-preflight OIDC_BEARER_AUDIENCE", () => {
  const KEYS = ["OIDC_BEARER_AUDIENCE", "NEXT_PUBLIC_AUTH_PROVIDER", "OIDC_CLIENT_ID"] as const;
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function run(env: Partial<Record<(typeof KEYS)[number], string>>) {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    try {
      const result = verifyAuthEnvAtBoot();
      return { result, exitCalls, banner: errorSpy.mock.calls.flat().join("\n") };
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }
  }

  test("an audience equal to OIDC_CLIENT_ID stops the boot naming the variable", () => {
    const { result, exitCalls, banner } = run({
      OIDC_BEARER_AUDIENCE: "studio-web",
      NEXT_PUBLIC_AUTH_PROVIDER: "oidc",
      OIDC_CLIENT_ID: "studio-web",
    });
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("LibreDB Studio cannot start: OIDC_BEARER_AUDIENCE is invalid");
    expect(banner).toContain("OIDC_BEARER_AUDIENCE must not equal OIDC_CLIENT_ID");
  });

  test("an audience without NEXT_PUBLIC_AUTH_PROVIDER=oidc stops the boot", () => {
    const { result, exitCalls, banner } = run({
      OIDC_BEARER_AUDIENCE: "studio-api",
      NEXT_PUBLIC_AUTH_PROVIDER: "local",
    });
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banner).toContain("bearer access tokens need NEXT_PUBLIC_AUTH_PROVIDER=oidc");
  });

  test("an unset audience, or a valid one under OIDC, lets the server boot", () => {
    for (const audience of [undefined, "studio-api"]) {
      const { result, exitCalls, banner } = run({
        OIDC_BEARER_AUDIENCE: audience,
        NEXT_PUBLIC_AUTH_PROVIDER: "oidc",
        OIDC_CLIENT_ID: "studio-web",
      });
      expect(result).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(banner).toBe("");
    }
  });
});

describe("config/auth-preflight sign-in mode", () => {
  const KEYS = [
    "NEXT_PUBLIC_AUTH_PROVIDER",
    "OPENSHIFT_OAUTH_CLIENT_ID",
    "OPENSHIFT_OAUTH_TOKEN_FILE",
    "OPENSHIFT_PUBLIC_URL",
    "OPENSHIFT_API_CA_FILE",
    "ADMIN_PASSWORD",
    "OIDC_SESSION_CHECK_SECONDS",
    "OIDC_SCOPE",
  ] as const;
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  function run(env: Partial<Record<(typeof KEYS)[number], string>>) {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const originalExit = process.exit;
    const exitCalls: Array<number | undefined> = [];
    process.exit = ((code?: number) => {
      exitCalls.push(code);
    }) as unknown as typeof process.exit;
    try {
      const result = verifyAuthEnvAtBoot();
      return { result, exitCalls, banners: errorSpy.mock.calls.length, banner: errorSpy.mock.calls.flat().join("\n") };
    } finally {
      process.exit = originalExit;
      errorSpy.mockRestore();
    }
  }

  test("an unknown mode value stops the boot with one banner naming the accepted values", () => {
    const { result, exitCalls, banners, banner } = run({ NEXT_PUBLIC_AUTH_PROVIDER: "OpenShift" });
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banners).toBe(1);
    expect(banner).toContain("LibreDB Studio cannot start: NEXT_PUBLIC_AUTH_PROVIDER is invalid");
    expect(banner).toContain("NEXT_PUBLIC_AUTH_PROVIDER must be local, oidc or openshift, or unset for local");
  });

  test("an openshift variable set outside openshift mode stops the boot with one banner", () => {
    const { result, exitCalls, banners, banner } = run({
      NEXT_PUBLIC_AUTH_PROVIDER: "local",
      OPENSHIFT_PUBLIC_URL: "https://studio.apps.example.com",
    });
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banners).toBe(1);
    expect(banner).toContain("LibreDB Studio cannot start: OpenShift sign-in variables are set");
    expect(banner).toContain("OPENSHIFT_PUBLIC_URL");
    expect(banner).not.toContain("studio.apps.example.com");
  });

  test("an openshift configuration with two problems prints one banner naming both", () => {
    const { result, exitCalls, banners, banner } = run({
      NEXT_PUBLIC_AUTH_PROVIDER: "openshift",
      OPENSHIFT_OAUTH_CLIENT_ID: "system:serviceaccount:os-lab-studio:studio",
      OPENSHIFT_OAUTH_TOKEN_FILE: "/nonexistent/libredb/oauth-client-token",
      OPENSHIFT_PUBLIC_URL: "https://studio.apps.example.com",
      OPENSHIFT_API_CA_FILE: "/nonexistent/libredb/ca.crt",
      ADMIN_PASSWORD: "not-a-real-password-admin",
    });
    expect(result).toBe(false);
    expect(exitCalls).toEqual([1]);
    expect(banners).toBe(1);
    expect(banner).toContain("LibreDB Studio cannot start: the environment contradicts openshift sign-in");
    expect(banner).toContain("   - OPENSHIFT_OAUTH_TOKEN_FILE ");
    expect(banner).toContain("   - OPENSHIFT_API_CA_FILE ");
    expect(banner).toContain("   - ADMIN_PASSWORD ");
    expect(banner).not.toContain("not-a-real-password-admin");
    expect(banner).not.toContain("/nonexistent/");
  });

  test("invalid OIDC_SESSION_CHECK_SECONDS or offline_access with it stops the boot", () => {
    const invalid = run({
      NEXT_PUBLIC_AUTH_PROVIDER: "oidc",
      OIDC_SESSION_CHECK_SECONDS: "0",
    });
    expect(invalid.result).toBe(false);
    expect(invalid.exitCalls).toEqual([1]);
    expect(invalid.banner).toContain("OIDC_SESSION_CHECK_SECONDS is invalid");

    const offline = run({
      NEXT_PUBLIC_AUTH_PROVIDER: "oidc",
      OIDC_SESSION_CHECK_SECONDS: "60",
      OIDC_SCOPE: "openid profile offline_access",
    });
    expect(offline.result).toBe(false);
    expect(offline.exitCalls).toEqual([1]);
    expect(offline.banner).toContain("OIDC_SESSION_CHECK_SECONDS is invalid");
  });

  test("local and oidc modes without openshift variables boot as before", () => {
    for (const mode of [undefined, "local", "oidc"]) {
      const { result, exitCalls, banner } = run({ NEXT_PUBLIC_AUTH_PROVIDER: mode });
      expect(result).toBe(true);
      expect(exitCalls).toEqual([]);
      expect(banner).toBe("");
    }
  });
});
