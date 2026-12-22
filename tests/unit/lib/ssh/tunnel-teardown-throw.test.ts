import "../../../setup";
import { describe, expect, mock, spyOn, test } from "bun:test";
import { EventEmitter } from "events";
import net from "node:net";
import { logger } from "@/lib/logger";
import type { SSHTunnelConfig } from "@/lib/types";

/**
 * Tearing down one failed SSH session must end only that dial or that tunnel.
 *
 * ssh2's `Client.end()` sends DISCONNECT, which encrypts a packet, and it throws when the session's
 * outbound path is the thing that broke (#3737: a cipher binding that failed under the runtime's
 * OpenSSL). The tunnel's `error` listener runs inside ssh2's `emit`, so a throw there left the listener as
 * an uncaught exception and the whole server exited; the tunnel's cleanup is run without an awaiting
 * caller when the session is lost, so a throw there was an unhandled rejection.
 */

class MockSSHClient extends EventEmitter {
  destroyed = false;

  connect() {
    setTimeout(() => {
      if (sessionPlan === "fail-during-dial") {
        this.emit("error", new Error("Handshake failed: no matching cipher"));
        return;
      }
      this.emit("ready");
    }, 0);
  }

  setNoDelay() {}

  forwardOut() {
    throw new Error("the fixture opens no channel");
  }

  end(): never {
    throw new Error("error:03000094:digital envelope routines::invalid operation");
  }

  destroy() {
    this.destroyed = true;
    return this;
  }
}

let sessionPlan: "fail-during-dial" | "ready" = "ready";
const clients: MockSSHClient[] = [];

mock.module("ssh2", () => ({
  Client: class {
    constructor() {
      const client = new MockSSHClient();
      clients.push(client);
      return client;
    }
  },
}));

const { createSSHTunnel, hasTunnel } = await import("@/lib/ssh/tunnel");

const BASTION: SSHTunnelConfig = {
  enabled: true,
  host: "bastion.example.com",
  port: 22,
  username: "admin",
  authMethod: "password",
  password: "pass",
};

/**
 * Runs `scenario` with the process's uncaught-exception and unhandled-rejection listeners counted, and
 * gives the event loop time to deliver what the scenario left behind before the listeners come off.
 */
async function withProcessFaultsRecorded(scenario: () => Promise<void>): Promise<unknown[]> {
  const faults: unknown[] = [];
  const record = (fault: unknown) => faults.push(fault);
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);
  try {
    await scenario();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    process.off("uncaughtException", record);
    process.off("unhandledRejection", record);
  }
  return faults;
}

/** A connect to the loopback endpoint, as a driver makes it: whether it was accepted or refused. */
function dial(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.on("connect", () => {
      socket.destroy();
      resolve("accepted");
    });
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(`error ${error.code}`));
  });
}

describe("an SSH session whose end() throws", () => {
  test("failing during the dial rejects that dial with the SSH error and raises nothing on the process", async () => {
    sessionPlan = "fail-during-dial";
    const connId = `teardown-throw-dial-${Date.now()}`;
    const failed = spyOn(logger, "error");
    try {
      let rejection: unknown;
      const faults = await withProcessFaultsRecorded(async () => {
        rejection = await createSSHTunnel(connId, BASTION, "db.internal", 5432).catch((error: unknown) => error);
      });

      expect(faults).toEqual([]);
      expect(String(rejection)).toBe("Error: SSH connection error: Handshake failed: no matching cipher");
      expect(hasTunnel(connId)).toBe(false);
      // The DISCONNECT could not be sent, so the socket is destroyed instead of being left open.
      expect(clients[clients.length - 1].destroyed).toBe(true);
      // The teardown failure is reported, with the connection it belongs to.
      const reported = failed.mock.calls.filter(([, error]) => String(error).includes("invalid operation"));
      expect(reported).toHaveLength(1);
      expect(String(reported[0][0])).toContain(connId);
      expect(reported[0][2]).toEqual({ connectionId: connId });
    } finally {
      failed.mockRestore();
    }
  });

  test("failing after the tunnel was handed out takes the tunnel out of the pool and raises nothing on the process", async () => {
    sessionPlan = "ready";
    const connId = `teardown-throw-ready-${Date.now()}`;
    const failed = spyOn(logger, "error");
    const warned = spyOn(logger, "warn");
    try {
      const tunnel = await createSSHTunnel(connId, BASTION, "db.internal", 5432);
      expect(hasTunnel(connId)).toBe(true);
      const client = clients[clients.length - 1];

      const faults = await withProcessFaultsRecorded(async () => {
        client.emit("error", new Error("Protocol error: bad packet length"));
      });

      expect(faults).toEqual([]);
      expect(hasTunnel(connId)).toBe(false);
      expect(await dial(tunnel.localPort)).toBe("error ECONNREFUSED");
      expect(client.destroyed).toBe(true);
      const lost = warned.mock.calls.filter(([message]) => String(message).includes("bad packet length"));
      expect(lost).toHaveLength(1);
      const reported = failed.mock.calls.filter(([, error]) => String(error).includes("invalid operation"));
      expect(reported).toHaveLength(1);
      expect(String(reported[0][0])).toContain(connId);
      expect(reported[0][2]).toEqual({ connectionId: connId });
    } finally {
      failed.mockRestore();
      warned.mockRestore();
    }
  });

  test("closed by its owner rejects that close with end()'s error, after destroying the socket", async () => {
    sessionPlan = "ready";
    const connId = `teardown-throw-close-${Date.now()}`;
    const tunnel = await createSSHTunnel(connId, BASTION, "db.internal", 5432);
    const client = clients[clients.length - 1];

    await expect(tunnel.close()).rejects.toThrow("error:03000094:digital envelope routines::invalid operation");

    expect(hasTunnel(connId)).toBe(false);
    expect(client.destroyed).toBe(true);
    expect(await dial(tunnel.localPort)).toBe("error ECONNREFUSED");
  });

  test("whose loopback listener fails rejects that dial with the listener error and raises nothing on the process", async () => {
    sessionPlan = "ready";
    const connId = `teardown-throw-listen-${Date.now()}`;
    const failed = spyOn(logger, "error");
    const listen = spyOn(net.Server.prototype, "listen").mockImplementationOnce(function (this: net.Server) {
      queueMicrotask(() => this.emit("error", new Error("listen EMFILE: too many open files")));
      return this;
    });
    try {
      let rejection: unknown;
      const faults = await withProcessFaultsRecorded(async () => {
        rejection = await createSSHTunnel(connId, BASTION, "db.internal", 5432).catch((error: unknown) => error);
      });

      expect(faults).toEqual([]);
      expect(String(rejection)).toBe("Error: SSH tunnel local server error: listen EMFILE: too many open files");
      expect(hasTunnel(connId)).toBe(false);
      expect(clients[clients.length - 1].destroyed).toBe(true);
      const reported = failed.mock.calls.filter(([, error]) => String(error).includes("invalid operation"));
      expect(reported).toHaveLength(1);
      expect(reported[0][2]).toEqual({ connectionId: connId });
    } finally {
      failed.mockRestore();
      listen.mockRestore();
    }
  });
});
