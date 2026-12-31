import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { Profiler } from "react";
import { EditorDesk } from "@/components/agent/editor-desk";
import { useReplacement } from "@/components/agent/ReplaceButton";
import { answerLanguage } from "@/lib/agent/answer-language";
import type { AgentAttachment } from "@/lib/agent/attachments";
import { wholeTab } from "../../helpers/attached-tab";
import { defaultClientCatalog } from "../../helpers/engine-catalog";

afterEach(cleanup);

const TAB = { id: "a", name: "Query 1", text: "SELECT 1" };
const catalog = defaultClientCatalog();

test("two answers to one question, as Ask again leaves them, each keep their own offer", () => {
  const desk = new EditorDesk({
    selection: () => null,
    value: () => TAB.text,
    replaceRange: () => {},
    bringToFront: () => {},
    onReplaced: () => {},
  });
  desk.use({ tabs: [TAB], front: TAB, language: answerLanguage(catalog, catalog.engines[0]) });
  const attached: readonly AgentAttachment[] = [wholeTab(TAB, TAB.text)];
  const drawn = mock(() => {});
  const Offer = ({ answer }: { readonly answer: string }) => <p>{useReplacement(desk, attached, answer)?.query}</p>;
  const view = render(
    <Profiler id="offers" onRender={drawn}>
      <Offer answer={"```sql\nSELECT 2\n```"} />
      <Offer answer={"```sql\nSELECT 3\n```"} />
    </Profiler>,
  );
  expect([...view.container.querySelectorAll("p")].map((shown) => shown.textContent)).toEqual(["SELECT 2", "SELECT 3"]);
  drawn.mockClear();
  act(() => desk.changed());
  expect(drawn).not.toHaveBeenCalled();
});
