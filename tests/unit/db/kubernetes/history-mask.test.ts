/**
 * The kubectl dialect's history mask: the six credential flags the console refuses are the flags query history
 * masks, so a line pasted with a token or a Secret's value is stored without it, whatever form the flag takes.
 *
 * describe "historyMaskOf" > "the shipped catalog: kubectl's row
 * states its six credential flags" is Kubernetes' half of the shared test tests/unit/lib/history-mask.test.ts's title
 * "the shipped catalog: kubectl's row states its six credential flags, and no other row states a mask", split out
 * under the same describe path; the rule over every row stays in that file as "the shipped catalog: a row states a mask
 * exactly where its declaration states one". Kubernetes' switch ports or removes tests/unit/db/kubernetes/ and names
 * each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { CREDENTIAL_FLAGS } from "@/lib/languages/kubectl/commands";
import { QUERY_DIALECTS } from "@/lib/db/query-dialects";
import { historyMaskOf, maskStatementForHistory } from "@/lib/history-mask";
import { bundledClientCatalog } from "../../../helpers/engine-catalog";

const SECRET = "eyJhbGciOi-history-marker";

/** The kubectl dialect's row, as the kubernetes engine's catalog entry states it. */
const KUBECTL = bundledClientCatalog().engines.find((engine) => engine.client.editor.tabType === "kubectl")?.client
  .editor.dialect;
if (KUBECTL === undefined || KUBECTL === null) throw new Error("the bundled catalog states no kubectl dialect row");

describe("the kubectl history mask", () => {
  // The kubernetes declaration states the six flags its dialect masks, and the kubectl family module lists the flags
  // the console refuses: two statements of one list, which this test holds equal, flag by flag and in order.
  test("the dialect declares exactly the console's credential flags", () => {
    expect(QUERY_DIALECTS.kubectl.historyMask).toEqual({ credentialFlags: [...CREDENTIAL_FLAGS] });
    expect(historyMaskOf(KUBECTL)).toEqual({ credentialFlags: [...CREDENTIAL_FLAGS] });
  });

  test.each([
    `kubectl get pods --token=${SECRET}`,
    `kubectl get pods --token ${SECRET} -n shop`,
    `kubectl --password '${SECRET} two' get pods`,
    `kubectl get pods "--client-key=${SECRET}"`,
    `kubectl get pods --client-certificate=/home/${SECRET}.crt`,
    `kubectl get pods --token=${SECRET} | head`,
  ])("%j is stored without its credential", (text) => {
    const stored = maskStatementForHistory(text, historyMaskOf(KUBECTL));
    expect(stored).not.toContain(SECRET);
    expect(stored).toContain("kubectl");
  });

  test.each([
    `kubectl create secret generic db --from-literal=password=${SECRET}`,
    `kubectl create secret generic db --from-literal password=${SECRET}`,
    `kubectl create secret docker-registry reg --docker-server=r.io --docker-username=u --docker-password=${SECRET}`,
    `kubectl create secret docker-registry reg --docker-password ${SECRET}`,
  ])("%j, a Secret-creating line the console refuses, is stored without its value", (text) => {
    const stored = maskStatementForHistory(text, historyMaskOf(KUBECTL));
    expect(stored).not.toContain(SECRET);
    expect(stored).toContain("kubectl create secret");
  });
});

describe("historyMaskOf", () => {
  test("the shipped catalog: kubectl's row states its six credential flags", () => {
    const kubectl = {
      credentialFlags: [
        "--token",
        "--password",
        "--client-key",
        "--client-certificate",
        "--from-literal",
        "--docker-password",
      ],
    };
    const masked = bundledClientCatalog().engines.filter(
      (engine) => historyMaskOf(engine.client.editor.dialect) !== undefined,
    );
    expect(masked.map((engine) => engine.client.editor.tabType)).toEqual(["kubectl"]);
    expect(historyMaskOf(masked[0]?.client.editor.dialect ?? null)).toEqual(kubectl);
  });
});
