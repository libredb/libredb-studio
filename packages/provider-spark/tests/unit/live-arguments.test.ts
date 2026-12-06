/**
 * The hand-run Spark live tools' inputs: the variables tests/helpers/spark-live.ts reads, each refused with
 * exit code 2 before any socket, naming the variable and never its value; the mask every printed line passes; the TLS
 * proxy's configuration; and tests/fixtures/docker/spark/make-certs.sh, which writes the proxy's throwaway
 * certificates outside the repository.
 *
 * Moved from Studio's tests/unit/db/spark/live-arguments.test.ts with the provider. The compose services themselves
 * are Studio's database-compose.yml, which a package does not read: the titles that read them stay with the live run,
 * which brings the services up (the etcd package's precedent).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  maskSparkLive,
  readSparkLiveArguments,
  type SparkLiveArguments,
  sparkLiveSecrets,
} from "../helpers/spark-live";
import { describeIf, MISSING_POSIX_FILE_MODES, missingPosixShell, posixShell } from "../helpers/posix";

/** The fixture kit of the TLS proxy. */
const KIT = path.resolve(import.meta.dir, "../fixtures/docker/spark");
// 27 characters, a multiple of 3, so its base64 carries no `=` padding and masks whole.
const TOKEN = "studio-live-token-012345678";
const temporary: string[] = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});
function tlsDir(files: readonly string[] = ["ca.pem", "server.pem", "server.key"]): string {
  const directory = mkdtempSync(path.join(tmpdir(), "spark-tls-"));
  temporary.push(directory);
  for (const file of files) writeFileSync(path.join(directory, file), "test material\n");
  return directory;
}
function environment(overrides: Readonly<Record<string, string | undefined>> = {}) {
  return {
    SPARK_CONNECT_TOKEN: TOKEN,
    SPARK_TLS_DIR: tlsDir(),
    SPARK_LIVE_TARGET: "127.0.0.1:15002",
    SPARK_LIVE_TARGET_41: "127.0.0.1:15003",
    SPARK_LIVE_TARGET_AUTH: "127.0.0.1:15004",
    SPARK_LIVE_TARGET_TLS: "127.0.0.1:15005",
    SPARK_LIVE_UI: "http://127.0.0.1:4040",
    SPARK_LIVE_UI_41: "http://127.0.0.1:4041",
    ...overrides,
  };
}

describe("readSparkLiveArguments", () => {
  test("reads every variable into the four targets and the two driver UIs", () => {
    const env = environment();
    const args = readSparkLiveArguments(env) as SparkLiveArguments;
    expect(args).toEqual({
      token: TOKEN,
      tlsDir: env.SPARK_TLS_DIR as string,
      targets: {
        spark: { host: "127.0.0.1", port: 15002 },
        "spark-4-1": { host: "127.0.0.1", port: 15003 },
        "spark-auth": { host: "127.0.0.1", port: 15004 },
        "spark-tls": { host: "127.0.0.1", port: 15005 },
      },
      driverUi: { spark: "http://127.0.0.1:4040", "spark-4-1": "http://127.0.0.1:4041" },
    });
  });

  test.each([
    "SPARK_CONNECT_TOKEN",
    "SPARK_TLS_DIR",
    "SPARK_LIVE_TARGET",
    "SPARK_LIVE_TARGET_41",
    "SPARK_LIVE_TARGET_AUTH",
    "SPARK_LIVE_TARGET_TLS",
    "SPARK_LIVE_UI",
    "SPARK_LIVE_UI_41",
  ])("%s unset or blank is refused with exit code 2, naming it", (name) => {
    for (const value of [undefined, "", "   "]) {
      expect(readSparkLiveArguments(environment({ [name]: value }))).toEqual({
        exitCode: 2,
        message: `${name} is not set; nothing was sent.`,
      });
    }
  });

  test("a token that is short or holds a character a header cannot carry is refused without repeating it", () => {
    for (const token of ["short", `${TOKEN}\n`, `${TOKEN} x`]) {
      const refusal = readSparkLiveArguments(environment({ SPARK_CONNECT_TOKEN: token }));
      expect(refusal).toEqual({
        exitCode: 2,
        message:
          "SPARK_CONNECT_TOKEN must be 16 to 256 letters, digits or the characters . _ ~ + / = -; nothing was sent.",
      });
    }
  });

  test("a TLS directory that is relative, inside the repository or without ca.pem is refused", () => {
    const outside =
      "SPARK_TLS_DIR must be an absolute directory outside the repository that holds ca.pem, server.pem and server.key; nothing was sent.";
    for (const dir of ["relative/certs", KIT, tlsDir(["server.pem", "server.key"])]) {
      expect(readSparkLiveArguments(environment({ SPARK_TLS_DIR: dir }))).toEqual({ exitCode: 2, message: outside });
    }
  });

  test("a target that is not a loopback host and port is refused, since the tools reach local fixtures only", () => {
    for (const target of [
      "spark.example.com:15002",
      "10.0.0.5:15002",
      "127.0.0.1",
      "127.0.0.1:0",
      "127.0.0.1:70000",
      "http://127.0.0.1:15002",
    ]) {
      expect(readSparkLiveArguments(environment({ SPARK_LIVE_TARGET_AUTH: target }))).toEqual({
        exitCode: 2,
        message: "SPARK_LIVE_TARGET_AUTH must be a loopback host and port such as 127.0.0.1:15004; nothing was sent.",
      });
    }
    const args = readSparkLiveArguments(
      environment({ SPARK_LIVE_TARGET: "localhost:15002", SPARK_LIVE_TARGET_41: "[::1]:15003" }),
    ) as SparkLiveArguments;
    expect(args.targets.spark).toEqual({ host: "localhost", port: 15002 });
    expect(args.targets["spark-4-1"]).toEqual({ host: "::1", port: 15003 });
  });

  test("a driver UI that is not http on a loopback host with no path is refused", () => {
    for (const ui of [
      "https://127.0.0.1:4040",
      "http://spark.example.com:4040",
      "http://127.0.0.1:4040/jobs",
      "127.0.0.1:4040",
    ]) {
      expect(readSparkLiveArguments(environment({ SPARK_LIVE_UI_41: ui }))).toEqual({
        exitCode: 2,
        message:
          "SPARK_LIVE_UI_41 must be http:// on a loopback host and port with no path, such as http://127.0.0.1:4041; nothing was sent.",
      });
    }
  });
});

describe("the mask", () => {
  test("the secrets are the token's forms, and every one is masked in a printed line", () => {
    const args = readSparkLiveArguments(environment()) as SparkLiveArguments;
    const secrets = sparkLiveSecrets(args);
    expect(secrets).toContain(TOKEN);
    expect(secrets).toContain(Buffer.from(TOKEN).toString("base64").replace(/=+$/, ""));
    const line = `authorization: Bearer ${TOKEN}; echoed ${Buffer.from(TOKEN).toString("base64")}`;
    const masked = maskSparkLive(line, secrets);
    expect(masked).not.toContain(TOKEN);
    expect(masked).toBe("authorization: Bearer <masked>; echoed <masked>");
    expect(maskSparkLive("nothing secret", secrets)).toBe("nothing secret");
    expect(maskSparkLive("kept", ["", "x".repeat(0)])).toBe("kept");
  });
});

describe("the TLS proxy", () => {
  test("the proxy terminates TLS with HTTP/2, passes gRPC to spark-auth and allows a 300 s silent stream", () => {
    const conf = readFileSync(path.join(KIT, "nginx.conf"), "utf8");
    for (const line of [
      "listen 15005 ssl;",
      "http2 on;",
      "ssl_certificate /etc/nginx/certs/server.pem;",
      "ssl_certificate_key /etc/nginx/certs/server.key;",
      "grpc_read_timeout 300s;",
      "grpc_send_timeout 300s;",
      "grpc_pass grpc://spark-auth:15002;",
    ]) {
      expect(conf).toContain(line);
    }
  });
});

// The script resolves POSIX paths and sets POSIX file modes on what it writes, so it runs where those exist; on
// Windows the skip names why, as every packaging script test here does.
const BASH = posixShell("bash");

describeIf(missingPosixShell("bash") ?? MISSING_POSIX_FILE_MODES, "tests/fixtures/docker/spark/make-certs.sh", () => {
  const SCRIPT = path.join(KIT, "make-certs.sh");

  test("refuses a directory inside the repository and writes nothing there", () => {
    const run = spawnSync(BASH!, [SCRIPT, path.join(KIT, "certs")], { encoding: "utf8" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("outside the repository");
    expect(readdirSync(KIT).sort()).toEqual(["make-certs.sh", "nginx.conf"]);
  });

  test("refuses a nested directory inside the repository before creating any level of it", () => {
    const run = spawnSync(BASH!, [SCRIPT, path.join(KIT, "certs", "nested")], {
      encoding: "utf8",
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("outside the repository");
    expect(readdirSync(KIT).sort()).toEqual(["make-certs.sh", "nginx.conf"]);
  });

  test("refuses a path that climbs back through a level it would create, and creates nothing", () => {
    const parent = mkdtempSync(path.join(tmpdir(), "spark-certs-"));
    temporary.push(parent);
    const climb = "../".repeat(parent.split("/").length);
    const run = spawnSync(BASH!, [SCRIPT, `${parent}/missing/${climb}${KIT.slice(1)}/certs`], {
      encoding: "utf8",
    });
    expect(run.status).toBe(2);
    expect(readdirSync(parent)).toEqual([]);
    expect(readdirSync(KIT).sort()).toEqual(["make-certs.sh", "nginx.conf"]);
  });

  test("writes a CA and a server certificate for localhost and 127.0.0.1 signed by it, and nothing else", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "spark-certs-"));
    temporary.push(directory);
    const run = spawnSync(BASH!, [SCRIPT, directory], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(readdirSync(directory).sort()).toEqual(["ca.pem", "server.key", "server.pem"]);
    const san = execFileSync(
      "openssl",
      ["x509", "-in", path.join(directory, "server.pem"), "-noout", "-ext", "subjectAltName"],
      {
        encoding: "utf8",
      },
    );
    expect(san).toContain("DNS:localhost");
    expect(san).toContain("IP Address:127.0.0.1");
    const verified = execFileSync(
      "openssl",
      ["verify", "-CAfile", path.join(directory, "ca.pem"), path.join(directory, "server.pem")],
      { encoding: "utf8" },
    );
    expect(verified.trim()).toEndWith(": OK");
  });
});

describe("the capture harness's usage", () => {
  test("the usage names the setup, capture, readme and surfaces modes in that order", () => {
    const harness = readFileSync(path.resolve(import.meta.dir, "../live/spark-evidence.ts"), "utf8");
    const usage = harness.match(/const USAGE =\s*"([^"]*)"/)?.[1];
    if (usage === undefined) throw new Error("tests/live/spark-evidence.ts declares no USAGE");
    const modes = usage.match(/--[a-z]+/g) ?? [];
    expect(modes).toStrictEqual(["--setup", "--capture", "--readme", "--surfaces"]);
  });
});
