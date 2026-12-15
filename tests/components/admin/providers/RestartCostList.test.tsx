/**
 * What a plan's restart costs (src/components/admin/providers/RestartCostList.tsx): one sentence per case the server
 * found, and the memory the next boot adds against the container's limit, each unknown said as unknown.
 */
import "../../../setup-dom";

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { RestartCostList } from "@/components/admin/providers/RestartCostList";
import type { RestartCase, RestartCost } from "@/lib/provider-install/restart-cost";

afterEach(() => {
  cleanup();
});

function cost(cases: RestartCase[], memory: Partial<RestartCost["memory"]> = {}): RestartCost {
  return {
    cases,
    memory: {
      packagesAdded: 1,
      bootHeapMb: 0.8,
      installerPeakMib: 152,
      containerLimit: { kind: "unknown" },
      ...memory,
    },
  };
}

function items(restart: RestartCost): string[] {
  const { getAllByRole } = render(<RestartCostList cost={restart} />);
  return getAllByRole("listitem").map((item) => item.textContent ?? "");
}

describe("RestartCostList", () => {
  test("generated secrets name each secret, what a new container does with it, and the data directory's state", () => {
    expect(
      items(
        cost([
          { case: "auth-secrets-generated", secrets: ["jwtSecret", "adminPassword"], dataPersistence: "ephemeral" },
        ]),
      )[0],
    ).toBe(
      "JWT_SECRET and ADMIN_PASSWORD were generated at first boot and the data directory is ephemeral: a new container signs every user out and generates a new admin password.",
    );
    cleanup();
    expect(
      items(cost([{ case: "auth-secrets-generated", secrets: ["adminPassword"], dataPersistence: "undeclared" }]))[0],
    ).toBe(
      "ADMIN_PASSWORD was generated at first boot and the data directory is not declared persistent (LIBREDB_DATA_PERSISTENCE is unset): a new container generates a new admin password.",
    );
    cleanup();
    expect(
      items(cost([{ case: "auth-secrets-generated", secrets: ["jwtSecret"], dataPersistence: "ephemeral" }]))[0],
    ).toBe(
      "JWT_SECRET was generated at first boot and the data directory is ephemeral: a new container signs every user out.",
    );
  });

  test("each other case has its sentence", () => {
    expect(
      items(
        cost([
          { case: "openshift-single-replica" },
          { case: "single-replica", recentReplicas: 1, installMs: 4200 },
          { case: "single-replica", recentReplicas: 0, installMs: 33_000 },
          { case: "unshared-store" },
          { case: "agent-local-ledger" },
          { case: "rolling-possible", recentReplicas: 3 },
        ]),
      ).slice(0, 6),
    ).toEqual([
      "OpenShift sign-in keeps its tokens in server memory and allows one replica: the restart is an outage, and everyone signs in again.",
      "1 replica reported in the last 10 minutes: the restart is an outage of one boot plus the install, about 4.2 s as this trial measured.",
      "0 replicas reported in the last 10 minutes: the restart is an outage of one boot plus the install, about 33.0 s as this trial measured.",
      "Studio's store is a file on this server that no second replica can share, so this deployment runs one replica.",
      "The agent runs on its local ledger, which forbids a second replica.",
      "3 replicas reported in the last 10 minutes, the JWT secret comes from the environment and every replica shares the store: a rolling restart keeps the deployment serving.",
    ]);
  });

  test("the memory line names the boot heap, the installer's measured peak and the container limit, or that each is unknown", () => {
    expect(items(cost([], { containerLimit: { kind: "bytes", bytes: 1024 * 1024 * 1024 } }))).toEqual([
      "The next boot adds about 0.8 MB of boot heap for 1 package added, and its installer peaks at about 152 MiB, against a container memory limit of 1024 MiB.",
    ]);
    cleanup();
    expect(
      items(
        cost([], { packagesAdded: 0, bootHeapMb: 0, installerPeakMib: null, containerLimit: { kind: "unlimited" } }),
      ),
    ).toEqual([
      "The next boot adds about 0.0 MB of boot heap for 0 packages added, and its installer's peak for a set this large was never measured, with no container memory limit.",
    ]);
    cleanup();
    expect(items(cost([], { packagesAdded: 2, bootHeapMb: 1.6 }))).toEqual([
      "The next boot adds about 1.6 MB of boot heap for 2 packages added, and its installer peaks at about 152 MiB, against a container memory limit Studio cannot read.",
    ]);
  });
});
