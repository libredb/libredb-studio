import "../../../setup-dom";

import { describe, expect, mock, test } from "bun:test";
import { act } from "@testing-library/react";
import { useConnectionForm } from "@/hooks/use-connection-form";
import type { DatabaseConnection } from "@/lib/types";
import { bundledClientCatalog, renderHookWithEngineCatalog as renderHook } from "../../../helpers/engine-catalog";

/**
 * InfluxDB's and InfluxDB 3's Host box through the real form hook and the real composer: describe "useConnectionForm:
 * the real InfluxDB rows (InfluxDB spec A.3)" moved out of the shared test
 * tests/hooks/use-connection-form-host-uri.test.ts with its title, inputs and assertions kept, and the least of the
 * file's `renderForm` it reads copied (it renders in the bundled catalog and starts a new connection from PostgreSQL's
 * form). The rules over every engine stay in that
 * file on its planted address cases (`URI_TYPE`); this case pins the pair's own declared Host address schemes. The
 * pair's switch ports or removes tests/unit/db/influxdb/ and names each title here in its case table.
 */

const BUNDLED = bundledClientCatalog();

function renderForm() {
  const onConnect = mock((_connection: DatabaseConnection) => {});
  const onTestConnection = mock(async (_connection: DatabaseConnection) => ({ success: true }));
  const view = renderHook(
    () => useConnectionForm({ isOpen: true, onClose: () => {}, onConnect, editConnection: null, onTestConnection }),
    { catalog: BUNDLED },
  );
  // A new connection names no engine until one is chosen (M-91): these start from PostgreSQL's form.
  act(() => view.result.current.setType("postgres"));
  return { ...view, onConnect, onTestConnection };
}

describe("useConnectionForm: the real InfluxDB rows (InfluxDB spec A.3)", () => {
  test.each(["influxdb", "influxdb3"] as const)(
    "the real %s row splits a pasted InfluxDB Cloud https address in the Host box and keeps 443",
    (type) => {
      const { result } = renderForm();
      act(() => result.current.setType(type));
      act(() => result.current.setHost("https://us-east-1-1.aws.cloud2.influxdata.com:443", "insertFromPaste"));
      expect([result.current.type, result.current.host, result.current.port, result.current.sslMode]).toEqual([
        type,
        "us-east-1-1.aws.cloud2.influxdata.com",
        "443",
        "verify-system",
      ]);
    },
  );
});
