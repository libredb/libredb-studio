/**
 * The bind-then-close matcher (tests/helpers/bind-then-close.ts), held to the forms the repository wrote and the
 * look-alikes it must leave alone. Every form is planted in a string, which the matcher does not read as code, so
 * this file is no finding of the guard that uses the matcher.
 */
import { describe, expect, test } from "bun:test";
import { bindThenCloseFindings, inBindThenCloseScope } from "../helpers/bind-then-close";

const found = async (text: string, path = "tests/unit/planted.test.ts"): Promise<string[]> =>
  (await bindThenCloseFindings({ path, text })).map(
    (finding) => `${finding.owner} | ${finding.receiver} | ${finding.form}`,
  );

describe("scope", () => {
  test("reads code under the test directories of the repository and its extension", () => {
    for (const path of [
      "tests/unit/a.test.ts",
      "tests/helpers/a.ts",
      "tests/live/a.mjs",
      "e2e/a.spec.ts",
      "vscode-extension/test/unit/a.test.ts",
      "tests/a.cjs",
      "tests/a.mts",
      "tests/a.cts",
      "tests/a.js",
      "tests/a.jsx",
    ])
      expect(inBindThenCloseScope(path)).toBe(true);
  });

  test("leaves out source, scripts, any other directory's tests and every file that is not code", () => {
    for (const path of [
      "src/lib/a.ts",
      "scripts/a.mjs",
      "docs/tests/a.test.ts",
      "vscode-extension/src/a.ts",
      "tests/fixtures/a.json",
      "tests/a.md",
    ])
      expect(inBindThenCloseScope(path)).toBe(false);
  });

  test("a file that is not code it parses fails by name", async () => {
    await expect(bindThenCloseFindings({ path: "tests/a.json", text: "{}" })).rejects.toThrow(
      "tests/a.json is not a file the bind-then-close matcher parses",
    );
  });
});

describe("a port read after the listener closed", () => {
  test("a helper that returns the port after an awaited close", async () => {
    const text = `
      async function closedPort(): Promise<number> {
        const probe = createServer();
        await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
        const free = (probe.address() as AddressInfo).port;
        await new Promise<void>((resolve) => probe.close(() => resolve()));
        return free;
      }`;
    expect(await found(text)).toEqual(["closedPort | probe | read after close"]);
  });

  test("a helper that resolves the port inside the close callback", async () => {
    const text = `
      const freePort = (): Promise<number> =>
        new Promise((resolve) => {
          const server = createServer();
          server.listen(0, "127.0.0.1", () => {
            const { port } = server.address() as AddressInfo;
            server.close(() => resolve(port));
          });
        });`;
    expect(await found(text)).toEqual(["freePort | server | read after close"]);
  });

  test("a fixture's port read after the fixture closed, in a test", async () => {
    const text = `
      test("a refused dial", async () => {
        const closed = await startServer();
        await closed.close();
        await dial(closed.port);
      });`;
    expect(await found(text)).toEqual(["a refused dial | closed | read after close"]);
  });

  test("a fixture stopped rather than closed", async () => {
    const text = `
      test("a refused dial", async () => {
        const gone = await peer([]);
        const port = gone.port;
        await gone.stop();
        await dial(port);
      });`;
    expect(await found(text)).toEqual(["a refused dial | gone | read after close"]);
  });

  test("a UDP socket bound on port 0 and closed", async () => {
    const text = `
      test("a port with nothing behind it", async () => {
        const dead = createSocket("udp4");
        await new Promise<void>((resolve) => dead.bind(0, "127.0.0.1", () => resolve()));
        const port = (dead.address() as { port: number }).port;
        await new Promise<void>((resolve) => dead.close(() => resolve()));
        await read(port);
      });`;
    expect(await found(text)).toEqual(["a port with nothing behind it | dead | read after close"]);
  });

  test("a port destructured from the fixture itself", async () => {
    const text = `
      test("a refused dial", async () => {
        const dev = await device();
        const { port } = dev;
        await dev.close();
        await dial(port);
      });`;
    expect(await found(text)).toEqual(["a refused dial | dev | read after close"]);
  });

  test("a port a listen helper returned", async () => {
    const text = `
      test("a refused dial", async () => {
        const server = createServer();
        const port = await listenOn(server);
        await new Promise((resolve) => server.close(resolve));
        await dial(port);
      });`;
    expect(await found(text)).toEqual(["a refused dial | server | read after close"]);
  });

  test("a port a listen helper returned, bound past a hole in an array pattern", async () => {
    const text = `
      test("a refused dial", async () => {
        const server = createServer();
        const [, port] = await listenOn(server);
        await new Promise((resolve) => server.close(resolve));
        await dial(port);
      });`;
    expect(await found(text)).toEqual(["a refused dial | server | read after close"]);
  });

  test("a use inside a callback nested after the close", async () => {
    const text = `
      test("a refused dial", async () => {
        const listener = createServer();
        await new Promise<void>((resolve) => listener.listen(0, resolve));
        const address = listener.address() as AddressInfo;
        await new Promise((resolve) => listener.close(resolve));
        await Promise.all([1, 2].map(async () => dial(address.port)));
      });`;
    expect(await found(text)).toEqual(["a refused dial | listener | read after close"]);
  });

  test("a port dialed inside the value under test of an expect", async () => {
    const text = `
      test("a refused dial", async () => {
        const closed = await listener();
        const port = closed.port;
        await closed.close();
        expect(await connected(\`opc.tcp://127.0.0.1:\${port}/p\`)).toBeInstanceOf(Error);
      });`;
    expect(await found(text)).toEqual(["a refused dial | closed | read after close"]);
  });
});

describe("a bind of the refused port", () => {
  test("a listen or bind whose port is the refused loopback port", async () => {
    const text = `
      test("holds the refused port", async () => {
        server.listen(REFUSED_LOOPBACK_PORT, "127.0.0.1");
      });
      test("holds the refused port as an option", async () => {
        server.listen({ port: REFUSED_LOOPBACK_PORT, host: "127.0.0.1" });
      });
      test("binds the refused port", async () => {
        socket.bind(REFUSED_LOOPBACK_PORT);
      });`;
    expect(await found(text)).toEqual([
      "holds the refused port | REFUSED_LOOPBACK_PORT | bind of the refused port",
      "holds the refused port as an option | REFUSED_LOOPBACK_PORT | bind of the refused port",
      "binds the refused port | REFUSED_LOOPBACK_PORT | bind of the refused port",
    ]);
  });

  test("a dial of the refused port is no bind", async () => {
    const text = `
      test("a refused dial", async () => {
        await dial(REFUSED_LOOPBACK_PORT);
        connect({ port: REFUSED_LOOPBACK_PORT, host: "127.0.0.1" });
      });`;
    expect(await found(text)).toEqual([]);
  });
});

describe("look-alikes it leaves alone", () => {
  test("a close inside a fixture's own close method", async () => {
    const text = `
      async function startServer() {
        const server = createServer();
        await new Promise<void>((resolve) => server.listen(0, resolve));
        const { port } = server.address() as AddressInfo;
        return { port, close: () => new Promise((resolve) => server.close(resolve)) };
      }`;
    expect(await found(text)).toEqual([]);
  });

  test("a close pushed onto the closers a test runs at its end", async () => {
    const text = `
      test("a live dial", async () => {
        const server = createServer();
        await new Promise<void>((resolve) => server.listen(0, resolve));
        closers.push(() => server.close());
        await dial(server.address().port);
      });`;
    expect(await found(text)).toEqual([]);
  });

  test("a close in a hook", async () => {
    const text = `
      let server: Server;
      beforeAll(async () => {
        server = createServer();
        await new Promise<void>((resolve) => server.listen(0, resolve));
      });
      afterAll(() => server.close());
      test("a live dial", async () => {
        await dial(server.address().port);
      });`;
    expect(await found(text)).toEqual([]);
  });

  test("a port read after the close only as the expected value of an expect", async () => {
    const text = `
      test("names the port it served", async () => {
        const server = await startServer();
        const message = await answer(server.port);
        await server.close();
        expect(message).toContain(String(server.port));
      });`;
    expect(await found(text)).toEqual([]);
  });

  test("a listener assigned again between the close and the read", async () => {
    const text = `
      test("a second listener", async () => {
        let server = await startServer();
        await server.close();
        server = await startServer();
        await dial(server.port);
      });`;
    expect(await found(text)).toEqual([]);
  });

  test("a port read before the close", async () => {
    const text = `
      test("a live dial", async () => {
        const server = await startServer();
        await dial(server.port);
        await server.close();
      });`;
    expect(await found(text)).toEqual([]);
  });
});
